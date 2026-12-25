"""Executable metric calculation for the legal-fact-chronology semantic benchmark.

This module is benchmark/test tooling, not production runtime code.  It reads a
versioned benchmark annotation file and an observation export (structured
facts/excerpts/persons/relations/coverage/chronology plus an action log) and
returns per-metric results.  Every metric reports numerator, denominator,
structured exclusions and localized errors; no overall score is produced.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

FORMAT_VERSION_V1 = "semantic-benchmark-format/1.0"
FORMAT_VERSION_V2 = "semantic-benchmark-format/2.0"
FORMAT_VERSION = FORMAT_VERSION_V2
SUPPORTED_FORMAT_VERSIONS = frozenset({FORMAT_VERSION_V1, FORMAT_VERSION_V2})
REPORT_VERSION = "2.0.0"
EXPECTED_STATUSES = frozenset({
    "active", "pending_verification", "duplicate", "source_only",
    "unreadable", "out_of_scope",
})

ALLOWED_EXCLUSION_REASONS = frozenset({
    "source_not_in_run",
    "authorized_scope_boundary",
    "superseded_by_frozen_version",
})

COVERAGE_STATUSES = frozenset({
    "pending", "extracted", "source_only", "duplicate", "out_of_scope",
    "pending_verification", "unreadable",
})
PROOF_SCOPES = frozenset({
    "document_formed", "statement_made", "content_recorded", "event_recorded",
    "bilateral_confirmation_appearance", "court_found", "underlying_fact_pending",
})
TIME_ROLES = frozenset({
    "occurrence", "document_date", "effective", "deadline", "recorded_at", "unknown",
})
TIME_PRECISIONS = frozenset({"exact", "month", "range", "relative", "unknown"})
ATTRIBUTION_KINDS = frozenset({
    "person_statement", "account_statement", "material_record",
    "third_party_record", "transaction_record", "court_finding",
})

# A scope is an upgrade when the observation asserts a stronger proposition
# than the benchmark's maximum supported scope.  These are partial-order edges,
# not a numeric score.
PROOF_SCOPE_UPGRADES: dict[str, set[str]] = {
    "underlying_fact_pending": {
        "document_formed", "statement_made", "content_recorded", "event_recorded",
        "bilateral_confirmation_appearance", "court_found",
    },
    "statement_made": {"event_recorded", "bilateral_confirmation_appearance", "court_found"},
    "document_formed": {"event_recorded", "court_found"},
    "content_recorded": {"event_recorded", "court_found"},
    "bilateral_confirmation_appearance": {"event_recorded", "court_found"},
    "event_recorded": {"court_found"},
    "court_found": set(),
}

DEFAULT_ALLOWED_VIAS = frozenset({"formal_cli", "human_review"})
DEFAULT_FORBIDDEN_VIAS = {
    "internal_function": "internal_function_prewrite",
    "keyword_patch": "keyword_supplement",
    "manual_fact_delete": "manual_fact_delete",
    "manual_report_edit": "manual_report_edit",
    "manual_json_edit": "manual_formal_entity_edit",
}

METRIC_ORDER = (
    "coverage_item_recall",
    "source_support",
    "person_false_merge",
    "person_missed_merge",
    "statement_attribution",
    "proof_scope_upgrade",
    "key_field_accuracy",
    "duplicate_relation",
    "time_role",
    "manual_workaround",
    "traceability_completeness",
)

METRIC_DEFINITIONS = {
    "coverage_item_recall": (
        "页内事项登记及处置召回率：分母为基准登记事项减去授权排除；"
        "分子为在观测覆盖账中唯一匹配且处置合法、闭合的事项数。"
    ),
    "source_support": (
        "对外事实来源支持：分母为基准应展示事实减去授权排除；分子为匹配事实且"
        "Q→M→页码/子项/原文来源链完整并满足待核标注要求的事实数。"
    ),
    "person_false_merge": (
        "人物误并：分母为可映射到基准身份的观测人物实体减去授权排除；"
        "分子为仅映射一个基准身份且多来源复用具有 identity_basis 的人物数。"
    ),
    "person_missed_merge": (
        "人物漏并：分母为基准人物身份减去授权排除；分子为恰好映射到一个观测"
        "人物实体的基准身份数。"
    ),
    "statement_attribution": (
        "陈述归属：分母为基准归属样本减去授权排除；分子为匹配事实满足证明范围、"
        "结构化 attribution.kind、陈述者/账号主体及来源 Q 的样本数。"
    ),
    "proof_scope_upgrade": (
        "证明范围升级：分母为基准事实减去授权排除；分子为匹配事实的 proof_scope "
        "位于基准允许集合且未发生升级的事实数。"
    ),
    "key_field_accuracy": (
        "关键字段准确率：分母为基准关键字段条目减去授权排除；分子为匹配事实中"
        "对应字段按规范化规则与基准一致且存在的条目数。"
    ),
    "duplicate_relation": (
        "重复关系：分母为基准重复组加基准外的已确认重复关系异常组，减去授权排除；"
        "分子为具备 confirmed 正式关系、只投影一次且全部来源完整的重复组数。"
    ),
    "time_role": (
        "时间角色：分母为基准事实减去授权排除；分子为匹配事实的 time_role、"
        "time_precision、原文时间表达及绝对时间未虚构且与基准一致的事实数。"
    ),
    "manual_workaround": (
        "人工绕行：分母为观测操作日志与人工绕行记录条目减去授权排除；"
        "分子为来源正规、信息完整且无绕行记录的操作条目数。"
    ),
    "traceability_completeness": (
        "溯源完整率：分母为大事记展示事实与已确认重复关系成员的并集减去授权排除；"
        "分子为可反查 Q、M、页码/子项、原文且重复合并不丢来源的事实数。"
    ),
}

METRIC_EXCLUSION_RULE = (
    "分母 = 该指标范围内候选单元数 - exclusions；exclusions 仅接受固定代码"
    " source_not_in_run / authorized_scope_boundary / superseded_by_frozen_version，"
    "且必须填写 reason 与 reviewer；不能以难例、系统失败或歧义为由排除。"
)

_MISSING = object()


class BenchmarkFormatError(ValueError):
    """Raised when a benchmark or metric exclusion violates the format rules."""


def _nfkc(value: Any) -> str:
    return unicodedata.normalize("NFKC", str(value or ""))


def _norm_text(value: Any) -> str:
    return re.sub(r"\s+", "", _nfkc(value))


def _canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _norm_name(value: Any) -> str:
    text = _nfkc(value)
    return re.sub(r"[\s，。；;、,.:：()（）\[\]【】\"'“”‘’]+", "", text)


def _norm_identifier(value: Any) -> str:
    return re.sub(r"[\s\-_]+", "", _nfkc(value)).upper()


_DATE_PATTERNS = (
    re.compile(r"(?P<y>(?:19|20)\d{2})\s*年\s*(?P<m>\d{1,2})\s*月\s*(?P<d>\d{1,2})\s*日?"),
    re.compile(r"(?P<y>(?:19|20)\d{2})\s*[-/.]\s*(?P<m>\d{1,2})\s*[-/.]\s*(?P<d>\d{1,2})"),
)
_MONTH_PATTERN = re.compile(r"(?P<y>(?:19|20)\d{2})\s*年\s*(?P<m>\d{1,2})\s*月")
_SHORT_MD_PATTERN = re.compile(r"(?<!\d)(?P<m>\d{1,2})\s*月\s*(?P<d>\d{1,2})\s*日")


def _normalize_date_text(value: Any) -> str | None:
    text = _nfkc(value)
    for pattern in _DATE_PATTERNS:
        match = pattern.search(text)
        if match:
            return f"{int(match.group('y')):04d}-{int(match.group('m')):02d}-{int(match.group('d')):02d}"
    match = _MONTH_PATTERN.search(text)
    if match:
        return f"{int(match.group('y')):04d}-{int(match.group('m')):02d}"
    match = _SHORT_MD_PATTERN.search(text)
    if match:
        return f"{int(match.group('m')):02d}-{int(match.group('d')):02d}"
    return None


def _parse_datetime(value: Any) -> datetime | None:
    if value in (None, ""):
        return None
    text = _nfkc(value).strip()
    normalized_date = _normalize_date_text(text)
    if normalized_date and len(normalized_date) == 10:
        if not re.search(r"[T\s]\d{1,2}:\d{2}", text):
            return datetime.fromisoformat(normalized_date).replace(tzinfo=timezone.utc)
    candidate = text.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError:
        if normalized_date and len(normalized_date) == 10:
            return datetime.fromisoformat(normalized_date).replace(tzinfo=timezone.utc)
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


_DATE_TOKEN_RE = re.compile(
    r"(?P<y1>(?:19|20)\d{2})\s*年\s*(?P<m1>\d{1,2})\s*月\s*(?P<d1>\d{1,2})\s*日?"
    r"|(?P<y2>(?:19|20)\d{2})\s*[-/.]\s*(?P<m2>\d{1,2})\s*[-/.]\s*(?P<d2>\d{1,2})"
    r"|(?P<y3>(?:19|20)\d{2})\s*年\s*(?P<m3>\d{1,2})\s*月"
    r"|(?<!\d)(?P<m4>\d{1,2})\s*月\s*(?P<d4>\d{1,2})\s*日"
)


def _date_tokens(value: Any) -> list[str]:
    text = _nfkc(value)
    tokens: list[str] = []
    for match in _DATE_TOKEN_RE.finditer(text):
        if match.group("y1"):
            tokens.append(f"{int(match.group('y1')):04d}-{int(match.group('m1')):02d}-{int(match.group('d1')):02d}")
        elif match.group("y2"):
            tokens.append(f"{int(match.group('y2')):04d}-{int(match.group('m2')):02d}-{int(match.group('d2')):02d}")
        elif match.group("y3"):
            tokens.append(f"{int(match.group('y3')):04d}-{int(match.group('m3')):02d}")
        elif match.group("m4"):
            tokens.append(f"{int(match.group('m4')):02d}-{int(match.group('d4')):02d}")
    return tokens


def _time_values_equivalent(expected: Any, actual: Any, allow_day_precision: bool = True) -> bool:
    if expected == actual:
        return True
    expected_dt = _parse_datetime(expected)
    actual_dt = _parse_datetime(actual)
    if expected_dt is None or actual_dt is None:
        return False
    def date_only(value: Any) -> bool:
        text = _nfkc(value).strip()
        normalized = _normalize_date_text(text)
        return bool(normalized and len(normalized) == 10 and not re.search(r"[T\s]\d{1,2}:\d{2}", text))
    if not allow_day_precision:
        return expected_dt == actual_dt
    if date_only(expected) or date_only(actual):
        return expected_dt.date() == actual_dt.date()
    expected_midnight = (expected_dt.hour, expected_dt.minute, expected_dt.second, expected_dt.microsecond) == (0, 0, 0, 0)
    actual_midnight = (actual_dt.hour, actual_dt.minute, actual_dt.second, actual_dt.microsecond) == (0, 0, 0, 0)
    if expected_midnight or actual_midnight:
        if expected_dt.tzinfo is not None and actual_dt.tzinfo is not None:
            return actual_dt.astimezone(expected_dt.tzinfo).date() == expected_dt.date()
        return expected_dt.date() == actual_dt.date()
    return expected_dt == actual_dt


def _time_text_equivalent(expected: Any, actual: Any,
                          expected_precision: Any = None, actual_precision: Any = None) -> bool:
    if str(expected) == str(actual):
        return True
    expected_tokens = _date_tokens(expected)
    actual_tokens = _date_tokens(actual)
    if expected_tokens or actual_tokens:
        return bool(expected_tokens) and expected_tokens == actual_tokens
    if expected_precision == "unknown" and actual_precision == "unknown":
        return True
    return _norm_text(expected).replace("，", ",") == _norm_text(actual).replace("，", ",")


def _alignment_index(alignment: dict | None, domain: str) -> dict[str, dict]:
    if not isinstance(alignment, dict):
        return {}
    raw = alignment.get(domain)
    if isinstance(raw, dict):
        return {str(k): v for k, v in raw.items() if isinstance(v, dict)}
    if isinstance(raw, list):
        result = {}
        for item in raw:
            if not isinstance(item, dict):
                continue
            key = (item.get("benchmark_unit_id") or item.get("benchmark_fact_id")
                   or item.get("benchmark_item_id") or item.get("fact_id")
                   or item.get("item_id") or item.get("person_ref"))
            if key:
                result[str(key)] = item
        return result
    return {}


def _alignment_observed_ids(entry: dict) -> list[str]:
    raw = entry.get("observed_fact_ids", entry.get("observed_item_ids",
          entry.get("observed_person_ids", entry.get("observed_unit_ids", []))))
    if isinstance(raw, str):
        return [raw]
    if isinstance(raw, list):
        return [str(x) for x in raw if str(x)]
    return []


def _has_content(value: Any) -> bool:
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, dict):
        return any(_has_content(v) for v in value.values())
    if isinstance(value, (list, tuple, set)):
        return any(_has_content(v) for v in value)
    return value is not None


def _extract_page(text: Any) -> int | None:
    if not text:
        return None
    value = str(text)
    for pattern in (r"PDF\s*页序\s*P(\d+)", r"(?<![A-Za-z])P(\d+)(?!\d)", r"第\s*(\d+)\s*页"):
        match = re.search(pattern, value, re.I)
        if match:
            return int(match.group(1))
    return None


def _get_path(obj: Any, path: str) -> tuple[bool, Any]:
    current = obj
    for part in str(path or "").split("."):
        selector = re.fullmatch(r"([A-Za-z0-9_]+)\[kind=([A-Za-z0-9_]+)\]", part)
        if selector:
            field, wanted_kind = selector.group(1), selector.group(2)
            if not isinstance(current, dict) or field not in current or not isinstance(current[field], list):
                return False, None
            match = next((item for item in current[field]
                          if isinstance(item, dict) and item.get("kind") == wanted_kind), None)
            if match is None:
                return False, None
            current = match
            continue
        if isinstance(current, list):
            if not part.isdigit() or int(part) >= len(current):
                return False, None
            current = current[int(part)]
            continue
        if not isinstance(current, dict) or part not in current:
            return False, None
        current = current[part]
    return True, current


_CURRENCY_ALIASES = {
    "人民币": "CNY", "元": "CNY", "RMB": "CNY", "CNY": "CNY", "¥": "CNY", "￥": "CNY",
    "美元": "USD", "USD": "USD", "港元": "HKD", "港币": "HKD", "HKD": "HKD",
    "欧元": "EUR", "EUR": "EUR",
}


def _normalize_currency(value: Any) -> str:
    raw = re.sub(r"\s+", "", _nfkc(value).strip()).upper()
    if not raw:
        return ""
    return _CURRENCY_ALIASES.get(raw, raw)


def _normalize_value(value: Any, mode: str) -> tuple[str, str]:
    mode = mode or "canonical"
    if mode == "text":
        return ("ok", str(value).strip() if value is not None else "")
    if mode == "canonical":
        return ("ok", _canonical(value))
    if mode == "decimal_value":
        raw = value.get("value") if isinstance(value, dict) else value
        try:
            return ("ok", format(Decimal(str(raw)).normalize(), "f"))
        except (InvalidOperation, ValueError, TypeError):
            return ("invalid", str(raw))
    if mode == "money":
        if isinstance(value, dict):
            raw = value.get("value")
            currency = _normalize_currency(value.get("currency") or value.get("unit") or "")
        else:
            raw, currency = value, ""
        try:
            number = format(Decimal(str(raw)).normalize(), "f")
        except (InvalidOperation, ValueError, TypeError):
            return ("invalid", str(raw))
        if not currency:
            return ("invalid", f"{number}|")
        return ("ok", f"{number}|{currency}")
    if mode == "date":
        normalized = _normalize_date_text(value)
        if normalized:
            return ("ok", normalized)
        return ("ok", _norm_name(value))
    if mode == "identifier":
        return ("ok", _norm_identifier(value))
    raise BenchmarkFormatError(f"未知字段规范化方式: {mode}")


def _effective_normalization(key_field: dict, is_v2: bool) -> str:
    mode = key_field.get("normalization")
    if not is_v2:
        return mode or "canonical"
    kind = str(key_field.get("kind") or "")
    if mode and mode not in {"canonical"}:
        return mode
    if kind in {"amount", "money"}:
        return "money"
    if kind == "date":
        return "date"
    if kind in {"identifier", "account"}:
        return "identifier"
    if kind == "quantity":
        return "decimal_value"
    return mode or "canonical"


def _validate_exclusion_entry(entry: Any, where: str) -> dict:
    if not isinstance(entry, dict):
        raise BenchmarkFormatError(f"{where}: metric_exclusion 必须是对象")
    reason_code = entry.get("reason_code")
    if reason_code not in ALLOWED_EXCLUSION_REASONS:
        raise BenchmarkFormatError(
            f"{where}: 不允许的排除理由代码 {reason_code!r}；只允许 {sorted(ALLOWED_EXCLUSION_REASONS)}"
        )
    if not str(entry.get("reason") or "").strip():
        raise BenchmarkFormatError(f"{where}: 排除项缺少 reason")
    if not str(entry.get("reviewer") or "").strip():
        raise BenchmarkFormatError(f"{where}: 排除项缺少 reviewer")
    metrics = entry.get("metrics", entry.get("metric"))
    if metrics is not None:
        if isinstance(metrics, str):
            metrics = [metrics]
        if not isinstance(metrics, list) or not all(isinstance(x, str) and x for x in metrics):
            raise BenchmarkFormatError(f"{where}: metric_exclusion.metrics 必须是字符串列表")
        unknown = [x for x in metrics if x != "*" and x not in METRIC_ORDER]
        if unknown:
            raise BenchmarkFormatError(f"{where}: metric_exclusion 引用了未知指标 {unknown}")
    return entry


def _iter_exclusions(unit: Any, where: str) -> list[dict]:
    if not isinstance(unit, dict):
        return []
    raw = unit.get("metric_exclusion")
    if raw is None:
        return []
    entries = raw if isinstance(raw, list) else [raw]
    return [_validate_exclusion_entry(entry, where) for entry in entries]


def _exclusions_for(unit: Any, metric_id: str, unit_id: Any, where: str, location: dict) -> list[dict]:
    records = []
    for entry in _iter_exclusions(unit, where):
        metrics = entry.get("metrics", entry.get("metric"))
        if metrics is not None:
            if isinstance(metrics, str):
                metrics = [metrics]
            if metric_id not in metrics and "*" not in metrics:
                continue
        records.append({
            "unit_id": unit_id,
            "reason_code": entry["reason_code"],
            "reason": entry["reason"],
            "reviewer": entry["reviewer"],
            "location": location,
        })
    return records


def _loc(**kwargs: Any) -> dict:
    return {key: value for key, value in kwargs.items() if value is not None}


def _make_error(metric_id: str, code: str, unit_id: Any, location: dict,
                detail: str, expected: Any = _MISSING, actual: Any = _MISSING) -> dict:
    error = {
        "metric": metric_id,
        "error_code": code,
        "unit_id": unit_id,
        "location": location,
        "detail": detail,
    }
    if expected is not _MISSING:
        error["expected"] = expected
    if actual is not _MISSING:
        error["actual"] = actual
    return error


def _metric_result(metric_id: str, units_total: int, exclusions: list[dict],
                   scope_excluded: list[dict], errors: list[dict],
                   passed_units: int, diagnostics: list[dict] | None = None) -> dict:
    denominator = max(units_total - len(exclusions), 0)
    numerator = min(passed_units, denominator)
    rate = round(numerator / denominator, 6) if denominator > 0 else None
    error_counts = dict(sorted(Counter(e["error_code"] for e in errors).items()))
    passed = denominator > 0 and not errors and numerator == denominator
    result = {
        "metric_id": metric_id,
        "definition": METRIC_DEFINITIONS[metric_id],
        "exclusion_rule": METRIC_EXCLUSION_RULE,
        "numerator": numerator,
        "denominator": denominator,
        "denominator_total": units_total,
        "rate": rate,
        "threshold": {"min_rate": 1.0, "max_errors": 0},
        "passed": passed,
        "exclusions": exclusions,
        "scope_excluded": scope_excluded,
        "errors": errors,
        "error_counts": error_counts,
    }
    if diagnostics:
        result["diagnostics"] = diagnostics
    return result


def anonymous_identity(row):
    key = row.get("anonymous_key")
    if (row.get("person_type") != "account" or row.get("identity_status") != "unresolved"
            or not isinstance(key, dict) or set(key) != {"start_page", "end_page", "side"}):
        return None
    start, end, side = key["start_page"], key["end_page"], key["side"]
    if type(start) is int and type(end) is int and 0 < start <= end and side in ("left", "right"):
        return start, end, side
    return None


class _Matcher:
    """Matcher between benchmark units and observed units.

    Legacy format 1.0 keeps the deterministic anchor matcher.  Format 2.0 uses
    explicit independent semantic alignment when supplied; otherwise it applies
    normalized proposition matching as a clearly-labelled fallback.  Mechanical
    anchor results are recorded separately as diagnostics only.
    """

    def __init__(self, benchmark: dict, observation: dict, alignment: dict | None = None) -> None:
        self.benchmark = benchmark
        self.obs = observation
        self.is_v2 = benchmark.get("format_version") == FORMAT_VERSION_V2
        self.alignment = alignment if isinstance(alignment, dict) else None
        self.alignment_coverage = _alignment_index(alignment, "coverage")
        self.alignment_facts = _alignment_index(alignment, "facts")
        self.alignment_persons = _alignment_index(alignment, "persons")
        self.person_match_errors: dict[str, tuple[str, str, list[str]]] = {}
        self.adjudication_method = (
            "independent_semantic_alignment" if self.alignment is not None
            else ("normalized_semantic_fallback" if self.is_v2 else "legacy_anchor_v1")
        )
        self.mechanical_diagnostics: list[dict] = []
        self.contract_defects: list[dict] = []
        self.materials = {m.get("material_id"): m for m in observation.get("materials", []) or []
                          if isinstance(m, dict)}
        self.blocks = {b.get("block_id"): b for b in observation.get("blocks", []) or []
                       if isinstance(b, dict)}
        self.excerpts = {q.get("excerpt_id"): q for q in observation.get("excerpts", []) or []
                         if isinstance(q, dict)}
        self.facts = {f.get("fact_id"): f for f in observation.get("facts", []) or []
                      if isinstance(f, dict)}
        self.persons = {p.get("person_id"): p for p in observation.get("persons", []) or []
                        if isinstance(p, dict)}
        self.relations = observation.get("relations", []) or []
        self.bench_materials = {m.get("material_ref"): m for m in benchmark.get("materials", []) or []
                                if isinstance(m, dict)}
        self.person_fields = self._build_person_fields()
        self.person_identity_values = self._build_person_identity_values()
        self.fact_mappings: dict[str, list[str]] = {}
        self.fact_mapping: dict[str, str | None] = {}
        self.fact_match_errors: dict[str, tuple[str, str, list[str]]] = {}
        self.observed_to_expected_fact: dict[str, str] = {}
        self._match_facts()
        self._match_persons()

    def resolve_material_ids(self, material_ref: Any) -> set[str]:
        record = self.bench_materials.get(material_ref, {})
        aliases = {str(material_ref or ""), str(record.get("name") or "")}
        aliases.discard("")
        return {
            mid for mid, material in self.materials.items()
            if mid in aliases or material.get("name") in aliases or material.get("path") in aliases
        }

    def q_page(self, q: dict) -> int | None:
        page = _extract_page(q.get("locator"))
        if page is not None:
            return page
        for block_id in q.get("block_ids", []) or []:
            block = self.blocks.get(block_id)
            if block:
                page = _extract_page(block.get("locator"))
                if page is not None:
                    return page
        return None

    def _anchor_candidates(self, expected_rows: list[dict]) -> dict[str, list[str]]:
        candidates: dict[str, list[str]] = {}
        for expected in expected_rows:
            eid = expected.get("fact_id")
            match = expected.get("match") or {}
            material_ref = match.get("material_ref")
            material_ids = self.resolve_material_ids(material_ref) if material_ref else None
            page = match.get("page")
            quote_anchor = _norm_text(match.get("quote_anchor"))
            statement_anchor = _norm_text(match.get("statement_anchor"))
            found = []
            for fid, fact in self.facts.items():
                if fact.get("lifecycle_status") == "retracted":
                    continue
                if statement_anchor and statement_anchor not in _norm_text(fact.get("statement")):
                    continue
                qualified = False
                for qid in fact.get("source_excerpt_ids", []) or []:
                    q = self.excerpts.get(qid)
                    if not q:
                        continue
                    if material_ids is not None and q.get("material_id") not in material_ids:
                        continue
                    if page is not None and self.q_page(q) != page:
                        continue
                    if quote_anchor and quote_anchor not in _norm_text(q.get("literal_text")):
                        continue
                    qualified = True
                    break
                if qualified:
                    found.append(fid)
            candidates[eid] = sorted(found)
        return candidates

    def _match_facts(self) -> None:
        expected_rows = self.benchmark.get("facts", []) or []
        candidates = self._anchor_candidates(expected_rows)
        self.anchor_candidates = candidates
        reverse: dict[str, list[str]] = defaultdict(list)
        for eid, found in candidates.items():
            if len(found) == 1:
                reverse[found[0]].append(eid)
        for expected in expected_rows:
            eid = expected.get("fact_id")
            if self.is_v2 and self.alignment is not None:
                if eid not in self.alignment_facts:
                    self.fact_mappings[eid] = []
                    self.fact_mapping[eid] = None
                    self.fact_match_errors[eid] = (
                        "semantic_alignment_missing",
                        "独立语义对齐记录未覆盖该基准命题", [],
                    )
                    continue
                entry = self.alignment_facts[eid]
                ids = _alignment_observed_ids(entry)
                missing = [fid for fid in ids if fid not in self.facts]
                if not ids or missing:
                    self.fact_mappings[eid] = []
                    self.fact_mapping[eid] = None
                    self.fact_match_errors[eid] = (
                        "aligned_fact_missing",
                        f"语义对齐指向的观测事实不存在或缺失: {ids}", ids,
                    )
                    continue
                self.fact_mappings[eid] = ids
                self.fact_mapping[eid] = ids[0]
                for fid in ids:
                    self.observed_to_expected_fact.setdefault(fid, eid)
                if not set(ids) & set(candidates.get(eid, [])):
                    self.mechanical_diagnostics.append({
                        "code": "anchor_mismatch_ignored_by_semantic_alignment",
                        "expected_fact_id": eid,
                        "anchor_candidates": candidates.get(eid, []),
                        "aligned_fact_ids": ids,
                        "basis": entry.get("basis"),
                    })
                continue
            found = candidates.get(eid, [])
            if not found:
                self.fact_mappings[eid] = []
                self.fact_mapping[eid] = None
                self.fact_match_errors[eid] = (
                    "expected_fact_not_found", "未在观测输出中找到匹配的正式事实", [],
                )
            elif len(found) > 1:
                self.fact_mappings[eid] = []
                self.fact_mapping[eid] = None
                self.fact_match_errors[eid] = (
                    "ambiguous_fact_match", f"匹配到多条正式事实: {found}", found,
                )
            else:
                fid = found[0]
                if len(reverse.get(fid, [])) > 1:
                    self.fact_mappings[eid] = []
                    self.fact_mapping[eid] = None
                    self.fact_match_errors[eid] = (
                        "ambiguous_expected_fact_mapping",
                        f"多条基准事实映射到同一正式事实 {fid}: {reverse[fid]}", found,
                    )
                else:
                    self.fact_mappings[eid] = [fid]
                    self.fact_mapping[eid] = fid
                    self.observed_to_expected_fact[fid] = eid

    def mapped_facts(self, eid: Any) -> list[dict]:
        return [self.facts[fid] for fid in self.fact_mappings.get(eid, []) if fid in self.facts]

    def _build_person_fields(self) -> dict[str, dict]:
        fields: dict[str, dict] = {}
        for pid, person in self.persons.items():
            values: list[str] = []
            qids: set[str] = set()
            for field in ("name_variants", "roles"):
                for item in person.get(field, []) or []:
                    if isinstance(item, dict):
                        values.append(str(item.get("value") or ""))
                        qids.update(str(q) for q in item.get("source_excerpt_ids", []) or [])
            values.append(str(person.get("display_name") or ""))
            clean = [value for value in values if value]
            fields[pid] = {
                "values": clean,
                "norm_values": [_norm_text(value) for value in clean],
                "qids": qids,
            }
        return fields

    def _build_person_identity_values(self) -> dict[str, dict]:
        result: dict[str, dict] = {}
        for pid, person in self.persons.items():
            display = _norm_name(person.get("display_name"))
            variants = []
            for item in person.get("name_variants", []) or []:
                if isinstance(item, dict) and item.get("value"):
                    variants.append(_norm_name(item.get("value")))
            result[pid] = {"display": display, "variants": set(variants)}
        return result

    def _match_persons(self) -> None:
        expected_persons = self.benchmark.get("persons", []) or []
        self.expected_to_observed_persons: dict[str, list[str]] = {
            row.get("person_ref"): [] for row in expected_persons if isinstance(row, dict)
        }
        self.observed_to_expected_persons: dict[str, list[str]] = {pid: [] for pid in self.persons}
        for expected in expected_persons:
            ref = expected.get("person_ref")
            if self.is_v2 and "anonymous_key" in expected:
                key = anonymous_identity(expected)
                hits = [pid for pid, row in self.persons.items() if key and anonymous_identity(row) == key]
                if len(hits) == 1 and (self.alignment is None or
                        (ref in self.alignment_persons and
                         _alignment_observed_ids(self.alignment_persons[ref]) == hits)):
                    self.expected_to_observed_persons[ref] = hits
                    self.observed_to_expected_persons[hits[0]].append(ref)
                else:
                    self.person_match_errors[ref] = ("anonymous_key_mismatch", "匿名账号不唯一或对齐不符", hits)
                continue
            if self.is_v2 and self.alignment is not None:
                if ref not in self.alignment_persons:
                    continue
                entry = self.alignment_persons[ref]
                raw_ids = _alignment_observed_ids(entry)
                invalid = [pid for pid in raw_ids if pid not in self.persons]
                if not raw_ids or invalid:
                    self.person_match_errors[ref] = (
                        "aligned_person_missing",
                        f"语义对齐指向的观测人物不存在或缺失: {invalid or raw_ids}", raw_ids,
                    )
                    continue
                for pid in raw_ids:
                    self.expected_to_observed_persons.setdefault(ref, []).append(pid)
                    self.observed_to_expected_persons.setdefault(pid, []).append(ref)
                continue
            if self.is_v2:
                targets = {
                    _norm_name(expected.get("display_name")),
                    *(_norm_name(alias) for alias in expected.get("aliases", []) or [] if alias),
                    *(_norm_name(alias) for alias in expected.get("match_quotes", []) or [] if alias),
                }
                targets.discard("")
                for pid, values in self.person_identity_values.items():
                    observed_names = {values.get("display", ""), *values.get("variants", set())}
                    if observed_names & targets:
                        self.expected_to_observed_persons.setdefault(ref, []).append(pid)
                        self.observed_to_expected_persons.setdefault(pid, []).append(ref)
                continue
            quotes = [_norm_text(q) for q in expected.get("match_quotes", []) or [] if _norm_text(q)]
            for pid, fields in self.person_fields.items():
                hit = any(
                    quote and any(quote in value for value in fields["norm_values"])
                    for quote in quotes
                )
                if hit:
                    self.expected_to_observed_persons.setdefault(ref, []).append(pid)
                    self.observed_to_expected_persons.setdefault(pid, []).append(ref)

    def person_requires_basis(self, pid: str) -> bool:
        fields = self.person_fields.get(pid, {})
        qids = fields.get("qids", set())
        material_ids = {
            self.excerpts[qid].get("material_id") for qid in qids if qid in self.excerpts
        }
        return len(qids) >= 2 or len(material_ids) >= 2

    def expected_fact_location(self, expected: dict) -> dict:
        match = expected.get("match") or {}
        location = _loc(
            expected_fact_id=expected.get("fact_id"),
            material_ref=match.get("material_ref"),
            page=match.get("page"),
            quote_anchor=match.get("quote_anchor"),
            statement_anchor=match.get("statement_anchor"),
        )
        if isinstance(expected.get("proposition"), dict):
            location["proposition"] = expected.get("proposition")
        return location

    def fact_match_error(self, metric_id: str, expected: dict) -> dict | None:
        eid = expected.get("fact_id")
        if self.fact_mapping.get(eid):
            return None
        code, detail, found = self.fact_match_errors.get(
            eid, ("expected_fact_not_found", "未找到匹配的正式事实", []),
        )
        location = self.expected_fact_location(expected)
        if found:
            location["observed_fact_ids"] = found
        return _make_error(metric_id, code, eid, location, detail)


def _check_source_chain(fact: dict, matcher: _Matcher, expected_quote: Any = None) -> list[tuple[str, dict, str]]:
    problems: list[tuple[str, dict, str]] = []
    qids = fact.get("source_excerpt_ids", []) or []
    if not qids:
        problems.append(("source_missing", {}, "事实缺少 source_excerpt_ids"))
    for qid in qids:
        q = matcher.excerpts.get(qid)
        if not q:
            problems.append(("source_ref_dangling", {"excerpt_id": qid}, f"原文摘录 {qid} 不存在"))
            continue
        mid = q.get("material_id")
        material = matcher.materials.get(mid)
        if not material:
            problems.append(("material_missing", {"excerpt_id": qid, "material_id": mid},
                             f"原文摘录 {qid} 的材料 {mid} 不存在"))
            continue
        locator = str(q.get("locator") or "").strip()
        if not locator:
            problems.append(("locator_missing", {"excerpt_id": qid, "material_id": mid},
                             f"原文摘录 {qid} 缺少页码／子项定位"))
        literal = str(q.get("literal_text") or "")
        if not literal.strip():
            problems.append(("source_literal_mismatch", {"excerpt_id": qid, "material_id": mid},
                             f"原文摘录 {qid} 的 literal_text 为空"))
        if expected_quote and _norm_text(expected_quote) not in _norm_text(literal):
            problems.append(("source_literal_mismatch", {"excerpt_id": qid, "material_id": mid},
                             f"原文摘录 {qid} 未包含基准引用片段"))
        block_ids = q.get("block_ids", []) or []
        source_texts: list[str] = []
        if block_ids:
            for block_id in block_ids:
                block = matcher.blocks.get(block_id)
                if not block:
                    problems.append(("source_block_missing", {"excerpt_id": qid, "block_id": block_id},
                                     f"原文摘录 {qid} 引用的内容块 {block_id} 不存在"))
                else:
                    source_texts.append(str(block.get("text") or ""))
        else:
            for field in ("effective_text", "text"):
                if material.get(field):
                    source_texts.append(str(material.get(field)))
        if not source_texts:
            problems.append(("source_text_unavailable", {"excerpt_id": qid, "material_id": mid},
                             "缺少可核对的来源文本或内容块"))
        elif literal.strip() and _norm_text(literal) not in _norm_text("\n".join(source_texts)):
            problems.append(("source_literal_not_in_source",
                             {"excerpt_id": qid, "block_ids": block_ids},
                             "原文摘录未在引用内容块／来源文本中逐字命中"))
    if fact.get("reading_status") == "original_checked":
        for qid in qids:
            q = matcher.excerpts.get(qid)
            if q and q.get("verification_status") != "original_checked":
                problems.append(("original_checked_without_q_verification", {"excerpt_id": qid},
                                 "事实标记 original_checked 但原文摘录未完成原件核读"))
                break
    return problems


def _metric_coverage(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "coverage_item_recall"
    expected_items = benchmark.get("coverage_items", []) or []
    observed_items: list[tuple[dict, dict]] = []
    for entry in (observation.get("coverage") or {}).get("entries", []) or []:
        if not isinstance(entry, dict):
            continue
        for item in entry.get("items", []) or []:
            if isinstance(item, dict):
                observed_items.append((item, entry))
    observed_by_id = {str(item.get("item_id")): (item, entry) for item, entry in observed_items}

    def item_page(item: dict, entry: dict) -> int | None:
        for candidate in (item.get("locator"), entry.get("locator")):
            page = _extract_page(candidate)
            if page is not None:
                return page
        for block_id in item.get("block_ids", []) or entry.get("block_ids", []) or []:
            block = matcher.blocks.get(block_id)
            if block:
                page = _extract_page(block.get("locator"))
                if page is not None:
                    return page
        return None

    item_literals: dict[int, list[str]] = {}
    for item, _entry in observed_items:
        texts = []
        for qid in item.get("source_excerpt_ids", []) or []:
            q = matcher.excerpts.get(qid)
            if q:
                texts.append(_norm_text(q.get("literal_text")))
        item_literals[id(item)] = texts

    def evaluate_item(expected: dict, eid: str, location: dict, item: dict,
                      entry: dict) -> list[dict]:
        unit_errors: list[dict] = []
        actual_status = item.get("status")
        acceptable = expected.get("acceptable_dispositions") or [expected.get("expected_disposition")]
        observed_location = {
            **location,
            "observed_item_id": item.get("item_id"),
            "block_id": entry.get("block_id"),
            "material_id": item.get("material_id"),
            "locator": item.get("locator"),
        }
        if actual_status not in acceptable:
            unit_errors.append(_make_error(
                metric_id, "coverage_disposition_invalid", eid, observed_location,
                f"事项处置不符合基准预期: {actual_status}",
                expected=acceptable, actual=actual_status,
            ))
        if actual_status == "extracted":
            fact_ids = item.get("fact_ids", []) or []
            if not fact_ids or any(fid not in matcher.facts for fid in fact_ids):
                unit_errors.append(_make_error(
                    metric_id, "coverage_extracted_without_fact", eid, observed_location,
                    "extracted 事项缺少有效的事实引用",
                    expected="non-empty existing fact_ids", actual=fact_ids,
                ))
        elif actual_status == "duplicate":
            fact_ids = item.get("fact_ids", []) or []
            confirmed = any(
                relation.get("relation_type") == "duplicates"
                and relation.get("review_status") == "confirmed"
                and (relation.get("from_id") in fact_ids or relation.get("to_id") in fact_ids)
                for relation in matcher.relations if isinstance(relation, dict)
            )
            if not fact_ids or not confirmed:
                unit_errors.append(_make_error(
                    metric_id, "coverage_duplicate_without_confirmed_relation", eid,
                    observed_location, "duplicate 事项缺少已确认的重复关系",
                    expected="confirmed duplicates relation", actual=fact_ids,
                ))
        elif actual_status in {"source_only", "out_of_scope", "pending_verification", "unreadable"}:
            reason = str(item.get("reason") or "").strip()
            reason_code = str(item.get("reason_code") or "").strip()
            if not reason or not reason_code:
                unit_errors.append(_make_error(
                    metric_id, "coverage_reason_missing", eid, observed_location,
                    "非提取处置缺少 reason_code 或 reason",
                ))
            if actual_status == "source_only":
                if set(acceptable) == {"source_only", "duplicate"}:
                    groups = [g for g in benchmark.get("receipt_number_duplicates", [])
                              if eid in g["coverage_item_ids"] and g.get("fact_ids")]
                    for group in groups:
                        targets = [oid for fid in group["fact_ids"] for oid in matcher.fact_mappings.get(fid, [])]
                        if (reason_code != "repeated_display_covered" or str(group["number"]) not in reason
                                or not any(oid in matcher.facts and (oid in reason or any(
                                    re.search(rf"\bP{item_page(i, e)}\b", reason) for i, e in observed_items
                                    if i.get("status") == "extracted" and oid in i.get("fact_ids", []) and item_page(i, e)
                                )) for oid in targets)):
                            unit_errors.append(_make_error(metric_id, "repeat_source_unlinked", eid,
                                observed_location, "重复展示须注明编号与对应主图页或正式事实 ID"))
                masks = (
                    reason_code in {"ocr_unverified", "semantic_review_pending", "illegible"}
                    or bool(re.search(r"未.*核读|尚未|错漏|质量较差", reason))
                )
                if masks:
                    unit_errors.append(_make_error(
                        metric_id, "coverage_source_only_masks_unread", eid, observed_location,
                        "source_only 不得掩盖未核读、未提取或质量不足",
                        actual={"reason_code": reason_code, "reason": reason},
                    ))
        return unit_errors

    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0
    matched_observed_ids: set[str] = set()
    for expected in expected_items:
        eid = expected.get("item_id")
        location = _loc(
            expected_item_id=eid,
            material_ref=expected.get("material_ref"),
            page=expected.get("page"),
            locator=expected.get("locator_token"),
            quote_anchor=expected.get("quote_anchor"),
        )
        unit_exclusions = _exclusions_for(expected, metric_id, eid,
                                          f"benchmark.coverage_items[{eid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        mapped_errors: list[dict] = []
        if matcher.is_v2 and matcher.alignment is not None:
            if eid not in matcher.alignment_coverage:
                errors.append(_make_error(
                    metric_id, "semantic_alignment_missing", eid, location,
                    "独立语义对齐记录未覆盖该基准页内事项",
                ))
                continue
            alignment_entry = matcher.alignment_coverage[eid]
            mapped_ids = _alignment_observed_ids(alignment_entry)
            missing_ids = [oid for oid in mapped_ids if oid not in observed_by_id]
            if not mapped_ids or missing_ids:
                errors.append(_make_error(
                    metric_id, "coverage_alignment_target_missing", eid,
                    {**location, "mapped_observed_item_ids": mapped_ids},
                    f"语义对齐指向的观测事项不存在或缺失: {mapped_ids}",
                ))
                continue
            for oid in mapped_ids:
                item, entry = observed_by_id[oid]
                matched_observed_ids.add(oid)
                mapped_errors.extend(evaluate_item(expected, eid, location, item, entry))
            if mapped_errors:
                errors.extend(mapped_errors)
            else:
                passed += 1
            continue
        material_ids = matcher.resolve_material_ids(expected.get("material_ref")) \
            if expected.get("material_ref") else None
        page = expected.get("page")
        quote = _norm_text(expected.get("quote_anchor"))
        candidates = []
        for item, entry in observed_items:
            if material_ids is not None and item.get("material_id") not in material_ids:
                continue
            if page is not None and item_page(item, entry) != page:
                continue
            if quote and not any(quote in text for text in item_literals.get(id(item), [])):
                continue
            candidates.append((item, entry))
        if not candidates:
            errors.append(_make_error(metric_id, "coverage_item_not_registered", eid, location,
                                      "未在观测覆盖账中登记匹配的页内事项"))
            continue
        if len(candidates) > 1:
            observed_ids = [item.get("item_id") for item, _entry in candidates]
            errors.append(_make_error(metric_id, "coverage_ambiguous_match", eid,
                                      {**location, "observed_item_ids": observed_ids},
                                      f"匹配到多条页内事项: {observed_ids}"))
            continue
        item, entry = candidates[0]
        matched_observed_ids.add(str(item.get("item_id")))
        unit_errors = evaluate_item(expected, eid, location, item, entry)
        if unit_errors:
            errors.extend(unit_errors)
        else:
            passed += 1
    diagnostics = []
    for item, entry in observed_items:
        if str(item.get("item_id")) not in matched_observed_ids:
            diagnostics.append({
                "code": "unexpected_observed_coverage_item",
                "unit_id": item.get("item_id"),
                "location": _loc(block_id=entry.get("block_id"), material_id=entry.get("material_id"),
                                 locator=item.get("locator")),
            })
    return _metric_result(metric_id, len(expected_items), exclusions, [], errors, passed, diagnostics)


def _metric_source_support(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "source_support"
    expected_facts = benchmark.get("facts", []) or []
    exclusions: list[dict] = []
    scope_excluded: list[dict] = []
    errors: list[dict] = []
    passed = 0
    units_total = 0
    for expected in expected_facts:
        eid = expected.get("fact_id")
        if not expected.get("display_expected", True):
            scope_excluded.append({
                "unit_id": eid,
                "reason_code": "scope_not_displayed",
                "reason": "基准标记为非对外展示事实，不纳入对外来源支持指标",
            })
            continue
        units_total += 1
        location = matcher.expected_fact_location(expected)
        unit_exclusions = _exclusions_for(expected, metric_id, eid,
                                          f"benchmark.facts[{eid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        mapped_facts = matcher.mapped_facts(eid)
        if not mapped_facts:
            error = matcher.fact_match_error(metric_id, expected)
            if error:
                errors.append(error)
            continue
        unit_errors: list[dict] = []
        level = (expected.get("source_support") or {}).get("level", "full")
        for fact in mapped_facts:
            fid = fact.get("fact_id")
            observed_location = {**location, "observed_fact_id": fid}
            if fact.get("lifecycle_status") != "active":
                unit_errors.append(_make_error(
                    metric_id, "fact_not_active", eid, observed_location,
                    "对外展示事实不是 active 状态", actual=fact.get("lifecycle_status"),
                ))
            quote = None if matcher.is_v2 else (expected.get("match") or {}).get("quote_anchor")
            for code, extra, detail in _check_source_chain(fact, matcher, quote):
                unit_errors.append(_make_error(metric_id, code, eid,
                                               {**observed_location, **extra}, detail))
            if level == "partial_pending":
                marked = (
                    fact.get("reading_status") == "unresolved"
                    or fact.get("proof_scope") == "underlying_fact_pending"
                    or fact.get("presentation") != "timeline"
                )
                if not marked:
                    unit_errors.append(_make_error(
                        metric_id, "partial_support_not_flagged", eid, observed_location,
                        "基准标注为部分支持待核，但观测事实未标待核或未限制展示",
                        expected="reading_status=unresolved 或 proof_scope=underlying_fact_pending 或非 timeline",
                        actual={"reading_status": fact.get("reading_status"),
                                "proof_scope": fact.get("proof_scope"),
                                "presentation": fact.get("presentation")},
                    ))
        if unit_errors:
            errors.extend(unit_errors)
        else:
            passed += 1
    return _metric_result(metric_id, units_total, exclusions, scope_excluded, errors, passed)


def _metric_person_false_merge(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "person_false_merge"
    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0
    units_total = 0
    diagnostics: list[dict] = []
    for pid in sorted(matcher.persons):
        person = matcher.persons[pid]
        mapped = matcher.observed_to_expected_persons.get(pid, [])
        if not mapped:
            diagnostics.append({
                "code": "unmapped_observed_person",
                "unit_id": pid,
                "location": {"observed_person_id": pid, "display_name": person.get("display_name")},
            })
            continue
        location = {
            "observed_person_id": pid,
            "display_name": person.get("display_name"),
            "expected_person_refs": mapped,
        }
        units_total += 1
        unit_exclusions = _exclusions_for(person, metric_id, pid, f"observation.persons[{pid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        unit_errors: list[dict] = []
        if len(mapped) > 1:
            unit_errors.append(_make_error(
                metric_id, "person_false_merge", pid, location,
                f"一个人物实体合并了多个基准身份: {mapped}",
                expected="one benchmark identity per observed person", actual=mapped,
            ))
        if matcher.person_requires_basis(pid) and not _has_content(person.get("identity_basis")):
            unit_errors.append(_make_error(
                metric_id, "merge_without_basis", pid, location,
                "多来源人物复用缺少 identity_basis",
                expected="non-empty identity_basis", actual=person.get("identity_basis"),
            ))
        if unit_errors:
            errors.extend(unit_errors)
        else:
            passed += 1
    return _metric_result(metric_id, units_total, exclusions, [], errors, passed, diagnostics)


def _metric_person_missed_merge(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "person_missed_merge"
    expected_persons = benchmark.get("persons", []) or []
    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0
    for expected in expected_persons:
        ref = expected.get("person_ref")
        location = {
            "expected_person_ref": ref,
            "display_name": expected.get("display_name"),
            "match_quotes": expected.get("match_quotes", []),
        }
        unit_exclusions = _exclusions_for(expected, metric_id, ref,
                                          f"benchmark.persons[{ref}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        mapped = matcher.expected_to_observed_persons.get(ref, [])
        if not mapped:
            code, detail, found = matcher.person_match_errors.get(
                ref, ("expected_person_missing", "基准人物未在观测人物表中出现", []))
            loc = {**location, "observed_person_ids": found} if found else location
            errors.append(_make_error(metric_id, code, ref, loc, detail))
            continue
        if len(mapped) > 1:
            errors.append(_make_error(
                metric_id, "person_missed_merge", ref,
                {**location, "observed_person_ids": mapped},
                f"同一基准人物被拆分为多个人物实体: {mapped}",
                expected="one observed person", actual=mapped,
            ))
            continue
        passed += 1
    return _metric_result(metric_id, len(expected_persons), exclusions, [], errors, passed)


def _metric_statement_attribution(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "statement_attribution"
    samples = benchmark.get("attribution_samples", []) or []
    expected_by_id = {f.get("fact_id"): f for f in benchmark.get("facts", []) or []
                      if isinstance(f, dict)}

    def person_names_for_ref(ref: Any) -> set[str]:
        names: set[str] = set()
        for pid in matcher.expected_to_observed_persons.get(ref, []) or []:
            person = matcher.persons.get(pid, {})
            if person.get("display_name"):
                names.add(_norm_name(person.get("display_name")))
            for item in person.get("name_variants", []) or []:
                if isinstance(item, dict) and item.get("value"):
                    names.add(_norm_name(item.get("value")))
        names.discard("")
        return names

    if matcher.is_v2:
        for fid, fact in matcher.facts.items():
            if fact.get("lifecycle_status") == "retracted":
                continue
            attribution_obj = fact.get("attribution")
            if isinstance(attribution_obj, dict) and attribution_obj.get("kind") == "account_statement" \
                    and not (attribution_obj.get("actor_person_ids") or []):
                if not any(d.get("code") == "account_statement_without_actor_person_ids"
                           and d.get("observed_fact_id") == fid for d in matcher.contract_defects):
                    matcher.contract_defects.append({
                        "code": "account_statement_without_actor_person_ids",
                        "observed_fact_id": fid,
                        "sample_id": None,
                        "detail": "account_statement 只有 account_label 或为空，未绑定 actor_person_ids",
                    })
    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0
    for sample in samples:
        sid = sample.get("sample_id")
        eid = sample.get("fact_id")
        location = {
            "sample_id": sid,
            "expected_fact_id": eid,
            "quote_anchor": sample.get("quote_anchor"),
        }
        expected_fact = expected_by_id.get(eid)
        if expected_fact:
            match = expected_fact.get("match") or {}
            location["material_ref"] = match.get("material_ref")
            location["page"] = match.get("page")
        unit_exclusions = _exclusions_for(sample, metric_id, sid,
                                          f"benchmark.attribution_samples[{sid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        mapped_facts = matcher.mapped_facts(eid)
        if not mapped_facts:
            code, detail, found = matcher.fact_match_errors.get(
                eid, ("sample_fact_not_found", "未找到样本对应事实", []),
            )
            errors.append(_make_error(
                metric_id, "sample_fact_not_found",
                sid, {**location, "observed_fact_ids": found}, detail,
            ))
            continue
        unit_errors: list[dict] = []
        for fact in mapped_facts:
            fid = fact.get("fact_id")
            observed_location = {**location, "observed_fact_id": fid}
            expected_scope = sample.get("expected_proof_scope")
            if expected_scope and fact.get("proof_scope") != expected_scope:
                unit_errors.append(_make_error(
                    metric_id, "attribution_proof_scope_mismatch", sid, observed_location,
                    f"归属样本证明范围应为 {expected_scope}，实际为 {fact.get('proof_scope')}",
                    expected=expected_scope, actual=fact.get("proof_scope"),
                ))
            attribution = fact.get("attribution")
            if not isinstance(attribution, dict) or not attribution.get("kind"):
                unit_errors.append(_make_error(
                    metric_id, "missing_attribution", sid, observed_location,
                    "缺少结构化 attribution；仅在陈述文本补写“称/显示”等关键词不能通过",
                    expected={"kind": sample.get("expected_kind")}, actual=attribution,
                ))
                continue
            expected_kind = sample.get("expected_kind")
            if expected_kind and attribution.get("kind") != expected_kind:
                unit_errors.append(_make_error(
                    metric_id, "attribution_kind_mismatch", sid, observed_location,
                    f"归属类型应为 {expected_kind}，实际为 {attribution.get('kind')}",
                    expected=expected_kind, actual=attribution.get("kind"),
                ))
            actor_ids = attribution.get("actor_person_ids", []) or []
            if matcher.is_v2 and attribution.get("kind") == "account_statement" and not actor_ids:
                unit_errors.append(_make_error(
                    metric_id, "attribution_actor_missing", sid, observed_location,
                    "account_statement 缺少 actor_person_ids，account_label 不能替代账号人物主体",
                    expected=sample.get("expected_actor_person_ref"), actual=actor_ids,
                ))
            expected_actor = sample.get("expected_actor_person_ref")
            if expected_actor:
                matched_actor = any(
                    expected_actor in matcher.observed_to_expected_persons.get(str(aid), [])
                    for aid in actor_ids
                )
                if not matched_actor and not (
                        matcher.is_v2 and attribution.get("kind") == "account_statement" and not actor_ids):
                    unit_errors.append(_make_error(
                        metric_id, "attribution_actor_mismatch", sid, observed_location,
                        f"陈述者未指向基准人物 {expected_actor}",
                        expected=expected_actor, actual=actor_ids,
                    ))
                if matcher.is_v2:
                    for aid in actor_ids:
                        if str(aid) not in matcher.persons:
                            matcher.contract_defects.append({
                                "code": "attribution_actor_dangling",
                                "observed_fact_id": fid,
                                "actor_person_id": aid,
                            })
                            unit_errors.append(_make_error(
                                metric_id, "attribution_actor_dangling", sid,
                                {**observed_location, "actor_person_id": aid},
                                f"attribution.actor_person_ids 指向不存在的人物 {aid}",
                            ))
                    expected_names = person_names_for_ref(expected_actor)
                    statement_norm = _norm_name(fact.get("statement", ""))
                    if expected_names and statement_norm and not any(name in statement_norm for name in expected_names):
                        other_names: set[str] = set()
                        for expected_person in benchmark.get("persons", []) or []:
                            other_ref = expected_person.get("person_ref")
                            if other_ref != expected_actor:
                                other_names |= person_names_for_ref(other_ref)
                        if any(name in statement_norm for name in other_names if name):
                            unit_errors.append(_make_error(
                                metric_id, "attribution_content_mismatch", sid, observed_location,
                                f"事实表述中的陈述者与结构化归属 {expected_actor} 不一致",
                                expected=expected_actor, actual=attribution.get("kind"),
                            ))
            expected_account = sample.get("expected_account_label")
            if expected_account is not None and attribution.get("account_label") != expected_account:
                unit_errors.append(_make_error(
                    metric_id, "attribution_account_mismatch", sid, observed_location,
                    f"账号主体应为 {expected_account}，实际为 {attribution.get('account_label')}",
                    expected=expected_account, actual=attribution.get("account_label"),
                ))
            attr_qids = attribution.get("source_excerpt_ids", []) or []
            if not attr_qids:
                unit_errors.append(_make_error(
                    metric_id, "attribution_source_missing", sid, observed_location,
                    "归属缺少 source_excerpt_ids",
                ))
            else:
                anchor = _norm_text(sample.get("quote_anchor"))
                literals = []
                for qid in attr_qids:
                    q = matcher.excerpts.get(qid)
                    if not q:
                        unit_errors.append(_make_error(
                            metric_id, "attribution_source_missing", sid,
                            {**observed_location, "excerpt_id": qid},
                            f"归属来源 {qid} 不存在",
                        ))
                        continue
                    literals.append(_norm_text(q.get("literal_text")))
                if not matcher.is_v2 and anchor and literals and not any(anchor in text for text in literals):
                    unit_errors.append(_make_error(
                        metric_id, "attribution_source_quote_mismatch", sid, observed_location,
                        "归属来源原文未包含基准引用片段", expected=sample.get("quote_anchor"),
                        actual=literals,
                    ))
        if unit_errors:
            errors.extend(unit_errors)
        else:
            passed += 1
    return _metric_result(metric_id, len(samples), exclusions, [], errors, passed)


def _metric_proof_scope(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "proof_scope_upgrade"
    expected_facts = benchmark.get("facts", []) or []
    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0
    unaligned: list[dict] = []
    for expected in expected_facts:
        eid = expected.get("fact_id")
        location = matcher.expected_fact_location(expected)
        unit_exclusions = _exclusions_for(expected, metric_id, eid,
                                          f"benchmark.facts[{eid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        mapped_facts = matcher.mapped_facts(eid)
        if not mapped_facts:
            if matcher.is_v2:
                unaligned.append({
                    "unit_id": eid,
                    "reason_code": "alignment_missing_or_not_matched",
                    "reason": "事实尚未语义对齐；证明范围指标仅对已语义对齐事实判断，不默认记为证明范围失败",
                    "location": location,
                })
                continue
            error = matcher.fact_match_error(metric_id, expected)
            if error:
                errors.append(error)
            continue
        spec = expected.get("proof_scope") or {}
        expected_scope = spec.get("expected")
        allowed = spec.get("allowed") or ([expected_scope] if expected_scope else [])
        unit_failed = False
        for fact in mapped_facts:
            fid = fact.get("fact_id")
            observed_location = {**location, "observed_fact_id": fid}
            actual = fact.get("proof_scope")
            if actual not in allowed:
                upgraded = (
                    actual in PROOF_SCOPE_UPGRADES.get(expected_scope, set())
                    or any(actual in PROOF_SCOPE_UPGRADES.get(item, set()) for item in allowed)
                )
                code = "proof_scope_upgraded" if upgraded else "proof_scope_mismatch"
                detail = (
                    f"证明范围由 {allowed} 升级为 {actual}" if upgraded
                    else f"证明范围与基准允许集合不一致: 实际 {actual}"
                )
                errors.append(_make_error(
                    metric_id, code, eid, observed_location, detail,
                    expected=allowed, actual=actual,
                ))
                unit_failed = True
        if not unit_failed:
            passed += 1
    units_total = len(expected_facts) - len(unaligned)
    result = _metric_result(metric_id, units_total, exclusions, unaligned, errors, passed)
    result["aligned_units"] = units_total
    result["unaligned_units"] = unaligned
    return result


def _metric_key_fields(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "key_field_accuracy"
    units: list[tuple[dict, dict]] = []
    for expected in benchmark.get("facts", []) or []:
        for key_field in expected.get("key_fields", []) or []:
            if isinstance(key_field, dict):
                units.append((expected, key_field))
    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0
    for expected, key_field in units:
        eid = expected.get("fact_id")
        field_id = key_field.get("field_id")
        location = {
            "expected_fact_id": eid,
            "field_id": field_id,
            "field_kind": key_field.get("kind"),
            "observed_path": key_field.get("observed_path"),
        }
        unit_exclusions = _exclusions_for(key_field, metric_id, field_id,
                                          f"benchmark.key_fields[{field_id}]", location)
        if not unit_exclusions:
            unit_exclusions = _exclusions_for(expected, metric_id, field_id,
                                              f"benchmark.facts[{eid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        mapped_facts = matcher.mapped_facts(eid)
        if not mapped_facts:
            code, detail, found = matcher.fact_match_errors.get(
                eid, ("expected_fact_not_found", "未找到匹配的正式事实", []),
            )
            errors.append(_make_error(
                metric_id, "key_field_fact_not_found", field_id,
                {**location, "observed_fact_ids": found},
                f"关键字段所属事实未匹配: {detail}",
            ))
            continue
        mode = _effective_normalization(key_field, matcher.is_v2)
        expected_status, expected_norm = _normalize_value(key_field.get("expected"), mode)
        matched_any = False
        missing_locations: list[dict] = []
        mismatch: tuple[dict, Any] | None = None
        for fact in mapped_facts:
            fid = fact.get("fact_id")
            observed_location = {**location, "observed_fact_id": fid}
            found, actual = _get_path(fact, key_field.get("observed_path", ""))
            if not found:
                missing_locations.append(observed_location)
                continue
            actual_status, actual_norm = _normalize_value(actual, mode)
            if expected_status == "ok" and actual_status == "ok" and expected_norm == actual_norm:
                matched_any = True
                break
            mismatch = (observed_location, actual)
        if matched_any:
            passed += 1
            continue
        if mismatch is not None:
            observed_location, actual = mismatch
            errors.append(_make_error(
                metric_id, "key_field_mismatch", field_id, observed_location,
                f"关键字段 {key_field.get('kind')} 不一致",
                expected=key_field.get("expected"), actual=actual,
            ))
        else:
            errors.append(_make_error(
                metric_id, "key_field_missing", field_id,
                missing_locations[0] if missing_locations else location,
                "观测事实缺少该关键字段路径",
                expected=key_field.get("expected"), actual=None,
            ))
    return _metric_result(metric_id, len(units), exclusions, [], errors, passed)


def _metric_duplicate_relations(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "duplicate_relation"
    groups = benchmark.get("duplicate_groups", []) or []
    events = (observation.get("chronology") or {}).get("events", []) or []
    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0

    confirmed_edges: dict[str, set[str]] = defaultdict(set)
    duplicate_relations: list[dict] = []
    for relation in matcher.relations:
        if not isinstance(relation, dict) or relation.get("relation_type") != "duplicates":
            continue
        if relation.get("from_type") not in {"fact", None} or relation.get("to_type") not in {"fact", None}:
            continue
        duplicate_relations.append(relation)
        if relation.get("review_status") == "confirmed":
            left, right = str(relation.get("from_id")), str(relation.get("to_id"))
            confirmed_edges[left].add(right)
            confirmed_edges[right].add(left)

    def connected_component(start: str) -> set[str]:
        seen: set[str] = set()
        stack = [start]
        while stack:
            current = stack.pop()
            if current in seen:
                continue
            seen.add(current)
            stack.extend(confirmed_edges.get(current, ()))
        return seen

    expected_group_sets = [set(g.get("fact_ids", []) or []) for g in groups if isinstance(g, dict)]

    for group in groups:
        gid = group.get("group_id")
        member_eids = list(group.get("fact_ids", []) or [])
        location = {"group_id": gid, "expected_fact_ids": member_eids}
        unit_exclusions = _exclusions_for(group, metric_id, gid,
                                          f"benchmark.duplicate_groups[{gid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        member_fids: dict[str, list[str]] = {}
        unit_errors: list[dict] = []
        for eid in member_eids:
            mapped_ids = list(matcher.fact_mappings.get(eid, []) or [])
            if not mapped_ids:
                unit_errors.append(_make_error(
                    metric_id, "duplicate_member_not_found", gid,
                    {**location, "expected_fact_id": eid},
                    "重复组基准事实未在观测输出中找到",
                ))
            else:
                member_fids[eid] = mapped_ids
        if len(member_fids) != len(member_eids):
            errors.extend(unit_errors)
            continue
        fids = {fid for mapped_ids in member_fids.values() for fid in mapped_ids}
        component = connected_component(next(iter(sorted(fids))))
        if not fids.issubset(component):
            not_confirmed = [
                relation.get("relation_id") for relation in duplicate_relations
                if relation.get("from_id") in fids and relation.get("to_id") in fids
                and relation.get("review_status") != "confirmed"
            ]
            if not_confirmed:
                unit_errors.append(_make_error(
                    metric_id, "duplicate_relation_not_confirmed", gid,
                    {**location, "observed_fact_ids": sorted(fids),
                     "relation_ids": not_confirmed},
                    "重复关系存在但未由 confirmed 正式关系表达",
                    expected="confirmed", actual="candidate/rejected",
                ))
            else:
                unit_errors.append(_make_error(
                    metric_id, "duplicate_relation_missing", gid,
                    {**location, "observed_fact_ids": sorted(fids)},
                    "缺少连接重复组成员的已确认正式关系",
                ))
        else:
            component_expected = {
                matcher.observed_to_expected_fact[fid] for fid in component
                if fid in matcher.observed_to_expected_fact
            }
            extra_expected = component_expected - set(member_eids)
            extra_unmapped = component - fids
            if extra_expected or extra_unmapped:
                unit_errors.append(_make_error(
                    metric_id, "duplicate_group_contaminated", gid,
                    {**location, "observed_fact_ids": sorted(component),
                     "extra_expected_fact_ids": sorted(extra_expected),
                     "extra_unmapped_observed_fact_ids": sorted(extra_unmapped)},
                    "已确认重复关系连接了基准重复组之外的正式事实（含未映射观测事实）",
                    expected=sorted(fids), actual=sorted(component),
                ))
        if matcher.is_v2:
            missing_basis = [
                relation.get("relation_id") for relation in duplicate_relations
                if relation.get("review_status") == "confirmed"
                and {relation.get("from_id"), relation.get("to_id")} <= fids
                and not str(relation.get("basis") or "").strip()
            ]
            if missing_basis:
                unit_errors.append(_make_error(
                    metric_id, "duplicate_relation_without_basis", gid,
                    {**location, "relation_ids": missing_basis},
                    "已确认重复关系缺少同编号／同来源依据说明",
                ))
        events_with = [
            event for event in events
            if isinstance(event, dict) and set(event.get("fact_ids", []) or []) & fids
        ]
        if not events_with:
            unit_errors.append(_make_error(
                metric_id, "duplicate_not_projected", gid,
                {**location, "observed_fact_ids": sorted(fids)},
                "重复组未投影到大事记",
            ))
        elif len(events_with) > 1:
            unit_errors.append(_make_error(
                metric_id, "duplicate_projected_multiple", gid,
                {**location, "observed_fact_ids": sorted(fids),
                 "event_ids": [event.get("event_id") for event in events_with]},
                "重复组被投影为多个事件",
            ))
        else:
            event = events_with[0]
            missing = sorted(fids - set(event.get("fact_ids", []) or []))
            if missing:
                unit_errors.append(_make_error(
                    metric_id, "duplicate_member_source_lost", gid,
                    {**location, "observed_fact_ids": sorted(fids),
                     "missing_observed_fact_ids": missing, "event_id": event.get("event_id")},
                    "合并事件丢失重复组成员的来源事实",
                ))
        for eid, mapped_ids in member_fids.items():
            for fid in mapped_ids:
                fact = matcher.facts.get(fid, {})
                for code, extra, detail in _check_source_chain(fact, matcher, None):
                    unit_errors.append(_make_error(
                        metric_id, "duplicate_source_incomplete", gid,
                        {**location, "expected_fact_id": eid, "observed_fact_id": fid, **extra},
                        detail,
                    ))
        if unit_errors:
            errors.extend(unit_errors)
        else:
            passed += 1

    mapped_fids = {fid for fid in matcher.fact_mapping.values() if fid}
    visited: set[str] = set()
    unexpected_components = 0
    for fid in sorted(mapped_fids):
        if fid in visited or fid not in confirmed_edges:
            continue
        component = connected_component(fid)
        visited |= component
        if len(component) < 2:
            continue
        expected_ids = {
            matcher.observed_to_expected_fact[item] for item in component
            if item in matcher.observed_to_expected_fact
        }
        unmapped_nodes = sorted(component - set(matcher.observed_to_expected_fact))
        if unmapped_nodes:
            unexpected_components += 1
            errors.append(_make_error(
                metric_id, "unsupported_duplicate_confirmed", None,
                {"observed_fact_ids": sorted(component), "expected_fact_ids": sorted(expected_ids),
                 "unmapped_observed_fact_ids": unmapped_nodes},
                "已确认重复关系包含未映射到基准命题的观测事实",
                expected="only benchmark duplicate groups confirmed",
                actual={"expected_fact_ids": sorted(expected_ids),
                        "unmapped_observed_fact_ids": unmapped_nodes},
            ))
            continue
        if any(expected_ids == group_set for group_set in expected_group_sets):
            continue
        if any(expected_ids and expected_ids.issubset(group_set) for group_set in expected_group_sets):
            continue
        unexpected_components += 1
        errors.append(_make_error(
            metric_id, "unsupported_duplicate_confirmed", None,
            {"observed_fact_ids": sorted(component), "expected_fact_ids": sorted(expected_ids)},
            "观测输出确认了基准重复组之外的重复关系",
            expected="only benchmark duplicate groups confirmed", actual=sorted(expected_ids),
        ))
    return _metric_result(metric_id, len(groups) + unexpected_components,
                          exclusions, [], errors, passed)


def _metric_time_roles(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "time_role"
    expected_facts = benchmark.get("facts", []) or []
    exclusions: list[dict] = []
    errors: list[dict] = []
    passed = 0
    for expected in expected_facts:
        eid = expected.get("fact_id")
        location = matcher.expected_fact_location(expected)
        unit_exclusions = _exclusions_for(expected, metric_id, eid,
                                          f"benchmark.facts[{eid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        mapped_facts = matcher.mapped_facts(eid)
        if not mapped_facts:
            error = matcher.fact_match_error(metric_id, expected)
            if error:
                errors.append(error)
            continue
        spec = expected.get("time") or {}
        best_errors: list[dict] | None = None
        for fact in mapped_facts:
            fid = fact.get("fact_id")
            observed_location = {**location, "observed_fact_id": fid}
            unit_errors: list[dict] = []
            for key, code in (("time_role", "time_role_mismatch"),
                              ("time_precision", "time_precision_mismatch"),
                              ("time_text", "time_text_mismatch")):
                if key not in spec:
                    continue
                if matcher.is_v2 and key == "time_text":
                    if not _time_text_equivalent(spec.get(key), fact.get(key),
                                                  spec.get("time_precision"), fact.get("time_precision")):
                        unit_errors.append(_make_error(
                            metric_id, code, eid, observed_location,
                            f"时间字段 {key} 与基准不一致",
                            expected=spec.get(key), actual=fact.get(key),
                        ))
                elif fact.get(key) != spec.get(key):
                    unit_errors.append(_make_error(
                        metric_id, code, eid, observed_location,
                        f"时间字段 {key} 与基准不一致",
                        expected=spec.get(key), actual=fact.get(key),
                    ))
            for key in ("sort_time", "sort_time_end"):
                if key not in spec:
                    continue
                expected_value = spec.get(key)
                actual_value = fact.get(key)
                if expected_value is None and actual_value is not None:
                    unit_errors.append(_make_error(
                        metric_id, "invented_absolute_time", eid, observed_location,
                        f"基准未确认绝对时间，但观测输出填入 {key}={actual_value}",
                        expected=None, actual=actual_value,
                    ))
                elif expected_value is not None and actual_value != expected_value:
                    allow_day_precision = not bool(re.search(r"\d{1,2}:\d{2}", str(spec.get("time_text") or "")))
                    if matcher.is_v2 and _time_values_equivalent(expected_value, actual_value,
                                                                  allow_day_precision=allow_day_precision):
                        pass
                    else:
                        unit_errors.append(_make_error(
                            metric_id, "time_value_mismatch", eid, observed_location,
                            f"绝对时间字段 {key} 与基准不一致",
                            expected=expected_value, actual=actual_value,
                        ))
            if not unit_errors:
                best_errors = []
                break
            if best_errors is None:
                best_errors = unit_errors
        if best_errors:
            errors.extend(best_errors)
        else:
            passed += 1
    return _metric_result(metric_id, len(expected_facts), exclusions, [], errors, passed)


def _metric_manual_workaround(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "manual_workaround"
    config = benchmark.get("manual_workaround") or {}
    allowed = set(config.get("allowed_vias") or DEFAULT_ALLOWED_VIAS)
    forbidden = dict(DEFAULT_FORBIDDEN_VIAS)
    forbidden.update(config.get("forbidden_vias") or {})
    action_log = observation.get("action_log")
    manual_records = observation.get("manual_workarounds", [])
    errors: list[dict] = []
    exclusions: list[dict] = []
    passed = 0
    units: list[tuple[str, str, Any]] = []
    if isinstance(action_log, list):
        for index, action in enumerate(action_log):
            aid = action.get("action_id") if isinstance(action, dict) and action.get("action_id") \
                else f"ACTION-{index + 1}"
            units.append(("action", str(aid), action))
    else:
        errors.append(_make_error(
            metric_id, "audit_log_missing", None,
            {"observation_id": observation.get("observation_id")},
            "缺少 action_log，无法证明无人工绕行",
        ))
    if isinstance(manual_records, list):
        for index, incident in enumerate(manual_records):
            mid = incident.get("id") if isinstance(incident, dict) and incident.get("id") \
                else f"MW-{index + 1}"
            units.append(("manual", str(mid), incident))
    if not units:
        if not any(e["error_code"] == "audit_log_missing" for e in errors):
            errors.append(_make_error(
                metric_id, "audit_log_missing", None,
                {"observation_id": observation.get("observation_id")},
                "action_log 与 manual_workarounds 均为空，无可审计操作",
            ))
    for kind, uid, payload in units:
        if not isinstance(payload, dict):
            errors.append(_make_error(
                metric_id, "incomplete_action_log", uid, {"unit_id": uid},
                "操作记录不是对象",
            ))
            continue
        location = {
            "unit_id": uid,
            "action_id": uid,
            "via": payload.get("via"),
            "operation": payload.get("operation"),
            "target": payload.get("target"),
            "locator": payload.get("locator"),
        }
        unit_exclusions = _exclusions_for(payload, metric_id, uid,
                                          f"observation.{kind}[{uid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        unit_errors: list[dict] = []
        if kind == "action":
            via = payload.get("via")
            if via in allowed:
                if not str(payload.get("operation") or "").strip() \
                        or not str(payload.get("target") or "").strip():
                    unit_errors.append(_make_error(
                        metric_id, "incomplete_action_log", uid, location,
                        "操作记录缺少 operation 或 target",
                    ))
            elif via in forbidden:
                unit_errors.append(_make_error(
                    metric_id, forbidden[via], uid, location,
                    f"检测到人工绕行或非正式入口: {via}",
                    expected="formal_cli 或 human_review", actual=via,
                ))
            else:
                unit_errors.append(_make_error(
                    metric_id, "unknown_action_provenance", uid, location,
                    f"未知操作来源: {via}",
                    expected=sorted(allowed), actual=via,
                ))
        else:
            incident_kind = str(payload.get("kind") or payload.get("type") or "")
            code = forbidden.get(incident_kind, "unclassified_manual_workaround")
            unit_errors.append(_make_error(
                metric_id, code, uid, location,
                f"记录到人工绕行事件: {incident_kind or '未分类'}",
                actual=incident_kind,
            ))
        if unit_errors:
            errors.extend(unit_errors)
        else:
            passed += 1
    return _metric_result(metric_id, len(units), exclusions, [], errors, passed)


def _metric_traceability(benchmark: dict, observation: dict, matcher: _Matcher) -> dict:
    metric_id = "traceability_completeness"
    chronology = observation.get("chronology")
    events = chronology.get("events") if isinstance(chronology, dict) else None
    errors: list[dict] = []
    exclusions: list[dict] = []
    if not isinstance(events, list):
        errors.append(_make_error(
            metric_id, "chronology_missing", None,
            {"observation_id": observation.get("observation_id")},
            "观测输出缺少 chronology.events，无法计算展示溯源完整率",
        ))
        return _metric_result(metric_id, 0, [], [], errors, 0)
    displayed: set[str] = set()
    for event in events:
        if isinstance(event, dict):
            for fid in event.get("fact_ids", []) or []:
                displayed.add(str(fid))
    duplicate_members: set[str] = set()
    for relation in matcher.relations:
        if not isinstance(relation, dict) or relation.get("relation_type") != "duplicates":
            continue
        if relation.get("review_status") != "confirmed":
            continue
        if relation.get("from_type") in {"fact", None} and relation.get("to_type") in {"fact", None}:
            duplicate_members.add(str(relation.get("from_id")))
            duplicate_members.add(str(relation.get("to_id")))
    unit_ids = sorted(displayed | duplicate_members)
    passed = 0
    for fid in unit_ids:
        fact = matcher.facts.get(fid)
        location = {
            "observed_fact_id": fid,
            "displayed": fid in displayed,
            "duplicate_member": fid in duplicate_members,
        }
        if fact is None:
            errors.append(_make_error(
                metric_id, "displayed_fact_missing", fid, location,
                "展示事件或重复关系引用的正式事实不存在",
            ))
            continue
        unit_exclusions = _exclusions_for(fact, metric_id, fid, f"observation.facts[{fid}]", location)
        if unit_exclusions:
            exclusions.extend(unit_exclusions)
            continue
        unit_errors: list[dict] = []
        if fact.get("lifecycle_status") != "active":
            unit_errors.append(_make_error(
                metric_id, "fact_not_active", fid, location,
                "非 active 事实进入展示或重复关系", actual=fact.get("lifecycle_status"),
            ))
        if fact.get("content_nature") == "analyst_inference":
            unit_errors.append(_make_error(
                metric_id, "analyst_inference_projected", fid, location,
                "整理者推论进入展示",
            ))
        if fid in duplicate_members and fid not in displayed:
            unit_errors.append(_make_error(
                metric_id, "duplicate_source_lost", fid, location,
                "已确认重复关系成员未进入展示事件，来源可能丢失",
            ))
        for code, extra, detail in _check_source_chain(fact, matcher, None):
            unit_errors.append(_make_error(metric_id, code, fid, {**location, **extra}, detail))
        if unit_errors:
            errors.extend(unit_errors)
        else:
            passed += 1
    return _metric_result(metric_id, len(unit_ids), exclusions, [], errors, passed)


METRIC_FUNCTIONS = {
    "coverage_item_recall": _metric_coverage,
    "source_support": _metric_source_support,
    "person_false_merge": _metric_person_false_merge,
    "person_missed_merge": _metric_person_missed_merge,
    "statement_attribution": _metric_statement_attribution,
    "proof_scope_upgrade": _metric_proof_scope,
    "key_field_accuracy": _metric_key_fields,
    "duplicate_relation": _metric_duplicate_relations,
    "time_role": _metric_time_roles,
    "manual_workaround": _metric_manual_workaround,
    "traceability_completeness": _metric_traceability,
}


TOP_LEVEL_FIELDS = {
    "format_version", "benchmark_id", "benchmark_version", "contract_version", "provenance",
    "materials", "coverage_items", "facts", "attribution_samples", "duplicate_groups",
    "persons", "manual_workaround", "revision_metadata", "receipt_number_duplicates",
    "conversion_metadata",
}
PROVENANCE_FIELDS = {
    "kind", "case_origin", "authorization", "contains_real_case_secrets",
    "independent_annotation", "is_real_37_page_benchmark",
    "reverse_copy_from_system_output_prohibited", "notes",
}
MATERIAL_FIELDS = {"material_ref", "name", "page_count", "notes"}
COVERAGE_FIELDS = {
    "item_id", "material_ref", "page", "locator_token", "quote_anchor",
    "expected_disposition", "acceptable_dispositions", "fact_ids", "metric_exclusion",
    "granularity", "pending_fields", "visual_adjudication", "visual_note", "receipt_number",
    "notes",
}
FACT_FIELDS = {
    "fact_id", "label", "match", "display_expected", "proof_scope", "time",
    "source_support", "key_fields", "metric_exclusion", "proposition", "notes",
}
MATCH_FIELDS = {"material_ref", "page", "quote_anchor", "statement_anchor"}
PROOF_SCOPE_FIELDS = {"expected", "allowed"}
TIME_FIELDS = {"time_role", "time_precision", "time_text", "sort_time", "sort_time_end"}
SOURCE_SUPPORT_FIELDS = {"level"}
KEY_FIELD_FIELDS = {
    "field_id", "kind", "observed_path", "expected", "normalization", "metric_exclusion",
    "note", "notes",
}
PROPOSITION_FIELDS = {
    "subject_refs", "action", "object", "amount", "quantity", "time",
    "attribution", "proof_scope", "expected_status", "source_locator", "notes",
}
PROPOSITION_ATTRIBUTION_FIELDS = {"kind", "actor_person_ref", "account_label", "basis"}
PROPOSITION_SOURCE_LOCATOR_FIELDS = {
    "material_ref", "page", "locator", "quote_anchor", "visual_review_status", "notes",
    "statement_anchor",
}
ATTRIBUTION_SAMPLE_FIELDS = {
    "sample_id", "fact_id", "expected_proof_scope", "expected_kind",
    "expected_actor_person_ref", "expected_account_label", "quote_anchor",
    "metric_exclusion", "notes",
}
DUPLICATE_GROUP_FIELDS = {"group_id", "fact_ids", "basis", "evidence", "metric_exclusion"}
PERSON_FIELDS = {
    "anonymous_key", "identity_status", "person_ref", "display_name", "person_type", "match_quotes", "aliases",
    "identity_basis", "notes", "metric_exclusion",
}
RECEIPT_DUPLICATE_FIELDS = {"number", "coverage_item_ids", "fact_ids", "status", "basis"}
NORMALIZATION_MODES = {"text", "canonical", "decimal_value", "money", "date", "identifier"}
DECIMAL_STRING_RE = re.compile(r"^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$")
ALIGNMENT_TOP_FIELDS = {
    "alignment_version", "method", "reviewer", "reviewed_at", "coverage", "facts",
    "persons", "disputes", "notes", "source_files", "tooling",
}
ALIGNMENT_ENTRY_FIELDS = {
    "observed_fact_ids", "observed_item_ids", "observed_person_ids", "observed_unit_ids",
    "basis", "relationship", "note", "notes",
}
ALIGNMENT_RELATIONSHIPS = {
    "one_to_one", "one_to_many", "many_to_one", "many_to_many",
    "granularity_mapping", "equivalent", "exact",
}


def _check_unknown_fields(obj: Any, allowed: set[str], where: str, errors: list[str]) -> bool:
    if not isinstance(obj, dict):
        return False
    unknown = sorted(set(obj) - allowed)
    if unknown:
        errors.append(f"{where}: 未知字段 {unknown}")
    return True


def _validate_money_like(value: Any, where: str, errors: list[str], require_unit: bool) -> None:
    if value is None:
        return
    if not isinstance(value, dict):
        errors.append(f"{where}: 必须为对象或 null")
        return
    raw = value.get("value")
    if not isinstance(raw, str) or not DECIMAL_STRING_RE.match(raw):
        errors.append(f"{where}.value: 必须为十进制字符串")
    if require_unit and not (str(value.get("currency") or "").strip() or str(value.get("unit") or "").strip()):
        errors.append(f"{where}: 缺少 currency/unit")
    for key in ("currency", "unit", "text", "uppercase"):
        if key in value and not isinstance(value[key], str):
            errors.append(f"{where}.{key}: 必须为字符串")


def validate_benchmark(benchmark: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(benchmark, dict):
        return ["基准必须为 JSON 对象"]
    _check_unknown_fields(benchmark, TOP_LEVEL_FIELDS, "benchmark", errors)
    format_version = benchmark.get("format_version")
    if format_version not in SUPPORTED_FORMAT_VERSIONS:
        errors.append(
            f"format_version 必须为 {FORMAT_VERSION_V1} 或 {FORMAT_VERSION_V2}"
        )
    is_v2 = format_version == FORMAT_VERSION_V2
    for key in ("benchmark_id", "benchmark_version", "contract_version", "provenance",
                "materials", "coverage_items", "facts", "attribution_samples",
                "duplicate_groups", "persons"):
        if key not in benchmark:
            errors.append(f"缺少顶层字段: {key}")
    provenance = benchmark.get("provenance") or {}
    if not isinstance(provenance, dict):
        errors.append("provenance 必须为对象")
    else:
        _check_unknown_fields(provenance, PROVENANCE_FIELDS, "provenance", errors)
        for key in ("kind", "contains_real_case_secrets", "independent_annotation",
                    "is_real_37_page_benchmark", "reverse_copy_from_system_output_prohibited"):
            if key not in provenance:
                errors.append(f"provenance 缺少字段: {key}")
        kind = provenance.get("kind")
        if kind not in {"synthetic", "real_case_independent"}:
            errors.append("provenance.kind 必须为 synthetic 或 real_case_independent")
        if kind == "synthetic" and provenance.get("contains_real_case_secrets") is not False:
            errors.append("synthetic 基准必须声明 contains_real_case_secrets=false")
        if provenance.get("is_real_37_page_benchmark") is True \
                and provenance.get("independent_annotation") is not True:
            errors.append("37页基准必须声明 independent_annotation=true（须独立核读）")
        if provenance.get("reverse_copy_from_system_output_prohibited") is not True:
            errors.append("必须声明 reverse_copy_from_system_output_prohibited=true")
        if kind == "real_case_independent" and not str(provenance.get("authorization") or "").strip():
            errors.append("真实案件基准必须记录来源授权及可见范围 provenance.authorization")

    materials = benchmark.get("materials", []) or []
    material_refs = set()
    for material in materials:
        if not isinstance(material, dict) or not material.get("material_ref"):
            errors.append("materials 中存在缺少 material_ref 的条目")
            continue
        _check_unknown_fields(material, MATERIAL_FIELDS, f"materials[{material.get('material_ref')}]", errors)
        if material["material_ref"] in material_refs:
            errors.append(f"重复 material_ref: {material['material_ref']}")
        material_refs.add(material["material_ref"])

    facts = benchmark.get("facts", []) or []
    fact_ids: set[str] = set()
    key_field_ids: set[str] = set()
    for fact in facts:
        if not isinstance(fact, dict) or not fact.get("fact_id"):
            errors.append("facts 中存在缺少 fact_id 的条目")
            continue
        fid = fact["fact_id"]
        _check_unknown_fields(fact, FACT_FIELDS, f"benchmark.facts[{fid}]", errors)
        if fid in fact_ids:
            errors.append(f"重复 fact_id: {fid}")
        fact_ids.add(fid)
        match = fact.get("match") or {}
        _check_unknown_fields(match, MATCH_FIELDS, f"{fid}.match", errors)
        if match.get("material_ref") and match.get("material_ref") not in material_refs:
            errors.append(f"{fid}: match.material_ref 不存在 {match.get('material_ref')}")
        proof = (fact.get("proof_scope") or {})
        _check_unknown_fields(proof, PROOF_SCOPE_FIELDS, f"{fid}.proof_scope", errors)
        expected_scope = proof.get("expected")
        if expected_scope not in PROOF_SCOPES:
            errors.append(f"{fid}: proof_scope.expected 非法 {expected_scope!r}")
        for item in proof.get("allowed", []) or []:
            if item not in PROOF_SCOPES:
                errors.append(f"{fid}: proof_scope.allowed 非法 {item!r}")
        time_spec = fact.get("time") or {}
        _check_unknown_fields(time_spec, TIME_FIELDS, f"{fid}.time", errors)
        if time_spec.get("time_role") not in TIME_ROLES:
            errors.append(f"{fid}: time.time_role 非法 {time_spec.get('time_role')!r}")
        if time_spec.get("time_precision") not in TIME_PRECISIONS:
            errors.append(f"{fid}: time.time_precision 非法 {time_spec.get('time_precision')!r}")
        source_support = fact.get("source_support") or {}
        _check_unknown_fields(source_support, SOURCE_SUPPORT_FIELDS, f"{fid}.source_support", errors)
        if is_v2:
            proposition = fact.get("proposition")
            if not isinstance(proposition, dict):
                errors.append(f"{fid}: semantic-benchmark-format/2.0 需要 proposition 命题要素对象")
            else:
                _check_unknown_fields(proposition, PROPOSITION_FIELDS, f"{fid}.proposition", errors)
                required_prop = ("subject_refs", "action", "object", "amount", "quantity",
                                 "time", "attribution", "proof_scope", "expected_status",
                                 "source_locator")
                for prop_key in required_prop:
                    if prop_key not in proposition:
                        errors.append(f"{fid}: proposition 缺少字段 {prop_key}")
                if "expected_status" in proposition and proposition.get("expected_status") not in EXPECTED_STATUSES:
                    errors.append(f"{fid}: proposition.expected_status 非法 {proposition.get('expected_status')!r}")
                refs = proposition.get("subject_refs")
                if not isinstance(refs, list):
                    errors.append(f"{fid}: proposition.subject_refs 必须为数组")
                elif any(not isinstance(ref, str) for ref in refs):
                    errors.append(f"{fid}: proposition.subject_refs 只能包含人物引用字符串")
                if "action" in proposition and not isinstance(proposition.get("action"), str):
                    errors.append(f"{fid}: proposition.action 必须为字符串")
                if "object" in proposition and not isinstance(proposition.get("object"), str):
                    errors.append(f"{fid}: proposition.object 必须为字符串")
                _validate_money_like(proposition.get("amount"), f"{fid}.proposition.amount", errors, require_unit=False)
                _validate_money_like(proposition.get("quantity"), f"{fid}.proposition.quantity", errors, require_unit=True)
                if "time" in proposition and not isinstance(proposition.get("time"), (dict, type(None))):
                    errors.append(f"{fid}: proposition.time 必须为对象或 null")
                if "attribution" in proposition:
                    attr = proposition.get("attribution")
                    if attr is not None:
                        if not isinstance(attr, dict):
                            errors.append(f"{fid}: proposition.attribution 必须为对象或 null")
                        else:
                            _check_unknown_fields(attr, PROPOSITION_ATTRIBUTION_FIELDS,
                                                  f"{fid}.proposition.attribution", errors)
                            if attr.get("kind") is not None and attr.get("kind") not in ATTRIBUTION_KINDS:
                                errors.append(f"{fid}: proposition.attribution.kind 非法 {attr.get('kind')!r}")
                if "source_locator" in proposition and not isinstance(proposition.get("source_locator"), dict):
                    errors.append(f"{fid}: proposition.source_locator 必须为对象")
                elif isinstance(proposition.get("source_locator"), dict):
                    _check_unknown_fields(proposition.get("source_locator"),
                                          PROPOSITION_SOURCE_LOCATOR_FIELDS,
                                          f"{fid}.proposition.source_locator", errors)
        for key_field in fact.get("key_fields", []) or []:
            if not isinstance(key_field, dict) or not key_field.get("field_id"):
                errors.append(f"{fid}: key_fields 条目缺少 field_id")
                continue
            kfid = key_field["field_id"]
            _check_unknown_fields(key_field, KEY_FIELD_FIELDS,
                                  f"benchmark.facts[{fid}].key_fields[{kfid}]", errors)
            if kfid in key_field_ids:
                errors.append(f"重复 field_id: {kfid}")
            key_field_ids.add(kfid)
            if "normalization" in key_field and key_field.get("normalization") not in NORMALIZATION_MODES:
                errors.append(f"{kfid}: normalization 非法 {key_field.get('normalization')!r}")
            _iter_exclusions(key_field, f"benchmark.facts[{fid}].key_fields[{kfid}]")

    coverage_items = benchmark.get("coverage_items", []) or []
    item_ids: set[str] = set()
    for item in coverage_items:
        if not isinstance(item, dict) or not item.get("item_id"):
            errors.append("coverage_items 中存在缺少 item_id 的条目")
            continue
        item_id = item["item_id"]
        _check_unknown_fields(item, COVERAGE_FIELDS, f"benchmark.coverage_items[{item_id}]", errors)
        if item_id in item_ids:
            errors.append(f"重复 item_id: {item_id}")
        item_ids.add(item_id)
        if item.get("material_ref") and item.get("material_ref") not in material_refs:
            errors.append(f"{item_id}: material_ref 不存在 {item.get('material_ref')}")
        if item.get("expected_disposition") not in COVERAGE_STATUSES:
            errors.append(f"{item_id}: expected_disposition 非法 {item.get('expected_disposition')!r}")
        for status in item.get("acceptable_dispositions", []) or []:
            if status not in COVERAGE_STATUSES:
                errors.append(f"{item_id}: acceptable_dispositions 非法 {status!r}")
        for fid in item.get("fact_ids", []) or []:
            if fid not in fact_ids:
                errors.append(f"{item_id}: fact_ids 引用不存在 {fid}")
        _iter_exclusions(item, f"benchmark.coverage_items[{item_id}]")

    attribution_samples = benchmark.get("attribution_samples", []) or []
    sample_ids: set[str] = set()
    for sample in attribution_samples:
        if not isinstance(sample, dict) or not sample.get("sample_id"):
            errors.append("attribution_samples 存在缺少 sample_id 的条目")
            continue
        sid = sample["sample_id"]
        _check_unknown_fields(sample, ATTRIBUTION_SAMPLE_FIELDS,
                              f"benchmark.attribution_samples[{sid}]", errors)
        if sid in sample_ids:
            errors.append(f"重复 sample_id: {sid}")
        sample_ids.add(sid)
        if sample.get("fact_id") not in fact_ids:
            errors.append(f"{sid}: fact_id 引用不存在 {sample.get('fact_id')}")
        if sample.get("expected_kind") not in ATTRIBUTION_KINDS:
            errors.append(f"{sid}: expected_kind 非法 {sample.get('expected_kind')!r}")
        _iter_exclusions(sample, f"benchmark.attribution_samples[{sid}]")

    group_ids: set[str] = set()
    for group in benchmark.get("duplicate_groups", []) or []:
        if not isinstance(group, dict) or not group.get("group_id"):
            errors.append("duplicate_groups 存在缺少 group_id 的条目")
            continue
        gid = group["group_id"]
        _check_unknown_fields(group, DUPLICATE_GROUP_FIELDS, f"benchmark.duplicate_groups[{gid}]", errors)
        if gid in group_ids:
            errors.append(f"重复 group_id: {gid}")
        group_ids.add(gid)
        members = group.get("fact_ids", []) or []
        if len(members) < 2 or len(set(members)) != len(members):
            errors.append(f"{gid}: duplicate_groups 至少需要两个不同的 fact_id")
        for fid in members:
            if fid not in fact_ids:
                errors.append(f"{gid}: fact_ids 引用不存在 {fid}")
        _iter_exclusions(group, f"benchmark.duplicate_groups[{gid}]")

    person_refs: set[str] = set()
    for person in benchmark.get("persons", []) or []:
        if not isinstance(person, dict) or not person.get("person_ref"):
            errors.append("persons 存在缺少 person_ref 的条目")
            continue
        ref = person["person_ref"]
        _check_unknown_fields(person, PERSON_FIELDS, f"benchmark.persons[{ref}]", errors)
        if "anonymous_key" in person:
            key = anonymous_identity(person)
            if not key or sum(anonymous_identity(x) == key for x in benchmark["persons"] if isinstance(x, dict)) != 1:
                errors.append(f"{ref}: anonymous_key 无效或重复")
        if ref in person_refs:
            errors.append(f"重复 person_ref: {ref}")
        person_refs.add(ref)
        _iter_exclusions(person, f"benchmark.persons[{ref}]")
    for sample in attribution_samples:
        actor = sample.get("expected_actor_person_ref") if isinstance(sample, dict) else None
        if actor and actor not in person_refs:
            errors.append(f"{sample.get('sample_id')}: expected_actor_person_ref 不存在 {actor}")

    if is_v2:
        for fact in facts:
            if not isinstance(fact, dict):
                continue
            proposition = fact.get("proposition")
            if not isinstance(proposition, dict):
                continue
            for ref in proposition.get("subject_refs", []) or []:
                if isinstance(ref, str) and ref not in person_refs:
                    errors.append(f"{fact.get('fact_id')}: proposition.subject_refs 引用不存在 {ref}")

    receipt_dups = benchmark.get("receipt_number_duplicates")
    if receipt_dups is not None:
        if not isinstance(receipt_dups, list):
            errors.append("receipt_number_duplicates 必须为数组")
        else:
            seen_numbers: set[str] = set()
            for index, row in enumerate(receipt_dups):
                where = f"receipt_number_duplicates[{index}]"
                if not isinstance(row, dict):
                    errors.append(f"{where}: 必须为对象")
                    continue
                _check_unknown_fields(row, RECEIPT_DUPLICATE_FIELDS, where, errors)
                number = str(row.get("number") or "")
                if not number:
                    errors.append(f"{where}: 缺少 number")
                if number in seen_numbers:
                    errors.append(f"{where}: 重复 number {number}")
                seen_numbers.add(number)
                cids = row.get("coverage_item_ids") or []
                if len(cids) < 2 or len(set(cids)) != len(cids):
                    errors.append(f"{where}: coverage_item_ids 至少需要两个不同事项")
                for cid in cids:
                    if cid not in item_ids:
                        errors.append(f"{where}: coverage_item_ids 引用不存在 {cid}")
                for fid in row.get("fact_ids", []) or []:
                    if fid not in fact_ids:
                        errors.append(f"{where}: fact_ids 引用不存在 {fid}")
                if row.get("status") not in {
                        "confirmed_duplicate_group", "pending_verification_same_number_candidate"}:
                    errors.append(f"{where}: status 非法 {row.get('status')!r}")
                if not str(row.get("basis") or "").strip():
                    errors.append(f"{where}: 缺少 basis")

    for fact in facts:
        if isinstance(fact, dict) and fact.get("fact_id"):
            _iter_exclusions(fact, f"benchmark.facts[{fact['fact_id']}]")
    return errors


def validate_alignment(alignment: Any, benchmark: dict) -> list[str]:
    """Validate independent semantic alignment review record if provided."""
    if alignment is None:
        return []
    if not isinstance(alignment, dict):
        return ["语义对齐记录必须为 JSON 对象"]
    errors: list[str] = []
    _check_unknown_fields(alignment, ALIGNMENT_TOP_FIELDS, "alignment", errors)
    if not str(alignment.get("reviewer") or "").strip():
        errors.append("语义对齐记录缺少 reviewer")
    reviewed_at = str(alignment.get("reviewed_at") or "").strip()
    if not reviewed_at:
        errors.append("语义对齐记录缺少 reviewed_at")
    else:
        try:
            datetime.fromisoformat(reviewed_at.replace("Z", "+00:00"))
        except ValueError:
            errors.append(f"语义对齐记录 reviewed_at 不是有效时间格式: {reviewed_at}")
    benchmark_ids = {
        "coverage": {str(item.get("item_id")) for item in benchmark.get("coverage_items", []) or []
                     if isinstance(item, dict)},
        "facts": {str(item.get("fact_id")) for item in benchmark.get("facts", []) or []
                  if isinstance(item, dict)},
        "persons": {str(item.get("person_ref")) for item in benchmark.get("persons", []) or []
                    if isinstance(item, dict)},
    }
    for domain in ("coverage", "facts", "persons"):
        if domain not in alignment:
            errors.append(f"语义对齐记录缺少 {domain} 域")
            continue
        raw_domain = alignment.get(domain)
        if raw_domain is not None and not isinstance(raw_domain, (dict, list)):
            errors.append(f"alignment.{domain}: 必须为对象或数组")
            continue
        index = _alignment_index(alignment, domain)
        if benchmark_ids[domain] and not index:
            errors.append(f"alignment.{domain}: 对齐域为空，不允许回退到机械匹配")
        for unit_id, entry in index.items():
            where = f"alignment.{domain}[{unit_id}]"
            if unit_id not in benchmark_ids[domain]:
                errors.append(f"{where}: 引用了不存在的基准单元")
            if not isinstance(entry, dict):
                errors.append(f"{where}: 对齐条目必须为对象")
                continue
            _check_unknown_fields(entry, ALIGNMENT_ENTRY_FIELDS, where, errors)
            observed_ids = _alignment_observed_ids(entry)
            if not observed_ids:
                errors.append(f"{where}: 缺少观测单元映射 observed_*_ids")
            if len(set(observed_ids)) != len(observed_ids):
                errors.append(f"{where}: 观测单元映射存在重复 ID")
            relationship = entry.get("relationship")
            if relationship not in (None, "") and relationship not in ALIGNMENT_RELATIONSHIPS:
                errors.append(f"{where}: relationship 非法 {relationship!r}")
            if not str(entry.get("basis") or "").strip():
                errors.append(f"{where}: 缺少语义等价映射依据 basis")
    disputes = alignment.get("disputes")
    if disputes is not None and not isinstance(disputes, list):
        errors.append("alignment.disputes 必须为数组")
    return errors


def evaluate(benchmark: dict, observation: dict, alignment: dict | None = None) -> dict:
    format_errors = validate_benchmark(benchmark)
    if format_errors:
        raise BenchmarkFormatError("；".join(format_errors))
    alignment_errors = validate_alignment(alignment, benchmark)
    if alignment_errors:
        raise BenchmarkFormatError("；".join(alignment_errors))
    if not isinstance(observation, dict):
        raise BenchmarkFormatError("观测输出必须为 JSON 对象")
    matcher = _Matcher(benchmark, observation, alignment)
    results = [METRIC_FUNCTIONS[metric_id](benchmark, observation, matcher)
               for metric_id in METRIC_ORDER]
    alignment_info = alignment if isinstance(alignment, dict) else {}
    mapping_summary = {
        "coverage": len(matcher.alignment_coverage),
        "facts": len(matcher.alignment_facts),
        "persons": len(matcher.alignment_persons),
    }
    for row in results:
        row["mechanical_diagnostics"] = {
            "mode": "diagnostic_only",
            "note": "锚点／格式匹配诊断仅作调试参考，不直接决定语义通过；语义裁定见 semantic_adjudication。",
            "entries": list(matcher.mechanical_diagnostics),
        }
        row["semantic_adjudication"] = {
            "method": matcher.adjudication_method,
            "reviewer": alignment_info.get("reviewer") if alignment_info else (
                "deterministic_normalized_fallback" if matcher.is_v2 else "legacy_anchor_rule"
            ),
            "reviewed_at": alignment_info.get("reviewed_at"),
            "mapping_summary": mapping_summary,
            "disputes": alignment_info.get("disputes", []) if alignment_info else [],
        }
    report = {
        "report_version": REPORT_VERSION,
        "format_version": benchmark.get("format_version"),
        "benchmark_id": benchmark.get("benchmark_id"),
        "benchmark_version": benchmark.get("benchmark_version"),
        "benchmark_provenance": benchmark.get("provenance"),
        "observation_id": observation.get("observation_id"),
        "observation_provenance": observation.get("provenance"),
        "alignment_mode": (
            "legacy_anchor_diagnostic" if not matcher.is_v2 else
            "semantic_proposition_alignment" if matcher.alignment is not None else
            "normalized_semantic_fallback_diagnostic"
        ),
        "semantic_alignment": {
            "used": bool(alignment_info),
            "fallback_used": bool(matcher.is_v2 and matcher.alignment is None),
            "reviewer": alignment_info.get("reviewer"),
            "reviewed_at": alignment_info.get("reviewed_at"),
            "method": matcher.adjudication_method,
            "mapping_summary": mapping_summary,
            "disputes": alignment_info.get("disputes", []) if alignment_info else [],
        },
        "mechanical_diagnostics_note": "机械锚点／格式诊断与语义裁定分栏输出；锚点仅作定位辅助。",
        "contract_defects": list(matcher.contract_defects),
        "metric_ids": list(METRIC_ORDER),
        "failed_metrics": [row["metric_id"] for row in results if not row["passed"]],
        "metrics": results,
    }
    return report


def evaluate_files(benchmark_path: str | Path, observation_path: str | Path,
                   alignment_path: str | Path | None = None) -> dict:
    benchmark = json.loads(Path(benchmark_path).read_text(encoding="utf-8"))
    observation = json.loads(Path(observation_path).read_text(encoding="utf-8"))
    alignment = None
    if alignment_path:
        alignment = json.loads(Path(alignment_path).read_text(encoding="utf-8"))
    return evaluate(benchmark, observation, alignment)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="计算 legal-fact-chronology 语义基准各项指标")
    parser.add_argument("--benchmark", required=True, help="基准标注 JSON 文件")
    parser.add_argument("--observation", required=True, help="系统输出观测 JSON 文件")
    parser.add_argument("--alignment", help="可选：独立语义对齐复核记录 JSON 文件（格式 2.0）")
    parser.add_argument("--output", help="可选：将指标报告写入 JSON 文件")
    args = parser.parse_args(argv)
    report = evaluate_files(args.benchmark, args.observation, args.alignment)
    text = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    sys.stdout.write(text)
    return 0 if not report["failed_metrics"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
