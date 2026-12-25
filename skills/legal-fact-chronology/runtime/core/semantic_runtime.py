"""Semantic reading tasks and constrained draft import.

The model supplies local references and semantic content only. Formal IDs,
foreign keys, source digests and coverage links are assigned by this module.
"""
from __future__ import annotations

import copy
import re
import unicodedata
from decimal import Decimal, InvalidOperation
from pathlib import Path

from .case_runtime import CONTRACT_VERSION, now_iso
from .schema_engine import load_schema, validate_entity
from .store import (canonical_digest, file_lock, file_transaction, read_json, read_jsonl,
                    write_json, write_jsonl)

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "schemas" / "fact-chronology-v2.schema.json"
FORMAL_ID_FIELDS = {"excerpt_id", "person_id", "fact_id", "relation_id", "event_id", "link_id"}
TERMINAL_COVERAGE = {"extracted", "source_only", "duplicate", "out_of_scope", "pending_verification", "unreadable"}
ROOT_FIELDS = {"line_review", "task_id", "excerpts", "persons", "facts", "relations", "coverage",
               "life_events", "event_evidence_links"}
EXCERPT_FIELDS = {"ref", "locator", "literal_text", "verification_status"}
PERSON_FIELDS = {"anonymous_key", "ref", "display_name", "person_type", "identity_namespace", "identity_status", "pending",
                 "name_variants", "roles", "identity_basis", "confirmed_by", "confirmed_at", "reuse_person_id"}
FACT_FIELDS = {"ref", "statement", "person_refs", "source_excerpt_refs", "time_text", "sort_time",
               "sort_time_end", "time_precision", "time_role", "presentation", "presentation_reason",
               "event_group", "direct_content", "cannot_infer", "identifiers",
               "action", "object", "amount", "quantity", "attribution", "evidence_form",
               "content_nature", "proof_scope", "reading_status", "dispute_status", "lifecycle_status"}
RELATION_FIELDS = {"ref", "from_ref", "to_ref", "relation_type", "basis", "review_status",
                   "source_excerpt_refs", "confirmed_by", "confirmed_at"}
COVERAGE_FIELDS = {"status", "reason_code", "reason", "expected_item_count", "resolved_item_count", "items"}
COVERAGE_ITEM_FIELDS = {"ref", "parent_ref", "locator", "source_excerpt_refs", "source_form", "status",
                        "fact_refs", "pending_fields", "reason_code", "reason"}
LIFE_EVENT_FIELDS = {"ref", "summary", "time_text", "sort_time", "sort_time_end", "time_precision",
                     "time_role", "participant_refs", "action", "object", "amount", "quantity", "place",
                     "context", "claim_status", "source_refs", "gaps", "presentation"}
EVENT_LINK_FIELDS = {"ref", "event_ref", "fact_ref", "relation", "basis", "inference_basis",
                     "source_excerpt_refs", "review_status"}
IDENTIFIER_KINDS = {"receipt_number", "invoice_number", "voucher_number", "document_number",
                    "account_number", "social_credit_code", "other"}
VARIANT_KINDS = {"alias", "former_name", "nickname", "wechat_id", "platform_handle",
                 "account_display_name", "other"}
SOURCE_FORMS = {"printed", "handwritten", "photograph", "screenshot", "mixed", "unknown"}
LIFE_RELATIONS = {"direct_support", "indirect_support", "contradicts", "context", "asserts", "insufficient"}
CLAIM_STATUSES = {"alleged", "admitted", "partially_corroborated", "corroborated", "contested", "inferred", "unverified"}
HIGH_RISK_FIELDS = {"金额", "日期", "编号", "账号", "姓名", "签章", "手写"}


def _editable_revision(revision: Path) -> Path:
    revision = Path(revision)
    if not revision.is_dir():
        raise FileNotFoundError(revision)
    manifest = read_json(revision / "manifest.json", {})
    if manifest.get("finalized"):
        raise ValueError("已封存修订只读；请创建新修订")
    if manifest.get("revision_status") == "abandoned":
        raise ValueError("已放弃修订只读；请创建新修订")
    return revision


def generate_semantic_tasks(revision: Path) -> Path:
    revision = _editable_revision(revision)
    with file_lock(revision.parents[1] / "batch.lock"):
        blocks = read_jsonl(revision / "blocks.jsonl", [])
        coverage = {e.get("block_id"): e for e in read_json(revision / "coverage.json", {"entries": []}).get("entries", [])}
        materials = {m.get("material_id"): m for m in read_json(revision / "materials.json", [])}
        tasks = []
        for index, block in enumerate(blocks):
            block_id = block["block_id"]
            entry = coverage.get(block_id, {})
            status = entry.get("status", "pending")
            source_review = status in {"pending_verification", "unreadable"}
            material = materials.get(block.get("material_id"), {})
            tasks.append({
                "contract_version": CONTRACT_VERSION,
                "task_id": f"ST-{block_id}", "material_id": block.get("material_id"),
                "block_id": block_id, "locator": block.get("locator"),
                "material_name": material.get("name"), "task_status": "source_review_required" if source_review else "ready_for_extraction",
                "coverage_status": status, "review_reason": entry.get("reason"),
                "coverage_item_ids": [i.get("item_id") for i in entry.get("items", [])],
                "expected_item_count": entry.get("expected_item_count"),
                "resolved_item_count": entry.get("resolved_item_count", 0),
                "source_text": block.get("text", ""),
                "previous_block_id": blocks[index - 1]["block_id"] if index > 0 else None,
                "previous_context": blocks[index - 1].get("text", "")[-1000:] if index > 0 else "",
                "next_block_id": blocks[index + 1]["block_id"] if index < len(blocks) - 1 else None,
                "next_context": blocks[index + 1].get("text", "")[:1000] if index < len(blocks) - 1 else "",
                "source_digest": canonical_digest({"material_id": block.get("material_id"), "block_id": block_id,
                                                    "locator": block.get("locator"), "text": block.get("text", "")}),
                "draft_requirements": [
                    "逐页逐张登记页内事项（逐张收据／回单／发票，同编号重复单独登记）",
                    "逐字摘录", "原子命题提炼", "时间角色（文书日期／发生／生效／期限／记录／未知）", "展示角色",
                    "证据事实保留 direct_content 与 cannot_infer 证据限度",
                    "结构化 amount／quantity／日期／identifiers（裸值）与账号归属（不适用留空）",
                    "object 仅描述性文本，不替代精确 identifier",
                    "账号陈述绑定 actor_person_refs（账号人物分型）", "人物名称变体按 variant_kind 分型并保留来源",
                    "同编号重复候选核对", "待核/手写/照片/低清默认待核分支，不默认确定态",
                    "生活事实/待证事件先登记为待证命题并建立事件—证据映射，不宣称已证明发生",
                    "覆盖处置理由与待核保留",
                ],
            })
        path = revision / "semantic_tasks.jsonl"
        write_jsonl(path, tasks)
        return path


def _next_id(rows: list[dict], field: str, prefix: str, width: int) -> str:
    numbers = []
    for row in rows:
        match = re.fullmatch(rf"{prefix}(\d+)", str(row.get(field, "")))
        if match:
            numbers.append(int(match.group(1)))
    return f"{prefix}{max(numbers, default=0) + 1:0{width}d}"


def _normalize_literal(value: str) -> str:
    return re.sub(r"\s+", "", value or "")


def _source_refs(items: list[dict], label: str) -> None:
    for item in items:
        if not item.get("source_excerpt_refs"):
            raise ValueError(f"{label} 缺少 source_excerpt_refs")


def _require_original_verification(revision: Path, material: dict, locator: str) -> None:
    reference = material.get("verification_ref")
    if not reference:
        raise ValueError(f"{material.get('material_id')} 缺少核读记录，不得标记 original_checked")
    record = read_json(revision.parents[3] / reference, {})
    if record.get("original_sha256") and record["original_sha256"] != material.get("original_sha256"):
        raise ValueError("核读记录与原件摘要不一致")
    checked = set()
    for value in record.get("verified_pages", []):
        if isinstance(value, dict):
            if value.get("status") == "checked":
                checked.add(value.get("page"))
        else:
            checked.add(value)
    match = re.search(r"PDF页序\s+P(\d+)", locator or "", re.I)
    if match and int(match.group(1)) not in checked:
        raise ValueError(f"第 {int(match.group(1))} 页缺少有效核读记录")
    page = int(match.group(1)) if match else None
    fields = record.get("fields", record.get("records", []))
    for required in record.get("required_fields", []):
        candidates = [f for f in fields if f.get("field") == required
                      and (page is None or f.get("page") in {None, page})]
        if not candidates or not any(f.get("status") in {"source_matched", "corrected_after_visual_review"}
                                     for f in candidates):
            raise ValueError(f"关键字段 {required} 缺少有效核读")
    if any(f.get("status") == "unresolved" and (page is None or f.get("page") in {None, page})
           for f in fields):
        raise ValueError("核读记录仍存在未解决字段")
    for field in fields:
        if page is not None and field.get("page") not in {None, page}:
            continue
        first, second = field.get("first_read"), field.get("second_read")
        if first is not None and second is not None and _nfkc(first) != _nfkc(second) \
                and field.get("status") != "unresolved":
            raise ValueError(f"关键字段 {field.get('field', '')} 二次核读不一致且未裁决，不得标记 original_checked")
        if first is not None and second is not None:
            first_method = str(field.get("first_method") or "").strip()
            second_method = str(field.get("second_method") or "").strip()
            if not first_method or not second_method or first_method.casefold() == second_method.casefold():
                raise ValueError(f"关键字段 {field.get('field', '')} 双读方法缺失或相同，须记录两种独立核验方法")
        if field.get("agree") is False and field.get("status") != "unresolved":
            raise ValueError(f"关键字段 {field.get('field', '')} 双读未达成一致且未裁决，不得标记 original_checked")


def _require_field_level_verification(revision: Path, material: dict, locator: str) -> None:
    """Handwritten/photograph extracted items require field-level verification records."""
    reference = material.get("verification_ref")
    if not reference:
        raise ValueError("手写/照片事项缺少字段级核验记录，不得标记 extracted")
    record = read_json(revision.parents[3] / reference, {})
    if record.get("original_sha256") and record["original_sha256"] != material.get("original_sha256"):
        raise ValueError("核读记录与原件摘要不一致")
    match = re.search(r"PDF页序\s+P(\d+)", locator or "", re.I)
    page = int(match.group(1)) if match else None
    fields = record.get("fields", record.get("records", []))
    page_fields = [f for f in fields if page is None or f.get("page") in {None, page}]
    if not page_fields:
        raise ValueError("手写/照片事项缺少字段级核验记录，不得标记 extracted")
    if any(f.get("status") == "unresolved" for f in page_fields):
        raise ValueError("手写/照片事项字段核验仍未解决，不得标记 extracted")
    for field in page_fields:
        first, second = field.get("first_read"), field.get("second_read")
        if first is not None and second is not None and _nfkc(first) != _nfkc(second) \
                and field.get("status") != "unresolved":
            raise ValueError(f"关键字段 {field.get('field', '')} 二次核读不一致且未裁决，不得标记 extracted")
        if first is not None and second is not None:
            first_method = str(field.get("first_method") or "").strip()
            second_method = str(field.get("second_method") or "").strip()
            if not first_method or not second_method or first_method.casefold() == second_method.casefold():
                raise ValueError(f"关键字段 {field.get('field', '')} 双读方法缺失或相同，须记录两种独立核验方法")
        if field.get("agree") is False and field.get("status") != "unresolved":
            raise ValueError(f"关键字段 {field.get('field', '')} 双读未达成一致且未裁决，不得标记 extracted")


def _reject_unknown(row: dict, allowed: set[str], label: str) -> None:
    unknown = set(row) - allowed
    if unknown:
        raise ValueError(f"{label} 含未知字段: {sorted(unknown)}")


_CN_DIGITS = {
    "零": 0, "〇": 0, "壹": 1, "一": 1, "贰": 2, "二": 2, "叁": 3, "三": 3,
    "肆": 4, "四": 4, "伍": 5, "五": 5, "陆": 6, "六": 6, "柒": 7, "七": 7,
    "捌": 8, "八": 8, "玖": 9, "九": 9,
}
_CN_SMALL_UNITS = {"拾": 10, "十": 10, "佰": 100, "百": 100, "仟": 1000, "千": 1000}
_UPPER_AMOUNT_RE = re.compile(
    r"(?:人民币)?(?P<upper>[零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿]+)[元圆]"
    r"(?:(?P<jiao>[零〇壹贰叁肆伍陆柒捌玖])角)?"
    r"(?:(?P<fen_zero>[零〇])?(?P<fen>[零〇壹贰叁肆伍陆柒捌玖])分)?[整正]?"
)
_LOWER_AMOUNT_UNIT_RE = re.compile(
    r"(?<![\d.])(?P<num>\d[\d,]*(?:\.\d+)?)\s*(?P<unit>万元|元|美元|港元|欧元)"
)
_LOWER_AMOUNT_CUR_RE = re.compile(
    r"(?P<cur>CNY|RMB|¥|￥)\s*(?P<num>\d[\d,]*(?:\.\d+)?)"
)
_QUANTITY_RE = re.compile(
    r"(?<![\d.])\d+(?:\.\d+)?\s*(?:件|份|张|套|台|条|个(?!点|月)|千克|公斤|吨|平方米|平方|亩|股|"
    r"千瓦时|千瓦|千伏安|kWh|度|人)"
)
_EXPLICIT_DATE_RE = re.compile(r"(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?")
_IDENTIFIER_RE = re.compile(
    r"(?:编号|号码|票号|凭证号|流水号|客户号|回单编号|回单号|发票号码|发票号|收据编号|收据号|"
    r"单据编号|单号|账号|卡号|微信号|纳税人识别号|统一社会信用代码|No\.?|NO\.?)"
    r"\s*[：:#为]?\s*([A-Za-z0-9][A-Za-z0-9_-]{2,})"
)
_PENDING_AMOUNT_MARKERS = {"contested"}


def _nfkc(value) -> str:
    return unicodedata.normalize("NFKC", str(value or ""))


def _parse_cn_integer(text: str) -> int:
    total = 0
    section = 0
    number = 0
    for char in text:
        if char in _CN_DIGITS:
            number = _CN_DIGITS[char]
        elif char in _CN_SMALL_UNITS:
            section += (number if number else 1) * _CN_SMALL_UNITS[char]
            number = 0
        elif char == "万":
            total += (section + number) * 10000
            section = 0
            number = 0
        elif char == "亿":
            total = (total + section + number) * 100000000
            section = 0
            number = 0
    return total + section + number


def parse_chinese_amount_mentions(text: str) -> list[tuple[Decimal, str]]:
    """Parse Chinese uppercase currency amounts; return (value, matched_text)."""
    normalized = _nfkc(text)
    results: list[tuple[Decimal, str]] = []
    for match in _UPPER_AMOUNT_RE.finditer(normalized):
        integer_text = match.group("upper")
        jiao = _CN_DIGITS.get(match.group("jiao") or "", 0)
        fen = _CN_DIGITS.get(match.group("fen") or "", 0)
        value = Decimal(_parse_cn_integer(integer_text)) + Decimal(jiao) / 10 + Decimal(fen) / 100
        results.append((value, match.group(0)))
    return results


def extract_lower_amount_mentions(text: str) -> list[tuple[Decimal, str]]:
    """Extract lowercase Arabic currency amounts as (Decimal, matched_text)."""
    normalized = _nfkc(text)
    results: list[tuple[Decimal, str]] = []
    for match in _LOWER_AMOUNT_UNIT_RE.finditer(normalized):
        try:
            value = Decimal(match.group("num").replace(",", ""))
        except InvalidOperation:
            continue
        if match.group("unit") == "万元":
            value *= 10000
        results.append((value, match.group(0)))
    for match in _LOWER_AMOUNT_CUR_RE.finditer(normalized):
        try:
            value = Decimal(match.group("num").replace(",", ""))
        except InvalidOperation:
            continue
        results.append((value, match.group(0)))
    return results


def detect_amount_conflicts(texts: list[str]) -> list[dict]:
    """Detect lowercase/uppercase Chinese amount conflicts without guessing or fixing.

    Comparisons are scoped to the same sentence/clause segment so that two
    unrelated amounts in separate clauses are not cross-associated as a
    spurious upper/lower conflict.
    """
    combined = _nfkc("\n".join(str(t or "") for t in texts))
    conflicts: list[dict] = []
    for segment in re.split(r"[；;。\n]+", combined):
        if not segment.strip():
            continue
        uppers = parse_chinese_amount_mentions(segment)
        lowers = extract_lower_amount_mentions(segment)
        if not uppers or not lowers:
            continue
        for upper_value, upper_text in uppers:
            if not any(abs(upper_value - lower_value) <= Decimal("0.005") for lower_value, _ in lowers):
                conflicts.append({
                    "type": "upper_lower_amount_conflict",
                    "upper_text": upper_text,
                    "upper_value": format(upper_value.normalize(), "f"),
                    "lower_texts": [text for _, text in lowers],
                    "lower_values": [format(value.normalize(), "f") for value, _ in lowers],
                })
    return conflicts


def _is_pending_fact(fact: dict) -> bool:
    return (fact.get("dispute_status") in _PENDING_AMOUNT_MARKERS
            or fact.get("reading_status") == "unresolved"
            or fact.get("proof_scope") == "underlying_fact_pending")


def _decimal_from_value(value) -> Decimal | None:
    if not isinstance(value, dict):
        return None
    raw = value.get("value")
    if not isinstance(raw, str) or not re.fullmatch(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?", raw):
        return None
    try:
        return Decimal(raw)
    except InvalidOperation:
        return None


def _date_components(text: str) -> list[tuple[int, int, int]]:
    return [(int(y), int(m), int(d)) for y, m, d in _EXPLICIT_DATE_RE.findall(_nfkc(text))]


def structured_field_issues(statement: str, literal_texts: list[str], fact: dict) -> list[str]:
    """Conditional required structured-field checks (CT-02/CT-03).

    Returns stable, localized Chinese issue strings.  Callers decide whether an
    issue is a draft-import error, a validation error or a partial-condition warning.
    """
    text = _nfkc("\n".join([str(statement or "")] + [str(t or "") for t in literal_texts]))
    issues: list[str] = []
    pending = _is_pending_fact(fact)

    uppers = parse_chinese_amount_mentions(text)
    lowers = extract_lower_amount_mentions(text)
    amount_probe = re.sub(
        r"(?:金额|价税合计|小写|大写)[^\d\n；;。]{0,12}(?:待核|无法|不详|未显示|不适用)", "", text)
    amount_keyword_value = bool(re.search(
        r"(?:金额|价税合计|小写|大写)[^\d\n]{0,12}\d[\d,]*(?:\.\d+)?", amount_probe))
    has_amount_text = bool(uppers or lowers or amount_keyword_value)
    amount = fact.get("amount")
    if has_amount_text and amount in (None, {}, ""):
        issues.append("缺少结构化 amount（文本含金额关键值）")
    conflicts = detect_amount_conflicts([text])
    if conflicts and not pending:
        detail = conflicts[0]
        issues.append(
            f"金额小写与大写冲突（大写 {detail['upper_text']} vs 小写 {'/'.join(detail['lower_texts'])}），须标 contested／待核"
        )
    if amount not in (None, {}, ""):
        value = _decimal_from_value(amount)
        if value is None:
            issues.append("amount 结构非法：value 必须为十进制字符串并附 currency/unit")
        else:
            if lowers and not pending and not any(abs(value - lower_value) <= Decimal("0.005")
                                                  for lower_value, _ in lowers):
                issues.append("结构化 amount 与原文小写金额不一致，须修复或标待核")
            if uppers and not pending and not any(abs(value - upper_value) <= Decimal("0.005")
                                                  for upper_value, _ in uppers):
                issues.append("结构化 amount 与中文大写金额不一致，须修复或标待核")
            if not (str(amount.get("currency") or "").strip() or str(amount.get("unit") or "").strip()):
                issues.append("amount 缺少 currency/unit")

    has_quantity_text = bool(_QUANTITY_RE.search(text))
    quantity = fact.get("quantity")
    if has_quantity_text and quantity in (None, {}, ""):
        issues.append("缺少结构化 quantity（文本含数量关键值）")
    if quantity not in (None, {}, ""):
        if _decimal_from_value(quantity) is None:
            issues.append("quantity 结构非法：value 必须为十进制字符串并附 unit")
        elif not str(quantity.get("unit") or "").strip():
            issues.append("quantity 缺少 unit")

    dates = _date_components(text)
    if dates:
        time_text = _nfkc(fact.get("time_text") or "")
        time_components = set(_date_components(time_text))
        missing = not time_components or any(component not in time_components for component in dates)
        if missing or fact.get("time_precision") == "unknown" or not time_text.strip() or "待核" in time_text:
            issues.append("缺少结构化日期时间（time_text/time_precision 与原文显式日期不一致）")
        elif fact.get("time_precision") == "exact" and fact.get("reading_status") != "unresolved" \
                and not str(fact.get("sort_time") or "").strip():
            issues.append("显式日期缺少结构化 sort_time（或应标时间待核）")

    identifiers = _IDENTIFIER_RE.findall(text)
    identifier_entries = fact.get("identifiers")
    attribution = fact.get("attribution") if isinstance(fact.get("attribution"), dict) else {}
    if identifier_entries not in (None, []):
        if not isinstance(identifier_entries, list):
            issues.append("identifiers 必须为数组")
        else:
            norm_text = _normalize_literal(text).casefold()
            for entry in identifier_entries:
                if not isinstance(entry, dict):
                    issues.append("identifiers 条目必须为对象")
                    continue
                kind = entry.get("kind")
                value = str(entry.get("value") or "").strip()
                if kind not in IDENTIFIER_KINDS:
                    issues.append(f"identifiers.kind 非法: {kind}")
                if not value:
                    issues.append("identifiers.value 不能为空")
                    continue
                if _normalize_literal(_nfkc(value)).casefold() not in norm_text:
                    issues.append(f"identifiers.value 未命中原文（{value}），须为规范化裸值")
                raw_text = entry.get("raw_text")
                if raw_text and _normalize_literal(_nfkc(raw_text)).casefold() not in norm_text:
                    issues.append(f"identifiers.raw_text 未命中原文（{raw_text}）")
    elif identifiers:
        object_value = str(fact.get("object") or "").strip()
        account_label = str(attribution.get("account_label") or "").strip()
        if not object_value and not account_label:
            issues.append(f"缺少结构化 object 或 identifiers（编号／账号关键值：{identifiers[0]}）")
        elif object_value:
            normalized_object = _nfkc(object_value).strip().casefold()
            bare_values = {_nfkc(value).strip().casefold() for value in identifiers}
            if normalized_object not in bare_values:
                issues.append(
                    f"object 不能替代精确 identifier（请使用 identifiers 裸值；关键值：{identifiers[0]}）"
                )
    issues.extend(time_field_issues(fact))
    issues.extend(semantic_field_issues(fact))
    absence = absence_only_issue(statement)
    if absence:
        issues.append(absence)
    return issues


def time_field_issues(fact: dict) -> list[str]:
    """Deterministic time-semantics invariants (SC-2026-005)."""
    issues: list[str] = []
    precision = fact.get("time_precision")
    role = fact.get("time_role")
    sort_time = str(fact.get("sort_time") or "").strip()
    sort_time_end = str(fact.get("sort_time_end") or "").strip()
    time_text = _nfkc(fact.get("time_text") or "")
    if precision in {"unknown", "relative"} and (sort_time or sort_time_end):
        issues.append("时间精度 unknown/relative 时 sort_time/sort_time_end 必须为空（禁止虚构绝对时间）")
    if precision == "range":
        if bool(sort_time) != bool(sort_time_end):
            issues.append("范围时间须同时提供 sort_time 与 sort_time_end")
    elif precision not in {"unknown", "relative"} and sort_time_end:
        issues.append("仅 time_precision=range 允许填写 sort_time_end")
    if role == "unknown" and sort_time:
        issues.append("time_role=unknown 时不得填写 sort_time")
    if re.search(r"待核|未显示|未载明|不详", time_text) and (sort_time or sort_time_end):
        issues.append("time_text 待核/未载明时不得虚构 sort_time")
    if precision == "exact" and len(set(_date_components(time_text))) > 1:
        issues.append("time_text 含多个日期，须拆分事实或使用 time_precision=range")
    if precision == "range":
        start = normalize_date_value(sort_time)
        end = normalize_date_value(sort_time_end)
        if start and end and start > end:
            issues.append("范围时间起点晚于终点")
    return issues


def normalize_date_value(value) -> str | None:
    match = re.search(r"(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})", _nfkc(value or ""))
    if not match:
        return None
    y, m, d = (int(x) for x in match.groups())
    return f"{y:04d}-{m:02d}-{d:02d}"


def absence_only_issue(statement: str) -> str | None:
    """Third-party empty/not-publicized fields must not be extracted as atomic facts."""
    text = str(statement or "")
    if not re.search(r"暂无[^。；;]*信息|企业选择不公示|不公示", text):
        return None
    if re.search(r"\d", text):
        return None
    if re.search(r"签订|支付|交付|回单|发票号码|成立|变更|许可|出资额|租金|租金|社保|参保", text):
        # Mixed substantive content or substantive-template wording; only pure empty fields are blocked.
        if not re.fullmatch(r".*(?:暂无[^。；;]*信息|企业选择不公示|不公示)[。；;\s]*", text):
            return None
    if re.fullmatch(r".*(?:暂无[^。；;]*信息|企业选择不公示|不公示)[。；;\s]*", text):
        return "暂无/不公示空栏不应提取为原子事实，请按 source_only/out_of_scope 登记事项"
    return None


def semantic_field_issues(fact: dict) -> list[str]:
    """Deterministic state/proof-scope/attribution invariants (not semantic truth)."""
    issues: list[str] = []
    reading = fact.get("reading_status")
    proof_scope = fact.get("proof_scope")
    if reading == "unresolved" and proof_scope != "underlying_fact_pending":
        issues.append("reading_status=unresolved 时 proof_scope 必须为 underlying_fact_pending")
    attribution = fact.get("attribution") if isinstance(fact.get("attribution"), dict) else {}
    kind = attribution.get("kind")
    if kind == "material_record" and proof_scope in {
            "event_recorded", "bilateral_confirmation_appearance", "court_found"}:
        issues.append("attribution.kind=material_record 不能直接证明事件发生/到账等（proof_scope 过高）")
    if kind in {"person_statement", "account_statement"} and proof_scope == "event_recorded":
        issues.append("陈述/账号陈述不能直接证明事件发生（proof_scope=event_recorded 不适用）")
    if kind == "court_finding" and proof_scope != "court_found":
        issues.append("court_finding 必须使用 proof_scope=court_found")
    return issues


def extract_document_numbers(text: str) -> set[str]:
    normalized = _nfkc(text)
    return {match.group(1) for match in _IDENTIFIER_RE.finditer(normalized)}


def grouped_receipt_item_issue(locator: str, reason: str) -> str | None:
    text = f"{locator or ''} {reason or ''}"
    if re.search(r"照片组|照片多张|多张收据|收据照片多张|手写收据照片多张|多张照片|一组照片|多张手写收据|笔记本照片多张", text):
        return "不得以照片组／多张照片合并多个单据事项，须逐张建项并记录可见编号或照片序号"
    return None


def page_item_number_closure_issues(block_text: str, items: list[dict], excerpts_by_id: dict[str, dict],
                                    facts_by_id: dict[str, dict] | None = None) -> list[str]:
    """Deterministic closure: document numbers visible in block text must appear in some coverage item/fact."""
    numbers = extract_document_numbers(block_text)
    if not numbers:
        return []
    corpus_parts: list[str] = []
    for item in items:
        corpus_parts.extend([str(item.get("locator") or ""), str(item.get("reason") or "")])
        for qid in item.get("source_excerpt_ids", []) or []:
            corpus_parts.append(str((excerpts_by_id.get(qid) or {}).get("literal_text") or ""))
        for fid in item.get("fact_ids", []) or []:
            fact = (facts_by_id or {}).get(fid) or {}
            corpus_parts.append(str(fact.get("statement") or ""))
            for entry in fact.get("identifiers", []) or []:
                if isinstance(entry, dict):
                    corpus_parts.extend([str(entry.get("value") or ""), str(entry.get("raw_text") or "")])
    corpus = _normalize_literal("\n".join(corpus_parts)).casefold()
    missing = sorted(n for n in numbers if _normalize_literal(_nfkc(n)).casefold() not in corpus)
    return [f"页内事项编号未逐张闭合: 缺少编号 {n}" for n in missing]


def duplicate_number_candidates(facts: list[dict], excerpts: dict[str, dict],
                                relations: list[dict]) -> list[dict]:
    """Suggest candidate pairs sharing a document number across blocks/pages."""
    confirmed: set[tuple[str, str]] = set()
    for relation in relations:
        if relation.get("relation_type") == "duplicates" and relation.get("review_status") in ("confirmed", "rejected"):
            pair = tuple(sorted((str(relation.get("from_id")), str(relation.get("to_id")))))
            confirmed.add(pair)
    fact_numbers: dict[str, set[str]] = {}
    for fact in facts:
        if fact.get("lifecycle_status") == "retracted":
            continue
        numbers = extract_document_numbers(fact.get("statement", ""))
        numbers.update(x["value"] for x in fact.get("identifiers") or [] if x.get("kind") == "receipt_number")
        for qid in fact.get("source_excerpt_ids", []) or []:
            excerpt = excerpts.get(qid)
            if excerpt:
                numbers |= extract_document_numbers(excerpt.get("literal_text", ""))
        if numbers:
            fact_numbers[fact["fact_id"]] = numbers
    candidates = []
    fact_list = sorted(fact_numbers)
    for i, left in enumerate(fact_list):
        for right in fact_list[i + 1:]:
            shared = fact_numbers[left] & fact_numbers[right]
            if not shared or tuple(sorted((left, right))) in confirmed:
                continue
            left_fact = next(f for f in facts if f["fact_id"] == left)
            right_fact = next(f for f in facts if f["fact_id"] == right)
            if (set(left_fact.get("block_ids", [])) == set(right_fact.get("block_ids", []))
                    and set(left_fact.get("source_excerpt_ids", [])) == set(right_fact.get("source_excerpt_ids", []))):
                continue
            candidates.append({"from_id": left, "to_id": right, "numbers": sorted(shared),
                               "reason": "同编号重复候选，须正式复核确认"})
    return candidates


def life_event_status_issues(event: dict, links: list[dict], facts_by_id: dict[str, dict]) -> list[str]:
    """Check LifeEvent.claim_status against its evidence links (type/state consistency, not truth)."""
    issues: list[str] = []
    active_links = [l for l in links if l.get("review_status") != "rejected"]
    event_id = event.get("event_id")
    status = event.get("claim_status")
    relations = {l.get("relation") for l in active_links}
    if "direct_support" in relations:
        for link in active_links:
            if link.get("relation") != "direct_support":
                continue
            fact = facts_by_id.get(link.get("fact_id"), {})
            if fact.get("proof_scope") in {"statement_made", "account_statement", "underlying_fact_pending"} \
                    or fact.get("reading_status") == "unresolved":
                issues.append(f"{event_id}: {link.get('fact_id')} 仅为陈述/待核事实，不能 direct_support 事件发生")
    for link in active_links:
        if link.get("relation") == "indirect_support" and not str(link.get("inference_basis") or "").strip():
            issues.append(f"{event_id}: 间接支持 {link.get('link_id')} 缺少 inference_basis")
    if "contradicts" in relations and status in {"corroborated", "admitted"}:
        issues.append(f"{event_id}: 存在矛盾证据时 claim_status 不得为 {status}")
    if not ({"direct_support", "indirect_support"} & relations) \
            and status in {"partially_corroborated", "corroborated", "admitted"}:
        issues.append(f"{event_id}: 缺少直接/间接支持证据时 claim_status 不得为 {status}")
    if "direct_support" not in relations and status == "corroborated":
        indirect_facts = {l.get("fact_id") for l in active_links if l.get("relation") == "indirect_support"}
        if len(indirect_facts) < 2:
            issues.append(f"{event_id}: claim_status=corroborated 需直接支持或多源间接支持")
    return issues


def review_relation(revision: Path, relation_id: str, decision: str, reviewer: str, basis: str) -> dict:
    """Formal batch-level relation confirmation/rejection (no manual JSON edits)."""
    if decision not in {"confirmed", "rejected"} or not reviewer.strip() or not basis.strip():
        raise ValueError("关系复核须明确 confirmed／rejected、复核人和依据")
    revision = _editable_revision(revision)
    with file_lock(revision.parents[1] / "batch.lock"):
        relations = read_jsonl(revision / "relations.jsonl", [])
        relation = next((r for r in relations if r.get("relation_id") == relation_id), None)
        if not relation:
            raise ValueError(f"关系不存在: {relation_id}")
        relation.update({"review_status": decision, "basis": basis.strip(),
                         "confirmed_by": reviewer.strip(), "confirmed_at": now_iso()})
        schema = load_schema(SCHEMA_PATH)
        errors = validate_entity("relation", relation, schema, relation_id)
        if errors:
            raise ValueError("；".join(errors))
        report_paths = list(revision.glob("*案情大事记.md"))
        names = ("relations.jsonl", "content_review.json", "chronology.json",
                 "validation.json", "run_summary.json", "manifest.json")
        transaction_paths = [revision / name for name in names] + report_paths
        case_root = revision.parents[3]
        manifest_path = revision / "manifest.json"
        manifest = read_json(manifest_path, {})
        manifest_changed = False
        if manifest:
            if manifest.get("revision_status") == "failed":
                manifest["revision_status"] = "prepared"
                manifest_changed = True
            if manifest.get("content_review_status") != "pending":
                manifest["content_review_status"] = "pending"
                manifest_changed = True
            if manifest.get("content_reviewer") is not None:
                manifest["content_reviewer"] = None
                manifest_changed = True
        with file_transaction(case_root, revision.parents[1], "review_relation", transaction_paths):
            write_jsonl(revision / "relations.jsonl", relations)
            for name in ("content_review.json", "chronology.json",
                         "validation.json", "run_summary.json"):
                path = revision / name
                if path.exists():
                    path.unlink()
            if manifest_changed and manifest:
                write_json(manifest_path, manifest)
            for path in report_paths:
                path.unlink()
        return relation


def _draft_digest(task_id: str, draft: dict) -> str:
    return canonical_digest({"task_id": task_id, "draft": draft})


def _binding_key(binding: dict) -> tuple[str, str, str]:
    return binding["task_id"], binding["entity_type"], binding["local_ref"]


def _make_binding(revision: Path, task: dict, digest: str, entity_type: str,
                  local_ref: str, entity: dict, id_field: str) -> dict:
    return {"contract_version": CONTRACT_VERSION, "revision_id": revision.name,
            "task_id": task["task_id"], "source_digest": task["source_digest"],
            "draft_digest": digest, "entity_type": entity_type, "local_ref": local_ref,
            "formal_id": entity[id_field], "entity_digest": canonical_digest(entity)}


def check_account(person):
    if "anonymous_key" not in person:
        return
    key = person["anonymous_key"]
    if (person.get("person_type") != "account" or person.get("identity_status") != "unresolved"
            or not isinstance(key, dict) or set(key) != {"start_page", "end_page", "side"}
            or type(key["start_page"]) is not int or type(key["end_page"]) is not int
            or not 0 < key["start_page"] <= key["end_page"] or key["side"] not in ("left", "right")):
        raise ValueError("anonymous_key 仅限未解析账号，须有有效页段和方向")


def check_lines(draft, text, locator):
    rows = draft.get("line_review")
    if rows is None and "PDF页序" not in (locator or "") and not re.search(r"\b(?:TL|TR|BL|BR)\b", text):
        return
    lines = {i: t.strip() for i, t in enumerate(text.splitlines(), 1) if t.strip()}
    if not isinstance(rows, list) or [r.get("line") for r in rows] != list(lines):
        raise ValueError("line_review 须按序覆盖每一非空转写行")
    persons = {r["ref"]: r for r in draft.get("persons", [])}
    facts = {r["ref"]: r for r in draft.get("facts", [])}
    quotes = {r["ref"]: r for r in draft.get("excerpts", [])}
    items = {r.get("ref"): r for r in draft.get("coverage", {}).get("items", [])}
    used = {ref for r in rows for ref in r.get("item_refs", [])}
    if set(items) - used:
        raise ValueError("事项未回指转写行")
    if set(facts) - {ref for i in items.values() for ref in i.get("fact_refs", [])}:
        raise ValueError("事实未回指事项")
    panels = {r.get("panel") for r in rows}
    if panels & {"TL", "TR", "BL", "BR"} and panels != {"TL", "TR", "BL", "BR"}:
        raise ValueError("拼图须完整核读四个面板，空白面板应显式登记")
    if not panels <= {"TL", "TR", "BL", "BR", "FULL"}:
        raise ValueError("面板方位非法")
    for row in rows:
        n, panel = row["line"], row["panel"]
        line = lines[n]
        marks = re.findall(r"\b(?:TL|TR|BL|BR)\b", line)
        if marks and panel not in marks:
            raise ValueError(f"第{n}行面板不符")
        refs = row.get("item_refs", [])
        if not refs:
            if row.get("kind") not in ("header", "blank_panel", "footer") or not str(row.get("reason") or "").strip():
                raise ValueError(f"第{n}行未建项或未解释")
            continue
        for ref in refs:
            item = items.get(ref)
            if not item:
                raise ValueError(f"第{n}行事项悬空")
            qs = [q for q in item.get("source_excerpt_refs", []) if q in quotes
                  and quotes[q].get("literal_text") and (quotes[q]["literal_text"] in line
                  or line in quotes[q]["literal_text"])]
            if not qs:
                raise ValueError(f"第{n}行无对应原文")
            linked = [facts[f] for f in item.get("fact_refs", []) if f in facts
                      and set(facts[f].get("source_excerpt_refs", [])) & set(qs)]
            if item.get("status") == "extracted" and not linked:
                raise ValueError(f"第{n}行未关联对应事实")
            if not linked and not str(item.get("reason") or "").strip():
                raise ValueError(f"第{n}行未说明不建事实的依据")
            if row.get("kind") in ("chat", "voice") or "左白" in line or "右绿" in line:
                side = row.get("side")
                if side == "unknown" and item.get("status") == "pending_verification":
                    continue
                actor = row.get("actor_ref")
                tag = "语音条" if row.get("kind") == "voice" or "语音" in line else "消息"
                if (side not in ("左白", "右绿") or actor not in persons or
                        (("左白" in line) != ("右绿" in line) and side not in line)
                        or not any(all(v in quotes[q]["locator"] for v in (panel, side, tag))
                                   and re.search(r"\d{1,2}[:：]\d{2}|时间未知|无时间戳", quotes[q]["locator"]) for q in qs)):
                    raise ValueError(f"第{n}行须绑定面板、气泡或语音条及时间")
                key = persons[actor].get("anonymous_key")
                if key and key["side"] != ("left" if side == "左白" else "right"):
                    raise ValueError("匿名账号方向冲突")
                for fact in linked:
                    attr = fact.get("attribution") or {}
                    if attr.get("kind") in ("account_statement", "person_statement") and attr.get("actor_person_refs") != [actor]:
                        raise ValueError(f"第{n}行陈述者不符")
        names = row.get("names", [])
        if re.search("投资人|股东|董事|监事|高管", line) and not names and not row.get("name_review_reason"):
            raise ValueError(f"第{n}行须逐人登记变更前后姓名或说明无姓名依据")
        for name in names:
            if not name or name not in line or not any(p.get("display_name") == name for p in persons.values()):
                raise ValueError(f"第{n}行姓名未登记或与原文不符")


def check_receipt_fields(fields, page, number):
    for kind in ("number", "date", "amount"):
        matches = [f for f in fields if f.get("page") == page and f.get("receipt_number") == number
                   and f.get("field") == kind]
        if len(matches) != 1:
            raise ValueError(f"收据 {number} 缺少唯一字段记录 {kind}")
        f = matches[0]
        methods = {str(f.get(k) or "").strip().casefold() for k in ("first_method", "second_method")}
        if (not f.get("first_read") or _nfkc(f["first_read"]) != _nfkc(f.get("second_read"))
                or "" in methods or len(methods) != 2 or f.get("agree") is not True
                or f.get("status") not in ("source_matched", "corrected_after_visual_review")
                or (kind == "number" and str(f["first_read"]) != number)):
            raise ValueError(f"收据 {number} 字段 {kind} 双方法核验失败")


def import_semantic_draft(revision: Path, draft_path: Path, dry_run: bool = False) -> dict:
    revision = _editable_revision(revision)
    draft_path = Path(draft_path)
    if not (revision / "semantic_tasks.jsonl").is_file():
        if dry_run:
            raise ValueError("请先生成 semantic_tasks.jsonl 再执行预检")
        generate_semantic_tasks(revision)
    with file_lock(revision.parents[1] / "batch.lock"):
        task_path = revision / "semantic_tasks.jsonl"
        tasks = {t["task_id"]: t for t in read_jsonl(task_path, [])}
        drafts = read_jsonl(draft_path, [])
        if not drafts:
            raise ValueError("语义草稿为空")
        seen_tasks = set()
        normalized = []
        for draft in drafts:
            _reject_unknown(draft, ROOT_FIELDS, "语义草稿")
            task_id = draft.get("task_id")
            if task_id not in tasks:
                raise ValueError(f"草稿任务不存在: {task_id}")
            if task_id in seen_tasks:
                raise ValueError(f"草稿任务重复: {task_id}")
            seen_tasks.add(task_id)
            normalized.append(draft)
        normalized.sort(key=lambda row: row["task_id"])
        digest_rows = [{"task_id": row["task_id"], "source_digest": tasks[row["task_id"]]["source_digest"],
                        "draft_digest": _draft_digest(row["task_id"], row)} for row in normalized]
        idempotency_key = canonical_digest({"revision_id": revision.name, "operation": "import_semantic_draft",
                                            "drafts": digest_rows})
        receipts = read_jsonl(revision / "import_receipts.jsonl", [])
        prior_receipt = next((r for r in receipts if r.get("idempotency_key") == idempotency_key), None)
        current_blocks = {b["block_id"]: b for b in read_jsonl(revision / "blocks.jsonl", [])}
        for task_id in seen_tasks:
            task = tasks[task_id]
            block = current_blocks.get(task["block_id"])
            if not block:
                raise ValueError(f"语义任务内容块已变化或不存在: {task_id}")
            digest = canonical_digest({"material_id": block.get("material_id"), "block_id": block["block_id"],
                                       "locator": block.get("locator"), "text": block.get("text", "")})
            if digest != task.get("source_digest"):
                raise ValueError(f"语义任务来源摘要陈旧，请重新生成: {task_id}")
        if prior_receipt:
            return dict(prior_receipt, noop=True, added={"Q": 0, "P": 0, "F": 0, "R": 0})
        old_q = read_jsonl(revision / "excerpts.jsonl", [])
        old_p = read_json(revision / "persons.json", [])
        old_f = read_jsonl(revision / "facts.jsonl", [])
        old_r = read_jsonl(revision / "relations.jsonl", [])
        old_l = read_jsonl(revision / "life_events.jsonl", [])
        old_el = read_jsonl(revision / "event_evidence_links.jsonl", [])
        old_l_map = {l["event_id"]: l for l in old_l}
        old_bindings = read_jsonl(revision / "entity_bindings.jsonl", [])
        old_p_map = {p["person_id"]: p for p in old_p}
        old_f_map = {f["fact_id"]: f for f in old_f}
        binding_map = {_binding_key(b): b for b in old_bindings}
        coverage_doc = read_json(revision / "coverage.json", {"entries": []})
        old_items = [item for entry in coverage_doc.get("entries", []) for item in entry.get("items", [])]
        materials = {m["material_id"]: m for m in read_json(revision / "materials.json", [])}
        affected_blocks = {tasks[tid]["block_id"] for tid in seen_tasks}
        affected_q = {q["excerpt_id"] for q in old_q if affected_blocks.intersection(q.get("block_ids", []))}
        affected_f = {f["fact_id"] for f in old_f if affected_blocks.intersection(f.get("block_ids", []))
                      or affected_q.intersection(f.get("source_excerpt_ids", []))}
        new_q, new_p, new_f, new_r, new_bindings, new_items = [], [], [], [], [], []
        new_l, new_el = [], []
        has_life_fields = any("life_events" in d or "event_evidence_links" in d for d in normalized)
        added = {"Q": 0, "P": 0, "F": 0, "R": 0}
        reused = {"Q": 0, "P": 0, "F": 0, "R": 0}
        if has_life_fields:
            added.update({"L": 0, "EL": 0})
            reused.update({"L": 0, "EL": 0})
        new_coverage = []
        schema = load_schema(SCHEMA_PATH)
        for draft in normalized:
            task = tasks[draft["task_id"]]
            block_id, material_id = task["block_id"], task["material_id"]
            material = materials[material_id]
            block = current_blocks[block_id]
            task_digest = _draft_digest(task["task_id"], draft)
            qmap, pmap, fmap, lmap = {}, {}, {}, {}
            local_refs = set()
            for kind, rows in (("原文", draft.get("excerpts", [])), ("人物", draft.get("persons", [])),
                               ("事实", draft.get("facts", [])),
                               ("生活事件", draft.get("life_events", [])),
                               ("事件证据映射", draft.get("event_evidence_links", []))):
                for row in rows:
                    ref = row.get("ref")
                    if not ref or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,40}", str(ref)):
                        raise ValueError(f"{kind}局部 ref 缺失或格式非法: {ref}")
                    if ref in local_refs:
                        raise ValueError(f"同一任务局部 ref 重复: {ref}")
                    local_refs.add(ref)
                    if FORMAL_ID_FIELDS.intersection(row):
                        raise ValueError("草稿不得自行指定 Q／P／F／R 正式编号")
            for row in draft.get("excerpts", []):
                _reject_unknown(row, EXCERPT_FIELDS, f"{block_id}.excerpt")
                literal = row.get("literal_text", "")
                if _normalize_literal(literal) not in _normalize_literal(block.get("text", "")):
                    raise ValueError(f"原文摘录未逐字命中 {block_id}: {row.get('ref')}")
                status = row.get("verification_status", "text_read")
                if status == "original_checked":
                    _require_original_verification(revision, material, row.get("locator") or task.get("locator"))
                binding = binding_map.get((task["task_id"], "Q", row["ref"]))
                qid = binding["formal_id"] if binding else _next_id(old_q + new_q, "excerpt_id", "Q", 6)
                excerpt = {"contract_version": CONTRACT_VERSION, "excerpt_id": qid,
                           "material_id": material_id, "block_ids": [block_id],
                           "locator": row.get("locator") or task.get("locator"), "literal_text": literal,
                           "carrier_digest": material.get("effective_text_digest"),
                           "verification_status": status, "verification_ref": material.get("verification_ref"),
                           "fact_ids": []}
                errors = validate_entity("excerpt", excerpt, schema, qid)
                if errors:
                    raise ValueError("；".join(errors))
                qmap[row["ref"]] = excerpt
                new_q.append(excerpt)
                new_bindings.append(_make_binding(revision, task, task_digest, "Q", row["ref"], excerpt, "excerpt_id"))
                reused["Q"] += int(binding is not None)
                added["Q"] += int(binding is None)
            for row in draft.get("persons", []):
                _reject_unknown(row, PERSON_FIELDS, f"{block_id}.person")
                binding = binding_map.get((task["task_id"], "P", row["ref"]))
                reuse_id = row.get("reuse_person_id")
                if reuse_id and reuse_id not in old_p_map:
                    raise ValueError(f"复用人物不存在: {reuse_id}")
                if reuse_id and not row.get("identity_basis"):
                    raise ValueError(f"跨块复用人物 {reuse_id} 必须提供 identity_basis")
                person_id = (binding["formal_id"] if binding else
                             reuse_id or _next_id(old_p + new_p, "person_id", "P", 4))
                previous = old_p_map.get(person_id)
                person = copy.deepcopy(previous) if previous else {
                    "contract_version": CONTRACT_VERSION, "person_id": person_id,
                    "name_variants": [], "roles": [], "identity_status": "unresolved",
                    "identity_basis": [], "confirmed_by": None, "confirmed_at": None,
                    "pending": [], "revision_log": []}
                person["display_name"] = row.get("display_name") or person.get("display_name")
                person["person_type"] = row.get("person_type", person.get("person_type", "unknown"))
                if row.get("identity_namespace") is not None:
                    person["identity_namespace"] = row["identity_namespace"]
                for field, default in (("identity_status", "unresolved"), ("identity_basis", []),
                                       ("confirmed_by", None), ("confirmed_at", None), ("pending", [])):
                    if field in row:
                        person[field] = row[field]
                    else:
                        person.setdefault(field, default)
                if "anonymous_key" in row:
                    person["anonymous_key"] = row["anonymous_key"]
                check_account(person)
                for field in ("name_variants", "roles"):
                    source_items = row.get(field, [])
                    _source_refs(source_items, f"{person_id}.{field}")
                    person.setdefault(field, [])
                    for item in source_items:
                        allowed = {"value", "source_excerpt_refs"}
                        if field == "name_variants":
                            allowed.add("variant_kind")
                        _reject_unknown(item, allowed, f"{person_id}.{field}")
                        if field == "name_variants" and item.get("variant_kind") is not None \
                                and item.get("variant_kind") not in VARIANT_KINDS:
                            raise ValueError(f"{person_id}.name_variants variant_kind 非法: {item.get('variant_kind')}")
                        refs = item.get("source_excerpt_refs", [])
                        unknown = set(refs) - set(qmap)
                        if unknown:
                            raise ValueError(f"{person_id} 来源局部引用悬空: {sorted(unknown)}")
                        converted = {"value": item.get("value"),
                                     "source_excerpt_ids": [qmap[r]["excerpt_id"] for r in refs]}
                        if field == "name_variants" and item.get("variant_kind") is not None:
                            converted["variant_kind"] = item["variant_kind"]
                        if converted not in person[field]:
                            person[field].append(converted)
                if previous and canonical_digest(previous) != canonical_digest(person):
                    person.setdefault("revision_log", []).append({"at": now_iso(), "event": "corrected",
                                                                   "revision_id": revision.name,
                                                                   "previous_digest": canonical_digest(previous)})
                errors = validate_entity("person", person, schema, person_id)
                if errors:
                    raise ValueError("；".join(errors))
                pmap[row["ref"]] = person
                new_p.append(person)
                new_bindings.append(_make_binding(revision, task, task_digest, "P", row["ref"], person, "person_id"))
                reused["P"] += int(binding is not None or reuse_id is not None)
                added["P"] += int(binding is None and reuse_id is None)
            pmap_by_id = {p["person_id"]: p for p in new_p + old_p}
            task_fact_count = 0
            for row in draft.get("facts", []):
                _reject_unknown(row, FACT_FIELDS, f"{block_id}.fact")
                refs = row.get("source_excerpt_refs", [])
                if not refs or set(refs) - set(qmap):
                    raise ValueError(f"事实 {row.get('ref')} 的原文局部引用为空或悬空")
                unknown_persons = set(row.get("person_refs", [])) - set(pmap)
                if unknown_persons:
                    raise ValueError(f"事实 {row.get('ref')} 的人物局部引用悬空: {sorted(unknown_persons)}")
                binding = binding_map.get((task["task_id"], "F", row["ref"]))
                fact_id = binding["formal_id"] if binding else _next_id(old_f + new_f, "fact_id", "F", 6)
                fact = {"contract_version": CONTRACT_VERSION, "fact_id": fact_id, "statement": row.get("statement"),
                        "person_ids": [pmap[r]["person_id"] for r in row.get("person_refs", [])],
                        "block_ids": [block_id], "time_text": row.get("time_text"),
                        "sort_time": row.get("sort_time"), "sort_time_end": row.get("sort_time_end"),
                        "time_precision": row.get("time_precision"), "time_role": row.get("time_role"),
                        "presentation": row.get("presentation"),
                        "presentation_reason": row.get("presentation_reason", ""),
                        "event_group": row.get("event_group"),
                        "evidence_form": row.get("evidence_form"), "content_nature": row.get("content_nature"),
                        "proof_scope": row.get("proof_scope"),
                        "source_excerpt_ids": [qmap[r]["excerpt_id"] for r in refs],
                        "material_ids": [material_id], "reading_status": row.get("reading_status", "text_read"),
                        "dispute_status": row.get("dispute_status", "unknown"),
                        "lifecycle_status": row.get("lifecycle_status", "active"), "revision_log": []}
                for optional in ("action", "object", "amount", "quantity", "direct_content",
                                 "cannot_infer", "identifiers"):
                    if optional in row:
                        fact[optional] = row[optional]
                if "attribution" in row:
                    if row["attribution"] is None:
                        fact["attribution"] = None
                    else:
                        attribution = dict(row["attribution"] or {})
                        _reject_unknown(attribution, {"kind", "actor_person_refs", "account_label", "source_excerpt_refs"},
                                        f"{fact_id}.attribution")
                        actor_refs = attribution.pop("actor_person_refs", [])
                        if set(actor_refs) - set(pmap):
                            raise ValueError(f"{fact_id} 的陈述者局部引用悬空")
                        source_refs = attribution.pop("source_excerpt_refs", refs)
                        if set(source_refs) - set(qmap):
                            raise ValueError(f"{fact_id} 的归属来源局部引用悬空")
                        attribution["actor_person_ids"] = [pmap[r]["person_id"] for r in actor_refs]
                        attribution["source_excerpt_ids"] = [qmap[r]["excerpt_id"] for r in source_refs]
                        fact["attribution"] = attribution
                if (fact.get("attribution") or {}).get("kind") == "account_statement" and not \
                        (fact.get("attribution") or {}).get("actor_person_ids"):
                    raise ValueError(
                        f"{fact_id} account_statement 缺少 actor_person_ids（account_label 不能替代账号人物主体）"
                    )
                if (fact.get("attribution") or {}).get("kind") == "account_statement":
                    for actor_id in fact["attribution"].get("actor_person_ids", []):
                        actor = pmap_by_id.get(actor_id) or old_p_map.get(actor_id) or {}
                        if actor.get("person_type") not in {"account", "unknown"} \
                                and actor.get("identity_namespace") not in {"account", "unknown"}:
                            raise ValueError(
                                f"{fact_id} account_statement 的 actor {actor_id} 必须为账号人物（person_type=account）"
                            )
                if fact["proof_scope"] == "statement_made":
                    attribution = fact.get("attribution")
                    if not attribution or not attribution.get("kind"):
                        raise ValueError(f"{fact_id} statement_made 缺少结构化归属")
                    if attribution["kind"] == "person_statement" and not attribution.get("actor_person_ids"):
                        raise ValueError(f"{fact_id} 缺少结构化陈述者")
                    if attribution["kind"] == "account_statement" and not attribution.get("actor_person_ids"):
                        raise ValueError(f"{fact_id} 缺少结构化账号主体 actor_person_ids")
                if binding and fact_id in old_f_map:
                    previous = old_f_map[fact_id]
                    fact["revision_log"] = list(previous.get("revision_log", []))
                    if canonical_digest(previous) != canonical_digest(fact):
                        fact["revision_log"].append({"at": now_iso(), "event": "corrected",
                                                     "revision_id": revision.name,
                                                     "previous_digest": canonical_digest(previous)})
                if fact["reading_status"] == "original_checked" and any(
                        qmap[r]["verification_status"] != "original_checked" for r in refs):
                    raise ValueError(f"{fact_id} 标记 original_checked 但来源摘录未完成原件核读")
                field_issues = structured_field_issues(
                    fact.get("statement", ""),
                    [qmap[r].get("literal_text", "") for r in refs],
                    fact,
                )
                if field_issues:
                    raise ValueError(f"{fact_id} 关键字段校验失败: " + "；".join(field_issues))
                errors = validate_entity("fact", fact, schema, fact_id)
                if errors:
                    raise ValueError("；".join(errors))
                fmap[row["ref"]] = fact
                new_f.append(fact)
                task_fact_count += 1
                new_bindings.append(_make_binding(revision, task, task_digest, "F", row["ref"], fact, "fact_id"))
                reused["F"] += int(binding is not None)
                added["F"] += int(binding is None)
                for ref in refs:
                    qmap[ref]["fact_ids"].append(fact_id)
            fmap_by_id = {f["fact_id"]: f for f in new_f + old_f}
            for row in draft.get("life_events", []):
                _reject_unknown(row, LIFE_EVENT_FIELDS, f"{block_id}.life_event")
                source_refs = row.get("source_refs", [])
                if not source_refs or set(source_refs) - set(qmap):
                    raise ValueError(f"生活事件 {row.get('ref')} 的 source_refs 为空或悬空")
                unknown_participants = set(row.get("participant_refs", [])) - set(pmap)
                if unknown_participants:
                    raise ValueError(f"生活事件 {row.get('ref')} 的人物引用悬空: {sorted(unknown_participants)}")
                binding = binding_map.get((task["task_id"], "L", row["ref"]))
                event_id = binding["formal_id"] if binding else _next_id(old_l + new_l, "event_id", "L", 6)
                claim_status = row.get("claim_status")
                if claim_status not in CLAIM_STATUSES:
                    raise ValueError(f"{event_id} claim_status 非法: {claim_status}")
                event = {
                    "contract_version": CONTRACT_VERSION, "event_id": event_id,
                    "summary": row.get("summary"), "time_text": row.get("time_text") or "时间待核",
                    "sort_time": row.get("sort_time"), "sort_time_end": row.get("sort_time_end"),
                    "time_precision": row.get("time_precision") or "unknown",
                    "time_role": row.get("time_role") or "unknown",
                    "participant_ids": [pmap[r]["person_id"] for r in row.get("participant_refs", [])],
                    "action": row.get("action"), "object": row.get("object"),
                    "place": row.get("place"), "context": row.get("context"),
                    "claim_status": claim_status,
                    "source_refs": [qmap[r]["excerpt_id"] for r in source_refs],
                    "gaps": row.get("gaps", []),
                    "presentation": row.get("presentation") or "internal_only",
                    "revision_log": [],
                }
                for optional in ("amount", "quantity"):
                    if optional in row:
                        event[optional] = row[optional]
                time_issues = time_field_issues(event)
                if time_issues:
                    raise ValueError(f"{event_id} 时间字段校验失败: " + "；".join(time_issues))
                errors = validate_entity("lifeEvent", event, schema, event_id)
                if errors:
                    raise ValueError("；".join(errors))
                lmap[row["ref"]] = event
                new_l.append(event)
                new_bindings.append(_make_binding(revision, task, task_digest, "L", row["ref"], event, "event_id"))
                if has_life_fields:
                    reused["L"] += int(binding is not None)
                    added["L"] += int(binding is None)
            task_links = []
            for row in draft.get("event_evidence_links", []):
                _reject_unknown(row, EVENT_LINK_FIELDS, f"{block_id}.event_link")
                def resolve_event(ref):
                    if ref in lmap:
                        return lmap[ref]
                    if ref in old_l_map:
                        return old_l_map[ref]
                    raise ValueError(f"事件证据映射引用生活事件悬空: {ref}")
                def resolve_link_fact(ref):
                    if ref in fmap:
                        return fmap[ref]
                    if ref in old_f_map:
                        return old_f_map[ref]
                    raise ValueError(f"事件证据映射引用事实悬空: {ref}")
                event = resolve_event(row.get("event_ref"))
                fact = resolve_link_fact(row.get("fact_ref"))
                local_ref = row.get("ref") or f"{row.get('event_ref')}:{row.get('fact_ref')}:{row.get('relation')}"
                binding = binding_map.get((task["task_id"], "EL", local_ref))
                link_id = binding["formal_id"] if binding else _next_id(old_el + new_el, "link_id", "EL", 6)
                relation = row.get("relation")
                if relation not in LIFE_RELATIONS:
                    raise ValueError(f"{link_id} relation 非法: {relation}")
                link = {"contract_version": CONTRACT_VERSION, "link_id": link_id,
                        "event_id": event["event_id"], "fact_id": fact["fact_id"],
                        "relation": relation, "basis": row.get("basis"),
                        "inference_basis": row.get("inference_basis"),
                        "review_status": row.get("review_status", "candidate")}
                if row.get("source_excerpt_refs"):
                    src_refs = row["source_excerpt_refs"]
                    if set(src_refs) - set(qmap):
                        raise ValueError(f"{link_id} 关系来源局部引用悬空")
                    link["source_excerpt_ids"] = [qmap[r]["excerpt_id"] for r in src_refs]
                errors = validate_entity("eventEvidenceLink", link, schema, link_id)
                if errors:
                    raise ValueError("；".join(errors))
                task_links.append(link)
                new_el.append(link)
                new_bindings.append(_make_binding(revision, task, task_digest, "EL", local_ref, link, "link_id"))
                if has_life_fields:
                    reused["EL"] += int(binding is not None)
                    added["EL"] += int(binding is None)
            for event in lmap.values():
                related_links = [l for l in old_el + new_el
                                 if l.get("event_id") == event["event_id"] and l.get("review_status") != "rejected"]
                status_issues = life_event_status_issues(event, related_links, fmap_by_id)
                if status_issues:
                    raise ValueError("生活事件状态校验失败: " + "；".join(status_issues))
            for row in draft.get("relations", []):
                _reject_unknown(row, RELATION_FIELDS, f"{block_id}.relation")
                if FORMAL_ID_FIELDS.intersection(row):
                    raise ValueError("草稿不得自行指定 Q／P／F／R 正式编号")
                def resolve_fact(ref):
                    if ref in fmap:
                        return fmap[ref]
                    if ref in old_f_map:
                        return old_f_map[ref]
                    raise ValueError(f"关系事实引用悬空: {ref}")
                from_fact = resolve_fact(row.get("from_ref"))
                to_fact = resolve_fact(row.get("to_ref"))
                local_ref = row.get("ref") or f"{row['from_ref']}:{row['to_ref']}:{row['relation_type']}"
                binding = binding_map.get((task["task_id"], "R", local_ref))
                relation_id = binding["formal_id"] if binding else _next_id(old_r + new_r, "relation_id", "R", 6)
                relation = {"contract_version": CONTRACT_VERSION, "relation_id": relation_id,
                            "relation_type": row.get("relation_type"),
                            "from_type": "fact", "from_id": from_fact["fact_id"],
                            "to_type": "fact", "to_id": to_fact["fact_id"],
                            "basis": row.get("basis"), "review_status": row.get("review_status", "candidate"),
                            "confirmed_by": row.get("confirmed_by"), "confirmed_at": row.get("confirmed_at")}
                if row.get("source_excerpt_refs"):
                    source_refs = row["source_excerpt_refs"]
                    if set(source_refs) - set(qmap):
                        raise ValueError(f"{relation_id} 的关系来源局部引用悬空")
                    relation["source_excerpt_ids"] = [qmap[r]["excerpt_id"] for r in source_refs]
                errors = validate_entity("relation", relation, schema, relation_id)
                if errors:
                    raise ValueError("；".join(errors))
                new_r.append(relation)
                new_bindings.append(_make_binding(revision, task, task_digest, "R", local_ref, relation, "relation_id"))
                reused["R"] += int(binding is not None)
                added["R"] += int(binding is None)
            cov = dict(draft.get("coverage") or {})
            _reject_unknown(cov, COVERAGE_FIELDS, f"{block_id}.coverage")
            status = cov.get("status")
            if status not in TERMINAL_COVERAGE:
                raise ValueError(f"{block_id} 覆盖状态未处置或非法: {status}")
            reason = str(cov.get("reason", "")).strip()
            reason_code = str(cov.get("reason_code", "")).strip()
            if not reason or not reason_code:
                raise ValueError(f"{block_id} 覆盖账缺少结构化理由")
            if status == "source_only" and (reason_code in {"ocr_unverified", "semantic_review_pending", "illegible"}
                                            or re.search(r"未.*核读|尚未|错漏|质量较差", reason)):
                raise ValueError(f"{block_id} 不得以 source_only 掩盖未核读或未提取")
            raw_items = cov.get("items")
            if not raw_items:
                raise ValueError(f"{block_id} 必须先登记 coverage.items 页内事项")
            converted_items = []
            item_ref_map = {}
            for item in raw_items:
                _reject_unknown(item, COVERAGE_ITEM_FIELDS, f"{block_id}.coverage.item")
                item_ref = item.get("ref")
                if not item_ref or item_ref in item_ref_map:
                    raise ValueError(f"{block_id} 页内事项 ref 缺失或重复")
                binding = binding_map.get((task["task_id"], "I", item_ref))
                item_id = binding["formal_id"] if binding else _next_id(
                    old_items + new_items, "item_id", "I", 6)
                grouped_issue = grouped_receipt_item_issue(
                    item.get("locator") or task.get("locator") or "", item.get("reason", reason))
                if grouped_issue:
                    raise ValueError(f"{item_id} {grouped_issue}")
                item_status = item.get("status", status)
                if item_status not in TERMINAL_COVERAGE:
                    raise ValueError(f"{item_id} 覆盖事项状态非法")
                source_refs = item.get("source_excerpt_refs", [])
                if set(source_refs) - set(qmap):
                    raise ValueError(f"{item_id} 事项来源局部引用悬空")
                if item_status not in {"pending_verification", "unreadable"} and not source_refs:
                    raise ValueError(f"{item_id} 事项缺少来源 Q")
                fact_refs = item.get("fact_refs", [])
                fact_ids = []
                for fact_ref in fact_refs:
                    if fact_ref in fmap:
                        fact_ids.append(fmap[fact_ref]["fact_id"])
                    elif fact_ref in old_f_map:
                        fact_ids.append(fact_ref)
                    else:
                        raise ValueError(f"{item_id} 事项事实引用悬空: {fact_ref}")
                if item_status == "extracted" and not fact_ids:
                    raise ValueError(f"{item_id} 标为 extracted 但没有 F")
                if item_status == "duplicate" and not any(
                        r.get("relation_type") == "duplicates" and r.get("review_status") == "confirmed"
                        and {r.get("from_id"), r.get("to_id")} & set(fact_ids) for r in old_r + new_r):
                    raise ValueError(f"{item_id} 标为 duplicate 但没有已确认重复关系")
                source_form = item.get("source_form")
                if source_form is not None and source_form not in SOURCE_FORMS:
                    raise ValueError(f"{item_id} source_form 非法: {source_form}")
                literal = " ".join(qmap[q]["literal_text"] for q in source_refs)
                if "收据" in literal + str(item.get("locator")):
                    for number in extract_document_numbers(literal):
                        if item_status == "pending_verification" and not any(
                                f.get("presentation") == "retained_not_displayed"
                                and any(x.get("kind") == "receipt_number" and x.get("value") == number
                                        for x in f.get("identifiers", []))
                                for f in (fmap_by_id.get(fid) or old_f_map.get(fid) or {} for fid in fact_ids)):
                            raise ValueError(f"收据 {number} 缺少含编号的待核事实")
                        if item_status == "extracted" and source_form in ("handwritten", "photograph"):
                            match = re.search(r"PDF页序\s+P(\d+)", task.get("locator") or "")
                            record = read_json(revision.parents[3] / material["verification_ref"], {}) if material.get("verification_ref") else {}
                            check_receipt_fields(record.get("fields", record.get("records", [])),
                                                 int(match[1]) if match else None, number)
                if item_status == "extracted" and source_form in {"handwritten", "photograph"}:
                    _require_field_level_verification(revision, material, item.get("locator") or task.get("locator"))
                if item_status in {"pending_verification", "unreadable"} and fact_ids:
                    for fid in fact_ids:
                        related = fmap_by_id.get(fid) or old_f_map.get(fid) or {}
                        if related.get("proof_scope") != "underlying_fact_pending" \
                                or related.get("reading_status") != "unresolved":
                            raise ValueError(
                                f"{item_id} 待核事项的事实须为 reading_status=unresolved 且 proof_scope=underlying_fact_pending"
                            )
                converted = {"contract_version": CONTRACT_VERSION, "item_id": item_id,
                             "parent_item_id": None, "material_id": material_id, "block_ids": [block_id],
                             "locator": item.get("locator") or task.get("locator"),
                             "source_excerpt_ids": [qmap[r]["excerpt_id"] for r in source_refs],
                             "status": item_status, "fact_ids": fact_ids,
                             "pending_fields": item.get("pending_fields", []),
                             "reason_code": item.get("reason_code", reason_code),
                             "reason": item.get("reason", reason)}
                if source_form is not None:
                    converted["source_form"] = source_form
                errors = validate_entity("coverageItem", converted, schema, item_id)
                if errors:
                    raise ValueError("；".join(errors))
                item_ref_map[item_ref] = converted
                converted_items.append(converted)
                new_items.append(converted)
                new_bindings.append(_make_binding(revision, task, task_digest, "I", item_ref, converted, "item_id"))
            for item, raw in zip(converted_items, raw_items):
                if raw.get("parent_ref"):
                    parent = item_ref_map.get(raw["parent_ref"])
                    if not parent:
                        raise ValueError(f"{item['item_id']} 父事项局部引用悬空")
                    item["parent_item_id"] = parent["item_id"]
            for item in converted_items:
                for binding in new_bindings:
                    if binding["entity_type"] == "I" and binding["formal_id"] == item["item_id"]:
                        binding["entity_digest"] = canonical_digest(item)
            expected = len(converted_items)
            resolved = sum(i["status"] not in {"pending", "pending_verification", "unreadable"}
                           for i in converted_items)
            if "expected_item_count" in cov and cov["expected_item_count"] != expected:
                raise ValueError(f"{block_id} 人工期望数量与事项清单不一致")
            if "resolved_item_count" in cov and cov["resolved_item_count"] != resolved:
                raise ValueError(f"{block_id} 人工已处置数量与事项清单不一致")
            if status in {"extracted", "source_only", "duplicate", "out_of_scope"} and resolved != expected:
                raise ValueError(f"{block_id} 已完成语义处置但页内事项数量未闭合")
            if status == "extracted" and task_fact_count == 0:
                raise ValueError(f"{block_id} 标为 extracted 但没有新增事实")
            if status in {"source_only", "duplicate", "out_of_scope", "unreadable"} and any(
                    f["block_ids"] == [block_id] for f in new_f):
                raise ValueError(f"{block_id} 覆盖状态与新增事实矛盾")
            closure_issues = page_item_number_closure_issues(
                block.get("text", ""), converted_items, {**{q["excerpt_id"]: q for q in old_q}, **qmap},
                {**{f["fact_id"]: f for f in old_f}, **{f["fact_id"]: f for f in new_f}})
            if closure_issues:
                raise ValueError(f"{block_id} 事项编号闭合校验失败: " + "；".join(closure_issues))
            check_lines(draft, block.get("text", ""), task.get("locator"))
            new_coverage.append({"contract_version": CONTRACT_VERSION, "block_id": block_id,
                                 "material_id": material_id, "locator": task.get("locator"), "status": status,
                                 "fact_ids": sorted({fid for i in converted_items for fid in i["fact_ids"]}),
                                 "reason_code": reason_code, "reason": reason,
                                 "expected_item_count": expected, "resolved_item_count": resolved,
                                 "items": converted_items})
        remaining_q = [q for q in old_q if q["excerpt_id"] not in affected_q]
        remaining_f = [f for f in old_f if f["fact_id"] not in affected_f]
        remaining_r = [r for r in old_r if r.get("from_id") not in affected_f and r.get("to_id") not in affected_f]
        new_f_ids = {f["fact_id"] for f in new_f}
        retracted = []
        for fact in old_f:
            if fact["fact_id"] in affected_f and fact["fact_id"] not in new_f_ids:
                old = dict(fact)
                old["lifecycle_status"] = "retracted"
                old.setdefault("revision_log", []).append({"at": now_iso(), "event": "semantic_replacement",
                                                           "revision_id": revision.name})
                retracted.append(old)
        all_q, all_f = remaining_q + new_q, remaining_f + new_f + retracted
        for q in all_q:
            q["fact_ids"] = [f["fact_id"] for f in all_f if q["excerpt_id"] in f.get("source_excerpt_ids", [])]
        new_p_ids = {p["person_id"] for p in new_p}
        all_p = [p for p in old_p if p["person_id"] not in new_p_ids] + new_p
        new_l_ids = {l["event_id"] for l in new_l}
        all_l = [l for l in old_l if l["event_id"] not in new_l_ids] + new_l
        new_el_ids = {l["link_id"] for l in new_el}
        all_el = [l for l in old_el if l["link_id"] not in new_el_ids] + new_el
        preserved_coverage = [e for e in coverage_doc.get("entries", []) if e.get("block_id") not in affected_blocks]
        all_coverage = preserved_coverage + new_coverage
        all_coverage.sort(key=lambda e: e.get("block_id", ""))
        binding_map.update({_binding_key(b): b for b in new_bindings})
        all_bindings = sorted(binding_map.values(), key=lambda b: (b["task_id"], b["entity_type"], b["local_ref"]))
        if dry_run:
            return {"dry_run": True, "added": added, "reused": reused,
                    "retracted": {"F": len(retracted)}, "coverage_entries": len(all_coverage)}
        report_paths = list(revision.glob("*案情大事记.md"))
        names = ["excerpts.jsonl", "persons.json", "facts.jsonl", "relations.jsonl", "coverage.json",
                 "impact.json", "entity_bindings.jsonl", "import_receipts.jsonl", "content_review.json",
                 "chronology.json", "manifest.json"]
        if has_life_fields or old_l or old_el:
            names.extend(["life_events.jsonl", "event_evidence_links.jsonl"])
        transaction_paths = [revision / name for name in names] + report_paths
        case_root = revision.parents[3]
        with file_transaction(case_root, revision.parents[1], "import_semantic_draft", transaction_paths) as transaction:
            write_jsonl(revision / "excerpts.jsonl", all_q)
            write_json(revision / "persons.json", all_p)
            write_jsonl(revision / "facts.jsonl", all_f)
            write_jsonl(revision / "relations.jsonl", remaining_r + new_r)
            if has_life_fields or old_l or old_el:
                write_jsonl(revision / "life_events.jsonl", all_l)
                write_jsonl(revision / "event_evidence_links.jsonl", all_el)
            write_json(revision / "coverage.json", {"contract_version": CONTRACT_VERSION, "entries": all_coverage,
                "counts": {"total": len(all_coverage),
                           "resolved": sum(e.get("status") not in {"pending", "pending_verification", "unreadable"} for e in all_coverage)}})
            write_json(revision / "impact.json", {"contract_version": CONTRACT_VERSION, "change_type": "semantic_draft",
                "task_ids": sorted(seen_tasks), "affected": {"Q": sorted(affected_q), "F": sorted(affected_f)},
                "added": added, "reused": reused, "retracted": {"F": len(retracted)},
                "rerun_stages": ["validation", "projection", "semantic_review"], "created_at": now_iso()})
            write_jsonl(revision / "entity_bindings.jsonl", all_bindings)
            receipt = {"contract_version": CONTRACT_VERSION,
                       "receipt_id": "IR" + idempotency_key[:12].upper(), "idempotency_key": idempotency_key,
                       "transaction_id": transaction["transaction_id"], "revision_id": revision.name,
                       "draft_digest": canonical_digest(digest_rows), "created_at": now_iso(),
                       "added": added, "reused": reused, "retracted": {"F": len(retracted)}}
            write_jsonl(revision / "import_receipts.jsonl", receipts + [receipt])
            manifest = read_json(revision / "manifest.json", {})
            manifest["revision_status"] = "prepared"
            write_json(revision / "manifest.json", manifest)
            for name in ("content_review.json", "chronology.json"):
                path = revision / name
                if path.exists():
                    path.unlink()
            for path in report_paths:
                path.unlink()
        return dict(receipt, noop=False)


def preflight_semantic_draft(revision: Path, draft_path: Path) -> dict:
    """Read-only preflight using the same gates as import_semantic_draft; never writes formal files."""
    return import_semantic_draft(revision, draft_path, dry_run=True)


def generate_draft_template(revision: Path, task_id: str, output_path: Path) -> Path:
    """Generate a pending-by-default draft skeleton; never defaults to original_checked/extracted."""
    revision = _editable_revision(revision)
    if not (revision / "semantic_tasks.jsonl").is_file():
        generate_semantic_tasks(revision)
    tasks = {t["task_id"]: t for t in read_jsonl(revision / "semantic_tasks.jsonl", [])}
    if task_id not in tasks:
        raise ValueError(f"语义任务不存在: {task_id}")
    task = tasks[task_id]
    template = {
        "task_id": task_id,
        "line_review": [{"line": i, "panel": "FULL", "kind": "text", "item_refs": [],
                         "names": [], "reason": ""} for i, line in enumerate(task["source_text"].splitlines(), 1)
                        if line.strip()],
        "excerpts": [],
        "persons": [],
        "facts": [],
        "relations": [],
        "life_events": [],
        "event_evidence_links": [],
        "coverage": {
            "status": "pending_verification",
            "reason_code": "pending_verification",
            "reason": "模板默认待核：待语义阅读、字段级核验或原件核验后再处置",
            "items": [{
                "ref": "i1",
                "locator": task.get("locator") or "定位待核",
                "source_excerpt_refs": [],
                "source_form": "unknown",
                "status": "pending_verification",
                "fact_refs": [],
                "pending_fields": ["待核读"],
                "reason_code": "pending_verification",
                "reason": "模板默认待核，不默认确定态"
            }]
        }
    }
    add_pending_receipts(template, task, read_jsonl(revision / "facts.jsonl", []))
    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    write_jsonl(output, [template])
    return output

def add_pending_receipts(template, task, existing):
    """Seed one unresolved receipt per unambiguous line. Never decide duplication."""
    seen = {}
    for fact in existing:
        if fact.get("lifecycle_status") == "retracted" or task.get("block_id") in fact.get("block_ids", []):
            continue
        for x in fact.get("identifiers", []):
            if x.get("kind") == "receipt_number":
                seen.setdefault(x["value"], []).append(fact["fact_id"])
    lines = task["source_text"].splitlines()
    items = template["coverage"]["items"]
    for row in template["line_review"]:
        n = row["line"]
        text = lines[n - 1].strip()
        numbers = extract_document_numbers(text)
        if "收据" not in text or len(numbers) != 1:
            continue
        number = next(iter(numbers))
        q, f, item = f"qr{n}", f"fr{n}", f"ir{n}"
        locator = f"{task.get('locator')} 第{n}行 收据"
        row["item_refs"] = [item]
        template["excerpts"].append(dict(ref=q, locator=locator, literal_text=text, verification_status="unresolved"))
        template["facts"].append(dict(ref=f, statement=f"收据编号{number}，内容待核", source_excerpt_refs=[q],
            identifiers=[dict(kind="receipt_number", value=number)], time_text="时间待核", sort_time=None,
            time_precision="unknown", time_role="unknown", reading_status="unresolved",
            proof_scope="underlying_fact_pending", presentation="retained_not_displayed",
            presentation_reason="收据待核", evidence_form="documentary", content_nature="other"))
        items.append(dict(items[0], ref=item, locator=locator, source_excerpt_refs=[q], fact_refs=[f]))
        for other in seen.get(number, []):
            template["relations"].append(dict(from_ref=other, to_ref=f, relation_type="duplicates",
                review_status="candidate", basis=f"同编号{number}，须核对是否同一照片"))
        seen.setdefault(number, []).append(f)
    if len(items) > 1:
        items.pop(0)
