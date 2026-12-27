"""Persistent background processing service for the case fact workbench."""
import copy
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import tempfile
import threading
import time
from datetime import date
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.settings import (
    get_settings,
    validate_max_model_attempts_per_unit,
    validate_max_model_tasks_per_case,
)

from .gateway import build_gateway
from .skill_runner import (
    PROMPT_VERSION,
    SKILL_VERSION,
    SkillRunner,
    SkillValidationError,
    utc_now,
)
from .storage import Storage, resolve_processing_db_path

PLACEHOLDERS = ("", "—", "-", "待填", "待补")


class ProcessingNotFound(LookupError):
    pass


class ProcessingValidationError(ValueError):
    pass


class ProcessingConflict(ProcessingValidationError):
    def __init__(self, code, message):
        self.code = code
        self.message = message
        super(ProcessingConflict, self).__init__("%s: %s" % (code, message))


class ProcessingNeededDisabled(ProcessingConflict):
    code = "needed_disabled"
    message = "请先勾选需办后再同步变更"

    def __init__(self, message=None):
        super(ProcessingNeededDisabled, self).__init__(
            self.code, message or self.message
        )


class ProcessingForbidden(PermissionError):
    """Case-level permission projection rejection (HTTP 403)."""

    def __init__(self, code="case_read_only", message="案件只读或无权操作"):
        self.code = code
        self.message = message
        super(ProcessingForbidden, self).__init__("%s: %s" % (code, message))


DEFAULT_ACTOR = "workbench-user"


class FragmentValidationError(ValueError):
    def __init__(self, code, message):
        super(FragmentValidationError, self).__init__("%s: %s" % (code, message))
        self.code = code
        self.message = message


class _CitationMismatch(FragmentValidationError):
    """引文已命中原文，但定位或事件年份与该出处不符。"""

    def __init__(self, message):
        super().__init__("CITATION_ERROR", message)


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _sha256_json(value):
    return _sha256_text(_canonical(value))


def _valid_text(value):
    return isinstance(value, str) and value.strip() not in PLACEHOLDERS


def _json_loads(text, default=None):
    if not text:
        return default
    try:
        return json.loads(text)
    except Exception:
        return default


def _page_text_digest(pages):
    payload = [[page.get("page_no"), page.get("text", "")] for page in pages]
    return _sha256_json(payload)


def _check_snapshot_page(entry, page_no, page):
    """旧适配器可能省略来源字段，明确返回的标识必须与冻结快照一致。"""
    for label, expected, actual in (
        ("材料", entry["material_id"], page.get("material_id")),
        ("文件名", entry.get("name"), page.get("name")),
        ("页号", page_no, page.get("page_no")),
        ("版本", entry.get("file_version"), page.get("source_version")),
    ):
        if expected in (None, "") or actual in (None, ""):
            continue
        if str(actual) != str(expected):
            raise ValueError("第%d页的%s与冻结快照不一致，请重新同步材料" % (page_no, label))


def _citation_page_number(token):
    """仅识别阿拉伯页号和常见的一至九十九页，不猜测其他中文写法。"""
    if token.isdecimal():
        return int(token)
    digits = "一二三四五六七八九"
    if len(token) == 1 and token in digits:
        return digits.index(token) + 1
    match = re.fullmatch(r"([二三四五六七八九]?)十([一二三四五六七八九]?)", token)
    if not match:
        return None
    tens, ones = match.groups()
    return 10 * (digits.index(tens or "一") + 1) + (digits.index(ones) + 1 if ones else 0)


def _without_citation_name(position, name):
    # 文件名前可有中文说明，文件名后可紧接页号。两侧分别识别原有页码格式。
    # 开头的文件名不留分隔换行，否则再去掉另件名时会吞掉它，页码与后文的偏移错开。
    return "\n".join(part.lstrip(' \t\r\n　:：,，、;；|｜”"》」') for part in position.split(name)).lstrip("\n")


# 仅对去掉材料名的检测副本做等长替换，避免影响原引文及后续说明的偏移。
_PAGE_WIDTH = str.maketrans("ＰｐＡａＧｇＥｅ．：，－～／〜‐‑‒−", "PpAaGgEe.:,-~/~----")
_PAGE_TOKEN = r"[\d零〇一二三四五六七八九十百千]+"
_PAGE_SEPARATOR = r"[、,及和与~—–至到-]"
_PAGE_END = r"(?:末|尾|最后|最末)(?:\s*[一1１])?"
_CHINESE_PAGES = re.compile(
    rf"(?:第|^)\s*({_PAGE_TOKEN}(?:\s*(?:页\s*)?{_PAGE_SEPARATOR}\s*第?\s*(?:{_PAGE_TOKEN}|{_PAGE_END}))*)"
    rf"(?:\s*/\s*{_PAGE_TOKEN})?\s*页", re.M
)
_PAGE_LABEL = r"(?:p(?:age)?\.?|页码)\s*:?\s*"
_LABELLED_PAGES = re.compile(rf"(?<![A-Za-z0-9]){_PAGE_LABEL}(\d+)(?![A-Za-z0-9])", re.I)
_PAGE_TOTAL = re.compile(rf"\s*/\s*{_PAGE_TOKEN}")
_PAGE_TAIL = re.compile(
    rf"\s*(?:页\s*)?({_PAGE_SEPARATOR})\s*(第|{_PAGE_LABEL})?\s*({_PAGE_TOKEN}|{_PAGE_END}(?=\s*页))", re.I
)
# 数字和紧随的单位共同构成说明。只有并列符可以引出说明，区间符始终连接页码。
_PAGE_DESCRIPTION = re.compile(
    r"(?:\s*[号年月日段条款项行列栏节章处天时分秒]"
    r"|(?:,\d{3})*(?:\.\d+)?\s*[万亿千百]?\s*"
    r"(?:[元圆角分块%％笔次张份件人名位户家枚个册联组套批箱辆台本宗单封包支只斤克吨米升亩]|平方|立方|公[斤里顷分])"
    r"|\s*:\s*[0-5]\d(?!\d))"
)


def _page_expression(position, match):
    """逐项消费连续页号，不让末项后的标点或说明使匹配退回首项。"""
    end = match.end()
    if match.re is _LABELLED_PAGES:
        total = _PAGE_TOTAL.match(position, end)
        if total:
            end = total.end()
    start = end
    while True:
        tail = _PAGE_TAIL.match(position, end)
        if not tail:
            break
        separator, label, number = tail.groups()
        if separator in "、,及和与" and (not label or label == "第"):
            # 并列符之后明确另起的日期、编号或金额说明不属于页号。
            suffix = position[tail.end():]
            if _PAGE_DESCRIPTION.match(suffix):
                break
            if len(number) == 4 and re.match(
                    r"\s*([-./])\s*\d{1,2}(?:\s*\1\s*\d{1,2})?(?!\d|\s*页|[-./]\d)", suffix):
                break
        end = tail.end()
    return match[1] + position[start:end], end


def _citation_page(key, record, pages, material_names):
    if not isinstance(record, dict):
        raise FragmentValidationError("CITATION_ERROR", "来源 %s 应为定位对象" % key)
    locator = record.get("locator")
    quote = record.get("quote")
    if not _valid_text(locator) or not _valid_text(quote):
        raise FragmentValidationError("CITATION_ERROR", "来源 %s 缺少定位或引文" % key)
    matches = [page for page in pages if quote in page.get("text", "")]
    if not matches:
        raise FragmentValidationError("CITATION_ERROR", "来源 %s 引文未命中原文" % key)

    # 每个模型单元只处理一份材料。文件名可能自带“第几页”，不能当成引用位置。
    name = matches[0].get("name")
    position = locator.strip()
    mention = None
    if name:
        # 明示的文件名也可能在页码之后，须与引文所在材料一致。
        for label in re.finditer(r'文件名\s*[:：]\s*["“《「]?', position):
            labelled = position[label.end():]
            suffix = labelled[len(name):].translate(_PAGE_WIDTH)
            if not labelled.startswith(name) or not re.match(
                r"(?:$|[^\w.]|第|\d+页|(?:p(?:age)?\.?|页码)\s*:?\s*\d)", suffix, re.I
            ):
                raise _CitationMismatch("来源 %s 标注文件与引文所属材料不符" % key)
        # 以本卷完整名称为准。长名先匹配，不能把“补交收据.txt”认作“收据.txt”。
        names = {item for item in material_names if item and item in position}
        names.add(name)
        for item in sorted(names, key=len, reverse=True):
            if item not in position:
                continue
            if item != name:
                before = locator.strip().rpartition(item)[0]
                if mention or name not in before or position.count(item) != 1:
                    raise _CitationMismatch("来源 %s 标注文件与引文所属材料不符" % key)
                mention = item, _without_citation_name(before, name)
            position = _without_citation_name(position, item)
        if name not in locator:
            # 未明示文件名时只认开头的文件标注，不能把段落说明中的编号或网址当作另一材料。
            if re.match(r"\S+\.[a-zA-Z][a-zA-Z0-9]+(?=$|\s|第|[:：,，、;；|｜])", position):
                raise _CitationMismatch("来源 %s 标注文件与引文所属材料不符" % key)
            locator = "%s %s" % (name, locator)
    # “第1/2页”的分母是总页数；范围或多个标注不能代替唯一页码。
    position = position.translate(_PAGE_WIDTH)
    numbers = set()
    last_page_end = 0
    for pattern in (_CHINESE_PAGES, _LABELLED_PAGES):
        for match in pattern.finditer(position):
            expression, end = _page_expression(position, match)
            if re.search(rf"[~—–至到-]|{_PAGE_END}", expression):
                raise _CitationMismatch("来源 %s 标注页码无法唯一核实" % key)
            for token in re.findall(_PAGE_TOKEN, expression):
                page_no = _citation_page_number(token)
                if not page_no:
                    raise _CitationMismatch("来源 %s 标注页码无法唯一核实" % key)
                numbers.add(page_no)
            last_page_end = max(last_page_end, end)
    if mention:
        # 本件和页码后的连续说明须连同另件名命中引文。另件后再标页码时该区间为空。
        item, before = mention
        context = re.sub(r"^\W+", "", before[last_page_end:].rsplit("\n", 1)[-1])
        if not numbers or not context or context + item not in quote:
            raise _CitationMismatch("来源 %s 标注文件与引文所属材料不符" % key)
    if numbers:
        matches = [page for page in matches if page.get("page_no") in numbers]
        if not matches or len(numbers) != 1:
            raise _CitationMismatch("来源 %s 标注页码与引文不符或不唯一" % key)
    if len(matches) != 1:
        raise _CitationMismatch("来源 %s 引文命中多页，请明确页码" % key)
    page = matches[0]
    if not numbers:
        locator = "%s 第%s页" % (locator, page["page_no"])
    return page, locator


_DATE_WIDTH = str.maketrans("０１２３４５６７８９－／．：Ｔｔ—–‐‑−", "0123456789-/.:Tt-----")
_NUMERIC_DAY = re.compile(r"(\d{4})\s*([-./])\s*(\d{1,2})\s*\2\s*(\d{1,2})")
_NUMERIC_DATE = re.compile(r"(\d{4})\s*([-./])\s*(\d{1,2})(?:\s*\2\s*(\d{1,2})(?!\d))?")
# 只有两侧都是日期时，短横线才不属于编号。也允许单侧空格、年月或带时刻的端点。
_DATE_ENDPOINT = r"\d{4}\s*(?:年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?)?|[-./]\s*\d{1,2}(?:\s*[-./]\s*\d{1,2})?)"
_DAY_PERIOD = r"(?:凌晨|清晨|早晨|早上|早间|早|上午|中午|午后|下午|傍晚|晚上|晚间|晚|夜间|夜里|夜)"
_DATE_TIME = (
    r"(?:[Tt]?\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2}(?:\.\d+)?)?|"
    r"[\d零〇一二两三四五六七八九十]{1,3}\s*[时点]"
    r"(?:\s*[\d零〇一二三四五六七八九十半刻分秒]){0,12})"
)
_DATE_PAIR = re.compile(
    rf"({_DATE_ENDPOINT}(?:\s*(?:{_DAY_PERIOD}|当天|当日))?(?:\s*{_DATE_TIME})?)"
    rf"\s*-\s*(?={_DATE_ENDPOINT}(?!\d))"
)


def _calendar_day(year, month, day):
    try:
        return date(int(year), int(month), int(day))
    except ValueError:
        return None


def _explicit_years(text):
    # 只折算日期检测副本。原文命中仍须逐字相同，不把材料名、定位或编号当依据。
    text = _DATE_PAIR.sub(r"\1至", text.translate(_DATE_WIDTH))
    yield from re.findall(r"(?<!\d)(\d{4})\s*年", text)
    for match in _NUMERIC_DATE.finditer(text):
        before, after = text[:match.start()], text[match.end():]
        if re.search(r"(?:[A-Za-z0-9_./-]|(?:编号|案号|单号|文号|序号|流水号)\s*:?\s*)$", before):
            continue
        if re.match(r"(?![Tt]\d{1,2}\s*:)(?:[A-Za-z0-9_]|[-./]\d)", after):
            continue
        year, _, month, day = match.groups()
        if not day and (re.search(r"[￥¥$]\s*$", before) or re.match(r"\s*(?:[万亿]?[元圆]|%|％)", after)):
            continue
        if _calendar_day(year, month, day or 1):
            yield year


def _missing_event_year(time_text, records):
    cited = {year for record in records for year in _explicit_years(record["quote"])}
    return next((year for year in _explicit_years(time_text) if year not in cited), None)


def _validate_fragment(fragment, pages, material_names):
    if not isinstance(fragment, dict):
        raise FragmentValidationError("MODEL_SCHEMA_ERROR", "模型输出应为 JSON 对象")
    sources = fragment.get("sources")
    people = fragment.get("people")
    events = fragment.get("events")
    if not isinstance(sources, dict) or not sources:
        raise FragmentValidationError("MODEL_SCHEMA_ERROR", "缺少 sources")
    if not isinstance(people, dict) or not people:
        raise FragmentValidationError("MODEL_SCHEMA_ERROR", "缺少 people")
    if not isinstance(events, list) or not events:
        raise FragmentValidationError("MODEL_SCHEMA_ERROR", "缺少 events")

    cited = {}
    for key, value in sources.items():
        if not _valid_text(key):
            raise FragmentValidationError("MODEL_SCHEMA_ERROR", "来源键无效")
        records = _source_records(value)
        if not records:
            raise FragmentValidationError("MODEL_SCHEMA_ERROR", "来源 %s 缺少定位" % key)
        cited[key] = []
        for record in records:
            _citation_page(key, record, pages, material_names)
            cited[key].append(record)

    for key, person in people.items():
        if not _valid_text(key) or not isinstance(person, dict):
            raise FragmentValidationError("MODEL_SCHEMA_ERROR", "人物 %s 结构错误" % key)
        if not _valid_text(person.get("name")) or not _valid_text(person.get("role")):
            raise FragmentValidationError("MODEL_SCHEMA_ERROR", "人物 %s 缺少姓名或身份" % key)
        refs = person.get("refs")
        if not isinstance(refs, list) or not refs:
            raise FragmentValidationError("CITATION_ERROR", "人物 %s 缺少来源引用" % key)
        for ref in refs:
            if ref not in sources:
                raise FragmentValidationError("CITATION_ERROR", "人物 %s 引用未知来源" % key)

    for index, event in enumerate(events):
        if not isinstance(event, dict):
            raise FragmentValidationError("MODEL_SCHEMA_ERROR", "事件 %s 结构错误" % index)
        for field in ("time", "title", "detail"):
            if not _valid_text(event.get(field)):
                raise FragmentValidationError("MODEL_SCHEMA_ERROR", "事件缺少 %s" % field)
        refs = event.get("refs")
        if not isinstance(refs, list) or not refs:
            raise FragmentValidationError("CITATION_ERROR", "事件缺少来源引用")
        for ref in refs:
            if ref not in sources:
                raise FragmentValidationError("CITATION_ERROR", "事件引用未知来源 %s" % ref)
        year = _missing_event_year(event["time"], [r for ref in refs for r in cited[ref]])
        if year:
            raise _CitationMismatch(f"{event['title']} 所引材料缺少 {year} 年依据，请核原文或保留月日")
        actions = event.get("actions")
        if not isinstance(actions, dict) or not actions:
            raise FragmentValidationError("MODEL_SCHEMA_ERROR", "事件缺少参与者行动")
        for person_key, action in actions.items():
            if person_key not in people:
                raise FragmentValidationError(
                    "CITATION_ERROR", "事件引用未知参与者 %s" % person_key
                )
            if isinstance(action, dict):
                if not _valid_text(action.get("text")):
                    raise FragmentValidationError("MODEL_SCHEMA_ERROR", "行动描述为空")
                action_refs = action.get("refs")
                if not isinstance(action_refs, list) or not action_refs:
                    raise FragmentValidationError("CITATION_ERROR", "行动缺少来源引用")
                for ref in action_refs:
                    if ref not in refs:
                        raise FragmentValidationError(
                            "CITATION_ERROR", "行动来源不在事件出处中"
                        )
            elif not _valid_text(action):
                raise FragmentValidationError("MODEL_SCHEMA_ERROR", "行动描述为空")


def _namespace_fragment(fragment, prefix):
    result = {"sources": {}, "people": {}, "events": []}
    for key, value in (fragment.get("sources") or {}).items():
        result["sources"][prefix + str(key)] = copy.deepcopy(value)
    for key, person in (fragment.get("people") or {}).items():
        copied = copy.deepcopy(person)
        copied["refs"] = [prefix + str(ref) for ref in person.get("refs", [])]
        result["people"][prefix + str(key)] = copied
    for event in fragment.get("events") or []:
        copied = copy.deepcopy(event)
        copied["refs"] = [prefix + str(ref) for ref in event.get("refs", [])]
        actions = {}
        for person_key, action in (event.get("actions") or {}).items():
            if isinstance(action, dict):
                action_copy = copy.deepcopy(action)
                action_copy["refs"] = [
                    prefix + str(ref) for ref in action.get("refs", [])
                ]
            else:
                action_copy = action
            actions[prefix + str(person_key)] = action_copy
        copied["actions"] = actions
        result["events"].append(copied)
    return result


_HOUR = r"(?:[01]?\d|2[0-3]|[零〇]?[一二两三四五六七八九]|零|一?十[一二三四五六七八九]?|二十[一二三]?)"
_MINUTE = r"(?:[0-5]?\d|[零〇]?[一二两三四五六七八九]|零|[一二三四五]?十[一二三四五六七八九]?)"
_SINGLE_CLOCK = re.compile(
    rf"\s*{_DAY_PERIOD}$|"
    rf"(?:(?<=日)\s*|\s+|[Tt]|(?={_DAY_PERIOD}))(?:{_DAY_PERIOD}\s*)?"
    r"(?:(?:[01]?\d|2[0-3])\s*:\s*[0-5]\d(?:\s*:\s*[0-5]\d(?:\.\d+)?)?|"
    rf"{_HOUR}\s*[时点](?:\s*(?:半|[一三]刻|{_MINUTE}\s*分(?:\s*{_MINUTE}\s*秒)?))?)$"
)


def _event_day(value):
    # 仅去掉一个时段或明确时刻。日期或时刻区间、相对时间、无效日期均不选取其中一天。
    value = _SINGLE_CLOCK.sub("", value.strip().translate(_DATE_WIDTH))
    match = re.fullmatch(r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", value)
    if match:
        return _calendar_day(*match.groups())
    match = _NUMERIC_DAY.fullmatch(value)
    if match:
        return _calendar_day(match[1], match[3], match[4])
    return None


def _sort_dated_events(events):
    """只在有完整日历日期的原位置间稳定排序，保留其余时间描述和位置。"""
    indices, dated = [], []
    for index, event in enumerate(events):
        when = _event_day(event["time"])
        if when is None:
            continue
        indices.append(index)
        dated.append((when, event))
    dated.sort(key=lambda item: item[0])
    for index, (_, event) in zip(indices, dated):
        events[index] = event


def _source_records(value):
    return value if isinstance(value, list) else [value]


def _resolve_sources(draft, prepared_by_material, key_materials, material_names):
    resolved = {}
    for key, value in (draft.get("sources") or {}).items():
        material_id = key_materials.get(key)
        candidate_pages = prepared_by_material.get(material_id, [])
        records = []
        seen = set()
        for raw in _source_records(value):
            page, raw["locator"] = _citation_page(key, raw, candidate_pages, material_names)
            quote = raw["quote"]
            fingerprint = (
                page.get("material_id"),
                page.get("page_no"),
                quote,
            )
            if fingerprint in seen:
                continue
            seen.add(fingerprint)
            records.append(
                {
                    "material_id": page.get("material_id"),
                    "name": page.get("name"),
                    "page_no": page.get("page_no"),
                    "source_version": page.get("source_version"),
                    "quote": quote,
                    "preview_url": page.get("preview_url", ""),
                }
            )
        resolved[key] = records
    return resolved


def _duplicate_person_notes(draft):
    """Read-only review notes for same-name people kept as separate keys."""
    people = draft.get("people") or {}
    by_name = {}
    for key, person in people.items():
        name = str(person.get("name") or "").strip()
        by_name.setdefault(name, []).append((key, str(person.get("role") or "").strip()))
    notes = []
    for name, entries in by_name.items():
        if len(entries) <= 1:
            continue
        roles = {role for _, role in entries}
        if len(roles) == 1:
            role = next(iter(roles))
            notes.append(
                "同名待确认：发现同名同身份人物 %d 处（%s/%s），已分列保留，请人工确认是否同一人"
                % (len(entries), name, role)
            )
        else:
            role_text = "、".join(sorted(roles))
            notes.append(
                "同名待确认：发现同名人物 %d 处（%s：%s），已分列保留，请人工确认是否同一人"
                % (len(entries), name, role_text)
            )
    return notes


def _sources_for_keys(keys, resolved):
    result = []
    seen = set()
    for key in dict.fromkeys(keys):
        for record in resolved.get(key, []):
            fingerprint = (
                record.get("material_id"),
                record.get("page_no"),
                record.get("quote"),
            )
            if fingerprint in seen:
                continue
            seen.add(fingerprint)
            result.append(record)
    return result


def _build_structured(draft, resolved):
    people = draft.get("people") or {}
    events = draft.get("events") or []
    actions = {key: [] for key in people}
    links = {key: list(person.get("refs") or []) for key, person in people.items()}
    structured_events = []
    for event in events:
        event_refs = event.get("refs") or []
        for person_key, action in (event.get("actions") or {}).items():
            if isinstance(action, dict):
                used = list(action.get("refs") or [])
                text = action.get("text")
            else:
                used = list(event_refs)
                text = action
            actions.setdefault(person_key, []).append(
                '%s %s〔%s〕' % (event.get("time"), text, "、".join(used))
            )
            links.setdefault(person_key, []).extend(used)
        structured_events.append(
            {
                "time": event.get("time"),
                "title": event.get("title"),
                "detail": event.get("detail"),
                "sources": _sources_for_keys(event_refs, resolved),
            }
        )
    structured_people = []
    for key, person in people.items():
        structured_people.append(
            {
                "name": person.get("name"),
                "role": person.get("role"),
                "actions": actions.get(key, []),
                "sources": _sources_for_keys(links.get(key, []), resolved),
            }
        )
    return structured_people, structured_events


class ProcessingService(object):
    def __init__(
        self,
        db_path=None,
        provider=None,
        case_state=None,
        gateway=None,
        skill_runner=None,
        start_worker=False,
        max_model_tasks_per_case=None,
        max_model_attempts_per_unit=None,
        settings=None,
    ):
        self.settings = settings or get_settings()
        self.db_path = resolve_processing_db_path(db_path, settings=self.settings)
        self.storage = Storage(self.db_path)
        self.data_dir = self.db_path.parent
        self.artifacts_dir = self.data_dir / "artifacts"
        self._provider = provider
        self._case_state = case_state
        self.gateway = (
            gateway if gateway is not None else build_gateway(self.settings)
        )
        self.skill_runner = skill_runner or SkillRunner(
            script_path=self.settings.tables_script
        )
        if max_model_tasks_per_case is None:
            self.max_model_tasks_per_case = self.settings.max_model_tasks_per_case
        else:
            self.max_model_tasks_per_case = validate_max_model_tasks_per_case(
                max_model_tasks_per_case, source="max_model_tasks_per_case"
            )
        if max_model_attempts_per_unit is None:
            self.max_model_attempts_per_unit = (
                self.settings.max_model_attempts_per_unit
            )
        else:
            self.max_model_attempts_per_unit = validate_max_model_attempts_per_unit(
                max_model_attempts_per_unit,
                source="max_model_attempts_per_unit",
            )
        self._lock = threading.RLock()
        self._cond = threading.Condition(self._lock)
        self._stop_event = False
        self._worker_busy = False
        self._worker_thread = None
        self._recover_interrupted()
        self._startup_reconcile_pending()
        if start_worker:
            self.start_worker()

    def start_worker(self):
        """显式启动唯一后台 worker 线程；重复调用幂等。"""
        with self._cond:
            if self._worker_thread is not None and self._worker_thread.is_alive():
                return self._worker_thread
            self._stop_event = False
            thread = threading.Thread(
                target=self._worker_loop, name="case-fact-processing-worker"
            )
            thread.daemon = True
            self._worker_thread = thread
            thread.start()
            return thread

    # ------------------------------------------------------------------
    # Adapter wiring
    # ------------------------------------------------------------------
    def _get_provider(self):
        if self._provider is not None:
            return self._provider
        try:
            from app.workbench import get_provider  # type: ignore
        except ModuleNotFoundError as error:
            if error.name not in ("app.workbench", "workbench"):
                raise
            from .local_adapter import get_local_provider

            provider = get_local_provider()
        else:
            provider = get_provider()
        self._provider = provider
        return provider

    def _get_case_state(self):
        if self._case_state is not None:
            return self._case_state
        try:
            from app.case_state import get_case_state  # type: ignore
        except ModuleNotFoundError as error:
            if error.name not in ("app.case_state", "case_state"):
                raise
            from .local_adapter import get_local_case_state

            state = get_local_case_state()
        else:
            state = get_case_state()
        self._case_state = state
        return state

    def set_provider(self, provider):
        self._provider = provider

    def set_case_state(self, state):
        self._case_state = state

    # ------------------------------------------------------------------
    # Permissions / operation log
    # ------------------------------------------------------------------
    def _case_for_permission(self, case_id):
        provider = self._get_provider()
        try:
            case = provider.get_case(case_id)
        except (LookupError, KeyError):
            raise ProcessingNotFound("案件不存在: %s" % case_id)
        if not isinstance(case, dict):
            raise ProcessingNotFound("案件不存在: %s" % case_id)
        return case

    def _require_can_edit(self, case_id):
        case = self._case_for_permission(case_id)
        if not case.get("can_edit", False):
            raise ProcessingForbidden("case_read_only", "案件只读或无权操作")
        return case

    @staticmethod
    def _normalize_actor(actor=None, actor_source=None):
        if isinstance(actor, str) and actor.strip():
            source = actor_source
            if source not in ("header:X-Actor", "body", "default"):
                source = "body"
            return actor.strip(), source
        return DEFAULT_ACTOR, "default"

    def _log_operation_tx(
        self,
        connection,
        action,
        case_id,
        target_type,
        target_id,
        actor,
        actor_source,
        outcome="accepted",
        detail=None,
    ):
        resolved_actor, resolved_source = self._normalize_actor(actor, actor_source)
        detail_json = None
        if detail is not None:
            detail_json = _canonical(detail)
        connection.execute(
            "INSERT INTO operation_log(occurred_at, action, case_id, target_type, "
            "target_id, actor, actor_source, outcome, detail_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                utc_now(),
                action,
                case_id,
                target_type,
                str(target_id) if target_id is not None else None,
                resolved_actor,
                resolved_source,
                outcome,
                detail_json,
            ),
        )

    # ------------------------------------------------------------------
    # Configuration
    # ------------------------------------------------------------------
    def _config_versions(self):
        return {
            "skill_version": SKILL_VERSION,
            "prompt_version": PROMPT_VERSION,
            "model_profile_version": str(
                getattr(self.gateway, "profile_version", "custom-v1")
            ),
            "max_model_tasks_per_case": self.max_model_tasks_per_case,
        }

    def _config_key(self):
        config = self._config_versions()
        return "|".join(
            [
                config["skill_version"],
                config["prompt_version"],
                config["model_profile_version"],
            ]
        )

    # ------------------------------------------------------------------
    # D11 stable model-task identity / budget helpers
    # ------------------------------------------------------------------
    def _model_entry_for(self, entries, material_id, pages, prepare_checkpoint=None):
        for item in entries or []:
            if item.get("material_id") == material_id:
                return item
        content_digest = None
        if isinstance(prepare_checkpoint, dict):
            content_digest = prepare_checkpoint.get("content_digest")
        first_page = pages[0] if pages else {}
        return {
            "material_id": material_id,
            "name": first_page.get("name"),
            "file_version": first_page.get("source_version"),
            "content_digest": content_digest,
        }

    @staticmethod
    def _prepared_pages_digest(entry, source_digest):
        # OCR 重排可能不改变拼接全文。只让准备页失效，重新取页后按实际请求复用模型。
        return _sha256_json({
            "source_digest": source_digest,
            "ocr_status": entry.get("ocr_status"),
            "ocr_version": entry.get("ocr_version"),
        })

    def _model_identity_inputs(self, case_id, material_id, entry, pages):
        config = self._config_versions()
        config_key = self._config_key()
        source_payload = {
            "entry": {
                "material_id": entry.get("material_id"),
                "name": entry.get("name"),
                "file_version": entry.get("file_version"),
                "content_digest": entry.get("content_digest"),
            },
            "pages": [
                {
                    "page_no": page.get("page_no"),
                    "text": page.get("text", ""),
                    "preview_url": page.get("preview_url", ""),
                    "source_version": page.get("source_version"),
                }
                for page in pages
            ],
        }
        source_digest = _sha256_json(source_payload)
        idempotency_key = _sha256_json(
            {
                "case_id": case_id,
                "semantic_task_id": "semantic-" + str(material_id),
                "source_digest": source_digest,
                "skill_version": config["skill_version"],
                "prompt_version": config["prompt_version"],
                "model_profile_version": config["model_profile_version"],
            }
        )
        return config, config_key, source_digest, idempotency_key

    @staticmethod
    def _normalized_model_case_meta(case_meta):
        if not isinstance(case_meta, dict):
            return case_meta
        volatile = {
            "scan_status",
            "scanned_files",
            "scanned_pages",
            "ocr_status",
            "ocr_pages",
            "needed",
            "processing_status",
            "result_status",
            "change_cursor",
            "material_cursor",
        }
        return {
            key: value
            for key, value in case_meta.items()
            if key not in volatile
        }

    @staticmethod
    def _model_material(entry, pages):
        return {
            "material_id": entry.get("material_id"),
            "name": entry.get("name"),
            "file_version": entry.get("file_version"),
            "content_digest": entry.get("content_digest"),
            "page_count": len(pages),
            "pages": [
                {
                    "page_no": page.get("page_no"),
                    "text": page.get("text", ""),
                    "preview_url": page.get("preview_url", ""),
                    "source_version": page.get("source_version"),
                }
                for page in pages
            ],
        }

    def _model_semantic_request(
        self, case_id, material_id, entry, pages, case_meta
    ):
        config = self._config_versions()
        _, _, source_digest, idempotency_key = self._model_identity_inputs(
            case_id, material_id, entry, pages
        )
        case_meta = self._normalized_model_case_meta(case_meta)
        return {
            "case_id": case_id,
            "semantic_task_id": "semantic-" + str(material_id),
            "skill_version": config["skill_version"],
            "prompt_version": config["prompt_version"],
            "model_profile_version": config["model_profile_version"],
            "case": case_meta,
            "materials": [self._model_material(entry, pages)],
            "source_digest": source_digest,
            "idempotency_key": idempotency_key,
            "output_contract": {
                "top_level_keys": ["sources", "people", "events"],
                "quote_must_hit_source_text": True,
            },
        }

    def _count_model_tasks_used_tx(self, connection, case_id):
        rows = connection.execute(
            "SELECT model_task_id, idempotency_key, request_digest "
            "FROM model_tasks WHERE case_id = ? AND state != 'reused'",
            (case_id,),
        ).fetchall()
        identities = set()
        for row in rows:
            key = row["idempotency_key"]
            if key:
                identities.add((key, row["request_digest"] or ""))
            else:
                identities.add(("legacy", row["model_task_id"]))
        return len(identities)

    def _count_model_task_attempts_tx(
        self, connection, case_id, idempotency_key, request_digest
    ):
        """按稳定任务身份统计实际调用尝试数（跨 job/unit/快照累计）。

        每次实际调用只在 _execute_model 的调用前事务插入一条 running 意图行，
        _finish_unit 以同一 model_task_id 原地更新为 failed/completed，因此一行
        恰好对应一次调用尝试；state='reused' 的缓存复用行不发起网关调用，排除。
        不累加 attempts 列（其为单元本地序号，跨 job 会重复），避免重复计数。
        """
        row = connection.execute(
            "SELECT COUNT(*) AS total FROM model_tasks WHERE case_id = ? "
            "AND idempotency_key = ? AND COALESCE(request_digest, '') = ? "
            "AND state IN ('running', 'failed', 'completed')",
            (case_id, idempotency_key, request_digest or ""),
        ).fetchone()
        return int(row["total"] or 0)

    @staticmethod
    def _frozen_request(task):
        request = _json_loads(task["request_json"], {})
        for field in ("job_id", "unit_id", "model_task_id"):
            if request.pop(field) != task[field]:
                raise ValueError("模型请求归属不一致")
        if (request["case_id"] != task["case_id"]
                or request["idempotency_key"] != task["idempotency_key"]
                or _sha256_json(request) != task["request_digest"]):
            raise ValueError("模型请求与冻结摘要不一致")
        materials = request["materials"]
        if len(materials) != 1 or materials[0]["material_id"] != task["material_id"]:
            raise ValueError("模型请求与材料不一致")
        return request

    def _recorded_response_tx(self, connection, task):
        """对照实际响应与原摘要。旧字符串只留规范化对象时，须另核原始响应字节。"""
        text = task["response_json"]
        fragment = _json_loads(text)
        digest = task["response_digest"]
        if not isinstance(fragment, dict) or not digest:
            raise _CitationMismatch("缺少模型响应或原摘要")
        if _sha256_text(text) == digest:
            return fragment, text

        # 旧复用行的文件是重排过的 JSON，原串在相同请求的首次调用中。
        origin = task
        if task["state"] == "reused":
            origin = connection.execute(
                "SELECT job_id, model_task_id FROM model_tasks WHERE state = 'completed' "
                "AND case_id = ? AND material_id = ? AND request_digest = ? "
                "AND idempotency_key = ? AND response_digest = ? ORDER BY rowid LIMIT 1",
                tuple(task[k] for k in ("case_id", "material_id", "request_digest",
                                        "idempotency_key", "response_digest")),
            ).fetchone()
        if (not origin or not re.fullmatch(r"JOB-\d+", origin["job_id"])
                or not re.fullmatch(r"MT-\d+", origin["model_task_id"])):
            raise _CitationMismatch("缺少原模型响应记录")
        path = self.artifacts_dir / origin["job_id"] / "model_responses" / (origin["model_task_id"] + ".json")
        try:
            path.resolve().relative_to(self.artifacts_dir.resolve())
            original = path.read_bytes().decode("utf-8")
        except (OSError, ValueError, RuntimeError):
            raise _CitationMismatch("原模型响应无法按摘要核实")
        if (_sha256_text(original) != digest
                or _canonical(_json_loads(original)) != _canonical(fragment)):
            raise _CitationMismatch("模型响应与原记录不符")
        return fragment, original

    def _cached_citation_error(self, connection, task, material_names):
        """只复用能在原请求逐页核验的响应，避免连续重试选中同一坏件。"""
        try:
            material = self._frozen_request(task)["materials"][0]
            name, pages = material["name"], material["pages"]
            if not name or not pages or len(pages) != material["page_count"]:
                return True
            if not all(page["page_no"] == i and isinstance(page["text"], str)
                       for i, page in enumerate(pages, 1)):
                return True
            fragment, original = self._recorded_response_tx(connection, task)
            _validate_fragment(fragment, [dict(page, name=name) for page in pages], material_names)
            task["response_json"] = original  # 只改本次复用的内存副本，原任务不回填。
        except (KeyError, IndexError, TypeError, AttributeError, ValueError):
            return True
        return False

    def _reusable_model_response_tx(
        self, connection, case_id, idempotency_key, request_digest, material_names
    ):
        row = connection.execute(
            "SELECT * FROM model_tasks WHERE case_id = ? "
            "AND idempotency_key = ? AND COALESCE(request_digest, '') = ? "
            "AND state IN ('completed', 'reused') "
            "AND response_json IS NOT NULL ORDER BY rowid DESC LIMIT 1",
            (case_id, idempotency_key, request_digest or ""),
        ).fetchone()
        if row is None:
            return None
        task = dict(row)
        return None if self._cached_citation_error(connection, task, material_names) else task

    @staticmethod
    def _checkpoint_task_tx(connection, unit):
        checkpoint = _json_loads(unit["checkpoint_json"], {})
        task_id = checkpoint.get("model_task_id") if isinstance(checkpoint, dict) else None
        if not isinstance(task_id, str):
            return None
        return connection.execute(
            "SELECT * FROM model_tasks WHERE job_id = ? AND unit_id = ? AND model_task_id = ? "
            "AND material_id = ? AND state IN ('completed', 'reused')",
            (unit["job_id"], unit["unit_id"], task_id, unit["material_id"]),
        ).fetchone()

    def _invalid_checkpoint_units_tx(self, connection, units, snapshot):
        entries = _json_loads(snapshot["manifest_json"], [])
        if (not isinstance(entries, list) or not entries or self._materials_digest(entries) != snapshot["manifest_digest"]
                or not all(isinstance(e, dict) for e in entries)):
            return  # 整份清单无法复算，交由组表阻断并提示重新同步。
        manifest = {e["material_id"]: e for e in entries if isinstance(e.get("material_id"), str)}
        names = {e["name"] for e in entries if isinstance(e.get("name"), str)}
        pages = {}
        for unit in units:
            if unit["state"] not in ("completed", "reused"):
                continue
            mid = unit["material_id"]
            try:
                if unit["kind"] == "prepare":
                    pages[mid] = self._frozen_pages(manifest[mid], _json_loads(unit["checkpoint_json"]))
                elif unit["kind"] == "model":
                    self._frozen_fragment_tx(connection, unit, snapshot["case_id"], manifest[mid], pages[mid], names)
            except (KeyError, IndexError, TypeError, AttributeError, ValueError):
                yield unit

    def _recover_prepares_tx(self, connection, job, snapshot, units, retryable):
        """仅显式重试可从本单元原请求重新准备缺页，不能拿现件补旧快照。"""
        entries = _json_loads(snapshot["manifest_json"])
        if not entries or self._materials_digest(entries) != snapshot["manifest_digest"]:
            raise _CitationMismatch("原材料清单缺失")
        manifest = {e["material_id"]: e for e in entries}
        prepares = {u["material_id"]: u for u in units if u["kind"] == "prepare"}
        recovered = {}
        for model in retryable:
            if model["kind"] != "model":
                continue
            mid = model["material_id"]
            prepare = prepares[mid]
            if prepare["state"] in ("failed", "skipped") and prepare["error_code"] != "CITATION_ERROR":
                continue  # 首次读取就失败，仍按原来的准备流程重试。
            if prepare not in retryable:
                continue
            entry = manifest[mid]
            task = self._checkpoint_task_tx(connection, model)
            if task is None or task["case_id"] != job["case_id"]:
                raise _CitationMismatch("缺少本材料原请求")
            request = self._frozen_request(task)
            checkpoint = _json_loads(model["checkpoint_json"])
            material = request["materials"][0]
            pages = [dict(page, material_id=mid, name=entry["name"]) for page in material["pages"]]
            if (checkpoint["request_digest"] != task["request_digest"]
                    or material != self._model_material(entry, pages)):
                raise _CitationMismatch("缺失的准备页与原请求不符")
            restored = {
                "material_id": mid, "file_version": entry["file_version"],
                "content_digest": entry["content_digest"], "page_text_digest": _page_text_digest(pages),
                "pages": pages, "reused": True,
            }
            self._frozen_pages(entry, restored)
            recovered[mid] = restored
        return recovered

    @staticmethod
    def _failed_frozen_build_tx(connection, job):
        # 旧版本可能只有组表失败、没有候选。单件冻结依据损坏时也可显式开新快照，
        # 普通网关失败和已耗尽的重试仍走原有重试规则。
        return job["state"] == "partial_failed" and connection.execute(
            "SELECT 1 FROM units u WHERE job_id = ? AND state = 'failed' AND error_code = 'CITATION_ERROR' "
            "AND (kind IN ('prepare', 'build') OR EXISTS (SELECT 1 FROM model_tasks t "
            "WHERE t.unit_id = u.unit_id AND t.state IN ('completed', 'reused'))) LIMIT 1",
            (job["job_id"],),
        ).fetchone() is not None

    def _resolve_model_unit_identity_tx(
        self, connection, job, material_id, prepare_checkpoint=None
    ):
        if prepare_checkpoint is None:
            prepare = connection.execute(
                "SELECT * FROM units WHERE job_id = ? AND kind = 'prepare' "
                "AND material_id = ? ORDER BY seq LIMIT 1",
                (job["job_id"], material_id),
            ).fetchone()
            if prepare is None:
                return None, None, set()
            prepare_checkpoint = _json_loads(prepare["checkpoint_json"], {}) or {}
        pages = prepare_checkpoint.get("pages") or []
        if not pages:
            return None, None, set()
        snapshot_row = None
        if job["snapshot_id"]:
            snapshot_row = connection.execute(
                "SELECT * FROM snapshots WHERE snapshot_id = ?",
                (job["snapshot_id"],),
            ).fetchone()
        entries = (
            _json_loads(snapshot_row["manifest_json"], []) or []
            if snapshot_row is not None
            else []
        )
        entry = self._model_entry_for(
            entries, material_id, pages, prepare_checkpoint
        )
        self._frozen_pages(entry, prepare_checkpoint)
        _, _, _, task_key = self._model_identity_inputs(
            job["case_id"], material_id, entry, pages
        )
        if snapshot_row is not None:
            meta = _json_loads(snapshot_row["meta_json"], {}) or {}
            if isinstance(meta, dict) and isinstance(meta.get("case"), dict):
                case_meta = meta.get("case")
            elif isinstance(meta, dict):
                case_meta = meta
            else:
                case_meta = {}
        else:
            case_meta = {}
        semantic_request = self._model_semantic_request(
            job["case_id"], material_id, entry, pages, case_meta
        )
        # 与逐件执行共用当前快照的材料名，避免把引文中提到的另件名当成页码。
        return task_key, _sha256_json(semantic_request), {item.get("name") for item in entries}

    def _model_task_budget_info_tx(self, connection, case_id):
        used = self._count_model_tasks_used_tx(connection, case_id)
        limit = int(self.max_model_tasks_per_case)
        max_attempts = int(self.max_model_attempts_per_unit)
        exhausted = used >= limit
        recovery_condition = (
            "恢复条件：将每案模型任务上限配置（WORKBENCH_MAX_MODEL_TASKS_PER_CASE）"
            "提高到大于已用唯一模型任务数（当前已用 %d / 上限 %d）并重启服务后继续；"
            "配额不随普通继续/重试自动重置。"
            % (used, limit)
        )
        return {
            "used": used,
            "limit": limit,
            "remaining": max(limit - used, 0),
            "exhausted": exhausted,
            "unit": "unique_model_task",
            "max_attempts_per_unit": max_attempts,
            "recovery_condition": recovery_condition,
        }

    def _pause_model_task_limit_tx(self, connection, job_id, case_id, now):
        budget = self._model_task_budget_info_tx(connection, case_id)
        summary = "已达到每案模型任务上限（已用 %d / 上限 %d）。%s" % (
            budget["used"],
            budget["limit"],
            budget["recovery_condition"],
        )
        connection.execute(
            "UPDATE jobs SET state = 'paused', current_unit = NULL, "
            "pause_reason = 'model_task_limit', cancel_requested = 0, "
            "error_summary = ?, updated_at = ? WHERE job_id = ?",
            (summary, now, job_id),
        )
        return budget

    # ------------------------------------------------------------------
    # Recovery / worker loop
    # ------------------------------------------------------------------
    def _recover_interrupted(self):
        with self._cond:
            with self.storage.transaction() as connection:
                now = utc_now()
                running_tasks = connection.execute(
                    "SELECT model_task_id, unit_id, job_id FROM model_tasks "
                    "WHERE state = 'running'"
                ).fetchall()
                unknown_unit_ids = {row["unit_id"] for row in running_tasks}
                if running_tasks:
                    connection.execute(
                        "UPDATE model_tasks SET state = 'failed', "
                        "error_code = 'MODEL_CALL_OUTCOME_UNKNOWN', "
                        "error_message = ?, updated_at = ? WHERE state = 'running'",
                        ("模型调用期间进程中断，外部调用结果未知", now),
                    )
                retry_safe = bool(getattr(self.gateway, "retry_safe", False))
                if unknown_unit_ids and not retry_safe:
                    for unit_id in sorted(unknown_unit_ids):
                        connection.execute(
                            "UPDATE units SET state = 'failed', "
                            "error_code = 'MODEL_CALL_OUTCOME_UNKNOWN', "
                            "error_message = ?, finished_at = ?, updated_at = ? "
                            "WHERE unit_id = ? AND state = 'running'",
                            (
                                "模型调用结果未知，已停止自动重发；请确认后显式重试",
                                now,
                                now,
                                unit_id,
                            ),
                        )
                running_units = connection.execute(
                    "SELECT unit_id, job_id FROM units WHERE state = 'running'"
                ).fetchall()
                affected_jobs = {row["job_id"] for row in running_units}
                affected_jobs.update(row["job_id"] for row in running_tasks)
                running_jobs = connection.execute(
                    "SELECT job_id FROM jobs WHERE state = 'running'"
                ).fetchall()
                affected_jobs.update(row["job_id"] for row in running_jobs)
                connection.execute(
                    "UPDATE units SET state = 'pending', started_at = NULL, "
                    "updated_at = ? WHERE state = 'running'",
                    (now,),
                )
                unknown_job_ids = {row["job_id"] for row in running_tasks}
                for job_id in sorted(affected_jobs):
                    job = connection.execute(
                        "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                    ).fetchone()
                    if job is None:
                        continue
                    if (
                        not retry_safe
                        and job_id in unknown_job_ids
                        and job["state"] in ("running", "queued")
                    ):
                        counters = self._compute_counters_tx(connection, job_id)
                        error_summary = self._failure_summary_tx(
                            connection, job_id
                        )
                        connection.execute(
                            "UPDATE jobs SET state = 'partial_failed', "
                            "current_stage = 'failed', current_unit = NULL, "
                            "counters_json = ?, error_summary = ?, updated_at = ? "
                            "WHERE job_id = ?",
                            (_canonical(counters), error_summary, now, job_id),
                        )
                        if job["snapshot_id"]:
                            connection.execute(
                                "UPDATE snapshots SET state = 'closed', closed_at = ?, "
                                "active = 0 WHERE snapshot_id = ? AND active = 1",
                                (now, job["snapshot_id"]),
                            )
                    elif job["state"] == "running":
                        connection.execute(
                            "UPDATE jobs SET state = 'queued', current_unit = NULL, "
                            "updated_at = ? WHERE job_id = ?",
                            (now, job_id),
                        )
                        self._refresh_job_tx(connection, job_id, now)
                    elif job["state"] == "paused":
                        # Keep paused state, pause_reason and cancel_requested intact;
                        # only clear current_unit and refresh counters.
                        self._refresh_job_tx(connection, job_id, now)
                    else:
                        connection.execute(
                            "UPDATE jobs SET current_unit = NULL, updated_at = ? "
                            "WHERE job_id = ?",
                            (now, job_id),
                        )

    def _worker_loop(self):
        while True:
            with self._cond:
                if self._stop_event:
                    return
                while not self._stop_event and not self._has_runnable_jobs_locked():
                    self._cond.wait()
                if self._stop_event:
                    return
                self._worker_busy = True
            claimed = self._claim_next_unit()
            if claimed is None:
                with self._cond:
                    self._worker_busy = False
                    self._cond.notify_all()
                    # Avoid a busy spin if the runnable lookahead raced with a
                    # state change or hit a non-claimable condition.
                    if not self._stop_event:
                        self._cond.wait(timeout=0.1)
                continue
            try:
                result = self._safe_execute_unit(claimed)
                self._finish_unit(claimed, result)
            finally:
                with self._cond:
                    self._worker_busy = False
                    self._cond.notify_all()

    def shutdown(self):
        with self._cond:
            self._stop_event = True
            self._cond.notify_all()
            thread = self._worker_thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=5.0)

    def _has_runnable_jobs_locked(self):
        with self.storage.reader() as connection:
            jobs = connection.execute(
                "SELECT job_id FROM jobs WHERE state IN ('queued', 'running')"
            ).fetchall()
            for job in jobs:
                units = connection.execute(
                    "SELECT * FROM units WHERE job_id = ? ORDER BY seq",
                    (job["job_id"],),
                ).fetchall()
                for unit in units:
                    if unit["state"] != "pending":
                        continue
                    kind = unit["kind"]
                    if kind == "prepare":
                        return True
                    if kind == "model":
                        prepare = None
                        for candidate in units:
                            if (
                                candidate["kind"] == "prepare"
                                and candidate["material_id"] == unit["material_id"]
                            ):
                                prepare = candidate
                                break
                        if prepare is None or prepare["state"] in (
                            "completed",
                            "reused",
                            "failed",
                            "skipped",
                        ):
                            return True
                        continue
                    if kind == "build":
                        dependencies = [
                            candidate
                            for candidate in units
                            if candidate["kind"] in ("prepare", "model")
                        ]
                        if dependencies and all(
                            candidate["state"]
                            in ("completed", "reused", "failed", "skipped")
                            for candidate in dependencies
                        ):
                            return True
                        continue
                    return True
        return False

    def drain(self, timeout=30.0):
        """Deterministically run/wait until no runnable work remains."""
        if self._worker_thread is None:
            while self.run_one_unit():
                pass
            return
        deadline = time.monotonic() + float(timeout)
        with self._cond:
            while True:
                if not self._worker_busy and not self._has_runnable_jobs_locked():
                    return
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("后台处理等待超时")
                self._cond.wait(timeout=remaining)

    def run_one_unit(self):
        claimed = self._claim_next_unit()
        if claimed is None:
            return False
        result = self._safe_execute_unit(claimed)
        self._finish_unit(claimed, result)
        return True

    # ------------------------------------------------------------------
    # Job / unit claiming
    # ------------------------------------------------------------------
    def _claim_next_unit(self):
        with self._cond:
            with self.storage.transaction() as connection:
                jobs = connection.execute(
                    "SELECT * FROM jobs WHERE state IN ('queued', 'running') "
                    "ORDER BY rowid"
                ).fetchall()
                for job in jobs:
                    job_id = job["job_id"]
                    while True:
                        units = connection.execute(
                            "SELECT * FROM units WHERE job_id = ? ORDER BY seq",
                            (job_id,),
                        ).fetchall()
                        mutated = False
                        paused_job = False
                        for unit in units:
                            if unit["state"] != "pending":
                                continue
                            kind = unit["kind"]
                            if kind == "prepare":
                                ready = True
                            elif kind == "model":
                                prepare = None
                                for candidate in units:
                                    if (
                                        candidate["kind"] == "prepare"
                                        and candidate["material_id"] == unit["material_id"]
                                    ):
                                        prepare = candidate
                                        break
                                if prepare is None:
                                    connection.execute(
                                        "UPDATE units SET state = 'skipped', "
                                        "error_code = 'DEPENDENCY_FAILED', "
                                        "error_message = '缺少材料准备单元', "
                                        "finished_at = ?, updated_at = ? WHERE unit_id = ?",
                                        (utc_now(), utc_now(), unit["unit_id"]),
                                    )
                                    mutated = True
                                    break
                                if prepare["state"] in ("completed", "reused"):
                                    ready = True
                                elif prepare["state"] in ("failed", "skipped"):
                                    now = utc_now()
                                    connection.execute(
                                        "UPDATE units SET state = 'skipped', "
                                        "error_code = 'DEPENDENCY_FAILED', "
                                        "error_message = '前置材料处理失败', "
                                        "finished_at = ?, updated_at = ? WHERE unit_id = ?",
                                        (now, now, unit["unit_id"]),
                                    )
                                    mutated = True
                                    break
                                else:
                                    ready = False
                            elif kind == "build":
                                dependencies = [
                                    candidate
                                    for candidate in units
                                    if candidate["kind"] in ("prepare", "model")
                                ]
                                ready = bool(dependencies) and all(
                                    candidate["state"]
                                    in ("completed", "reused", "failed", "skipped")
                                    for candidate in dependencies
                                )
                            else:
                                ready = True

                            if not ready:
                                continue

                            if kind == "build":
                                # 升级可能恰好发生在单件完成与组表之间。先隔离失效单元，
                                # 让独立好件照常出表，坏件留给显式重试并沿用原有预算。
                                snapshot = connection.execute(
                                    "SELECT case_id, manifest_json, manifest_digest FROM snapshots WHERE snapshot_id = ?",
                                    (job["snapshot_id"],),
                                ).fetchone()
                                if snapshot:
                                    for bad in self._invalid_checkpoint_units_tx(connection, units, snapshot):
                                        connection.execute(
                                            "UPDATE units SET state = 'failed', error_code = 'CITATION_ERROR', "
                                            "error_message = ?, updated_at = ? WHERE unit_id = ?",
                                            ("冻结依据缺失或不一致，请重试；无法还原时请核实原件并同步变更", utc_now(), bad["unit_id"]),
                                        )

                            if kind == "model":
                                prepare_checkpoint = (
                                    _json_loads(prepare["checkpoint_json"], {}) or {}
                                )
                                try:
                                    task_key, task_digest, material_names = self._resolve_model_unit_identity_tx(
                                        connection, job, unit["material_id"], prepare_checkpoint=prepare_checkpoint
                                    )
                                    if not task_key:
                                        raise _CitationMismatch("缺少准备页")
                                except (ValueError, TypeError, KeyError, AttributeError, IndexError):
                                    connection.execute(
                                        "UPDATE units SET state = 'failed', error_code = 'CITATION_ERROR', "
                                        "error_message = ?, updated_at = ? WHERE unit_id = ?",
                                        ("原准备页不完整，请核实并同步变更", utc_now(), prepare["unit_id"]),
                                    )
                                    mutated = True
                                    break
                                max_attempts = int(
                                    self.max_model_attempts_per_unit
                                )
                                unit_attempts = int(unit["attempts"] or 0)
                                identity_attempts = 0
                                reusable_response = False
                                if task_key is not None:
                                    identity_attempts = (
                                        self._count_model_task_attempts_tx(
                                            connection,
                                            job["case_id"],
                                            task_key,
                                            task_digest or "",
                                        )
                                    )
                                    reusable_response = (
                                        self._reusable_model_response_tx(
                                            connection,
                                            job["case_id"],
                                            task_key,
                                            task_digest or "",
                                            material_names,
                                        ) is not None
                                    )
                                # 尝试上限按稳定任务身份跨 job/unit/快照累计；
                                # 已有可复用完成响应时不调用网关，允许进入复用路径。
                                if not reusable_response and (
                                    unit_attempts >= max_attempts
                                    or identity_attempts >= max_attempts
                                ):
                                    now = utc_now()
                                    connection.execute(
                                        "UPDATE units SET state = 'failed', "
                                        "error_code = 'MODEL_ATTEMPTS_EXHAUSTED', "
                                        "error_message = ?, finished_at = ?, updated_at = ? "
                                        "WHERE unit_id = ?",
                                        (
                                            "模型任务已达尝试上限（%d，跨任务/快照累计），不再调用网关"
                                            % max_attempts,
                                            now,
                                            now,
                                            unit["unit_id"],
                                        ),
                                    )
                                    mutated = True
                                    break
                                if task_key is not None:
                                    existing = connection.execute(
                                        "SELECT 1 FROM model_tasks WHERE case_id = ? "
                                        "AND state != 'reused' AND idempotency_key = ? "
                                        "AND COALESCE(request_digest, '') = ? LIMIT 1",
                                        (job["case_id"], task_key, task_digest or ""),
                                    ).fetchone()
                                    if existing is None:
                                        used = self._count_model_tasks_used_tx(
                                            connection, job["case_id"]
                                        )
                                        if used >= self.max_model_tasks_per_case:
                                            now = utc_now()
                                            self._pause_model_task_limit_tx(
                                                connection,
                                                job_id,
                                                job["case_id"],
                                                now,
                                            )
                                            mutated = True
                                            paused_job = True
                                            break

                            now = utc_now()
                            connection.execute(
                                "UPDATE units SET state = 'running', "
                                "attempts = attempts + 1, started_at = ?, "
                                "updated_at = ? WHERE unit_id = ?",
                                (now, now, unit["unit_id"]),
                            )
                            connection.execute(
                                "UPDATE jobs SET state = 'running', "
                                "current_stage = ?, current_unit = ?, "
                                "last_progress_at = ?, updated_at = ? WHERE job_id = ?",
                                (
                                    kind,
                                    unit["unit_id"],
                                    now,
                                    now,
                                    job_id,
                                ),
                            )
                            fresh_unit = connection.execute(
                                "SELECT * FROM units WHERE unit_id = ?",
                                (unit["unit_id"],),
                            ).fetchone()
                            fresh_job = connection.execute(
                                "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                            ).fetchone()
                            snapshot = None
                            if fresh_job["snapshot_id"]:
                                snapshot = connection.execute(
                                    "SELECT * FROM snapshots WHERE snapshot_id = ?",
                                    (fresh_job["snapshot_id"],),
                                ).fetchone()
                            claimed = {
                                "unit": dict(fresh_unit),
                                "job": dict(fresh_job),
                                "snapshot": dict(snapshot) if snapshot else None,
                            }
                            self._cond.notify_all()
                            return claimed
                        if paused_job:
                            break
                        if mutated:
                            continue
                        break
            return None

    # ------------------------------------------------------------------
    # Unit execution
    # ------------------------------------------------------------------
    def _safe_execute_unit(self, claimed):
        try:
            return self._execute_unit(claimed)
        except Exception as error:  # never kill the background worker
            return {
                "ok": False,
                "error_code": "UNEXPECTED_ERROR",
                "error_message": str(error),
                "checkpoint": None,
                "model_task": None,
                "cache": None,
                "revision": None,
            }

    def _execute_unit(self, claimed):
        unit = claimed["unit"]
        kind = unit["kind"]
        if kind == "prepare":
            return self._execute_prepare(claimed)
        if kind == "model":
            return self._execute_model(claimed)
        if kind == "build":
            return self._execute_build(claimed)
        return {
            "ok": False,
            "error_code": "UNKNOWN_UNIT_KIND",
            "error_message": "未知工作单元类型 %s" % kind,
            "checkpoint": None,
            "model_task": None,
            "cache": None,
            "revision": None,
        }

    def _snapshot_entries(self, claimed):
        snapshot = claimed.get("snapshot") or {}
        return _json_loads(snapshot.get("manifest_json"), []) or []

    def _snapshot_case_meta(self, claimed):
        snapshot = claimed.get("snapshot") or {}
        meta = _json_loads(snapshot.get("meta_json"), {}) or {}
        if isinstance(meta, dict) and isinstance(meta.get("case"), dict):
            return meta.get("case")
        return meta if isinstance(meta, dict) else {}

    def _same_snapshot_request(self, snapshot, digest, case):
        # 清单摘要仍只标识材料。同步还须比较实际会送入模型的案件字段。
        if snapshot["manifest_digest"] != digest:
            return False
        previous = self._snapshot_case_meta({"snapshot": dict(snapshot)})
        return _canonical(self._normalized_model_case_meta(previous)) == _canonical(
            self._normalized_model_case_meta(case)
        )

    def _execute_prepare(self, claimed):
        unit = claimed["unit"]
        job = claimed["job"]
        entry = None
        for item in self._snapshot_entries(claimed):
            if item.get("material_id") == unit["material_id"]:
                entry = item
                break
        if entry is None:
            return {
                "ok": False,
                "error_code": "SNAPSHOT_ENTRY_MISSING",
                "error_message": "快照中缺少材料 %s" % unit["material_id"],
                "checkpoint": None,
                "model_task": None,
                "cache": None,
                "revision": None,
            }
        try:
            provider = self._get_provider()
            page_count = int(entry.get("page_count") or 0)
            if page_count <= 0:
                raise ValueError("材料页数为 0")
            pages = []
            for page_no in range(1, page_count + 1):
                page = provider.get_page(entry["material_id"], page_no)
                _check_snapshot_page(entry, page_no, page)
                text = page.get("text")
                if not isinstance(text, str):
                    text = "" if text is None else str(text)
                pages.append(
                    {
                        "material_id": entry["material_id"],
                        "name": page.get("name") or entry.get("name"),
                        "page_no": page_no,
                        "text": text,
                        "preview_url": page.get("preview_url") or "",
                        "source_version": page.get("source_version")
                        or entry.get("file_version"),
                    }
                )
        except Exception as error:
            return {
                "ok": False,
                "error_code": "MATERIAL_READ_ERROR",
                "error_message": str(error),
                "checkpoint": {"material_id": unit["material_id"]},
                "model_task": None,
                "cache": None,
                "revision": None,
            }
        if not any(page["text"].strip() for page in pages):
            return {
                "ok": False,
                "error_code": "EMPTY_MATERIAL",
                "error_message": "材料没有可用文本",
                "checkpoint": {"material_id": unit["material_id"]},
                "model_task": None,
                "cache": None,
                "revision": None,
            }
        checkpoint = {
            "material_id": entry["material_id"],
            "file_version": entry.get("file_version"),
            "content_digest": entry.get("content_digest"),
            "page_text_digest": _page_text_digest(pages),
            "pages": pages,
        }
        return {
            "ok": True,
            "error_code": None,
            "error_message": None,
            "checkpoint": checkpoint,
            "model_task": None,
            "cache": None,
            "revision": None,
        }

    def _find_prepare_checkpoint(self, job_id, material_id):
        with self.storage.reader() as connection:
            row = connection.execute(
                "SELECT * FROM units WHERE job_id = ? AND kind = 'prepare' "
                "AND material_id = ? ORDER BY seq LIMIT 1",
                (job_id, material_id),
            ).fetchone()
        if row is None:
            return None
        return _json_loads(row["checkpoint_json"], {}) or {}

    def _allocate_id(self, prefix):
        with self._cond:
            with self.storage.transaction() as connection:
                return Storage.next_id(connection, prefix)

    def _write_artifact(self, path, content):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, str):
            path.write_text(content, encoding="utf-8")
        else:
            path.write_text(
                json.dumps(content, ensure_ascii=False, indent=2, sort_keys=True),
                encoding="utf-8",
            )

    def _execute_model(self, claimed):
        unit = claimed["unit"]
        job = claimed["job"]
        material_id = unit["material_id"]
        prepare_checkpoint = self._find_prepare_checkpoint(job["job_id"], material_id)
        if not prepare_checkpoint or not prepare_checkpoint.get("pages"):
            return {
                "ok": False,
                "error_code": "MISSING_PREPARE_CHECKPOINT",
                "error_message": "缺少材料准备检查点",
                "checkpoint": None,
                "model_task": None,
                "cache": None,
                "revision": None,
            }
        pages = prepare_checkpoint["pages"]
        entries = self._snapshot_entries(claimed)
        material_names = {item.get("name") for item in entries}
        entry = self._model_entry_for(
            entries,
            material_id,
            pages,
            prepare_checkpoint,
        )
        config, config_key, source_digest, idempotency_key = (
            self._model_identity_inputs(
                job["case_id"], material_id, entry, pages
            )
        )
        case_meta = self._snapshot_case_meta(claimed)
        semantic_request = self._model_semantic_request(
            job["case_id"], material_id, entry, pages, case_meta
        )
        request_digest = _sha256_json(semantic_request)
        model_task_id = self._allocate_id("MT")
        request = dict(semantic_request)
        request.update(
            {
                "job_id": job["job_id"],
                "unit_id": unit["unit_id"],
                "model_task_id": model_task_id,
            }
        )
        request_path = (
            self.artifacts_dir
            / job["job_id"]
            / "model_requests"
            / (model_task_id + ".json")
        )
        try:
            self._write_artifact(request_path, request)
        except Exception as error:
            return {
                "ok": False,
                "error_code": "ARTIFACT_WRITE_ERROR",
                "error_message": str(error),
                "checkpoint": None,
                "model_task": None,
                "cache": None,
                "revision": None,
            }

        model_task = {
            "model_task_id": model_task_id,
            "job_id": job["job_id"],
            "unit_id": unit["unit_id"],
            "case_id": job["case_id"],
            "material_id": material_id,
            "state": "failed",
            "request": request,
            "response": None,
            "request_digest": request_digest,
            "response_digest": None,
            "idempotency_key": idempotency_key,
            "error_code": None,
            "error_message": None,
            "config": config,
        }

        def failure(code, message, checkpoint=None):
            model_task["state"] = "failed"
            model_task["error_code"] = code
            model_task["error_message"] = message
            return {
                "ok": False,
                "error_code": code,
                "error_message": message,
                "checkpoint": checkpoint,
                "model_task": model_task,
                "cache": None,
                "revision": None,
            }

        outcome = "call"
        existing_row = None
        in_progress = False
        with self._cond:
            with self.storage.transaction() as connection:
                running = connection.execute(
                    "SELECT model_task_id FROM model_tasks "
                    "WHERE idempotency_key = ? AND state = 'running' LIMIT 1",
                    (idempotency_key,),
                ).fetchone()
                if running is not None:
                    in_progress = True
                else:
                    completed = self._reusable_model_response_tx(
                        connection, job["case_id"], idempotency_key, request_digest, material_names
                    )
                    if completed is not None:
                        existing_row = dict(completed)
                        outcome = "reuse"
                    else:
                        now = utc_now()
                        try:
                            connection.execute(
                                "INSERT INTO model_tasks("
                                "model_task_id, job_id, unit_id, case_id, material_id, "
                                "state, attempts, request_json, response_json, "
                                "request_digest, response_digest, idempotency_key, "
                                "error_code, error_message, config_json, created_at, updated_at) "
                                "VALUES (?, ?, ?, ?, ?, 'running', ?, ?, NULL, ?, NULL, ?, "
                                "NULL, NULL, ?, ?, ?)",
                                (
                                    model_task_id,
                                    job["job_id"],
                                    unit["unit_id"],
                                    job["case_id"],
                                    material_id,
                                    int(unit.get("attempts") or 0),
                                    _canonical(request),
                                    request_digest,
                                    idempotency_key,
                                    _canonical(config),
                                    now,
                                    now,
                                ),
                            )
                        except sqlite3.IntegrityError:
                            in_progress = True
        if in_progress:
            return {
                "ok": False,
                "error_code": "MODEL_CALL_IN_PROGRESS",
                "error_message": "相同模型任务幂等键已有运行中的调用，已阻止并发重发",
                "checkpoint": None,
                "model_task": None,
                "cache": None,
                "revision": None,
            }

        if outcome == "reuse":
            normalized = _json_loads(existing_row["response_json"], None)
            if not isinstance(normalized, dict) or not normalized:
                return failure(
                    "MODEL_REUSE_INVALID", "已完成幂等记录缺少有效响应"
                )
            response_digest = existing_row["response_digest"]
            model_task["raw_response"] = existing_row["response_json"]
            model_task["response"] = normalized
            model_task["response_digest"] = response_digest
            try:
                self._write_artifact(
                    self.artifacts_dir
                    / job["job_id"]
                    / "model_responses"
                    / (model_task_id + ".json"),
                    normalized,
                )
            except Exception as error:
                return failure("ARTIFACT_WRITE_ERROR", str(error))
            try:
                _validate_fragment(normalized, pages, material_names)
            except FragmentValidationError as error:
                return failure(error.code, error.message)
            model_task["state"] = "reused"
            checkpoint = {
                "model_task_id": model_task_id,
                "idempotency_key": idempotency_key,
                "source_digest": source_digest,
                "request_digest": request_digest,
                "response_digest": response_digest,
                "reused_from": existing_row.get("model_task_id"),
            }
            cache = {
                "material_id": material_id,
                "file_version": entry.get("file_version"),
                "content_digest": entry.get("content_digest"),
                "config_version": config_key,
                "fragment": normalized,
                "pages": pages,
                "source_digest": self._prepared_pages_digest(entry, source_digest),
            }
            return {
                "ok": True,
                "error_code": None,
                "error_message": None,
                "checkpoint": checkpoint,
                "model_task": model_task,
                "cache": cache,
                "revision": None,
            }

        try:
            raw_response = self.gateway.generate(request)
        except Exception as error:
            code = getattr(error, "code", "MODEL_GATEWAY_ERROR")
            message = getattr(error, "message", str(error))
            return failure(code, message)

        if raw_response is None:
            return failure("EMPTY_MODEL_RESPONSE", "模型返回空响应")
        if isinstance(raw_response, str):
            raw_text = raw_response
            if not raw_text.strip():
                return failure("EMPTY_MODEL_RESPONSE", "模型返回空响应")
            try:
                parsed = json.loads(raw_text)
            except Exception as error:
                return failure("MODEL_JSON_ERROR", "模型返回 JSON 解析失败: %s" % error)
            if not isinstance(parsed, dict):
                return failure("MODEL_SCHEMA_ERROR", "模型返回不是 JSON 对象")
            response_digest = _sha256_text(raw_text)
            model_task["raw_response"] = raw_text
            normalized = parsed
            response_for_artifact = raw_text
        elif isinstance(raw_response, dict):
            normalized = raw_response
            if not normalized:
                return failure("EMPTY_MODEL_RESPONSE", "模型返回空响应")
            response_digest = _sha256_json(normalized)
            response_for_artifact = normalized
        else:
            return failure("MODEL_SCHEMA_ERROR", "模型返回类型无效")

        model_task["response"] = normalized
        model_task["response_digest"] = response_digest
        try:
            self._write_artifact(
                self.artifacts_dir
                / job["job_id"]
                / "model_responses"
                / (model_task_id + ".json"),
                response_for_artifact,
            )
        except Exception as error:
            return failure("ARTIFACT_WRITE_ERROR", str(error))

        try:
            _validate_fragment(normalized, pages, material_names)
        except FragmentValidationError as error:
            return failure(error.code, error.message)

        model_task["state"] = "completed"
        checkpoint = {
            "model_task_id": model_task_id,
            "idempotency_key": idempotency_key,
            "source_digest": source_digest,
            "request_digest": request_digest,
            "response_digest": response_digest,
        }
        cache = {
            "material_id": material_id,
            "file_version": entry.get("file_version"),
            "content_digest": entry.get("content_digest"),
            "config_version": config_key,
            "fragment": normalized,
            "pages": pages,
            "source_digest": self._prepared_pages_digest(entry, source_digest),
        }
        return {
            "ok": True,
            "error_code": None,
            "error_message": None,
            "checkpoint": checkpoint,
            "model_task": model_task,
            "cache": cache,
            "revision": None,
        }

    @staticmethod
    def _frozen_pages(entry, checkpoint):
        pages = checkpoint["pages"]
        if (not pages or len(pages) != entry["page_count"]
                or any(checkpoint[key] != entry[key] for key in ("material_id", "file_version", "content_digest"))
                or _page_text_digest(pages) != checkpoint["page_text_digest"]):
            raise _CitationMismatch("材料准备检查点与冻结依据不一致")
        for number, page in enumerate(pages, 1):
            _check_snapshot_page(entry, number, page)
            if (page["material_id"] != entry["material_id"] or page["page_no"] != number
                    or page["name"] != entry["name"] or not isinstance(page["text"], str)):
                raise _CitationMismatch("材料页身份或页序与冻结依据不一致")
        return pages

    def _frozen_fragment_tx(self, connection, item, case_id, entry, pages, names):
        task = self._checkpoint_task_tx(connection, item)
        if task is None or task["case_id"] != case_id:
            raise _CitationMismatch("原模型任务缺失或与材料不符")
        request = self._frozen_request(task)
        checkpoint = _json_loads(item["checkpoint_json"])
        if (any(checkpoint[k] != task[k] for k in ("request_digest", "response_digest", "idempotency_key"))
                or request["source_digest"] != checkpoint["source_digest"]
                or request["materials"][0] != self._model_material(entry, pages)):
            raise _CitationMismatch("模型请求与冻结材料页不一致")
        fragment = self._recorded_response_tx(connection, task)[0]
        _validate_fragment(fragment, pages, names)
        return fragment

    def _assemble_frozen_tx(self, connection, job, snapshot, units):
        """组表与复核均按本任务原检查点取件。禁止改取最后一条响应、磁盘稿或现件。"""
        entries = _json_loads(snapshot["manifest_json"])
        if (snapshot["case_id"] != job["case_id"] or snapshot["snapshot_id"] != job["snapshot_id"]
                or not entries or self._materials_digest(entries) != snapshot["manifest_digest"]):
            raise _CitationMismatch("冻结材料清单缺失或与任务不符")
        manifest = {item["material_id"]: item for item in entries}
        names = {item["name"] for item in entries}
        prepared = {u["material_id"]: u for u in units
                    if u["kind"] == "prepare" and u["state"] in ("completed", "reused")}
        prepared_by_material = {}
        merged = {"sources": {}, "people": {}, "events": []}
        key_materials = {}
        for item in units:
            if item["kind"] != "model" or item["state"] not in ("completed", "reused"):
                continue
            material_id = item["material_id"]
            entry = manifest[material_id]
            pages = self._frozen_pages(entry, _json_loads(prepared[material_id]["checkpoint_json"]))
            fragment = self._frozen_fragment_tx(connection, item, job["case_id"], entry, pages, names)
            prepared_by_material[material_id] = pages
            namespaced = _namespace_fragment(fragment, "U%s_" % item["seq"])
            merged["sources"].update(namespaced["sources"])
            merged["people"].update(namespaced["people"])
            merged["events"].extend(namespaced["events"])
            for key in namespaced["sources"]:
                key_materials[key] = material_id

        if not prepared_by_material:
            raise FragmentValidationError("NO_VALID_MODEL_OUTPUT", "没有可用的模型草稿，未生成无事实结果")
        _sort_dated_events(merged["events"])
        resolved = _resolve_sources(merged, prepared_by_material, key_materials, names)
        people, events = _build_structured(merged, resolved)
        text = "\n".join(page["text"] for mid in manifest for page in prepared_by_material.get(mid, []))
        return merged, {"people": people, "events": events}, text

    def _execute_build(self, claimed):
        job = claimed["job"]
        try:
            with self.storage.reader() as connection:
                units = connection.execute(
                    "SELECT * FROM units WHERE job_id = ? ORDER BY seq", (job["job_id"],)
                ).fetchall()
                merged, structured, combined_text = self._assemble_frozen_tx(
                    connection, job, claimed["snapshot"], units
                )
        except (ValueError, KeyError, TypeError, AttributeError, IndexError) as error:
            return {
                "ok": False,
                "error_code": getattr(error, "code", "CITATION_ERROR"),
                "error_message": getattr(error, "message", "冻结依据不完整，请核对原件并同步变更"),
                "checkpoint": None,
                "model_task": None,
                "cache": None,
                "revision": None,
            }

        revision_id = self._allocate_id("REV")
        artifact_dir = self.artifacts_dir / job["job_id"] / revision_id
        try:
            skill_result = self.skill_runner.run_build(
                merged, combined_text, artifact_dir
            )
        except SkillValidationError as error:
            checkpoint = {}
            check_result = error.check_result or {}
            if check_result:
                checkpoint["draft_path"] = check_result.get("draft_path")
                checkpoint["check_path"] = check_result.get("check_path")
            return {
                "ok": False,
                "error_code": error.code,
                "error_message": error.message,
                "checkpoint": checkpoint,
                "model_task": None,
                "cache": None,
                "revision": None,
            }
        except Exception as error:
            return {
                "ok": False,
                "error_code": "SKILL_RUNNER_ERROR",
                "error_message": str(error),
                "checkpoint": None,
                "model_task": None,
                "cache": None,
                "revision": None,
            }

        notes = [skill_result.get("check_stdout") or "两表结构校验通过"]
        for item in units:
            if item["kind"] == "build":
                continue
            if item["state"] in ("failed", "skipped"):
                notes.append(
                    "材料 %s 处理失败：%s"
                    % (
                        item["material_id"] or item["unit_id"],
                        item["error_message"] or item["error_code"] or "失败",
                    )
                )
        notes.extend(_duplicate_person_notes(merged))
        notes.append("批次候选，等待人工复核")
        checkpoint = {
            "revision_id": revision_id,
            "draft_path": skill_result["draft_path"],
            "markdown_path": skill_result["markdown_path"],
            "check_path": skill_result["check_path"],
            "check_stdout": skill_result.get("check_stdout"),
            "people_count": len(structured["people"]),
            "events_count": len(structured["events"]),
        }
        revision = {
            "revision_id": revision_id,
            "case_id": job["case_id"],
            "job_id": job["job_id"],
            "snapshot_id": job.get("snapshot_id"),
            "status": "candidate",
            "sealed": 0,
            "structured": structured,
            "notes": notes,
            "markdown": skill_result["markdown"],
            "check_result": dict(skill_result["check_result"], review_digest=_sha256_json(
                [merged, structured, skill_result["markdown"]]
            )),
            "draft_path": skill_result["draft_path"],
            "markdown_path": skill_result["markdown_path"],
            "check_path": skill_result["check_path"],
        }
        return {
            "ok": True,
            "error_code": None,
            "error_message": None,
            "checkpoint": checkpoint,
            "model_task": None,
            "cache": None,
            "revision": revision,
        }

    # ------------------------------------------------------------------
    # Unit finishing / job state
    # ------------------------------------------------------------------
    def _compute_counters_tx(self, connection, job_id):
        job = connection.execute(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
        ).fetchone()
        units = connection.execute(
            "SELECT * FROM units WHERE job_id = ?", (job_id,)
        ).fetchall()
        eligible_materials = 0
        if job is not None and job["snapshot_id"]:
            snapshot = connection.execute(
                "SELECT manifest_json FROM snapshots WHERE snapshot_id = ?",
                (job["snapshot_id"],),
            ).fetchone()
            if snapshot is not None:
                entries = _json_loads(snapshot["manifest_json"], []) or []
                eligible_materials = sum(
                    1 for item in entries if item.get("scan_status") == "completed"
                )
        counters = {
            "materials": eligible_materials,
            "units_total": len(units),
            "units_done": 0,
            "units_pending": 0,
            "units_running": 0,
            "prepare_total": 0,
            "prepare_done": 0,
            "model_total": 0,
            "model_queued": 0,
            "model_running": 0,
            "model_completed": 0,
            "model_failed": 0,
            "reused": 0,
            "imported": 0,
            "failed": 0,
        }
        for item in units:
            state = item["state"]
            kind = item["kind"]
            if state in ("completed", "reused"):
                counters["units_done"] += 1
            elif state == "pending":
                counters["units_pending"] += 1
            elif state == "running":
                counters["units_running"] += 1
            if state in ("failed", "skipped"):
                counters["failed"] += 1
            if kind == "prepare":
                counters["prepare_total"] += 1
                if state in ("completed", "reused"):
                    counters["prepare_done"] += 1
                if state == "reused":
                    counters["reused"] += 1
            if kind == "model":
                counters["model_total"] += 1
                if state in ("pending", "running"):
                    counters["model_queued"] += 1
                if state == "running":
                    counters["model_running"] += 1
                if state in ("completed", "reused"):
                    counters["model_completed"] += 1
                if state in ("failed", "skipped"):
                    counters["model_failed"] += 1
        revision_count = connection.execute(
            "SELECT COUNT(*) AS total FROM revisions WHERE job_id = ? "
            "AND status IN ('candidate', 'sealed')",
            (job_id,),
        ).fetchone()
        counters["imported"] = 1 if int(revision_count["total"]) > 0 else 0
        return counters

    def _failure_summary_tx(self, connection, job_id):
        rows = connection.execute(
            "SELECT * FROM units WHERE job_id = ? AND state IN ('failed', 'skipped') "
            "ORDER BY seq",
            (job_id,),
        ).fetchall()
        if not rows:
            return None
        parts = []
        for row in rows:
            label = row["material_id"] or row["unit_id"]
            message = row["error_message"] or row["error_code"] or "失败"
            parts.append("%s[%s]: %s" % (row["kind"], label, message))
        return "%d 个单元失败：%s" % (len(parts), "；".join(parts))

    def _refresh_job_tx(self, connection, job_id, now):
        job = connection.execute(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
        ).fetchone()
        if job is None:
            return
        counters = self._compute_counters_tx(connection, job_id)
        error_summary = self._failure_summary_tx(connection, job_id)
        units = connection.execute(
            "SELECT state, kind FROM units WHERE job_id = ? ORDER BY seq",
            (job_id,),
        ).fetchall()
        pending = [item for item in units if item["state"] == "pending"]
        if job["state"] == "paused":
            connection.execute(
                "UPDATE jobs SET counters_json = ?, error_summary = COALESCE(?, error_summary), "
                "current_unit = NULL, updated_at = ? WHERE job_id = ?",
                (_canonical(counters), error_summary, now, job_id),
            )
            return
        if not units:
            connection.execute(
                "UPDATE jobs SET state = 'waiting_material', current_stage = 'waiting_material', "
                "current_unit = NULL, counters_json = ?, updated_at = ? WHERE job_id = ?",
                (_canonical(counters), now, job_id),
            )
            return
        if pending:
            next_stage = pending[0]["kind"]
            connection.execute(
                "UPDATE jobs SET state = 'queued', current_stage = ?, current_unit = NULL, "
                "counters_json = ?, error_summary = ?, updated_at = ? WHERE job_id = ?",
                (next_stage, _canonical(counters), error_summary, now, job_id),
            )
            return
        failed = any(
            item["state"] in ("failed", "skipped") for item in units
        )
        if failed:
            state = "partial_failed"
            stage = "failed"
        else:
            state = "completed"
            stage = "completed"
        connection.execute(
            "UPDATE jobs SET state = ?, current_stage = ?, current_unit = NULL, "
            "counters_json = ?, error_summary = ?, updated_at = ? WHERE job_id = ?",
            (state, stage, _canonical(counters), error_summary, now, job_id),
        )
        if job["snapshot_id"] and state in ("completed", "partial_failed"):
            connection.execute(
                "UPDATE snapshots SET state = 'closed', closed_at = ?, active = 0 "
                "WHERE snapshot_id = ? AND active = 1",
                (now, job["snapshot_id"]),
            )
        if state == "completed":
            # A completed batch explicitly releases the case so a queued
            # pending snapshot can become the next active batch. partial_failed
            # keeps pending queued until retry/disposition completes.
            self._promote_pending_snapshot_tx(connection, job["case_id"], now)

    def _finish_unit(self, claimed, result):
        unit = claimed["unit"]
        job = claimed["job"]
        now = utc_now()
        ok = bool(result.get("ok"))
        model_task = result.get("model_task")
        state = "completed" if ok else "failed"
        if ok and model_task and model_task.get("state") == "reused":
            state = "reused"
        with self._cond:
            with self.storage.transaction() as connection:
                connection.execute(
                    "UPDATE units SET state = ?, error_code = ?, error_message = ?, "
                    "checkpoint_json = ?, finished_at = ?, updated_at = ? WHERE unit_id = ?",
                    (
                        state,
                        None if ok else result.get("error_code") or "UNIT_FAILED",
                        None if ok else result.get("error_message") or "工作单元失败",
                        _canonical(result.get("checkpoint"))
                        if result.get("checkpoint") is not None
                        else None,
                        now,
                        now,
                        unit["unit_id"],
                    ),
                )
                if model_task:
                    connection.execute(
                        "INSERT OR REPLACE INTO model_tasks("
                        "model_task_id, job_id, unit_id, case_id, material_id, state, "
                        "attempts, request_json, response_json, request_digest, "
                        "response_digest, idempotency_key, error_code, error_message, "
                        "config_json, created_at, updated_at) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            model_task["model_task_id"],
                            model_task["job_id"],
                            model_task["unit_id"],
                            model_task["case_id"],
                            model_task.get("material_id"),
                            model_task.get("state") or "failed",
                            int(unit.get("attempts") or 0),
                            _canonical(model_task.get("request"))
                            if model_task.get("request") is not None
                            else None,
                            model_task.get("raw_response") or (
                                _canonical(model_task["response"]) if model_task.get("response") is not None else None
                            ),
                            model_task.get("request_digest"),
                            model_task.get("response_digest"),
                            model_task.get("idempotency_key"),
                            model_task.get("error_code"),
                            model_task.get("error_message"),
                            _canonical(model_task.get("config") or {}),
                            now,
                            now,
                        ),
                    )
                elif not ok:
                    connection.execute(
                        "UPDATE model_tasks SET state = 'failed', error_code = ?, "
                        "error_message = ?, updated_at = ? "
                        "WHERE unit_id = ? AND state = 'running'",
                        (
                            result.get("error_code") or "UNIT_FAILED",
                            result.get("error_message") or "模型调用未完成",
                            now,
                            unit["unit_id"],
                        ),
                    )
                cache = result.get("cache")
                if ok and cache:
                    connection.execute(
                        "INSERT INTO material_cache("
                        "case_id, material_id, file_version, content_digest, "
                        "config_version, fragment_json, pages_json, source_digest, "
                        "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                        "ON CONFLICT(case_id, material_id, file_version, content_digest, "
                        "config_version) DO UPDATE SET fragment_json = excluded.fragment_json, "
                        "pages_json = excluded.pages_json, source_digest = excluded.source_digest, "
                        "updated_at = excluded.updated_at",
                        (
                            job["case_id"],
                            cache["material_id"],
                            cache["file_version"] or "",
                            cache["content_digest"] or "",
                            cache["config_version"],
                            _canonical(cache["fragment"]),
                            _canonical(cache["pages"]),
                            cache.get("source_digest"),
                            now,
                            now,
                        ),
                    )
                revision = result.get("revision")
                if ok and revision:
                    fresh_job = connection.execute(
                        "SELECT * FROM jobs WHERE job_id = ?", (job["job_id"],)
                    ).fetchone()
                    publish_decision = self._decision_tx(
                        connection, fresh_job, "publish", revision=revision
                    )
                    if publish_decision["allowed"]:
                        connection.execute(
                            "UPDATE revisions SET status = 'superseded', updated_at = ? "
                            "WHERE case_id = ? AND status = 'candidate' AND sealed = 0",
                            (now, revision["case_id"]),
                        )
                        connection.execute(
                            "INSERT INTO revisions("
                            "revision_id, case_id, job_id, snapshot_id, status, sealed, "
                            "structured_json, notes_json, markdown, check_result_json, "
                            "draft_path, markdown_path, check_path, reviewer, reviewed_at, "
                            "confirmation, created_at, updated_at) "
                            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                            (
                                revision["revision_id"],
                                revision["case_id"],
                                revision["job_id"],
                                revision.get("snapshot_id"),
                                revision["status"],
                                int(revision.get("sealed") or 0),
                                _canonical(revision["structured"]),
                                _canonical(revision["notes"]),
                                revision["markdown"],
                                _canonical(revision.get("check_result") or {}),
                                revision.get("draft_path"),
                                revision.get("markdown_path"),
                                revision.get("check_path"),
                                None,
                                None,
                                None,
                                now,
                                now,
                            ),
                        )
                self._refresh_job_tx(connection, job["job_id"], now)
                self._cond.notify_all()

    # ------------------------------------------------------------------
    # Snapshot / job creation and service APIs
    # ------------------------------------------------------------------
    def _manifest_from_materials(self, materials):
        entries = []
        for material in materials or []:
            entries.append(
                {
                    "material_id": material.get("material_id"),
                    "case_id": material.get("case_id"),
                    "name": material.get("name"),
                    "file_version": material.get("file_version"),
                    "content_digest": material.get("content_digest"),
                    "page_count": material.get("page_count"),
                    "scan_status": material.get("scan_status"),
                    "ocr_status": material.get("ocr_status"),
                    "ocr_version": material.get("ocr_version"),
                }
            )
        entries.sort(key=lambda item: str(item.get("material_id") or ""))
        return entries

    def _latest_snapshot_row(self, connection, case_id):
        # Pending snapshots are queued future batches, not the current/latest
        # batch. Excluding them keeps ownership, dedupe and release checks
        # anchored to the active/closed snapshot until promotion.
        return connection.execute(
            "SELECT * FROM snapshots WHERE case_id = ? AND state != 'pending' "
            "ORDER BY rowid DESC LIMIT 1",
            (case_id,),
        ).fetchone()

    def _pending_snapshot_rows(self, connection, case_id):
        return connection.execute(
            "SELECT * FROM snapshots WHERE case_id = ? AND state = 'pending' "
            "AND active = 0 ORDER BY rowid DESC",
            (case_id,),
        ).fetchall()

    def _pending_snapshot_row(self, connection, case_id):
        rows = self._pending_snapshot_rows(connection, case_id)
        return rows[0] if rows else None

    def _clear_pending_snapshots_tx(
        self, connection, case_id, keep_snapshot_id=None
    ):
        if keep_snapshot_id:
            connection.execute(
                "DELETE FROM snapshots WHERE case_id = ? AND state = 'pending' "
                "AND active = 0 AND snapshot_id != ?",
                (case_id, keep_snapshot_id),
            )
        else:
            connection.execute(
                "DELETE FROM snapshots WHERE case_id = ? AND state = 'pending' "
                "AND active = 0",
                (case_id,),
            )

    def _upsert_pending_snapshot_tx(
        self, connection, case_id, case, binding, entries, digest, trigger_type
    ):
        now = utc_now()
        existing = self._pending_snapshot_row(connection, case_id)
        meta = {
            "case": case,
            "binding": binding,
            "trigger_type": trigger_type,
        }
        change_cursor = case.get("change_cursor") or case.get("material_cursor")
        if existing is not None:
            self._clear_pending_snapshots_tx(
                connection, case_id, keep_snapshot_id=existing["snapshot_id"]
            )
            if self._same_snapshot_request(existing, digest, case):
                return existing
            connection.execute(
                "UPDATE snapshots SET state = 'pending', active = 0, "
                "change_cursor = ?, manifest_json = ?, manifest_digest = ?, "
                "meta_json = ?, binding_json = ?, fixed_at = NULL, closed_at = NULL "
                "WHERE snapshot_id = ?",
                (
                    change_cursor,
                    _canonical(entries),
                    digest,
                    _canonical(meta),
                    _canonical(binding),
                    existing["snapshot_id"],
                ),
            )
            return connection.execute(
                "SELECT * FROM snapshots WHERE snapshot_id = ?",
                (existing["snapshot_id"],),
            ).fetchone()
        snapshot_id = Storage.next_id(connection, "SNAP")
        connection.execute(
            "INSERT INTO snapshots(snapshot_id, case_id, state, change_cursor, "
            "manifest_json, manifest_digest, meta_json, binding_json, created_at, "
            "fixed_at, closed_at, active) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, "
            "NULL, NULL, 0)",
            (
                snapshot_id,
                case_id,
                change_cursor,
                _canonical(entries),
                digest,
                _canonical(meta),
                _canonical(binding),
                now,
            ),
        )
        return connection.execute(
            "SELECT * FROM snapshots WHERE snapshot_id = ?", (snapshot_id,)
        ).fetchone()

    def _create_promoted_job_tx(
        self, connection, case_id, snapshot_row, trigger_type, now
    ):
        entries = _json_loads(snapshot_row["manifest_json"], []) or []
        eligible = [
            item for item in entries if item.get("scan_status") == "completed"
        ]
        state = "queued" if eligible else "waiting_material"
        stage = "prepare" if eligible else "waiting_material"
        job_id = Storage.next_id(connection, "JOB")
        connection.execute(
            "INSERT INTO jobs(job_id, case_id, snapshot_id, trigger_type, scope, "
            "state, current_stage, current_unit, counters_json, last_progress_at, "
            "error_summary, pause_reason, cancel_requested, "
            "configuration_versions_json, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, 'incremental', ?, ?, NULL, '{}', NULL, NULL, NULL, 0, ?, ?, ?)",
            (
                job_id,
                case_id,
                snapshot_row["snapshot_id"],
                trigger_type,
                state,
                stage,
                _canonical(self._config_versions()),
                now,
                now,
            ),
        )
        if eligible:
            self._create_units_tx(
                connection, job_id, case_id, snapshot_row, now
            )
        counters = self._compute_counters_tx(connection, job_id)
        connection.execute(
            "UPDATE jobs SET counters_json = ? WHERE job_id = ?",
            (_canonical(counters), job_id),
        )
        return job_id

    def _promote_pending_snapshot_tx(self, connection, case_id, now=None):
        if not self._needed_enabled(case_id):
            return None
        pending = self._pending_snapshot_row(connection, case_id)
        if pending is None:
            return None
        active = connection.execute(
            "SELECT 1 FROM snapshots WHERE case_id = ? AND active = 1 LIMIT 1",
            (case_id,),
        ).fetchone()
        if active is not None:
            return None
        now = now or utc_now()
        self._clear_pending_snapshots_tx(
            connection, case_id, keep_snapshot_id=pending["snapshot_id"]
        )
        cursor = connection.execute(
            "UPDATE snapshots SET state = 'fixed', active = 1, fixed_at = ?, "
            "closed_at = NULL WHERE snapshot_id = ? AND state = 'pending' "
            "AND active = 0",
            (now, pending["snapshot_id"]),
        )
        if cursor.rowcount != 1:
            return None
        snapshot_row = connection.execute(
            "SELECT * FROM snapshots WHERE snapshot_id = ?",
            (pending["snapshot_id"],),
        ).fetchone()
        meta = _json_loads(pending["meta_json"], {}) or {}
        trigger_type = (
            meta.get("trigger_type")
            if isinstance(meta, dict) and meta.get("trigger_type")
            else "needed"
        )
        job_id = self._create_promoted_job_tx(
            connection, case_id, snapshot_row, trigger_type, now
        )
        return snapshot_row["snapshot_id"], job_id

    def _latest_job_for_snapshot(self, connection, snapshot_id):
        if not snapshot_id:
            return None
        return connection.execute(
            "SELECT * FROM jobs WHERE snapshot_id = ? ORDER BY rowid DESC LIMIT 1",
            (snapshot_id,),
        ).fetchone()

    def _latest_job_for_case(self, connection, case_id):
        return connection.execute(
            "SELECT * FROM jobs WHERE case_id = ? ORDER BY rowid DESC LIMIT 1",
            (case_id,),
        ).fetchone()

    # ------------------------------------------------------------------
    # Centralized ownership / transition / publication decision
    # ------------------------------------------------------------------
    def _ownership_tx(self, connection, job, mode):
        """Shared ownership predicate for resume, internal restore, retry, publish.

        Must be called inside the same write transaction that will perform the
        state change or revision insert, using freshly read rows.
        """
        if job is None:
            return False, "job_not_current", "任务不存在", None, None
        snapshot_id = job["snapshot_id"]
        if not snapshot_id:
            return False, "snapshot_not_active", "任务未绑定快照", None, None
        snapshot = connection.execute(
            "SELECT * FROM snapshots WHERE snapshot_id = ?", (snapshot_id,)
        ).fetchone()
        if snapshot is None or snapshot["case_id"] != job["case_id"]:
            return (
                False,
                "snapshot_not_active",
                "任务所属快照不存在或不属于本案件",
                None,
                None,
            )
        latest_snapshot = self._latest_snapshot_row(connection, job["case_id"])
        if (
            latest_snapshot is None
            or latest_snapshot["snapshot_id"] != snapshot_id
        ):
            return (
                False,
                "snapshot_not_active",
                "任务所属快照不是案件最新快照",
                snapshot,
                None,
            )
        other_active = connection.execute(
            "SELECT 1 FROM snapshots WHERE case_id = ? AND active = 1 "
            "AND snapshot_id != ? LIMIT 1",
            (job["case_id"], snapshot_id),
        ).fetchone()
        if other_active is not None:
            return (
                False,
                "snapshot_not_active",
                "案件存在其他活动快照",
                snapshot,
                None,
            )
        if mode == "active":
            if int(snapshot["active"] or 0) != 1 or snapshot["state"] != "fixed":
                return (
                    False,
                    "snapshot_not_active",
                    "任务所属快照不是当前活动快照",
                    snapshot,
                    None,
                )
        elif mode == "closed_latest":
            if int(snapshot["active"] or 0) != 0 or snapshot["state"] != "closed":
                return (
                    False,
                    "snapshot_not_active",
                    "任务所属快照不是可重开的已关闭快照",
                    snapshot,
                    None,
                )
        else:
            return (
                False,
                "snapshot_not_active",
                "未知快照归属判定",
                snapshot,
                None,
            )
        latest_job = self._latest_job_for_snapshot(connection, snapshot_id)
        if latest_job is None or latest_job["job_id"] != job["job_id"]:
            return (
                False,
                "job_not_current",
                "任务不是该快照的最新任务",
                snapshot,
                latest_job,
            )
        return True, None, None, snapshot, latest_job

    def _decision_tx(self, connection, job, action, units=None, revision=None):
        """Single decision table shared by resume/restore/retry/publish."""
        decision = {
            "allowed": False,
            "code": None,
            "message": None,
            "noop": False,
            "snapshot": None,
            "latest_job": None,
        }
        if job is None:
            decision["code"] = "job_not_current"
            decision["message"] = "任务不存在"
            return decision

        if action == "publish":
            if not isinstance(revision, dict) or not revision:
                decision["code"] = "job_not_current"
                decision["message"] = "缺少待发布修订"
                return decision
            ok, code, message, snapshot, latest_job = self._ownership_tx(
                connection, job, "active"
            )
            decision["snapshot"] = snapshot
            decision["latest_job"] = latest_job
            if not ok:
                decision["code"] = code
                decision["message"] = message
                return decision
            if job["pause_reason"] == "superseded":
                decision["code"] = "snapshot_not_active"
                decision["message"] = "任务已被替代，不发布检查点候选"
                return decision
            if job["state"] in ("completed", "partial_failed", "waiting_material"):
                decision["code"] = "job_not_resumable"
                decision["message"] = "任务已处于终态或等待状态，不发布检查点候选"
                return decision
            if (
                revision.get("case_id") != job["case_id"]
                or revision.get("job_id") != job["job_id"]
                or revision.get("snapshot_id") != job["snapshot_id"]
            ):
                decision["code"] = "job_not_current"
                decision["message"] = "修订归属与当前任务不一致"
                return decision
            decision["allowed"] = True
            return decision

        if action == "resume":
            state = job["state"]
            if state != "paused":
                if state in ("queued", "running", "waiting_material"):
                    decision["allowed"] = True
                    decision["noop"] = True
                    return decision
                decision["code"] = "job_not_resumable"
                decision["message"] = "任务当前状态不可继续"
                return decision
            reason = job["pause_reason"]
            cancel = int(job["cancel_requested"] or 0)
            if reason in ("needed_cancelled", "superseded"):
                decision["code"] = "job_not_resumable"
                decision["message"] = "任务已取消需办或被替代，不能恢复"
                return decision
            if reason not in ("paused_by_user", "model_task_limit") or cancel != 0:
                decision["code"] = "job_not_resumable"
                decision["message"] = "任务暂停原因不可恢复"
                return decision
            if not self._needed_enabled(job["case_id"]):
                decision["code"] = "needed_disabled"
                decision["message"] = "请先勾选需办后再继续任务"
                return decision
            ok, code, message, snapshot, latest_job = self._ownership_tx(
                connection, job, "active"
            )
            decision["snapshot"] = snapshot
            decision["latest_job"] = latest_job
            if not ok:
                decision["code"] = code
                decision["message"] = message
                return decision
            if reason == "model_task_limit":
                budget = self._model_task_budget_info_tx(
                    connection, job["case_id"]
                )
                decision["budget"] = budget
                if budget["exhausted"]:
                    decision["code"] = "model_task_limit"
                    decision["message"] = (
                        "已达到每案模型任务上限（已用 %d / 上限 %d）。%s"
                        % (
                            budget["used"],
                            budget["limit"],
                            budget["recovery_condition"],
                        )
                    )
                    return decision
            decision["allowed"] = True
            return decision

        if action == "restore":
            if (
                job["state"] != "paused"
                or job["pause_reason"] != "needed_cancelled"
                or int(job["cancel_requested"] or 0) != 1
            ):
                decision["code"] = "job_not_resumable"
                decision["message"] = "任务不需要内部恢复"
                return decision
            if not self._needed_enabled(job["case_id"]):
                decision["code"] = "needed_disabled"
                decision["message"] = "需办未开启，不自动恢复"
                return decision
            ok, code, message, snapshot, latest_job = self._ownership_tx(
                connection, job, "active"
            )
            decision["snapshot"] = snapshot
            decision["latest_job"] = latest_job
            if not ok:
                decision["code"] = code
                decision["message"] = message
                return decision
            decision["allowed"] = True
            return decision

        if action == "retry":
            if units is None:
                units = connection.execute(
                    "SELECT * FROM units WHERE job_id = ? ORDER BY seq",
                    (job["job_id"],),
                ).fetchall()
            retryable = [
                unit for unit in units if unit["state"] in ("failed", "skipped")
            ]
            if (
                job["state"] == "paused"
                and job["pause_reason"] == "model_task_limit"
            ):
                budget = self._model_task_budget_info_tx(
                    connection, job["case_id"]
                )
                decision["budget"] = budget
                if budget["exhausted"]:
                    decision["code"] = "model_task_limit"
                    decision["message"] = (
                        "已达到每案模型任务上限（已用 %d / 上限 %d）。%s"
                        % (
                            budget["used"],
                            budget["limit"],
                            budget["recovery_condition"],
                        )
                    )
                    return decision
            if not retryable:
                if job["state"] == "completed":
                    decision["allowed"] = True
                    decision["noop"] = True
                    return decision
                decision["code"] = "job_not_retryable"
                decision["message"] = "任务没有可重试的失败单元"
                return decision
            if job["state"] != "partial_failed":
                decision["code"] = "job_not_retryable"
                decision["message"] = "任务当前状态不可重试"
                return decision
            if not self._needed_enabled(job["case_id"]):
                decision["code"] = "needed_disabled"
                decision["message"] = "请先勾选需办后再重试任务"
                return decision
            ok, code, message, snapshot, latest_job = self._ownership_tx(
                connection, job, "closed_latest"
            )
            decision["snapshot"] = snapshot
            decision["latest_job"] = latest_job
            if not ok:
                decision["code"] = code
                decision["message"] = message
                return decision
            if any(unit["state"] == "running" for unit in units):
                decision["code"] = "job_not_retryable"
                decision["message"] = "任务仍有运行中单元，不能重试"
                return decision
            # 即使原来已经产出部分候选，另件失败后的重试也不能带入旧规则放行的坏件。
            retryable.extend(self._invalid_checkpoint_units_tx(connection, units, snapshot))
            try:
                recovered = self._recover_prepares_tx(connection, job, snapshot, units, retryable)
            except (ValueError, TypeError, KeyError, IndexError, AttributeError):
                decision["code"] = "job_not_retryable"
                decision["message"] = "无法从冻结依据恢复该任务，请核对原件并执行同步变更，重新复核新修订"
                return decision
            decision["recovered_prepares"] = recovered
            preparing = {u["material_id"] for u in retryable if u["kind"] == "prepare"}
            decision["retry_unit_ids"] = [u["unit_id"] for u in retryable
                                          if u["kind"] != "prepare" or u["material_id"] not in recovered]
            max_attempts = int(self.max_model_attempts_per_unit)
            exhausted_attempts = []
            for unit in retryable:
                if unit["kind"] != "model":
                    continue
                if int(unit["attempts"] or 0) >= max_attempts:
                    exhausted_attempts.append(unit)
                    continue
                if unit["material_id"] in preparing and unit["material_id"] not in recovered:
                    continue  # 等首次失败的准备单元重新完成，再以实际请求检查预算。
                task_key, task_digest, material_names = self._resolve_model_unit_identity_tx(
                    connection, job, unit["material_id"], recovered.get(unit["material_id"])
                )
                if task_key is not None:
                    identity_attempts = self._count_model_task_attempts_tx(
                        connection,
                        job["case_id"],
                        task_key,
                        task_digest or "",
                    )
                    reusable_response = self._reusable_model_response_tx(
                        connection,
                        job["case_id"],
                        task_key,
                        task_digest or "",
                        material_names,
                    ) is not None
                    if identity_attempts >= max_attempts and not reusable_response:
                        exhausted_attempts.append(unit)
                elif unit["error_code"] == "MODEL_ATTEMPTS_EXHAUSTED":
                    exhausted_attempts.append(unit)
            if exhausted_attempts:
                decision["code"] = "job_not_retryable"
                decision["message"] = (
                    "模型单元尝试次数已达每单元上限（%d，跨任务/快照累计），不再调用网关"
                    % max_attempts
                )
                return decision
            decision["allowed"] = True
            return decision

        decision["code"] = "job_not_resumable"
        decision["message"] = "未知任务操作"
        return decision

    def _raise_blocked(self, decision):
        code = decision.get("code") or "job_not_resumable"
        message = decision.get("message") or "任务状态冲突"
        if code == "needed_disabled":
            raise ProcessingNeededDisabled(message)
        raise ProcessingConflict(code, message)

    def _last_checkpoint_tx(self, connection, job_id):
        row = connection.execute(
            "SELECT * FROM units WHERE job_id = ? AND state IN ('completed', 'reused') "
            "AND checkpoint_json IS NOT NULL "
            "ORDER BY finished_at DESC, rowid DESC LIMIT 1",
            (job_id,),
        ).fetchone()
        if row is None:
            return None
        checkpoint = self._public_checkpoint(row["checkpoint_json"])
        summary = {
            "unit_id": row["unit_id"],
            "kind": row["kind"],
            "material_id": row["material_id"],
            "state": row["state"],
            "finished_at": row["finished_at"],
            "revision_id": None,
            "draft_path": None,
            "markdown_path": None,
            "check_path": None,
            "checkpoint": checkpoint,
        }
        if isinstance(checkpoint, dict):
            for key in ("revision_id", "draft_path", "markdown_path", "check_path"):
                summary[key] = checkpoint.get(key)
            if checkpoint.get("model_task_id") is not None:
                summary["model_task_id"] = checkpoint.get("model_task_id")
            if checkpoint.get("page_numbers") is not None:
                summary["page_numbers"] = checkpoint.get("page_numbers")
        return summary

    def _public_snapshot(self, row):
        if row is None:
            return None
        if not isinstance(row, dict):
            row = dict(row)
        return {
            "snapshot_id": row["snapshot_id"],
            "material_snapshot_id": row["snapshot_id"],
            "case_id": row["case_id"],
            "state": row["state"],
            "entries": _json_loads(row.get("manifest_json"), []) or [],
            "manifest_digest": row.get("manifest_digest"),
            "workbench_change_cursor": row.get("change_cursor"),
            "created_at": row.get("created_at"),
            "fixed_at": row.get("fixed_at"),
            "closed_at": row.get("closed_at"),
            "binding": _json_loads(row.get("binding_json"), None),
        }

    def _public_job(self, row, connection=None):
        if row is None:
            return None
        if not isinstance(row, dict):
            row = dict(row)
        if connection is None:
            with self.storage.reader() as reader:
                return self._public_job(row, connection=reader)
        last_checkpoint = self._last_checkpoint_tx(connection, row["job_id"])
        units = connection.execute(
            "SELECT * FROM units WHERE job_id = ? ORDER BY seq", (row["job_id"],)
        ).fetchall()
        resume_decision = self._decision_tx(connection, row, "resume")
        retry_decision = self._decision_tx(connection, row, "retry", units=units)
        resumable = bool(
            resume_decision["allowed"]
            and not resume_decision.get("noop")
            and row.get("state") == "paused"
        )
        retryable = bool(
            retry_decision["allowed"] and not retry_decision.get("noop")
        )
        if resumable:
            resume_blocked_reason = None
            resume_blocked_message = None
        elif resume_decision.get("allowed") and resume_decision.get("noop"):
            resume_blocked_reason = None
            resume_blocked_message = None
        else:
            resume_blocked_reason = resume_decision.get("code")
            resume_blocked_message = resume_decision.get("message")
        if retryable:
            retry_blocked_reason = None
            retry_blocked_message = None
        elif retry_decision.get("allowed") and retry_decision.get("noop"):
            retry_blocked_reason = None
            retry_blocked_message = None
        else:
            retry_blocked_reason = retry_decision.get("code")
            retry_blocked_message = retry_decision.get("message")
        budget = self._model_task_budget_info_tx(connection, row["case_id"])
        return {
            "job_id": row["job_id"],
            "case_id": row["case_id"],
            "snapshot_id": row.get("snapshot_id"),
            "trigger_type": row.get("trigger_type"),
            "scope": row.get("scope"),
            "state": row.get("state"),
            "current_stage": row.get("current_stage"),
            "current_unit": row.get("current_unit"),
            "counters": _json_loads(row.get("counters_json"), {}) or {},
            "last_progress_at": row.get("last_progress_at"),
            "error_summary": row.get("error_summary"),
            "pause_reason": row.get("pause_reason"),
            "configuration_versions": _json_loads(
                row.get("configuration_versions_json"), {}
            )
            or {},
            "resumable": resumable,
            "resume_blocked_reason": resume_blocked_reason,
            "resume_blocked_message": resume_blocked_message,
            "retryable": retryable,
            "retry_blocked_reason": retry_blocked_reason,
            "retry_blocked_message": retry_blocked_message,
            "model_tasks_used": budget["used"],
            "model_tasks_limit": budget["limit"],
            "max_model_attempts_per_unit": self.max_model_attempts_per_unit,
            "model_task_budget": budget,
            "recovery_condition": budget["recovery_condition"]
            if row.get("pause_reason") == "model_task_limit"
            or budget["exhausted"]
            else None,
            "last_checkpoint": last_checkpoint,
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        }

    def _public_checkpoint(self, text_value):
        checkpoint = _json_loads(text_value, None)
        if not isinstance(checkpoint, dict):
            return checkpoint
        safe = dict(checkpoint)
        if isinstance(safe.get("pages"), list):
            safe["page_numbers"] = [
                page.get("page_no") for page in safe.get("pages") if isinstance(page, dict)
            ]
            del safe["pages"]
        return safe

    def _public_unit(self, row):
        if not isinstance(row, dict):
            row = dict(row)
        return {
            "unit_id": row["unit_id"],
            "job_id": row["job_id"],
            "seq": row["seq"],
            "kind": row["kind"],
            "material_id": row.get("material_id"),
            "state": row["state"],
            "attempts": row.get("attempts", 0),
            "error_code": row.get("error_code"),
            "error_message": row.get("error_message"),
            "checkpoint": self._public_checkpoint(row.get("checkpoint_json")),
            "started_at": row.get("started_at"),
            "finished_at": row.get("finished_at"),
            "updated_at": row.get("updated_at"),
        }

    def _cached_pages(self, cache, case_id, entry):
        if cache is None:
            return None
        pages = _json_loads(cache["pages_json"])
        if not isinstance(pages, list) or not pages or len(pages) != entry.get("page_count"):
            return None
        try:
            for number, page in enumerate(pages, 1):
                if not isinstance(page, dict) or page.get("name") != entry.get("name"):
                    return None
                _check_snapshot_page(entry, number, page)
        except ValueError:
            return None
        _, _, source_digest, _ = self._model_identity_inputs(
            case_id, entry["material_id"], entry, pages
        )
        digest = self._prepared_pages_digest(entry, source_digest)
        return pages if digest == cache["source_digest"] else None

    def _create_units_tx(self, connection, job_id, case_id, snapshot_row, now):
        entries = _json_loads(snapshot_row["manifest_json"], []) or []
        eligible = [
            item for item in entries if item.get("scan_status") == "completed"
        ]
        config_key = self._config_key()
        seq = 0
        for entry in eligible:
            material_id = entry.get("material_id")
            cache = connection.execute(
                "SELECT pages_json, source_digest FROM material_cache WHERE case_id = ? AND material_id = ? "
                "AND file_version = ? AND content_digest = ? AND config_version = ?",
                (
                    case_id,
                    material_id,
                    entry.get("file_version") or "",
                    entry.get("content_digest") or "",
                    config_key,
                ),
            ).fetchone()
            pages = self._cached_pages(cache, case_id, entry)
            if pages:
                seq += 1
                prepare_checkpoint = {
                    "material_id": material_id,
                    "file_version": entry.get("file_version"),
                    "content_digest": entry.get("content_digest"),
                    "page_text_digest": _page_text_digest(pages),
                    "pages": pages,
                    "reused": True,
                }
                connection.execute(
                    "INSERT INTO units(unit_id, job_id, seq, kind, material_id, state, "
                    "attempts, checkpoint_json, created_at, finished_at, updated_at) "
                    "VALUES (?, ?, ?, 'prepare', ?, 'reused', 0, ?, ?, ?, ?)",
                    (
                        Storage.next_id(connection, "UNIT"),
                        job_id,
                        seq,
                        material_id,
                        _canonical(prepare_checkpoint),
                        now,
                        now,
                        now,
                    ),
                )
            else:
                seq += 1
                connection.execute(
                    "INSERT INTO units(unit_id, job_id, seq, kind, material_id, state, "
                    "attempts, created_at, updated_at) VALUES (?, ?, ?, 'prepare', ?, 'pending', 0, ?, ?)",
                    (
                        Storage.next_id(connection, "UNIT"),
                        job_id,
                        seq,
                        material_id,
                        now,
                        now,
                    ),
                )
            # 页文本命中不能代替模型请求核对。统一由 _execute_model 按 key、请求摘要和出处决定复用。
            seq += 1
            connection.execute(
                "INSERT INTO units(unit_id, job_id, seq, kind, material_id, state, "
                "attempts, created_at, updated_at) VALUES (?, ?, ?, 'model', ?, 'pending', 0, ?, ?)",
                (
                    Storage.next_id(connection, "UNIT"),
                    job_id,
                    seq,
                    material_id,
                    now,
                    now,
                ),
            )
        seq += 1
        connection.execute(
            "INSERT INTO units(unit_id, job_id, seq, kind, material_id, state, "
            "attempts, created_at, updated_at) VALUES (?, ?, ?, 'build', NULL, 'pending', 0, ?, ?)",
            (
                Storage.next_id(connection, "UNIT"),
                job_id,
                seq,
                now,
                now,
            ),
        )
        return len(eligible)

    def _create_snapshot_and_job_tx(
        self,
        connection,
        case_id,
        case,
        binding,
        entries,
        digest,
        trigger_type="needed",
        trigger_id=None,
        missing_snapshot_job=None,
        preserve_paused=False,
    ):
        now = utc_now()
        connection.execute(
            "UPDATE snapshots SET active = 0, state = 'superseded', closed_at = ? "
            "WHERE case_id = ? AND active = 1",
            (now, case_id),
        )
        self._clear_pending_snapshots_tx(connection, case_id)
        snapshot_id = Storage.next_id(connection, "SNAP")
        meta = {"case": case, "binding": binding}
        change_cursor = case.get("change_cursor") or case.get("material_cursor")
        connection.execute(
            "INSERT INTO snapshots(snapshot_id, case_id, state, change_cursor, "
            "manifest_json, manifest_digest, meta_json, binding_json, created_at, "
            "fixed_at, closed_at, active) VALUES (?, ?, 'fixed', ?, ?, ?, ?, ?, ?, ?, NULL, 1)",
            (
                snapshot_id,
                case_id,
                change_cursor,
                _canonical(entries),
                digest,
                _canonical(meta),
                _canonical(binding),
                now,
                now,
            ),
        )
        snapshot_row = connection.execute(
            "SELECT * FROM snapshots WHERE snapshot_id = ?", (snapshot_id,)
        ).fetchone()
        config_json = _canonical(self._config_versions())
        eligible = [
            item for item in entries if item.get("scan_status") == "completed"
        ]
        state = "queued" if eligible else "waiting_material"
        stage = "prepare" if eligible else "waiting_material"
        if missing_snapshot_job is not None and preserve_paused:
            job_id = missing_snapshot_job["job_id"]
            connection.execute(
                "UPDATE jobs SET snapshot_id = ?, trigger_type = ?, scope = ?, "
                "current_stage = ?, current_unit = NULL, "
                "configuration_versions_json = ?, updated_at = ? WHERE job_id = ?",
                (
                    snapshot_id,
                    trigger_type,
                    "incremental",
                    stage,
                    config_json,
                    now,
                    job_id,
                ),
            )
        elif missing_snapshot_job is not None:
            job_id = missing_snapshot_job["job_id"]
            connection.execute(
                "UPDATE jobs SET snapshot_id = ?, trigger_type = ?, scope = ?, "
                "state = ?, current_stage = ?, current_unit = NULL, "
                "error_summary = NULL, pause_reason = NULL, cancel_requested = 0, "
                "configuration_versions_json = ?, updated_at = ? WHERE job_id = ?",
                (
                    snapshot_id,
                    trigger_type,
                    "incremental",
                    state,
                    stage,
                    config_json,
                    now,
                    job_id,
                ),
            )
        else:
            job_id = Storage.next_id(connection, "JOB")
            connection.execute(
                "INSERT INTO jobs(job_id, case_id, snapshot_id, trigger_type, scope, "
                "state, current_stage, current_unit, counters_json, last_progress_at, "
                "error_summary, pause_reason, cancel_requested, "
                "configuration_versions_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, 'initial', ?, ?, NULL, '{}', NULL, NULL, NULL, 0, ?, ?, ?)",
                (
                    job_id,
                    case_id,
                    snapshot_id,
                    trigger_type,
                    state,
                    stage,
                    config_json,
                    now,
                    now,
                ),
            )
        if eligible:
            self._create_units_tx(connection, job_id, case_id, snapshot_row, now)
        counters = self._compute_counters_tx(connection, job_id)
        connection.execute(
            "UPDATE jobs SET counters_json = ? WHERE job_id = ?",
            (_canonical(counters), job_id),
        )
        return snapshot_id, job_id

    def _create_waiting_job_tx(self, connection, case_id, trigger_type):
        now = utc_now()
        existing = connection.execute(
            "SELECT * FROM jobs WHERE case_id = ? AND state = 'waiting_material' "
            "AND snapshot_id IS NULL ORDER BY rowid DESC LIMIT 1",
            (case_id,),
        ).fetchone()
        if existing is not None:
            connection.execute(
                "UPDATE jobs SET trigger_type = ?, updated_at = ? WHERE job_id = ?",
                (trigger_type, now, existing["job_id"]),
            )
            return existing["job_id"]
        job_id = Storage.next_id(connection, "JOB")
        counters = {
            "materials": 0,
            "units_total": 0,
            "units_done": 0,
            "units_pending": 0,
            "units_running": 0,
            "prepare_total": 0,
            "prepare_done": 0,
            "model_total": 0,
            "model_queued": 0,
            "model_running": 0,
            "model_completed": 0,
            "model_failed": 0,
            "reused": 0,
            "imported": 0,
            "failed": 0,
        }
        connection.execute(
            "INSERT INTO jobs(job_id, case_id, snapshot_id, trigger_type, scope, "
            "state, current_stage, current_unit, counters_json, last_progress_at, "
            "error_summary, pause_reason, cancel_requested, configuration_versions_json, "
            "created_at, updated_at) VALUES (?, ?, NULL, ?, 'initial', "
            "'waiting_material', 'waiting_material', NULL, ?, NULL, NULL, NULL, 0, ?, ?, ?)",
            (
                job_id,
                case_id,
                trigger_type,
                _canonical(counters),
                _canonical(self._config_versions()),
                now,
                now,
            ),
        )
        return job_id

    def _case_and_binding(self, case_id):
        provider = self._get_provider()
        case = provider.get_case(case_id)
        state = self._get_case_state()
        binding = state.get_or_create_binding(case_id, case.get("name") or case_id)
        return provider, case, binding

    def _materials_digest(self, entries):
        return _sha256_json(entries)

    def _needed_enabled(self, case_id):
        needed = self._get_case_state().get_needed(case_id)
        if isinstance(needed, dict):
            return bool(needed.get("needed"))
        return bool(needed)

    # ------------------------------------------------------------------
    # D06 lightweight reconciliation hooks
    # ------------------------------------------------------------------
    def _startup_reconcile_pending(self):
        """Apply any persisted needed intents left pending by a crash/failure."""
        try:
            state = self._get_case_state()
        except Exception:
            return
        lister = getattr(state, "list_pending_reconciles", None)
        if not callable(lister):
            return
        try:
            pending = lister()
        except Exception:
            return
        for row in pending or []:
            if not isinstance(row, dict):
                continue
            case_id = row.get("workbench_case_id") or row.get("case_id")
            if not case_id:
                continue
            try:
                self.reconcile_case(case_id)
            except Exception:
                continue

    def _ensure_binding_for_reconcile(self, case_id):
        provider = self._get_provider()
        case = provider.get_case(case_id)
        state = self._get_case_state()
        state.get_or_create_binding(case_id, case.get("name") or case_id)

    def reconcile_case(self, case_id, expected_version=None):
        """Idempotently apply the latest persisted needed intent.

        The adapter row is the desired state; ``applied_version`` records the
        last version successfully mirrored into processing.  A stale delayed
        caller (``expected_version`` older than the latest committed version)
        never replays the old intent: the loop always re-reads the latest row,
        and a version change observed after applying causes another pass.
        """
        state = self._get_case_state()
        last_job = None
        with self._cond:
            for _ in range(5):
                current = state.get_needed(case_id)
                if not isinstance(current, dict):
                    current = {
                        "needed": bool(current),
                        "state_version": 0,
                        "applied_version": 0,
                    }
                version = int(current.get("state_version", 0))
                needed = bool(current.get("needed"))
                try:
                    if needed:
                        self._ensure_binding_for_reconcile(case_id)
                        job = self.start_for_case(case_id)
                    else:
                        job = self.cancel_for_case(case_id)
                except Exception as error:
                    message = str(error) or error.__class__.__name__
                    recorder = getattr(state, "record_apply_error", None)
                    if callable(recorder):
                        try:
                            recorder(case_id, version, message)
                        except Exception:
                            pass
                    try:
                        latest = state.get_needed(case_id)
                    except Exception:
                        latest = current
                    return {
                        "processing_synced": False,
                        "job": last_job,
                        "warning": "需办状态已保存，后台任务同步待重试",
                        "error": message,
                        "state_version": version,
                        "applied_version": latest.get("applied_version", 0),
                        "needed": latest,
                    }
                last_job = job
                latest = state.get_needed(case_id)
                latest_version = (
                    int(latest.get("state_version", version))
                    if isinstance(latest, dict)
                    else version
                )
                if latest_version != version:
                    # A newer needed intent committed while applying; never
                    # mark this older version applied, replay the latest.
                    continue
                marker = getattr(state, "mark_applied", None)
                if callable(marker):
                    try:
                        marked = bool(marker(case_id, version))
                    except Exception as error:
                        message = str(error) or error.__class__.__name__
                        recorder = getattr(state, "record_apply_error", None)
                        if callable(recorder):
                            try:
                                recorder(case_id, version, message)
                            except Exception:
                                pass
                        return {
                            "processing_synced": False,
                            "job": job,
                            "warning": "需办状态已保存，后台任务同步待重试",
                            "error": message,
                            "state_version": version,
                            "applied_version": latest.get("applied_version", 0),
                            "needed": latest,
                        }
                    if not marked:
                        continue
                return {
                    "processing_synced": True,
                    "job": job,
                    "state_version": version,
                    "applied_version": (
                        version if callable(marker) else latest.get("applied_version")
                    ),
                    "needed": latest,
                }
            try:
                latest = state.get_needed(case_id)
            except Exception:
                latest = current
            return {
                "processing_synced": False,
                "job": last_job,
                "warning": "需办状态已保存，后台任务同步待重试",
                "state_version": latest.get("state_version"),
                "applied_version": latest.get("applied_version", 0),
                "needed": latest,
            }

    def _sync_or_start(self, case_id, trigger_type):
        self._require_can_edit(case_id)
        if trigger_type == "sync" and not self._needed_enabled(case_id):
            raise ProcessingNeededDisabled()
        provider, case, binding = self._case_and_binding(case_id)
        materials = provider.list_materials(case_id)
        entries = self._manifest_from_materials(materials)
        digest = self._materials_digest(entries)
        needed = self._needed_enabled(case_id)
        with self._cond:
            with self.storage.transaction() as connection:
                latest_snapshot = self._latest_snapshot_row(connection, case_id)
                if latest_snapshot is not None and self._same_snapshot_request(latest_snapshot, digest, case):
                    self._clear_pending_snapshots_tx(connection, case_id)
                    job = self._latest_job_for_snapshot(
                        connection, latest_snapshot["snapshot_id"]
                    )
                    # completed 重试仍为空操作。仅显式同步时给有问题的同材料候选另开快照，
                    # 不回填旧依据，不覆盖旧修订，也不影响有效候选或已封存稿的去重。
                    if (trigger_type == "sync" and job and entries
                            and job["state"] in ("completed", "partial_failed")
                            and latest_snapshot["state"] == "closed"):
                        candidate = self._find_revision_row(connection, case_id, "latest")
                        if (self._failed_frozen_build_tx(connection, job)
                                or (candidate and candidate["status"] == "candidate" and not candidate["sealed"]
                                    and candidate["job_id"] == job["job_id"]
                                    and self._candidate_problem_tx(connection, candidate))):
                            snapshot_id, _ = self._create_snapshot_and_job_tx(
                                connection, case_id, case, binding, entries, digest, trigger_type="sync"
                            )
                            latest_snapshot = self._latest_snapshot_row(connection, case_id)
                            job = self._latest_job_for_snapshot(connection, snapshot_id)
                    if job is None and entries:
                        job_id = Storage.next_id(connection, "JOB")
                        now = utc_now()
                        connection.execute(
                            "INSERT INTO jobs(job_id, case_id, snapshot_id, trigger_type, scope, "
                            "state, current_stage, current_unit, counters_json, last_progress_at, "
                            "error_summary, pause_reason, cancel_requested, configuration_versions_json, "
                            "created_at, updated_at) VALUES (?, ?, ?, ?, 'initial', "
                            "'queued', 'prepare', NULL, '{}', NULL, NULL, NULL, 0, ?, ?, ?)",
                            (
                                job_id,
                                case_id,
                                latest_snapshot["snapshot_id"],
                                trigger_type,
                                _canonical(self._config_versions()),
                                now,
                                now,
                            ),
                        )
                        snapshot_row = connection.execute(
                            "SELECT * FROM snapshots WHERE snapshot_id = ?",
                            (latest_snapshot["snapshot_id"],),
                        ).fetchone()
                        self._create_units_tx(
                            connection, job_id, case_id, snapshot_row, now
                        )
                        counters = self._compute_counters_tx(connection, job_id)
                        connection.execute(
                            "UPDATE jobs SET counters_json = ? WHERE job_id = ?",
                            (_canonical(counters), job_id),
                        )
                        job = connection.execute(
                            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                        ).fetchone()
                    snapshot_public = self._public_snapshot(dict(latest_snapshot))
                    job_public = (
                        self._public_job(dict(job), connection=connection)
                        if job is not None
                        else None
                    )
                    self._cond.notify_all()
                    return snapshot_public, job_public, None

                if not entries:
                    self._clear_pending_snapshots_tx(connection, case_id)
                    existing_snapshot = (
                        self._public_snapshot(dict(latest_snapshot))
                        if latest_snapshot is not None
                        else None
                    )
                    existing_job = self._latest_job_for_case(connection, case_id)
                    if existing_snapshot is not None and existing_job is not None:
                        snapshot_public = existing_snapshot
                        job_public = self._public_job(
                            dict(existing_job), connection=connection
                        )
                    elif (
                        existing_job is not None
                        and existing_job["state"] == "paused"
                        and existing_job["snapshot_id"] is None
                    ):
                        # Empty/scanning materials must keep the same paused
                        # waiting job instead of creating a second job.
                        snapshot_public = existing_snapshot
                        job_public = self._public_job(
                            dict(existing_job), connection=connection
                        )
                    else:
                        job_id = self._create_waiting_job_tx(
                            connection, case_id, trigger_type
                        )
                        job = connection.execute(
                            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                        ).fetchone()
                        snapshot_public = existing_snapshot
                        job_public = self._public_job(
                            dict(job), connection=connection
                        )
                    self._cond.notify_all()
                    return snapshot_public, job_public, None

                active_snapshot = connection.execute(
                    "SELECT * FROM snapshots WHERE case_id = ? AND active = 1 "
                    "ORDER BY rowid DESC LIMIT 1",
                    (case_id,),
                ).fetchone()
                if active_snapshot is not None:
                    active_job = self._latest_job_for_snapshot(
                        connection, active_snapshot["snapshot_id"]
                    )
                    if active_job is not None:
                        if active_job["state"] == "waiting_material":
                            snapshot_id, job_id = self._create_snapshot_and_job_tx(
                                connection,
                                case_id,
                                case,
                                binding,
                                entries,
                                digest,
                                trigger_type=trigger_type,
                                missing_snapshot_job=active_job,
                            )
                            snapshot_row = connection.execute(
                                "SELECT * FROM snapshots WHERE snapshot_id = ?",
                                (snapshot_id,),
                            ).fetchone()
                            job_row = connection.execute(
                                "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                            ).fetchone()
                            self._cond.notify_all()
                            return (
                                self._public_snapshot(dict(snapshot_row)),
                                self._public_job(
                                    dict(job_row), connection=connection
                                ),
                                None,
                            )
                        if (
                            active_job["state"] == "paused"
                            and int(active_job["cancel_requested"] or 0) == 1
                        ):
                            pending_row = self._pending_snapshot_row(
                                connection, case_id
                            )
                            if pending_row is not None:
                                if needed:
                                    pending_row = self._upsert_pending_snapshot_tx(
                                        connection,
                                        case_id,
                                        case,
                                        binding,
                                        entries,
                                        digest,
                                        trigger_type,
                                    )
                                    now = utc_now()
                                    connection.execute(
                                        "UPDATE snapshots SET active = 0, "
                                        "state = 'superseded', closed_at = ? "
                                        "WHERE snapshot_id = ?",
                                        (now, active_snapshot["snapshot_id"]),
                                    )
                                    connection.execute(
                                        "UPDATE jobs SET pause_reason = 'superseded', "
                                        "updated_at = ? WHERE job_id = ?",
                                        (now, active_job["job_id"]),
                                    )
                                    promoted = self._promote_pending_snapshot_tx(
                                        connection, case_id, now
                                    )
                                    if promoted is not None:
                                        promoted_snapshot = connection.execute(
                                            "SELECT * FROM snapshots WHERE snapshot_id = ?",
                                            (promoted[0],),
                                        ).fetchone()
                                        promoted_job = connection.execute(
                                            "SELECT * FROM jobs WHERE job_id = ?",
                                            (promoted[1],),
                                        ).fetchone()
                                        self._cond.notify_all()
                                        return (
                                            self._public_snapshot(
                                                dict(promoted_snapshot)
                                            ),
                                            self._public_job(
                                                dict(promoted_job),
                                                connection=connection,
                                            ),
                                            None,
                                        )
                                else:
                                    pending_public = self._public_snapshot(
                                        dict(pending_row)
                                    )
                                    snapshot_public = dict(
                                        self._public_snapshot(dict(active_snapshot))
                                    )
                                    snapshot_public["pending_snapshot"] = pending_public
                                    job_public = self._public_job(
                                        dict(active_job), connection=connection
                                    )
                                    self._cond.notify_all()
                                    return snapshot_public, job_public, pending_public
                            else:
                                connection.execute(
                                    "UPDATE snapshots SET active = 0, state = 'superseded', "
                                    "closed_at = ? WHERE snapshot_id = ?",
                                    (utc_now(), active_snapshot["snapshot_id"]),
                                )
                                connection.execute(
                                    "UPDATE jobs SET pause_reason = 'superseded', updated_at = ? "
                                    "WHERE job_id = ?",
                                    (utc_now(), active_job["job_id"]),
                                )
                        elif (
                            active_job["state"] == "paused"
                            and active_job["pause_reason"]
                            in ("paused_by_user", "model_task_limit")
                            and int(active_job["cancel_requested"] or 0) == 0
                        ):
                            pending_row = self._upsert_pending_snapshot_tx(
                                connection,
                                case_id,
                                case,
                                binding,
                                entries,
                                digest,
                                trigger_type,
                            )
                            pending_public = self._public_snapshot(
                                dict(pending_row)
                            )
                            snapshot_public = dict(
                                self._public_snapshot(dict(active_snapshot))
                            )
                            snapshot_public["pending_snapshot"] = pending_public
                            job_public = self._public_job(
                                dict(active_job), connection=connection
                            )
                            self._cond.notify_all()
                            return snapshot_public, job_public, pending_public
                        else:
                            pending_row = self._pending_snapshot_row(
                                connection, case_id
                            )
                            if (
                                pending_row is not None
                                and active_job["state"] in ("queued", "running")
                                and not self._same_snapshot_request(pending_row, digest, case)
                            ):
                                pending_row = self._upsert_pending_snapshot_tx(
                                    connection,
                                    case_id,
                                    case,
                                    binding,
                                    entries,
                                    digest,
                                    trigger_type,
                                )
                            pending_public = (
                                self._public_snapshot(dict(pending_row))
                                if pending_row is not None
                                else None
                            )
                            snapshot_public = self._public_snapshot(
                                dict(active_snapshot)
                            )
                            if pending_public is not None:
                                snapshot_public = dict(snapshot_public)
                                snapshot_public["pending_snapshot"] = pending_public
                            job_public = self._public_job(
                                dict(active_job), connection=connection
                            )
                            self._cond.notify_all()
                            return snapshot_public, job_public, pending_public

                pending_row = self._pending_snapshot_row(connection, case_id)
                if pending_row is not None:
                    latest_job = self._latest_job_for_case(connection, case_id)
                    if (
                        latest_job is not None
                        and latest_job["state"] == "partial_failed"
                    ):
                        if needed:
                            pending_row = self._upsert_pending_snapshot_tx(
                                connection,
                                case_id,
                                case,
                                binding,
                                entries,
                                digest,
                                trigger_type,
                            )
                        pending_public = self._public_snapshot(dict(pending_row))
                        snapshot_public = (
                            self._public_snapshot(dict(latest_snapshot))
                            if latest_snapshot is not None
                            else None
                        )
                        if snapshot_public is not None:
                            snapshot_public = dict(snapshot_public)
                            snapshot_public["pending_snapshot"] = pending_public
                        job_public = self._public_job(
                            dict(latest_job), connection=connection
                        )
                        self._cond.notify_all()
                        return snapshot_public, job_public, pending_public
                    waiting_paused = (
                        latest_job is not None
                        and latest_job["state"] == "paused"
                        and latest_job["snapshot_id"] is None
                    )
                    release_ready = (
                        latest_job is None
                        or latest_job["state"] == "completed"
                    )
                    if not waiting_paused:
                        if release_ready and needed:
                            pending_row = self._upsert_pending_snapshot_tx(
                                connection,
                                case_id,
                                case,
                                binding,
                                entries,
                                digest,
                                trigger_type,
                            )
                            now = utc_now()
                            promoted = self._promote_pending_snapshot_tx(
                                connection, case_id, now
                            )
                            if promoted is not None:
                                promoted_snapshot = connection.execute(
                                    "SELECT * FROM snapshots WHERE snapshot_id = ?",
                                    (promoted[0],),
                                ).fetchone()
                                promoted_job = connection.execute(
                                    "SELECT * FROM jobs WHERE job_id = ?",
                                    (promoted[1],),
                                ).fetchone()
                                self._cond.notify_all()
                                return (
                                    self._public_snapshot(dict(promoted_snapshot)),
                                    self._public_job(
                                        dict(promoted_job),
                                        connection=connection,
                                    ),
                                    None,
                                )
                        pending_public = self._public_snapshot(dict(pending_row))
                        snapshot_public = (
                            self._public_snapshot(dict(latest_snapshot))
                            if latest_snapshot is not None
                            else None
                        )
                        if snapshot_public is not None:
                            snapshot_public = dict(snapshot_public)
                            snapshot_public["pending_snapshot"] = pending_public
                        job_public = (
                            self._public_job(dict(latest_job), connection=connection)
                            if latest_job is not None
                            else None
                        )
                        self._cond.notify_all()
                        return snapshot_public, job_public, pending_public

                waiting_job = connection.execute(
                    "SELECT * FROM jobs WHERE case_id = ? AND snapshot_id IS NULL "
                    "AND state IN ('waiting_material', 'paused') "
                    "ORDER BY rowid DESC LIMIT 1",
                    (case_id,),
                ).fetchone()
                preserve_paused = (
                    waiting_job is not None and waiting_job["state"] == "paused"
                )
                if preserve_paused:
                    eligible = [
                        item
                        for item in entries
                        if item.get("scan_status") == "completed"
                    ]
                    if not eligible:
                        pending_row = self._pending_snapshot_row(connection, case_id)
                        pending_public = (
                            self._public_snapshot(dict(pending_row))
                            if pending_row is not None
                            else None
                        )
                        snapshot_public = (
                            self._public_snapshot(dict(latest_snapshot))
                            if latest_snapshot is not None
                            else None
                        )
                        if snapshot_public is not None and pending_public is not None:
                            snapshot_public = dict(snapshot_public)
                            snapshot_public["pending_snapshot"] = pending_public
                        job_public = self._public_job(
                            dict(waiting_job), connection=connection
                        )
                        self._cond.notify_all()
                        return snapshot_public, job_public, pending_public
                snapshot_id, job_id = self._create_snapshot_and_job_tx(
                    connection,
                    case_id,
                    case,
                    binding,
                    entries,
                    digest,
                    trigger_type=trigger_type,
                    missing_snapshot_job=waiting_job,
                    preserve_paused=preserve_paused,
                )
                snapshot_row = connection.execute(
                    "SELECT * FROM snapshots WHERE snapshot_id = ?", (snapshot_id,)
                ).fetchone()
                job_row = connection.execute(
                    "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                ).fetchone()
                self._cond.notify_all()
                return (
                    self._public_snapshot(dict(snapshot_row)),
                    self._public_job(dict(job_row), connection=connection),
                    None,
                )

    def start_for_case(self, case_id):
        snapshot, job, pending = self._sync_or_start(case_id, "needed")
        if job is None or job.get("state") != "paused":
            return job
        if job.get("pause_reason") != "needed_cancelled":
            return job
        with self._cond:
            restored_job = None
            with self.storage.transaction() as connection:
                fresh_job = connection.execute(
                    "SELECT * FROM jobs WHERE job_id = ?", (job["job_id"],)
                ).fetchone()
                if fresh_job is None:
                    return job
                decision = self._decision_tx(connection, fresh_job, "restore")
                if decision["allowed"]:
                    now = utc_now()
                    connection.execute(
                        "UPDATE jobs SET state = 'queued', pause_reason = NULL, "
                        "cancel_requested = 0, updated_at = ? WHERE job_id = ?",
                        (now, fresh_job["job_id"]),
                    )
                    self._refresh_job_tx(connection, fresh_job["job_id"], now)
                    restored = connection.execute(
                        "SELECT * FROM jobs WHERE job_id = ?",
                        (fresh_job["job_id"],),
                    ).fetchone()
                    restored_job = self._public_job(
                        dict(restored), connection=connection
                    )
                else:
                    restored_job = self._public_job(
                        dict(fresh_job), connection=connection
                    )
                self._cond.notify_all()
            if restored_job is not None:
                return restored_job
        return job

    def cancel_for_case(self, case_id):
        self._require_can_edit(case_id)
        with self._cond:
            with self.storage.transaction() as connection:
                job = connection.execute(
                    "SELECT * FROM jobs WHERE case_id = ? ORDER BY rowid DESC LIMIT 1",
                    (case_id,),
                ).fetchone()
                if job is None:
                    return None
                now = utc_now()
                if job["state"] in (
                    "queued",
                    "running",
                    "paused",
                    "waiting_material",
                ):
                    connection.execute(
                        "UPDATE jobs SET state = 'paused', pause_reason = 'needed_cancelled', "
                        "cancel_requested = 1, updated_at = ? WHERE job_id = ?",
                        (now, job["job_id"]),
                    )
                    job = connection.execute(
                        "SELECT * FROM jobs WHERE job_id = ?", (job["job_id"],)
                    ).fetchone()
                self._cond.notify_all()
                return self._public_job(dict(job), connection=connection)

    def sync_case(self, case_id):
        snapshot, job, pending = self._sync_or_start(case_id, "sync")
        return {
            "snapshot": snapshot,
            "job": job,
            "pending_snapshot": pending,
        }

    def get_job(self, job_id):
        with self.storage.reader() as connection:
            job = connection.execute(
                "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
            ).fetchone()
            if job is None:
                raise ProcessingNotFound("任务不存在: %s" % job_id)
            units = connection.execute(
                "SELECT * FROM units WHERE job_id = ? ORDER BY seq", (job_id,)
            ).fetchall()
            return {
                "job": self._public_job(dict(job), connection=connection),
                "units": [self._public_unit(dict(unit)) for unit in units],
            }

    def _pause_job(self, job_id, reason, actor=None, actor_source=None):
        with self._cond:
            with self.storage.transaction() as connection:
                job = connection.execute(
                    "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                ).fetchone()
                if job is None:
                    raise ProcessingNotFound("任务不存在: %s" % job_id)
                self._require_can_edit(job["case_id"])
                now = utc_now()
                if job["state"] in ("queued", "running", "waiting_material"):
                    connection.execute(
                        "UPDATE jobs SET state = 'paused', pause_reason = ?, "
                        "cancel_requested = 0, updated_at = ? WHERE job_id = ?",
                        (reason, now, job_id),
                    )
                self._log_operation_tx(
                    connection,
                    "job.pause",
                    job["case_id"],
                    "job",
                    job_id,
                    actor,
                    actor_source,
                    detail={"pause_reason": reason},
                )
                self._cond.notify_all()
            return self.get_job(job_id)

    def pause_job(self, job_id, actor=None, actor_source=None):
        return self._pause_job(
            job_id, "paused_by_user", actor=actor, actor_source=actor_source
        )

    def resume_job(self, job_id, actor=None, actor_source=None):
        with self._cond:
            with self.storage.transaction() as connection:
                job = connection.execute(
                    "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                ).fetchone()
                if job is None:
                    raise ProcessingNotFound("任务不存在: %s" % job_id)
                self._require_can_edit(job["case_id"])
                decision = self._decision_tx(connection, job, "resume")
                if not decision["allowed"]:
                    self._raise_blocked(decision)
                if not decision.get("noop"):
                    now = utc_now()
                    connection.execute(
                        "UPDATE jobs SET state = 'queued', pause_reason = NULL, "
                        "cancel_requested = 0, updated_at = ? WHERE job_id = ?",
                        (now, job_id),
                    )
                    self._refresh_job_tx(connection, job_id, now)
                self._log_operation_tx(
                    connection,
                    "job.resume",
                    job["case_id"],
                    "job",
                    job_id,
                    actor,
                    actor_source,
                )
                self._cond.notify_all()
            return self.get_job(job_id)

    def retry_job(self, job_id, actor=None, actor_source=None):
        try:
            with self._cond:
                with self.storage.transaction() as connection:
                    job = connection.execute(
                        "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
                    ).fetchone()
                    if job is None:
                        raise ProcessingNotFound("任务不存在: %s" % job_id)
                    self._require_can_edit(job["case_id"])
                    units = connection.execute(
                        "SELECT * FROM units WHERE job_id = ? ORDER BY seq", (job_id,)
                    ).fetchall()
                    decision = self._decision_tx(
                        connection, job, "retry", units=units
                    )
                    if not decision["allowed"]:
                        self._raise_blocked(decision)
                    if not decision.get("noop"):
                        now = utc_now()
                        cursor = connection.execute(
                            "UPDATE snapshots SET state = 'fixed', active = 1, "
                            "closed_at = NULL WHERE snapshot_id = ? "
                            "AND state = 'closed' AND active = 0",
                            (job["snapshot_id"],),
                        )
                        if cursor.rowcount != 1:
                            raise ProcessingConflict(
                                "snapshot_conflict",
                                "快照状态已变化，无法重新激活",
                            )
                        for mid, checkpoint in decision["recovered_prepares"].items():
                            connection.execute(
                                "UPDATE units SET state = 'reused', checkpoint_json = ?, error_code = NULL, "
                                "error_message = NULL, updated_at = ? WHERE job_id = ? AND kind = 'prepare' "
                                "AND material_id = ?", (_canonical(checkpoint), now, job_id, mid),
                            )
                        connection.executemany(
                            "UPDATE units SET state = 'pending', error_code = NULL, "
                            "error_message = NULL, finished_at = NULL, started_at = NULL, "
                            "updated_at = ? WHERE job_id = ? AND unit_id = ?",
                            [(now, job_id, unit_id) for unit_id in decision["retry_unit_ids"]],
                        )
                        connection.execute(
                            "UPDATE units SET state = 'pending', error_code = NULL, "
                            "error_message = NULL, finished_at = NULL, started_at = NULL, "
                            "updated_at = ? WHERE job_id = ? AND kind = 'build' "
                            "AND state IN ('completed', 'failed', 'skipped')",
                            (now, job_id),
                        )
                        connection.execute(
                            "UPDATE jobs SET state = 'queued', pause_reason = NULL, "
                            "cancel_requested = 0, error_summary = NULL, current_unit = NULL, "
                            "updated_at = ? WHERE job_id = ?",
                            (now, job_id),
                        )
                        self._refresh_job_tx(connection, job_id, now)
                    self._log_operation_tx(
                        connection,
                        "job.retry",
                        job["case_id"],
                        "job",
                        job_id,
                        actor,
                        actor_source,
                    )
                    self._cond.notify_all()
        except sqlite3.IntegrityError:
            raise ProcessingConflict(
                "snapshot_conflict", "案件已有活动快照，无法重新激活旧快照"
            )
        return self.get_job(job_id)

    # ------------------------------------------------------------------
    # Results / review / export
    # ------------------------------------------------------------------
    def _find_revision_row(self, connection, case_id, revision):
        if revision in (None, "", "latest"):
            return connection.execute(
                "SELECT * FROM revisions WHERE case_id = ? AND status != 'superseded' "
                "ORDER BY rowid DESC LIMIT 1",
                (case_id,),
            ).fetchone()
        return connection.execute(
            "SELECT * FROM revisions WHERE revision_id = ? AND case_id = ?",
            (revision, case_id),
        ).fetchone()

    def get_tables(self, case_id, revision="latest"):
        with self.storage.reader() as connection:
            row = self._find_revision_row(connection, case_id, revision)
        if row is None:
            raise ProcessingNotFound("没有可用的两表修订")
        structured = _json_loads(row["structured_json"], {}) or {}
        notes = _json_loads(row["notes_json"], []) or []
        if row["status"] == "sealed":
            notes = [note for note in notes if note != "批次候选，等待人工复核"]
            notes.append("本批次已复核定稿")
        return {
            "revision_id": row["revision_id"],
            "status": row["status"],
            "sealed": bool(row["sealed"]),
            "people": structured.get("people", []),
            "events": structured.get("events", []),
            "notes": notes,
            "reviewer": row["reviewer"],
            "reviewed_at": row["reviewed_at"],
            "job_id": row["job_id"],
            "snapshot_id": row["snapshot_id"],
            "created_at": row["created_at"],
        }

    def _candidate_problem_tx(self, connection, row):
        """核对数据库中待确认的原稿，不更新修订，不从现件或可改动的产物路径补证。"""
        job = connection.execute(
            "SELECT * FROM jobs WHERE job_id = ? AND case_id = ? AND snapshot_id = ?",
            (row["job_id"], row["case_id"], row["snapshot_id"]),
        ).fetchone()
        snapshot = connection.execute(
            "SELECT * FROM snapshots WHERE snapshot_id = ?", (row["snapshot_id"],)
        ).fetchone()
        if job is None or snapshot is None:
            return "候选的原任务或材料快照缺失"
        units = connection.execute(
            "SELECT * FROM units WHERE job_id = ? ORDER BY seq", (row["job_id"],)
        ).fetchall()
        try:
            build = next((u for u in units if u["kind"] == "build"), None)
            result = _json_loads(row["check_result_json"], {})
            if (not build or build["state"] != "completed"
                    or _json_loads(build["checkpoint_json"], {}).get("revision_id") != row["revision_id"]
                    or result.get("passed") is not True):
                return "候选与组表检查点不一致"
            draft, structured, text = self._assemble_frozen_tx(connection, job, snapshot, units)
            if _canonical(structured) != _canonical(_json_loads(row["structured_json"])):
                return "人物关系或大事记内容、出处、顺序与冻结依据不一致"
            if "review_digest" in result:
                if result["review_digest"] != _sha256_json([draft, structured, row["markdown"]]):
                    return "候选正文与已校验的两表不一致"
            else:
                # 旧版没有正文摘要。仅在隔离临时目录复算，逐字一致才允许确认原修订。
                with tempfile.TemporaryDirectory(prefix="review-", dir=self.data_dir) as scratch:
                    rebuilt = self.skill_runner.run_build(draft, text, scratch)
                    if rebuilt["markdown"] != row["markdown"]:
                        return "旧候选正文与按冻结依据复算的两表不一致"
        except FragmentValidationError as error:
            return error.message
        except (KeyError, TypeError, ValueError, AttributeError, IndexError):
            return "冻结的材料页、请求或响应缺失或不一致"
        except (SkillValidationError, OSError, subprocess.TimeoutExpired) as error:
            raise ProcessingConflict(
                "revision_check_unavailable", "无法复核旧候选，请检查本机两表脚本及存储后重试"
            ) from error
        return None

    def review_revision(
        self, revision_id, reviewer, confirmation, actor=None, actor_source=None
    ):
        with self._cond:
            with self.storage.transaction() as connection:
                row = connection.execute(
                    "SELECT * FROM revisions WHERE revision_id = ?", (revision_id,)
                ).fetchone()
                if row is None:
                    raise ProcessingNotFound("修订不存在: %s" % revision_id)
                self._require_can_edit(row["case_id"])
                if not isinstance(reviewer, str) or not reviewer.strip():
                    raise ProcessingValidationError("复核人不能为空")
                valid_confirmation = False
                confirmation_value = None
                if confirmation is True or confirmation == 1:
                    valid_confirmation = True
                    confirmation_value = "true"
                elif isinstance(confirmation, str):
                    text = confirmation.strip()
                    if text and text.lower() not in ("false", "0", "no", "否"):
                        valid_confirmation = True
                        confirmation_value = text
                    else:
                        confirmation_value = text
                if not valid_confirmation:
                    raise ProcessingValidationError("需要明确的复核确认")
                if int(row["sealed"] or 0) == 1 or row["status"] == "sealed":
                    raise ProcessingConflict(
                        "revision_already_sealed", "修订已封存，不能重复复核"
                    )
                if row["status"] == "superseded":
                    raise ProcessingConflict(
                        "revision_superseded", "修订已被新候选替代，不能复核"
                    )
                if row["status"] != "candidate":
                    raise ProcessingConflict(
                        "revision_not_candidate", "当前修订不是候选，不能复核"
                    )
                problem = self._candidate_problem_tx(connection, row)
                if problem:
                    raise ProcessingConflict(
                        "revision_rebuild_required",
                        problem + "。请核对原材料，点击“同步变更”生成新候选并重新复核。",
                    )
                now = utc_now()
                cursor = connection.execute(
                    "UPDATE revisions SET status = 'sealed', sealed = 1, "
                    "reviewer = ?, reviewed_at = ?, confirmation = ?, updated_at = ? "
                    "WHERE revision_id = ? AND status = 'candidate' AND sealed = 0",
                    (
                        reviewer.strip(),
                        now,
                        confirmation_value,
                        now,
                        revision_id,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ProcessingConflict(
                        "revision_state_conflict", "修订状态已变化，无法封存"
                    )
                self._log_operation_tx(
                    connection,
                    "revision.review",
                    row["case_id"],
                    "revision",
                    revision_id,
                    actor,
                    actor_source,
                    detail={"reviewer": reviewer.strip()},
                )
                self._cond.notify_all()
                return {
                    "revision_id": revision_id,
                    "status": "sealed",
                    "sealed": True,
                }

    def get_export(self, case_id, revision="latest", actor=None, actor_source=None):
        # Export is a read/egress path. MVP default: any visible existing case
        # may export a sealed revision; can_edit is not required. Log the action.
        self._case_for_permission(case_id)
        with self.storage.reader() as connection:
            row = self._find_revision_row(connection, case_id, revision)
        if row is None:
            raise ProcessingNotFound("没有可导出的两表修订")
        if row["status"] != "sealed" or int(row["sealed"] or 0) != 1:
            raise ProcessingConflict(
                "revision_not_sealed",
                "当前修订尚未复核封存，不能导出确认版",
            )
        markdown = row["markdown"]
        filename = "%s-%s.md" % (case_id, row["revision_id"])
        with self.storage.transaction() as connection:
            self._log_operation_tx(
                connection,
                "case.export",
                case_id,
                "case",
                case_id,
                actor,
                actor_source,
                detail={"revision_id": row["revision_id"], "filename": filename},
            )
        return {
            "revision_id": row["revision_id"],
            "status": row["status"],
            "markdown": markdown,
            "filename": filename,
        }

    def _case_summary_for_connection(self, connection, case_id):
        job = self._latest_job_for_case(connection, case_id)
        revision = self._find_revision_row(connection, case_id, "latest")
        job_public = (
            self._public_job(dict(job), connection=connection)
            if job is not None
            else None
        )
        return {
            "job": job_public,
            "result": {
                "revision_id": revision["revision_id"],
                "status": revision["status"],
                "sealed": bool(revision["sealed"]),
                "created_at": revision["created_at"],
                "reviewer": revision["reviewer"],
            }
            if revision is not None
            else None,
        }

    def get_case_summary(self, case_id):
        """固定查询契约：单案最新任务与结果摘要（一个连接/事务内完成）。"""
        with self.storage.reader() as connection:
            return self._case_summary_for_connection(connection, case_id)

    def get_case_summaries(self, case_ids):
        """固定查询契约：一页案件在一个只读连接内批量查询摘要。"""
        ordered = []
        for case_id in case_ids or ():
            key = str(case_id)
            if key not in ordered:
                ordered.append(key)
        if not ordered:
            return {}
        with self.storage.reader() as connection:
            return {
                case_id: self._case_summary_for_connection(connection, case_id)
                for case_id in ordered
            }

    def get_case_status(self, case_id):
        """兼容薄包装；新调用方使用 get_case_summary。"""
        return self.get_case_summary(case_id)

    def get_latest_job_for_case(self, case_id):
        with self.storage.reader() as connection:
            job = self._latest_job_for_case(connection, case_id)
            return (
                self._public_job(dict(job), connection=connection)
                if job is not None
                else None
            )

    def get_latest_result_for_case(self, case_id):
        with self.storage.reader() as connection:
            revision = self._find_revision_row(connection, case_id, "latest")
        if revision is None:
            return None
        return {
            "revision_id": revision["revision_id"],
            "status": revision["status"],
            "sealed": bool(revision["sealed"]),
            "created_at": revision["created_at"],
            "reviewer": revision["reviewer"],
        }


_service_lock = threading.RLock()
_service_instance = None
_service_instance_is_default = False
_service_instance_fingerprint = None


def processing_autostart_enabled():
    auto_setting = os.environ.get(
        "CASE_FACT_PROCESSING_AUTOSTART", "1"
    ).strip().lower()
    return auto_setting not in ("0", "false", "no", "off")


def get_processing_service():
    global _service_instance, _service_instance_is_default
    global _service_instance_fingerprint
    with _service_lock:
        current_settings = get_settings()
        fingerprint = current_settings.configuration_fingerprint()
        if (
            _service_instance_is_default
            and _service_instance is not None
            and _service_instance_fingerprint != fingerprint
        ):
            reset_processing_service()
        if _service_instance is None:
            # 不在任意调用点隐式启动 worker；生命周期/测试显式 start_worker。
            _service_instance = ProcessingService(
                start_worker=False, settings=current_settings
            )
            _service_instance_is_default = True
            _service_instance_fingerprint = fingerprint
        return _service_instance


def start_processing_service():
    """应用生命周期启动入口：唯一默认服务 + 按 AUTOSTART 启动 worker。"""
    if not processing_autostart_enabled():
        return None
    service = get_processing_service()
    starter = getattr(service, "start_worker", None)
    if callable(starter):
        starter()
    return service


def get_existing_processing_service():
    """返回已存在的单例（不创建、不产生任何 DB/线程副作用）。"""
    with _service_lock:
        return _service_instance


def get_injected_processing_service():
    """仅返回显式 set_processing_service 注入的实例，不创建默认单例。"""
    with _service_lock:
        if _service_instance is not None and not _service_instance_is_default:
            return _service_instance
        return None


def get_processing_query():
    """构造只读查询层；不实例化可写服务单例，不创建/迁移/恢复 DB。"""
    from .query import ProcessingQuery

    with _service_lock:
        injected = (
            _service_instance
            if _service_instance is not None and not _service_instance_is_default
            else None
        )
        db_path = getattr(injected, "db_path", None) if injected is not None else None
    settings = get_settings()
    return ProcessingQuery(db_path=db_path, settings=settings)


def set_processing_service(service):
    global _service_instance, _service_instance_is_default
    global _service_instance_fingerprint
    with _service_lock:
        _service_instance = service
        _service_instance_is_default = False
        _service_instance_fingerprint = None


def reset_processing_service():
    global _service_instance, _service_instance_is_default
    global _service_instance_fingerprint
    with _service_lock:
        service = _service_instance
        _service_instance = None
        _service_instance_is_default = False
        _service_instance_fingerprint = None
    if service is not None:
        try:
            service.shutdown()
        except Exception:
            pass
