"""Fact validation, chronology projection, publication and case merge."""
from __future__ import annotations

import re
import shutil
from collections import defaultdict
from contextlib import ExitStack, contextmanager
from pathlib import Path

from .case_runtime import (_update_batch_record_batch_locked, _update_batch_record_unlocked,
                           batch_dir, case_index, case_info, next_revision, now_iso,
                           relative_to_case, revision_dir, save_case_index,
                           CONTRACT_VERSION, SKILL_VERSION)
from .report_check import validate_report_text
from .schema_engine import load_schema, validate_entity
from .store import (atomic_bytes, canonical_digest, file_lock, file_transaction, read_json,
                    read_jsonl, sha256_file, write_json, write_jsonl)

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "schemas" / "fact-chronology-v2.schema.json"
SCHEMA_PATH_V1 = Path(__file__).resolve().parents[1] / "schemas" / "fact-chronology-v1.schema.json"
REVIEW_CONFIRMATION = "已逐项复核人物、原文、事实、关系、覆盖账及两表投影"
SEMANTIC_DEFECT_TYPES = {"omission", "person_merge", "attribution", "proof_upgrade",
                         "time_role", "key_field", "coverage", "legal_boundary", "other"}


def _file_digest(path: Path) -> str | None:
    return sha256_file(path) if Path(path).is_file() else None


def content_source_digests(revision: Path, scope: str = "batch") -> dict:
    """Bind semantic review to the exact structured inputs that were reviewed."""
    revision = Path(revision)
    names = (
        ["source_batches.json", "person_map.json", "person_map_history.jsonl", "case_fact_index.jsonl",
         "cross_batch_relations.jsonl", "semantic_defects.jsonl"]
        if scope == "case_merge" else
        ["request.normalized.json", "submissions.json", "materials.json", "routes.json",
         "blocks.jsonl", "coverage.json", "excerpts.jsonl", "persons.json",
         "facts.jsonl", "relations.jsonl", "entity_bindings.jsonl", "import_receipts.jsonl",
         "semantic_defects.jsonl"]
    )
    names.append("chronology.json")
    digests = {name: _file_digest(revision / name) for name in names}
    reports = sorted(p.name for p in revision.glob("*案情大事记.md"))
    digests["report"] = _file_digest(revision / reports[0]) if len(reports) == 1 else None
    return digests


def _normalize_defects(revision: Path, defects: list[dict]) -> list[dict]:
    existing = read_jsonl(revision / "semantic_defects.jsonl", [])
    by_id = {d.get("defect_id"): d for d in existing}
    by_fingerprint = {canonical_digest({"type": d.get("type"), "entity_id": d.get("entity_id"),
                                        "message": d.get("message")}): d for d in existing}
    normalized = []
    for defect in defects:
        if defect.get("type") not in SEMANTIC_DEFECT_TYPES:
            raise ValueError(f"未知语义缺陷类型: {defect.get('type')}")
        severity = "partial_condition" if defect.get("severity") == "warning" else defect.get("severity")
        if severity not in {"error", "partial_condition", "info"}:
            raise ValueError("语义缺陷 severity 必须为 error、partial_condition 或 info")
        if defect.get("status") not in {"open", "resolved", "reopened"}:
            raise ValueError("语义缺陷 status 必须为 open、resolved 或 reopened")
        if not str(defect.get("message", "")).strip():
            raise ValueError("语义缺陷缺少 message")
        fingerprint = canonical_digest({"type": defect.get("type"), "entity_id": defect.get("entity_id"),
                                        "message": defect.get("message")})
        previous = by_id.get(defect.get("defect_id")) or by_fingerprint.get(fingerprint, {})
        defect_id = previous.get("defect_id") or defect.get("defect_id") or f"D{len(existing) + len(normalized) + 1:06d}"
        status = defect["status"]
        if previous.get("status") == "resolved" and status == "open":
            status = "reopened"
        history = list(previous.get("history", []))
        if not previous or previous.get("status") != status or previous.get("severity") != severity:
            history.append({"event": status, "at": now_iso()})
        normalized.append({"contract_version": CONTRACT_VERSION, "defect_id": defect_id,
                           "type": defect["type"], "severity": severity, "status": status,
                           "entity_id": defect.get("entity_id"), "message": defect["message"].strip(),
                           "history": history})
    return normalized


def _record_content_review_unlocked(revision: Path, reviewer: str, confirmation: str,
                                    scope: str = "batch", notes: str = "", defects: list[dict] | None = None,
                                    block_results: list[dict] | None = None) -> dict:
    """Record an explicit human/agent attestation; never infer semantic approval."""
    revision = Path(revision)
    manifest = read_json(revision / "manifest.json", {})
    if manifest.get("finalized"):
        raise ValueError("已封存修订不得补写语义复核；请创建新修订")
    if not reviewer.strip() or confirmation.strip() != REVIEW_CONFIRMATION:
        raise ValueError("语义复核须由复核人明确确认全部复核项")
    defects = _normalize_defects(revision, defects or [])
    write_jsonl(revision / "semantic_defects.jsonl", defects)
    if any(d["severity"] == "error" and d["status"] in {"open", "reopened"} for d in defects):
        raise ValueError("仍有未解决的 error 级语义缺陷，不得记录复核通过")
    if not (revision / "chronology.json").is_file() or len(list(revision.glob("*案情大事记.md"))) != 1:
        raise ValueError("请先从当前结构化实体生成候选两表报告，再进行语义复核")
    if block_results is not None and not isinstance(block_results, list):
        raise ValueError("逐块复核结果必须为 JSON 数组")
    block_results = block_results or []
    if scope == "batch" and block_results:
        expected = {b["block_id"] for b in read_jsonl(revision / "blocks.jsonl", [])}
        if any(not isinstance(r, dict) or not r.get("block_id") for r in block_results):
            raise ValueError("逐块复核结果缺少有效 block_id")
        ids = [r.get("block_id") for r in block_results]
        if len(set(ids)) != len(ids):
            raise ValueError("逐块复核结果含重复 block_id")
        supplied = set(ids)
        if supplied != expected:
            raise ValueError("逐块复核结果未覆盖全部内容块")
    record = {"contract_version": CONTRACT_VERSION, "scope": scope, "status": "passed",
              "reviewer": reviewer.strip(), "reviewed_at": now_iso(), "confirmation": REVIEW_CONFIRMATION,
              "semantic_defects": defects, "block_results": block_results,
              "source_digests": content_source_digests(revision, scope), "notes": notes}
    write_json(revision / "content_review.json", record)
    return record


def record_content_review(revision: Path, reviewer: str, confirmation: str,
                          scope: str = "batch", notes: str = "", defects: list[dict] | None = None,
                          block_results: list[dict] | None = None) -> dict:
    revision = Path(revision)
    lock_root = revision.parents[1]
    lock_name = "merge.lock" if scope == "case_merge" else "batch.lock"
    with file_lock(lock_root / lock_name):
        return _record_content_review_unlocked(revision, reviewer, confirmation, scope, notes, defects, block_results)


def validate_content_review(revision: Path, scope: str = "batch") -> list[str]:
    record = read_json(Path(revision) / "content_review.json", {})
    if not record:
        return ["缺少独立语义复核记录 content_review.json"]
    errors = []
    if record.get("status") != "passed" or record.get("scope") != scope:
        errors.append("语义复核状态或范围无效")
    if not str(record.get("reviewer", "")).strip() or not record.get("reviewed_at"):
        errors.append("语义复核缺少复核人或时间")
    if record.get("confirmation") != REVIEW_CONFIRMATION:
        errors.append("语义复核未明确确认全部复核项")
    if record.get("source_digests") != content_source_digests(revision, scope):
        errors.append("语义复核与当前结构化来源摘要不一致，须重新复核")
    return errors


def _revision_artifact_entries(case_root: Path, revision: Path) -> list[dict]:
    manifest = read_json(revision / "manifest.json", {})
    entries = []
    for path in sorted(p for p in revision.rglob("*") if p.is_file() and p.name != "manifest.json"):
        entries.append({
            "kind": path.suffix.lstrip(".") or "file",
            "path": relative_to_case(case_root, path),
            "sha256": sha256_file(path), "status": "sealed",
            "source_digests": manifest.get("source_digests", {}),
            "producer_version": SKILL_VERSION,
        })
    return entries


def _publication_digest(manifest: dict) -> str:
    sealed = {k: v for k, v in manifest.items() if k != "publication_digest"}
    return canonical_digest({"manifest": sealed, "artifacts": [
        {"path": a["path"], "sha256": a["sha256"]} for a in manifest.get("artifacts", [])]})


def seal_revision_integrity(case_root: Path, revision: Path) -> str:
    manifest = read_json(revision / "manifest.json", {})
    manifest["artifacts"] = _revision_artifact_entries(case_root, revision)
    manifest["producer_version"] = SKILL_VERSION
    # The publication digest covers the sealed manifest and every artifact byte.
    digest = _publication_digest(manifest)
    manifest["publication_digest"] = digest
    write_json(revision / "manifest.json", manifest)
    return digest


def verify_source_files(case_root: Path, revision: Path, scope: str = "batch") -> list[str]:
    errors = []
    if scope != "batch":
        return errors
    materials = read_json(revision / "materials.json", [])
    submissions = {s.get("material_id"): s for s in read_json(revision / "submissions.json", [])}
    for material in materials:
        mid = material.get("material_id")
        original = case_root / material.get("path", "")
        if not original.is_file():
            errors.append(f"{mid}: 原始材料缺失")
        elif sha256_file(original) != material.get("original_sha256"):
            errors.append(f"{mid}: 原始材料摘要变化")
        submission = submissions.get(mid, {})
        if submission.get("sha256") != material.get("original_sha256"):
            errors.append(f"{mid}: 材料登记与提交摘要不一致")
        for field, digest_field in (("effective_text", "effective_text_digest"),
                                    ("raw_text", "text_digest")):
            relative = material.get(field)
            if not relative:
                continue
            path = case_root / relative
            if not path.is_file():
                errors.append(f"{mid}: 来源文本产物缺失 {field}")
            elif sha256_file(path) != material.get(digest_field):
                errors.append(f"{mid}: 来源文本产物摘要变化 {field}")
        for item in material.get("processing_items", []):
            if not item.get("path"):
                continue
            path = case_root / item["path"]
            if not path.is_file():
                errors.append(f"{mid}: 嵌图子处理项缺失 {item.get('item_id')}")
            elif sha256_file(path) != item.get("sha256"):
                errors.append(f"{mid}: 嵌图子处理项摘要变化 {item.get('item_id')}")
        verification_ref = material.get("verification_ref")
        if verification_ref:
            path = case_root / verification_ref
            if not path.is_file():
                errors.append(f"{mid}: 核读记录缺失")
            elif material.get("verification_sha256") and sha256_file(path) != material.get("verification_sha256"):
                errors.append(f"{mid}: 核读记录摘要变化")
        for field, digest_field in (("raw_ocr", "raw_ocr_digest"),
                                    ("correction_ledger", "correction_ledger_digest")):
            if material.get(field):
                path = case_root / material[field]
                if not path.is_file():
                    errors.append(f"{mid}: {field} 缺失")
                elif sha256_file(path) != material.get(digest_field):
                    errors.append(f"{mid}: {field} 摘要变化")
    return errors


def verify_revision_integrity(case_root: Path, revision: Path,
                              current: dict | None = None, scope: str = "batch") -> list[str]:
    """Read-only verification of source bytes, artifact hashes and publication digest."""
    case_root, revision = Path(case_root), Path(revision)
    manifest = read_json(revision / "manifest.json", {})
    errors = [] if manifest.get("finalized") else ["修订未封存"]
    listed = manifest.get("artifacts") or []
    if not listed:
        errors.append("封存清单缺少逐项 artifacts 摘要")
    listed_paths = set()
    for artifact in listed:
        relative = artifact.get("path", "")
        listed_paths.add(relative)
        path = case_root / relative
        try:
            path.resolve().relative_to(revision.resolve())
        except ValueError:
            errors.append(f"产物路径越出修订目录: {relative}")
            continue
        if not path.is_file():
            errors.append(f"封存产物缺失: {relative}")
        elif sha256_file(path) != artifact.get("sha256"):
            errors.append(f"封存产物摘要变化: {relative}")
        for key in ("kind", "status", "source_digests", "producer_version"):
            if key not in artifact:
                errors.append(f"封存产物缺少 {key}: {relative}")
    actual_paths = {relative_to_case(case_root, p) for p in revision.rglob("*")
                    if p.is_file() and p.name != "manifest.json"}
    for relative in sorted(actual_paths - listed_paths):
        errors.append(f"封存后新增未登记产物: {relative}")
    for relative in sorted(listed_paths - actual_paths):
        if (case_root / relative).exists():
            errors.append(f"产物路径异常: {relative}")
    if not errors:
        digest = _publication_digest(manifest)
        if digest != manifest.get("publication_digest"):
            errors.append("发布摘要与封存清单不一致")
        if current is not None and current.get("revision_digest") != digest:
            errors.append("current 指针摘要与发布摘要不一致")
    errors.extend(verify_source_files(case_root, revision, scope))
    return sorted(set(errors))


def batch_projection(revision: Path) -> tuple[str, dict]:
    revision = Path(revision)
    return render_records(read_json(revision / "persons.json", []),
                          read_jsonl(revision / "facts.jsonl", []),
                          read_jsonl(revision / "excerpts.jsonl", []),
                          read_jsonl(revision / "relations.jsonl", []),
                          read_json(revision / "materials.json", []),
                          coverage=read_json(revision / "coverage.json", {"entries": []}),
                          batch_folder=None, report_title="案件事实整理")


def validate_report_projection(revision: Path, report_path: Path,
                               scope: str = "batch", case_root: Path | None = None) -> list[str]:
    revision, report_path = Path(revision), Path(report_path)
    errors = validate_report_text(report_path.read_text(encoding="utf-8")) if report_path.is_file() else ["报告缺失"]
    if scope == "case_merge":
        if case_root is None:
            return errors + ["全案投影校验缺少案件目录"]
        persons, facts, relations = _aggregate_case(Path(case_root), revision)
        notes = read_json(revision / "merge_notes.json", [])
        coverage_notes = _aggregate_case_coverage_notes(Path(case_root), revision)
        expected, chronology = render_records(persons, facts, [], relations, [], notes=notes)
        chronology["coverage_notes"] = coverage_notes
    else:
        expected, chronology = batch_projection(revision)
    if report_path.is_file():
        report_text = report_path.read_text(encoding="utf-8")
        for note in chronology.get("coverage_notes", []):
            if note not in report_text:
                errors.append("报告缺少覆盖账待核提示: " + note[:100])
        if report_text != expected:
            errors.append("报告与当前结构化实体的确定性投影不一致")
    stored_chronology = read_json(revision / "chronology.json")
    if stored_chronology != chronology:
        errors.append("chronology.json 与事实投影不一致")
    return errors


def _unique(rows, key, label, errors):
    seen = set()
    result = {}
    for i, row in enumerate(rows, 1):
        value = row.get(key)
        if value in seen:
            errors.append(f"{label} 编号重复: {value}")
        seen.add(value)
        result[value] = row
    return result


def validate_revision(revision: Path, write_result: bool = False) -> dict:
    """Validate without mutating history; opt in only while preparing a revision."""
    revision = Path(revision)
    manifest = read_json(revision / "manifest.json", {})
    schema_path = SCHEMA_PATH_V1 if manifest.get("schema_version") == "fact-chronology-1.0" else SCHEMA_PATH
    schema = load_schema(schema_path)
    errors, warnings, infos = [], [], []
    materials = read_json(revision / "materials.json", [])
    blocks = read_jsonl(revision / "blocks.jsonl", [])
    excerpts = read_jsonl(revision / "excerpts.jsonl", [])
    persons = read_json(revision / "persons.json", [])
    facts = read_jsonl(revision / "facts.jsonl", [])
    relations = read_jsonl(revision / "relations.jsonl", [])
    for i, row in enumerate(excerpts, 1):
        errors.extend(validate_entity("excerpt", row, schema, f"Q[{i}]"))
    for i, row in enumerate(persons, 1):
        errors.extend(validate_entity("person", row, schema, f"P[{i}]"))
    for i, row in enumerate(facts, 1):
        errors.extend(validate_entity("fact", row, schema, f"F[{i}]"))
    for i, row in enumerate(relations, 1):
        errors.extend(validate_entity("relation", row, schema, f"R[{i}]"))
    mm = _unique(materials, "material_id", "M", errors)
    bm = _unique(blocks, "block_id", "B", errors)
    qm = _unique(excerpts, "excerpt_id", "Q", errors)
    pm = _unique(persons, "person_id", "P", errors)
    fm = _unique(facts, "fact_id", "F", errors)
    _unique(relations, "relation_id", "R", errors)
    for material in materials:
        mid = material.get("material_id")
        if material.get("processing_status") == "ready" and any(
            item.get("status") != "completed" for item in material.get("processing_items", [])
        ):
            errors.append(f"{mid}: 材料标为 ready 但仍有页面或嵌图子项未完成")
        if material.get("processing_status") == "ready" and material.get("ocr_status") in {"pending", "partial", "failed"}:
            errors.append(f"{mid}: processing_status=ready 与 ocr_status={material.get('ocr_status')} 矛盾")
        if material.get("ocr_status") == "completed" and material.get("processing_status") != "ready":
            errors.append(f"{mid}: OCR 标为 completed 但材料处理尚未完成")
        if material.get("processing_status") in {"pending", "partial"}:
            warnings.append(f"{mid}: 材料仍有页面、嵌图或有效文本待处理")
    for q in excerpts:
        qid = q.get("excerpt_id")
        if q.get("material_id") not in mm:
            errors.append(f"{qid}: 材料外键悬空")
        for b in q.get("block_ids", []):
            if b not in bm:
                errors.append(f"{qid}: 内容块外键悬空 {b}")
            elif bm[b].get("material_id") != q.get("material_id"):
                errors.append(f"{qid}: 内容块与材料不一致 {b}")
        referenced_text = "\n".join(bm[b].get("text", "") for b in q.get("block_ids", []) if b in bm)
        normalize_literal = lambda value: re.sub(r"\s+", "", value or "")
        if referenced_text and normalize_literal(q.get("literal_text")) not in normalize_literal(referenced_text):
            errors.append(f"{qid}: 原文摘录未在引用内容块中逐字命中")
        material = mm.get(q.get("material_id"), {})
        if material.get("effective_text_digest") and q.get("carrier_digest") != material.get("effective_text_digest"):
            errors.append(f"{qid}: 来源载体摘要陈旧")
        if q.get("verification_status") == "original_checked":
            from .semantic_runtime import _require_original_verification
            try:
                _require_original_verification(revision, material, q.get("locator", ""))
            except ValueError as exc:
                errors.append(f"{qid}: {exc}")
        if q.get("verification_status") == "unresolved":
            warnings.append(f"{qid}: 原文或原件待核")
    for p in persons:
        source_items = p.get("name_variants", []) + p.get("roles", [])
        if p.get("identity_status") != "retracted" and not any(item.get("source_excerpt_ids") for item in source_items):
            errors.append(f"{p.get('person_id')}: 人物名称及角色缺少原文来源")
        if p.get("identity_status") in {"candidate", "unresolved"} or p.get("pending"):
            warnings.append(f"{p.get('person_id')}: 人物身份或角色待核")
        for item in source_items:
            if not item.get("source_excerpt_ids"):
                errors.append(f"{p.get('person_id')}: 名称变体或角色缺少原文来源")
            for qid in item.get("source_excerpt_ids", []):
                if qid not in qm:
                    errors.append(f"{p.get('person_id')}: 人物来源悬空 {qid}")
        if p.get("identity_status") == "retracted" and not p.get("revision_log"):
            errors.append(f"{p.get('person_id')}: 撤回人物缺少修订记录")
    from .semantic_runtime import (duplicate_number_candidates, structured_field_issues,
                                   time_field_issues, semantic_field_issues,
                                   life_event_status_issues, _require_field_level_verification)
    life_events = read_jsonl(revision / "life_events.jsonl", [])
    event_links = read_jsonl(revision / "event_evidence_links.jsonl", [])
    lm = _unique(life_events, "event_id", "生活事件 L", errors)
    elm = _unique(event_links, "link_id", "事件证据映射 EL", errors)
    for i, row in enumerate(life_events, 1):
        errors.extend(validate_entity("lifeEvent", row, schema, f"L[{i}]"))
    for i, row in enumerate(event_links, 1):
        errors.extend(validate_entity("eventEvidenceLink", row, schema, f"EL[{i}]"))
    for event in life_events:
        eid = event.get("event_id")
        for qid in event.get("source_refs", []):
            if qid not in qm:
                errors.append(f"{eid}: 生活事件来源悬空 {qid}")
        if not event.get("source_refs"):
            errors.append(f"{eid}: 生活事件缺少来源")
        for pid in event.get("participant_ids", []):
            if pid not in pm:
                errors.append(f"{eid}: 生活事件人物外键悬空 {pid}")
        for issue in time_field_issues(event):
            errors.append(f"{eid}: {issue}")
        related = [l for l in event_links if l.get("event_id") == eid]
        for issue in life_event_status_issues(event, related, fm):
            errors.append(issue)
    for link in event_links:
        lid = link.get("link_id")
        if link.get("event_id") not in lm:
            errors.append(f"{lid}: 事件证据映射生活事件悬空 {link.get('event_id')}")
        if link.get("fact_id") not in fm:
            errors.append(f"{lid}: 事件证据映射事实悬空 {link.get('fact_id')}")
        for qid in link.get("source_excerpt_ids", []):
            if qid not in qm:
                errors.append(f"{lid}: 事件证据映射来源悬空 {qid}")
    attribution = re.compile(r"称|主张|表示|陈述|否认|通知|承诺|确认|回复|追问|质疑|载明|记载|显示")
    for f in facts:
        fid = f.get("fact_id")
        attribution_obj = f.get("attribution") if isinstance(f.get("attribution"), dict) else {}
        if attribution_obj.get("kind") == "account_statement":
            actor_ids = attribution_obj.get("actor_person_ids", []) or []
            if not actor_ids:
                errors.append(f"{fid}: account_statement 缺少 actor_person_ids（account_label 不能替代账号人物主体）")
            for actor_id in actor_ids:
                if actor_id not in pm:
                    errors.append(f"{fid}: 账号陈述主体外键悬空 {actor_id}")
        if not f.get("person_ids"):
            warnings.append(f"{fid}: 主体待核")
        for pid in f.get("person_ids", []):
            if pid not in pm:
                errors.append(f"{fid}: 人物外键悬空 {pid}")
        for qid in f.get("source_excerpt_ids", []):
            if qid not in qm:
                errors.append(f"{fid}: 原文外键悬空 {qid}")
        for mid in f.get("material_ids", []):
            if mid not in mm:
                errors.append(f"{fid}: 材料外键悬空 {mid}")
        for bid in f.get("block_ids", []):
            if bid not in bm:
                errors.append(f"{fid}: 内容块外键悬空 {bid}")
        linked_excerpts = [qm[qid] for qid in f.get("source_excerpt_ids", []) if qid in qm]
        if linked_excerpts:
            expected_materials = {q.get("material_id") for q in linked_excerpts}
            expected_blocks = {bid for q in linked_excerpts for bid in q.get("block_ids", [])}
            if set(f.get("material_ids", [])) != expected_materials:
                errors.append(f"{fid}: 材料集合与原文摘录不一致")
            if set(f.get("block_ids", [])) != expected_blocks:
                errors.append(f"{fid}: 内容块集合与原文摘录不一致")
        if f.get("reading_status") == "original_checked" and any(
            q.get("verification_status") != "original_checked" for q in linked_excerpts
        ):
            errors.append(f"{fid}: 事实标记 original_checked 但来源摘录未完成原件核读")
        if f.get("reading_status") == "unresolved":
            warnings.append(f"{fid}: 来源文本或原件待核")
        if f.get("time_precision") == "unknown" or not f.get("sort_time"):
            warnings.append(f"{fid}: 时间或排序待核")
        if f.get("proof_scope") == "statement_made" and not attribution.search(f.get("statement", "")):
            errors.append(f"{fid}: 陈述作出事实未保留陈述归属")
        if f.get("content_nature") == "analyst_inference":
            infos.append(f"{fid}: 整理者推论不进入正式大事记")
        if f.get("presentation") == "timeline" and f.get("time_role") == "unknown":
            warnings.append(f"{fid}: 进入大事记的事实时间角色待核")
        if f.get("presentation") in {"person_context", "retained_not_displayed"} and not f.get("presentation_reason"):
            infos.append(f"{fid}: 不进入大事记的事实缺少展示处置理由")
        if f.get("event_group") and f.get("presentation") != "timeline":
            errors.append(f"{fid}: 非大事记事实不得设置 event_group")
        if f.get("content_nature") == "court_finding":
            locators = " ".join(qm[q].get("locator", "") for q in f.get("source_excerpt_ids", []) if q in qm)
            if not re.search(r"本院|查明|认定", locators):
                errors.append(f"{fid}: 法院认定未定位本院查明／认定部分")
        if f.get("lifecycle_status") == "retracted" and not f.get("revision_log"):
            errors.append(f"{fid}: 撤回事实缺少修订记录")
        if attribution_obj.get("kind") == "account_statement":
            for actor_id in attribution_obj.get("actor_person_ids", []) or []:
                actor = pm.get(actor_id, {})
                if actor and actor.get("person_type") not in {"account", "unknown"} \
                        and actor.get("identity_namespace") not in {"account", "unknown"}:
                    errors.append(f"{fid}: account_statement 的 actor {actor_id} 必须为账号人物")
        if linked_excerpts:
            for issue in structured_field_issues(
                    f.get("statement", ""),
                    [q.get("literal_text", "") for q in linked_excerpts],
                    f):
                hard_error = (
                    issue.startswith("金额小写与大写冲突")
                    or "与原文小写金额不一致" in issue
                    or "与中文大写金额不一致" in issue
                    or issue.startswith("identifiers")
                    or issue.startswith("object 不能替代精确 identifier")
                    or issue.startswith("时间精度")
                    or issue.startswith("范围时间")
                    or issue.startswith("仅 time_precision=range")
                    or issue.startswith("time_role=unknown")
                    or issue.startswith("time_text 待核")
                    or issue.startswith("time_text 含多个日期")
                    or issue.startswith("reading_status=unresolved 时")
                    or issue.startswith("attribution.kind=material_record")
                    or issue.startswith("陈述/账号陈述不能")
                    or issue.startswith("court_finding 必须")
                    or issue.startswith("暂无/不公示空栏")
                )
                if issue.startswith("金额小写与大写冲突") or "与原文小写金额不一致" in issue \
                        or "与中文大写金额不一致" in issue:
                    errors.append(f"{fid}: 金额交叉核验失败: {issue}")
                elif hard_error:
                    errors.append(f"{fid}: 结构化语义校验失败: {issue}")
                else:
                    warnings.append(f"{fid}: 结构化关键字段待核（partial_condition）: {issue}")
    # 人物异体字与账号显示名混用提示（保留待核，不自动合并或改名）
    name_rows = [p for p in persons
                 if p.get("identity_status") != "retracted"
                 and len(str(p.get("display_name") or "")) >= 3]
    for i, left in enumerate(name_rows):
        lname = str(left.get("display_name") or "")
        for right in name_rows[i + 1:]:
            rname = str(right.get("display_name") or "")
            if len(lname) != len(rname) or lname[0] != rname[0] or lname == rname:
                continue
            diff = sum(a != b for a, b in zip(lname, rname))
            if diff == 1:
                warnings.append(
                    f"人物姓名用字差异待核: {left.get('person_id')} {lname} / {right.get('person_id')} {rname}（按原文保留，不得自动合并）"
                )
    for p in persons:
        if p.get("identity_status") == "retracted":
            continue
        name = str(p.get("display_name") or "")
        if not any(token in name for token in ("账号", "微信", "使用人", "气泡")):
            continue
        for other in persons:
            if other is p or other.get("identity_status") == "retracted":
                continue
            other_name = str(other.get("display_name") or "")
            if len(other_name) >= 2 and other_name != name and other_name in name:
                warnings.append(
                    f"{p.get('person_id')}: 账号显示名疑似混用另一人物名称 {other_name}（{other.get('person_id')}），应使用账号维度可区分名称"
                )
                break
    # Exact identity name/alias collisions across active persons block deterministic state.
    alias_owners = defaultdict(set)
    for p in persons:
        if p.get("identity_status") == "retracted":
            continue
        pid = p.get("person_id")
        names = [p.get("display_name")]
        names.extend(item.get("value") for item in p.get("name_variants", []) if isinstance(item, dict))
        for name in names:
            normalized = re.sub(r"\s+", "", str(name or "")).casefold()
            if normalized:
                alias_owners[normalized].add(pid)
    for normalized, owners in sorted(alias_owners.items()):
        if len(owners) > 1:
            errors.append(f"人物身份名称/别名冲突: {normalized} 同时指向 {'/'.join(sorted(str(x) for x in owners))}，须独立人工复核")
    for q in excerpts:
        expected_facts = {f.get("fact_id") for f in facts if q.get("excerpt_id") in f.get("source_excerpt_ids", [])}
        if set(q.get("fact_ids", [])) != expected_facts:
            errors.append(f"{q.get('excerpt_id')}: 原文与事实的反向引用未同步")
    relation_maps = {"material": mm, "fact": fm, "person": pm}
    for relation in relations:
        rid = relation.get("relation_id")
        for side in ("from", "to"):
            kind, target = relation.get(f"{side}_type"), relation.get(f"{side}_id")
            if kind in relation_maps and target not in relation_maps[kind]:
                errors.append(f"{rid}: 关系{side}端外键悬空 {target}")
    coverage = read_json(revision / "coverage.json", {"entries": []})
    entries = coverage.get("entries", [])
    _unique(entries, "block_id", "覆盖账 B", errors)
    all_items = [item for entry in entries for item in entry.get("items", [])]
    _unique(all_items, "item_id", "覆盖事项 I", errors)
    cm = {e.get("block_id"): e for e in entries}
    if set(cm) != set(bm):
        errors.append("覆盖账与内容块集合不一致")
    for entry in entries:
        block = bm.get(entry.get("block_id"), {})
        if block and entry.get("material_id") != block.get("material_id"):
            errors.append(f"覆盖账材料与内容块不一致: {entry.get('block_id')}")
    fact_coverage = defaultdict(set)
    for entry in entries:
        status = entry.get("status")
        reason = str(entry.get("reason", "")).strip()
        reason_code = str(entry.get("reason_code", "")).strip()
        if status == "pending":
            errors.append(f"内容块未处置: {entry.get('block_id')}")
        if status == "pending_verification":
            warnings.append(f"内容块待 OCR／原件核读: {entry.get('block_id')}")
        if status in {"source_only", "duplicate", "out_of_scope"} and not reason:
            errors.append(f"内容块缺少处置理由: {entry.get('block_id')}")
        if status == "source_only":
            if not reason_code:
                warnings.append(f"source_only 缺少结构化理由: {entry.get('block_id')}")
            if reason_code in {"ocr_unverified", "semantic_review_pending", "illegible"} or re.search(r"未.*核读|尚未|错漏|质量较差", reason):
                errors.append(f"source_only 不得掩盖未核读或未提取: {entry.get('block_id')}")
        if status == "unreadable":
            warnings.append(f"内容块不可读: {entry.get('block_id')}")
        expected = entry.get("expected_item_count")
        resolved = entry.get("resolved_item_count", 0)
        if expected is not None:
            if not isinstance(expected, int) or expected < 1:
                errors.append(f"页内材料／单据数量无效: {entry.get('block_id')}")
            elif not isinstance(resolved, int) or resolved < 0 or resolved > expected:
                errors.append(f"页内材料／单据处置数量不一致: {entry.get('block_id')}")
            elif status in {"extracted", "source_only", "duplicate", "out_of_scope"} and resolved < expected:
                errors.append(f"页内材料／单据尚未全部处置却标为 {status}: {entry.get('block_id')}")
        items = entry.get("items", [])
        if items:
            derived_expected = len(items)
            derived_resolved = sum(i.get("status") not in {"pending", "pending_verification", "unreadable"}
                                   for i in items)
            if expected != derived_expected or resolved != derived_resolved:
                errors.append(f"覆盖计数与事项清单不一致: {entry.get('block_id')}")
            if set(entry.get("fact_ids", [])) != {fid for item in items for fid in item.get("fact_ids", [])}:
                errors.append(f"覆盖事实与事项清单不一致: {entry.get('block_id')}")
        for item in items:
            item_id = item.get("item_id")
            errors.extend(validate_entity("coverageItem", item, schema, str(item_id)))
            if item.get("material_id") != entry.get("material_id"):
                errors.append(f"{item_id}: 事项材料与覆盖账不一致")
            if entry.get("block_id") not in item.get("block_ids", []):
                errors.append(f"{item_id}: 事项未关联所属内容块")
            for qid in item.get("source_excerpt_ids", []):
                if qid not in qm:
                    errors.append(f"{item_id}: 事项来源悬空 {qid}")
            for fid in item.get("fact_ids", []):
                if fid not in fm:
                    errors.append(f"{item_id}: 事项事实悬空 {fid}")
            if item.get("status") == "extracted" and not item.get("fact_ids"):
                errors.append(f"{item_id}: extracted 事项没有事实")
            if item.get("status") == "duplicate":
                confirmed_duplicate = any(
                    relation.get("relation_type") == "duplicates"
                    and relation.get("review_status") == "confirmed"
                    and ({relation.get("from_id"), relation.get("to_id")} & set(item.get("fact_ids", [])))
                    for relation in relations
                )
                if not confirmed_duplicate:
                    errors.append(f"{item_id}: duplicate 事项缺少已确认重复关系")
            if item.get("source_form") in {"handwritten", "photograph"} and item.get("status") == "extracted":
                material = mm.get(item.get("material_id"), {})
                try:
                    _require_field_level_verification(revision, material, item.get("locator", ""))
                except ValueError as exc:
                    errors.append(f"{item_id}: {exc}")
            if item.get("status") in {"pending_verification", "unreadable"}:
                for fid in item.get("fact_ids", []):
                    related = fm.get(fid, {})
                    if related and (related.get("proof_scope") != "underlying_fact_pending"
                                    or related.get("reading_status") != "unresolved"):
                        errors.append(
                            f"{item_id}: 待核事项的事实 {fid} 须为 reading_status=unresolved 且 proof_scope=underlying_fact_pending"
                        )
        for fid in entry.get("fact_ids", []):
            if fid not in fm:
                errors.append(f"覆盖账事实外键悬空: {fid}")
            fact_coverage[fid].add(entry.get("block_id"))
    for fid, fact in fm.items():
        if set(fact.get("block_ids", [])) != fact_coverage.get(fid, set()):
            errors.append(f"{fid}: 覆盖账与事实内容块未同步")
    for candidate in duplicate_number_candidates(facts, qm, relations):
        warnings.append(
            f"同编号跨页重复候选 {candidate['from_id']} / {candidate['to_id']}（编号 {'、'.join(candidate['numbers'])}）: {candidate['reason']}"
        )
    request = read_json(revision / "request.normalized.json", {})
    exceptions = request.get("exceptions", [])
    if exceptions:
        warnings.extend(f"材料异常 {e.get('material_id')}: {e.get('code')}" for e in exceptions
                        if e.get("status", "open") != "resolved")
    discrepancies = request.get("intake_discrepancies", [])
    if discrepancies:
        warnings.extend(f"材料清单差异: {d.get('type')} {d.get('path', d.get('entry', ''))}" for d in discrepancies)
    displayable = [f for f in facts if f.get("lifecycle_status") == "active"
                   and f.get("content_nature") != "analyst_inference"
                   and f.get("presentation", "timeline") == "timeline"]
    if not displayable:
        errors.append("没有可展示且有来源的案件事实；零事实或全不可读输入不得发布")
    coverage["counts"] = {"total": len(entries), "resolved": sum(
        e.get("status") not in {"pending", "pending_verification", "unreadable"} for e in entries)}
    status = "blocked" if errors else ("partial" if warnings or exceptions else "ready")
    result = {"status": status, "errors": sorted(set(errors)), "warnings": sorted(set(warnings)),
              "infos": sorted(set(infos)), "counts": {"materials": len(materials), "blocks": len(blocks), "excerpts": len(excerpts),
                         "persons": len(persons), "facts": len(facts), "relations": len(relations)}}
    if write_result:
        write_json(revision / "coverage.json", coverage)
        write_json(revision / "validation.json", result)
    return result


def _md(value) -> str:
    return str(value if value is not None else "—").replace("|", "\\|").replace("\n", "<br>")


def _sort_key(fact):
    value = fact.get("sort_time")
    if value:
        return (0, value, fact.get("fact_id", ""))
    if fact.get("time_precision") == "relative":
        return (1, "", fact.get("fact_id", ""))
    return (2, "", fact.get("fact_id", ""))


def _dedup_groups(facts, relations):
    parent = {f["fact_id"]: f["fact_id"] for f in facts}
    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    def union(a, b):
        a, b = find(a), find(b)
        if a != b:
            parent[b] = a
    for rel in relations:
        if rel.get("relation_type") == "duplicates" and rel.get("review_status") == "confirmed":
            a, b = rel.get("from_id"), rel.get("to_id")
            if a in parent and b in parent:
                union(a, b)
    groups = defaultdict(list)
    for fact in facts:
        groups[find(fact["fact_id"])].append(fact)
    return list(groups.values())


def render_life_workpaper(life_events, links, facts) -> str:
    """Deterministic internal workpaper for LifeEvent/links; never part of the formal two-table report."""
    events = sorted(life_events, key=lambda x: x.get("event_id", ""))
    fm = {f.get("fact_id"): f for f in facts}
    lines = [
        "# 生活事实/待证事件工作底稿（内部产物）",
        "",
        "> 本底稿记录生活事实/待证事件及其证明状态与证据映射，不宣称已证明实际发生；不进入正式人物表与案情大事记，不作法律要件/法律评价。",
        "",
    ]
    if not events:
        lines.append("（暂无生活事实/待证事件）")
        return "\n".join(lines) + "\n"
    for event in events:
        eid = event.get("event_id", "")
        lines.extend([
            f"## {eid} {_md(event.get('summary', ''))}",
            "",
            f"- 证明状态：`{event.get('claim_status', 'unknown')}`",
            f"- 时间：{_md(event.get('time_text', '时间待核'))}（角色 {event.get('time_role', 'unknown')}，精度 {event.get('time_precision', 'unknown')}）",
            f"- 展示范围：`{event.get('presentation', 'internal_only')}`",
            f"- 来源：{'、'.join(event.get('source_refs', [])) or '来源待核'}",
        ])
        if event.get("context"):
            lines.append(f"- 背景/上下文：{_md(event.get('context'))}")
        if event.get("gaps"):
            lines.append(f"- 证明缺口：{'；'.join(str(x) for x in event.get('gaps', []))}")
        related = sorted((l for l in links if l.get("event_id") == eid), key=lambda x: x.get("link_id", ""))
        lines.extend(["", "| 映射 | 证据事实 | 关系 | 依据 | 推理依据 | 证据限度 |", "|---|---|---|---|---|---|"])
        if related:
            for link in related:
                fact = fm.get(link.get("fact_id"), {})
                limits = "；".join(str(x) for x in fact.get("cannot_infer", []) or []) or "—"
                lines.append("| " + " | ".join([
                    _md(link.get("link_id")), _md(link.get("fact_id")), _md(link.get("relation")),
                    _md(link.get("basis")), _md(link.get("inference_basis") or "—"), _md(limits)]) + " |")
        else:
            lines.append("| — | — | — | — | — | — |")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def render_batch_revision(case_root: Path, batch: str, revision_id: str) -> tuple[Path, Path]:
    case_root = Path(case_root)
    revision = revision_dir(case_root, batch, revision_id)
    work_root = revision.parents[1]
    with file_lock(work_root / "batch.lock"):
        revision = revision_dir(case_root, batch, revision_id)
        if read_json(revision / "manifest.json", {}).get("finalized"):
            raise ValueError("已封存修订只读；纯渲染须创建新修订，不得原地重写")
        report, chronology = batch_projection(revision)
        report_name = f"{batch}-案情大事记.md"
        report_path = revision / report_name
        chronology_path = revision / "chronology.json"
        life_events = read_jsonl(revision / "life_events.jsonl", [])
        event_links = read_jsonl(revision / "event_evidence_links.jsonl", [])
        facts = read_jsonl(revision / "facts.jsonl", [])
        paths = [report_path, chronology_path]
        if life_events or event_links or (revision / "life_facts_workpaper.md").exists():
            paths.append(revision / "life_facts_workpaper.md")
        with file_transaction(case_root, work_root, "render_batch", paths):
            atomic_bytes(report_path, report.encode("utf-8"))
            write_json(chronology_path, chronology)
            if life_events or event_links or (revision / "life_facts_workpaper.md").exists():
                atomic_bytes(revision / "life_facts_workpaper.md",
                             render_life_workpaper(life_events, event_links, facts).encode("utf-8"))
    return report_path, chronology_path


def _coverage_notes(coverage: dict | None) -> list[str]:
    """Project unresolved coverage into mandatory, human-visible report notes."""
    notes = []
    for entry in (coverage or {}).get("entries", []):
        status = entry.get("status")
        if status not in {"pending", "pending_verification", "unreadable"}:
            continue
        block_id = entry.get("block_id", "内容块待定位")
        locator = entry.get("locator") or "定位待核"
        reason = entry.get("reason") or entry.get("reason_code") or "未说明原因"
        expected = entry.get("expected_item_count")
        resolved = entry.get("resolved_item_count", 0)
        count = f"；页内材料／单据已处置 {resolved}/{expected}" if expected is not None else ""
        if status == "pending":
            label = "尚未完成语义处置"
        elif status == "pending_verification":
            label = "待 OCR／原件核读"
        else:
            label = "不可读"
        notes.append(f"{block_id}（{locator}）{label}：{reason}{count}。")
    return notes


def render_records(persons, facts, excerpts, relations, materials, batch_folder=None,
                   report_title="案件事实整理", case_sources=None, notes=None, coverage=None):
    pm = {p["person_id"]: p for p in persons}
    qm = {q["excerpt_id"]: q for q in excerpts}
    mm = {m["material_id"]: m for m in materials}
    person_lines = []
    for p in sorted(persons, key=lambda x: x.get("person_id", "")):
        if p.get("identity_status") == "retracted":
            continue
        roles = "；".join(str(x.get("value", "")) for x in p.get("roles", [])) or "—"
        aliases = "；".join(str(x.get("value", "")) for x in p.get("name_variants", [])
                           if x.get("value") != p.get("display_name")) or "—"
        pending = "；".join(str(x) for x in p.get("pending", [])) or "—"
        person_lines.append("| " + " | ".join([_md(p.get("display_name")), _md(roles), _md(aliases), _md(pending)]) + " |")
    if not person_lines:
        person_lines = ["| — | — | — | — |"]
    all_active = [f for f in facts if f.get("lifecycle_status") == "active"
                  and f.get("content_nature") != "analyst_inference"]
    parent = {f["fact_id"]: f["fact_id"] for f in all_active}
    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    def union(a, b):
        a, b = find(a), find(b)
        if a != b:
            parent[b] = a
    for rel in relations:
        if rel.get("relation_type") == "duplicates" and rel.get("review_status") == "confirmed":
            a, b = rel.get("from_id"), rel.get("to_id")
            if a in parent and b in parent:
                union(a, b)
    components = defaultdict(list)
    for fact in all_active:
        components[find(fact["fact_id"])].append(fact)
    display_groups, pending_disclosure, duplicate_member_ids = [], [], set()
    for component in components.values():
        if len(component) > 1:
            duplicate_member_ids.update(f["fact_id"] for f in component)
            if any(f.get("presentation", "timeline") == "timeline" for f in component):
                display_groups.append(component)
            else:
                pending_disclosure.append(component)
    singles = [f for f in all_active if f["fact_id"] not in duplicate_member_ids
               and f.get("presentation", "timeline") == "timeline"]
    buckets = {}
    for group in display_groups:
        buckets[("duplicate", tuple(sorted(f["fact_id"] for f in group)))] = sorted(group, key=_sort_key)
    for fact in singles:
        event_group = str(fact.get("event_group") or "").strip()
        scope = fact.get("_batch_folder") or batch_folder or ""
        key = ("event", scope, event_group) if event_group else ("facts", (fact["fact_id"],))
        buckets.setdefault(key, []).append(fact)
    pending_notes = []
    pending_rows = []
    for group in pending_disclosure:
        ordered = sorted(group, key=_sort_key)
        sources = []
        reasons = []
        for fact in ordered:
            if "_sources" in fact:
                sources.extend(fact["_sources"])
            else:
                for qid in fact.get("source_excerpt_ids", []):
                    q = qm.get(qid, {})
                    material = mm.get(q.get("material_id"), {})
                    sources.append(f"{material.get('name', q.get('material_id', '材料'))}，{q.get('locator', '定位待核')}")
            reasons.append(f"{fact['fact_id']}（{fact.get('presentation_reason') or '待核'}）")
        sources = list(dict.fromkeys(sources))
        ids = [f["fact_id"] for f in ordered]
        pending_rows.append({"fact_ids": ids, "sources": sources, "reasons": reasons})
        pending_notes.append(
            f"待核重复组：{'、'.join(ids)} 已确认重复但全部成员处于待核/不展示状态：{'；'.join(reasons)}；来源：{'；'.join(sources) or '来源待核'}。"
        )
    events, rows = [], []
    for group in sorted(buckets.values(), key=lambda g: _sort_key(sorted(g, key=_sort_key)[0])):
        ordered = sorted(group, key=_sort_key)
        timeline_ordered = [f for f in ordered if f.get("presentation", "timeline") == "timeline"]
        shown = timeline_ordered or ordered
        primary = shown[0]
        person_names, sources = [], []
        for fact in ordered:
            if "_person_display" in fact:
                person_names.extend(fact["_person_display"])
            else:
                person_names.extend(pm.get(pid, {}).get("display_name", pid) for pid in fact.get("person_ids", []))
            if "_sources" in fact:
                sources.extend(fact["_sources"])
            else:
                for qid in fact.get("source_excerpt_ids", []):
                    q = qm.get(qid, {})
                    material = mm.get(q.get("material_id"), {})
                    sources.append(f"{material.get('name', q.get('material_id', '材料'))}，{q.get('locator', '定位待核')}")
            if fact.get("reading_status") == "unresolved":
                sources.append("来源文本／原件待核")
        person_names = list(dict.fromkeys(person_names))
        sources = list(dict.fromkeys(sources))
        batch_value = primary.get("_batch_folder") or batch_folder
        time_text = "；".join(dict.fromkeys(str(f.get("time_text") or "时间待核") for f in shown))
        statement = "；".join(dict.fromkeys(str(f.get("statement", "")).strip() for f in shown if f.get("statement")))
        limits = []
        for fact in ordered:
            limits.extend(str(x).strip() for x in fact.get("cannot_infer", []) or [] if str(x).strip())
        limits = list(dict.fromkeys(limits))
        if limits and statement:
            statement = f"{statement}（证据限度：{'；'.join(limits)}）"
        pending_members = [f for f in ordered if f.get("presentation", "timeline") != "timeline"]
        if pending_members and statement:
            details = "；".join(f"{f['fact_id']}（{f.get('presentation_reason') or '待核'}）" for f in pending_members)
            statement = f"{statement}（含待核成员：{details}）"
        event = {"time_text": time_text, "time_roles": list(dict.fromkeys(
                           f.get("time_role", "occurrence") for f in shown)),
                 "persons": person_names, "statement": statement,
                 "fact_ids": [f["fact_id"] for f in ordered],
                 "member_fact_ids": [f["fact_id"] for f in ordered], "sources": sources,
                 "event_group": primary.get("event_group"), "batch_folder": batch_value}
        if pending_members:
            event["pending_members"] = [f["fact_id"] for f in pending_members]
        events.append(event)
    for i, event in enumerate(events, 1):
        event["event_id"] = f"T{i:06d}"
        rows.append("| " + " | ".join([_md(event["time_text"]), _md("、".join(event["persons"]) or "主体待核"),
                                      _md(event["statement"]), _md("；".join(event["sources"]) or "来源待核")]) + " |")
    if not rows:
        rows = ["| — | — | 未形成可展示事实 | — |"]
    note_lines = list(notes or []) + pending_notes
    incomplete = []
    exception_labels = {
        "unsupported_container": "暂不支持直接读取压缩包",
        "unsupported_media": "暂不支持读取音视频",
        "unsupported_email": "暂不支持读取邮件格式",
        "unknown_format": "格式未知",
        "encrypted": "文件加密或需要密码",
        "corrupted": "文件损坏或无法解析",
        "pending": "待OCR或补充有效文本",
        "partial": "仍有页面或嵌图待处理",
    }
    for material in materials:
        if material.get("processing_status") == "ready":
            continue
        code = (material.get("exception") or {}).get("code") or material.get("processing_status", "待核")
        incomplete.append(f"{material.get('name', material.get('material_id'))}（{exception_labels.get(code, '读取或核读待完成')}）")
    if incomplete:
        note_lines.append("本批材料仍有未读取或待核内容：" + "、".join(incomplete) + "；未据此生成确定性事实。")
    coverage_messages = _coverage_notes(coverage)
    note_lines.extend(coverage_messages)
    note_lines = list(dict.fromkeys(note_lines))
    lines = ["# 案件事实整理", "", "## 一、人物表", "",
             "| 姓名／名称 | 材料载明的身份或案件角色 | 其他称谓／名称变体 | 待核事项 |",
             "|---|---|---|---|", *person_lines, "", "## 二、案情大事记", ""]
    if note_lines:
        lines.extend(f"> 待核提示：{note}" for note in note_lines)
        lines.append("")
    lines.extend(["| 时间 | 人物 | 案件事实 | 来源 |", "|---|---|---|---|", *rows, ""])
    text = "\n".join(lines)
    chronology = {"events": events, "coverage_notes": coverage_messages,
                  "source_digests": {"facts": canonical_digest(facts), "relations": canonical_digest(relations),
                                     "coverage": canonical_digest(coverage or {})}}
    if pending_rows:
        chronology["pending_disclosure"] = pending_rows
    return text, chronology


def _finalize_batch_unlocked(case_root: Path, batch: str, revision_id: str) -> dict:
    case_root = Path(case_root)
    root = batch_dir(case_root, batch)
    record = read_json(root / "work" / "batch.json", {})
    if record.get("sealed"):
        raise ValueError("批次已封存")
    revision = revision_dir(case_root, batch, revision_id)
    manifest = read_json(revision / "manifest.json", {})
    if manifest.get("finalized"):
        raise ValueError("修订已封存")
    if manifest.get("revision_status") == "abandoned":
        raise ValueError("已放弃修订不得定稿")
    if manifest.get("parent_revision_id") != record.get("current_revision_id"):
        raise ValueError("批次父版本已变化，请基于当前已发布修订重新准备")
    files = sorted(p for p in (root / "input" / "原件").rglob("*") if p.is_file() and not p.is_symlink())
    note = root / "input" / "补充说明.md"
    if note.exists():
        files.append(note)
    current_pairs = sorted((relative_to_case(case_root, p), sha256_file(p)) for p in files)
    submissions = read_json(revision / "submissions.json", [])
    prepared_pairs = sorted((x["path"], x["sha256"]) for x in submissions)
    if current_pairs != prepared_pairs:
        raise ValueError("批次输入在准备后已变化；请新建批次或重新准备修订")
    if manifest.get("source_digests", {}).get("request") != canonical_digest(submissions):
        raise ValueError("批次来源摘要与登记记录不一致")
    result = validate_revision(revision, write_result=False)
    if result["errors"]:
        failure_paths = [revision / "validation.json", revision / "run_summary.json",
                         revision / "manifest.json", root / "work" / "batch.json",
                         case_root / "案件索引.json"]
        with file_transaction(case_root, root / "work", "finalize_batch_blocked", failure_paths):
            write_json(revision / "validation.json", result)
            write_json(revision / "run_summary.json", {"scope": "batch", "revision_id": revision_id,
                "status": "blocked", "errors": result["errors"], "created_at": now_iso(), "resumable": True})
            manifest["revision_status"] = "failed"
            write_json(revision / "manifest.json", manifest)
            if not read_json(root / "output" / "current.json", {}):
                _update_batch_record_batch_locked(case_root, batch, processing_status="blocked")
        raise ValueError("事实校验未通过: " + "；".join(result["errors"][:12]))
    report_path = revision / f"{batch}-案情大事记.md"
    report_errors = validate_report_projection(revision, report_path)
    if report_errors:
        raise ValueError("报告投影校验未通过: " + "；".join(report_errors))
    review_errors = validate_content_review(revision, "batch")
    if review_errors:
        raise ValueError("语义复核未通过: " + "；".join(review_errors))
    source_errors = verify_source_files(case_root, revision)
    if source_errors:
        raise ValueError("来源文件校验未通过: " + "；".join(source_errors[:12]))
    review = read_json(revision / "content_review.json", {})
    partial_defects = any(d.get("severity") == "partial_condition" and d.get("status") in {"open", "reopened"}
                          for d in review.get("semantic_defects", []))
    status = "partial" if result["warnings"] or partial_defects else "ready"
    work_root = root / "work"
    output = root / "output"
    published = output / report_path.name
    case_current_path = case_root / "案件汇总" / "current.json"
    transaction_paths = [revision / "validation.json", revision / "run_summary.json",
                         revision / "manifest.json", published, output / "current.json",
                         work_root / "current.json", work_root / "batch.json",
                         case_root / "案件索引.json", case_current_path]
    with file_transaction(case_root, work_root, "finalize_batch", transaction_paths):
        write_json(revision / "validation.json", result)
        write_json(revision / "run_summary.json", {
            "scope": "batch", "revision_id": revision_id, "status": status,
            "completed_stages": ["intake", "text_preparation", "fact_extraction", "semantic_review", "projection", "seal"],
            "validation_status": result["status"], "semantic_review": "passed",
            "finalized_at": now_iso(), "resumable": False,
        })
        manifest = read_json(revision / "manifest.json", {})
        manifest.update({"status": status, "finalized": True, "revision_status": "sealed", "finalized_at": now_iso(),
                         "content_review_status": "passed", "content_reviewer": review["reviewer"],
                         "report": report_path.name, "skill_version": SKILL_VERSION})
        manifest["source_digests"].update({
            "originals": {m["material_id"]: m.get("original_sha256") for m in read_json(revision / "materials.json", [])},
            "effective_texts": {m["material_id"]: m.get("effective_text_digest")
                                for m in read_json(revision / "materials.json", []) if m.get("effective_text")},
            "raw_texts": {m["material_id"]: m.get("text_digest")
                          for m in read_json(revision / "materials.json", []) if m.get("raw_text")},
            "processing_items": {i["item_key"]: i.get("sha256") for m in read_json(revision / "materials.json", [])
                                 for i in m.get("processing_items", []) if i.get("path")},
            "verification_records": {m["material_id"]: m.get("verification_sha256")
                                     for m in read_json(revision / "materials.json", []) if m.get("verification_ref")},
            "raw_ocr": {m["material_id"]: m.get("raw_ocr_digest")
                        for m in read_json(revision / "materials.json", []) if m.get("raw_ocr")},
            "correction_ledgers": {m["material_id"]: m.get("correction_ledger_digest")
                                   for m in read_json(revision / "materials.json", []) if m.get("correction_ledger")},
            "content_review": sha256_file(revision / "content_review.json"),
        })
        write_json(revision / "manifest.json", manifest)
        digest = seal_revision_integrity(case_root, revision)
        output.mkdir(exist_ok=True)
        atomic_bytes(published, report_path.read_bytes())
        current = {"revision_id": revision_id, "revision_digest": digest, "status": status,
                   "report": report_path.name, "batch_id": record["batch_id"], "published_at": now_iso()}
        write_json(output / "current.json", current)
        write_json(work_root / "current.json", current)
        with file_lock(case_root / "案件汇总" / "merge.lock"):
            superseded = list(record.get("superseded_revisions", []))
            if record.get("current_revision_id") and record["current_revision_id"] != revision_id:
                superseded.append(record["current_revision_id"])
            _update_batch_record_unlocked(
                case_root, batch, processing_status=status,
                superseded_revisions=sorted(set(superseded)),
                merge_status="stale" if record.get("merge_status") == "merged" else "not_merged",
                current_revision_id=revision_id, current_revision_digest=digest, sealed=True)
            case_current = read_json(case_current_path)
            if case_current:
                case_current["status"] = "stale"
                write_json(case_current_path, case_current)
    return {"revision_id": revision_id, "status": status, "report": str(published), "digest": digest}


def finalize_batch(case_root: Path, batch: str, revision_id: str) -> dict:
    case_root = Path(case_root)
    root = batch_dir(case_root, batch)
    with file_lock(root / "work" / "batch.lock"):
        return _finalize_batch_unlocked(case_root, batch, revision_id)


def _merge_revision(case_root: Path, revision_id: str) -> Path:
    if not re.fullmatch(r"c\d{6}", revision_id):
        raise ValueError("非法全案修订号")
    path = case_root / "案件汇总" / "revisions" / revision_id
    if not path.is_dir():
        raise FileNotFoundError(path)
    return path


def _case_render_payload(case_root: Path, revision: Path):
    case_root = Path(case_root)
    revision = Path(revision)
    if read_json(revision / "manifest.json", {}).get("finalized"):
        raise ValueError("已封存全案修订只读")
    sources = read_json(revision / "source_batches.json", [])
    notes = []
    for source in sources:
        if not source.get("included"):
            notes.append(f"批次 {source['batch_folder']} 未纳入本次全案汇总：{source.get('exclusion_reason') or '未纳入'}。")
        elif source.get("status") == "partial":
            notes.append(f"批次 {source['batch_folder']} 仍含材料或原文待核事项。")
    persons, facts, relations = _aggregate_case(case_root, revision)
    notes.extend(_aggregate_case_coverage_notes(case_root, revision))
    report, chronology = render_records(persons, facts, [], relations, [], notes=notes)
    chronology["coverage_notes"] = _aggregate_case_coverage_notes(case_root, revision)
    report_path = revision / "全案案情大事记.md"
    chronology_path = revision / "chronology.json"
    merge_notes_path = revision / "merge_notes.json"
    return merge_notes_path, report_path, chronology_path, notes, report, chronology


def _write_case_render_payload(payload) -> None:
    merge_notes_path, report_path, chronology_path, notes, report, chronology = payload
    write_json(merge_notes_path, notes)
    atomic_bytes(report_path, report.encode("utf-8"))
    write_json(chronology_path, chronology)


def _render_case_candidate_unlocked(case_root: Path, revision: Path) -> tuple[Path, Path]:
    case_root = Path(case_root)
    payload = _case_render_payload(case_root, revision)
    _, report_path, chronology_path, _, _, _ = payload
    with file_transaction(case_root, case_root / "案件汇总", "render_case_merge",
                          [payload[0], report_path, chronology_path]):
        _write_case_render_payload(payload)
    return report_path, chronology_path


def _render_case_candidate(case_root: Path, revision: Path) -> tuple[Path, Path]:
    case_root = Path(case_root)
    with file_lock(case_root / "案件汇总" / "merge.lock"):
        return _render_case_candidate_unlocked(case_root, revision)


def _norm_statement(value: str) -> str:
    return re.sub(r"\s+|[，。；、,.;]", "", value or "")


def prepare_case_merge(case_root: Path) -> str:
    case_root = Path(case_root)
    with file_lock(case_root / "案件汇总" / "merge.lock"):
        info = case_info(case_root)
        index = case_index(case_root)
        revision_id = next_revision(case_root / "案件汇总", "c")
        revision = case_root / "案件汇总" / "revisions" / revision_id
        source_batches, person_map, fact_index = [], [], []
        previous_revision_id = info.get("current_case_revision")
        previous_revision = _merge_revision(case_root, previous_revision_id) if previous_revision_id else None
        previous_sources = {s.get("batch_id"): s for s in read_json(previous_revision / "source_batches.json", [])} if previous_revision else {}
        previous_people = read_json(previous_revision / "person_map.json", []) if previous_revision else []
        previous_map = {(p.get("batch_id"), p.get("source_person_id")): p for p in previous_people}
        mapping_history = []
        if previous_revision:
            mapping_history.append({"revision_id": previous_revision_id, "event": "inherited_snapshot",
                                    "person_map": previous_people})
        loaded = {}
        used_cp_numbers = [int(p["case_person_id"][2:]) for p in previous_people
                           if re.fullmatch(r"CP\d{6}", p.get("case_person_id", ""))]
        cp_number = max(used_cp_numbers, default=0) + 1
        for entry in index.get("batches", []):
            folder = entry["folder"]
            root = batch_dir(case_root, folder)
            current = read_json(root / "output" / "current.json")
            included = bool(current and current.get("status") in {"ready", "partial"} and entry.get("merge_status") != "excluded")
            source = {"batch_id": entry["batch_id"], "batch_folder": folder,
                      "included": included, "revision_id": current.get("revision_id") if current else None,
                      "revision_digest": current.get("revision_digest") if current else None,
                      "status": current.get("status") if current else entry.get("processing_status"),
                      "exclusion_reason": None if included else "未发布、状态不可纳入或已明确排除"}
            source_batches.append(source)
            if not included:
                continue
            rev = revision_dir(case_root, folder, current["revision_id"])
            persons = read_json(rev / "persons.json", [])
            facts = read_jsonl(rev / "facts.jsonl", [])
            excerpts = read_jsonl(rev / "excerpts.jsonl", [])
            materials = read_json(rev / "materials.json", [])
            relations = read_jsonl(rev / "relations.jsonl", [])
            loaded[entry["batch_id"]] = {"persons": persons, "facts": facts, "excerpts": excerpts,
                                         "materials": materials, "relations": relations,
                                         "folder": folder, "source": source}
            for p in persons:
                prior = previous_map.get((entry["batch_id"], p["person_id"]), {})
                unchanged = (previous_sources.get(entry["batch_id"], {}).get("revision_digest")
                             == current.get("revision_digest"))
                inherited = bool(prior and unchanged)
                person_map.append({"case_person_id": prior.get("case_person_id") if inherited else f"CP{cp_number:06d}",
                                   "batch_id": entry["batch_id"],
                                   "batch_folder": folder, "source_person_id": p["person_id"],
                                   "display_name": p.get("display_name"),
                                   "status": prior.get("status", "unresolved") if inherited else "unresolved",
                                   "basis": (prior.get("basis") + "；来源修订未变化，继承既往确认") if inherited and prior.get("status") == "confirmed"
                                            else "默认独立；须核实后方可跨批次合并",
                                   "inherited_from_revision": previous_revision_id if inherited else None})
                if not inherited:
                    cp_number += 1
            for f in facts:
                fact_index.append({"fact_key": f"{info['case_id']}:{entry['batch_id']}:{f['fact_id']}",
                                   "case_id": info["case_id"], "batch_id": entry["batch_id"],
                                   "batch_folder": folder, "revision_id": current["revision_id"],
                                   "source_fact_id": f["fact_id"], "revision_digest": current["revision_digest"]})
        name_groups = defaultdict(list)
        for p in person_map:
            name_groups[_norm_statement(p.get("display_name", ""))].append(p)
        identity_candidates = []
        for i, (name, group) in enumerate(name_groups.items(), 1):
            if name and len({p["batch_id"] for p in group}) > 1:
                identity_candidates.append({"candidate_id": f"IC{i:06d}", "normalized_name": name,
                                            "persons": [p["case_person_id"] for p in group],
                                            "status": "pending", "basis": "显示名称相同，仅作身份候选"})
        # Candidate pairs come from exact statements, shared originals and structured
        # action/object/amount buckets.  No unbounded all-pairs semantic comparison.
        fact_records = []
        exact_buckets, topic_buckets, original_buckets = defaultdict(list), defaultdict(list), defaultdict(list)
        for batch_id, data in loaded.items():
            mm = {m["material_id"]: m for m in data["materials"]}
            for f in data["facts"]:
                if f.get("lifecycle_status") != "active" or f.get("content_nature") == "analyst_inference":
                    continue
                hashes = {mm[mid].get("original_sha256") for mid in f.get("material_ids", []) if mid in mm} - {None}
                record = (batch_id, f, hashes)
                fact_records.append(record)
                exact_buckets[(_norm_statement(f.get("statement")), f.get("time_text"))].append(record)
                topic = tuple(str(f.get(k, "")).strip() for k in ("action", "object", "amount"))
                if any(topic):
                    topic_buckets[topic].append(record)
                for digest in hashes:
                    original_buckets[digest].append(record)

        def cross_pairs(groups):
            for group in groups:
                for i, left in enumerate(group):
                    for right in group[i + 1:]:
                        if left[0] != right[0]:
                            yield left, right

        candidate_rows = []
        seen_pairs = set()
        for left, right in cross_pairs(exact_buckets.values()):
            batch_a, a, hashes_a = left
            batch_b, b, hashes_b = right
            shared = bool(hashes_a & hashes_b)
            candidate_rows.append({"relation_type": "duplicates", "from_batch": batch_a, "from_fact": a["fact_id"],
                "to_batch": batch_b, "to_fact": b["fact_id"],
                "basis": "同一原件哈希且事实、时间表述相同" if shared else "事实与时间表述相同，仅作重复候选",
                "review_status": "candidate"})
            seen_pairs.add((batch_a, a["fact_id"], batch_b, b["fact_id"]))

        def add_semantic_candidate(left, right):
            batch_a, a, _ = left
            batch_b, b, _ = right
            pair = (batch_a, a["fact_id"], batch_b, b["fact_id"])
            if pair in seen_pairs or _norm_statement(a.get("statement")) == _norm_statement(b.get("statement")):
                return
            seen_pairs.add(pair)
            neg = lambda f: bool(re.search(r"未|没有|否认|拒绝|不存在|不认可", f.get("statement", "")))
            if neg(a) != neg(b):
                relation_type, basis = "contradicts", "同一结构化事项出现肯定与否定表述，仅作冲突候选"
            elif a.get("sort_time") and b.get("sort_time") and a.get("sort_time") != b.get("sort_time"):
                relation_type, basis = "sequence", "同一结构化事项存在不同时间，仅作顺序候选"
            else:
                relation_type, basis = "supports", "同一原件或结构化事项的不同记载，仅作支持候选"
            if relation_type == "sequence" and a.get("sort_time") > b.get("sort_time"):
                batch_a, a, batch_b, b = batch_b, b, batch_a, a
            candidate_rows.append({"relation_type": relation_type, "from_batch": batch_a, "from_fact": a["fact_id"],
                "to_batch": batch_b, "to_fact": b["fact_id"], "basis": basis, "review_status": "candidate"})

        for groups in (topic_buckets.values(), original_buckets.values()):
            for left, right in cross_pairs(groups):
                add_semantic_candidate(left, right)
        candidate_rows.sort(key=lambda r: (r["from_batch"], r["from_fact"], r["to_batch"], r["to_fact"], r["relation_type"]))
        previous_relations = read_jsonl(previous_revision / "cross_batch_relations.jsonl", []) if previous_revision else []
        previous_relation_map = {(r.get("relation_type"), r.get("from_id"), r.get("to_id")): r for r in previous_relations}
        cross_relations = []
        for cr, row in enumerate(candidate_rows, 1):
            from_id = f"{info['case_id']}:{row['from_batch']}:{row['from_fact']}"
            to_id = f"{info['case_id']}:{row['to_batch']}:{row['to_fact']}"
            unchanged = all(previous_sources.get(row[key], {}).get("revision_digest") ==
                            next(s.get("revision_digest") for s in source_batches if s["batch_id"] == row[key])
                            for key in ("from_batch", "to_batch"))
            prior = previous_relation_map.get((row["relation_type"], from_id, to_id), {})
            if prior and unchanged and prior.get("review_status") in {"confirmed", "rejected"}:
                row["review_status"] = prior["review_status"]
                row["basis"] = prior.get("basis", row["basis"]) + "；继承既往复核"
            cross_relations.append({"relation_id": f"CR{cr:06d}", "relation_type": row["relation_type"],
                "from_type": "fact", "from_id": from_id, "to_type": "fact", "to_id": to_id,
                "basis": row["basis"], "review_status": row["review_status"]})
        candidate_paths = [revision / name for name in (
            "source_batches.json", "person_map.json", "identity_candidates.json",
            "person_map_history.jsonl", "case_fact_index.jsonl",
            "cross_batch_relations.jsonl", "manifest.json")]
        render_paths = [revision / name for name in (
            "merge_notes.json", "全案案情大事记.md", "chronology.json")]
        try:
            with file_transaction(case_root, case_root / "案件汇总", "prepare_case_merge",
                                  [*candidate_paths, *render_paths]):
                revision.mkdir(parents=True, exist_ok=True)
                write_json(revision / "source_batches.json", source_batches)
                write_json(revision / "person_map.json", person_map)
                write_json(revision / "identity_candidates.json", identity_candidates)
                mapping_history.append({"revision_id": revision_id, "event": "prepared", "person_map": person_map})
                write_jsonl(revision / "person_map_history.jsonl", mapping_history)
                write_jsonl(revision / "case_fact_index.jsonl", fact_index)
                write_jsonl(revision / "cross_batch_relations.jsonl", cross_relations)
                write_json(revision / "manifest.json", {"revision_id": revision_id, "case_id": info["case_id"],
                    "batch_id": None, "scope": "case_merge", "parent_revision_id": info.get("current_case_revision"),
                    "created_at": now_iso(), "skill_version": SKILL_VERSION, "schema_version": CONTRACT_VERSION,
                    "contract_version": CONTRACT_VERSION,
                    "status": "prepared", "revision_status": "prepared", "source_batches": source_batches, "finalized": False,
                    "source_digests": {"source_batches": canonical_digest(source_batches)},
                    "content_review_status": "pending", "content_reviewer": None,
                    "blocking_items": [b for b in source_batches if not b["included"]]})
                _write_case_render_payload(_case_render_payload(case_root, revision))
        except Exception:
            shutil.rmtree(revision, ignore_errors=True)
            raise
    return revision_id


def _aggregate_case_coverage_notes(case_root: Path, revision: Path) -> list[str]:
    notes = []
    for source in read_json(revision / "source_batches.json", []):
        if not source.get("included"):
            continue
        source_revision = revision_dir(case_root, source["batch_folder"], source["revision_id"])
        coverage = read_json(source_revision / "coverage.json", {"entries": []})
        notes.extend(f"{source['batch_folder']}：{note}" for note in _coverage_notes(coverage))
    return notes


def _aggregate_case(case_root: Path, revision: Path):
    info = case_info(case_root)
    source_batches = read_json(revision / "source_batches.json", [])
    person_map = read_json(revision / "person_map.json", [])
    pmap = {(p["batch_id"], p["source_person_id"]): p for p in person_map}
    case_persons = {}
    all_facts, all_relations = [], []
    for source in source_batches:
        if not source["included"]:
            continue
        batch_id, folder = source["batch_id"], source["batch_folder"]
        rev = revision_dir(case_root, folder, source["revision_id"])
        persons = read_json(rev / "persons.json", [])
        excerpts = read_jsonl(rev / "excerpts.jsonl", [])
        facts = read_jsonl(rev / "facts.jsonl", [])
        materials = read_json(rev / "materials.json", [])
        relations = read_jsonl(rev / "relations.jsonl", [])
        qm = {q["excerpt_id"]: q for q in excerpts}
        mm = {m["material_id"]: m for m in materials}
        for original in persons:
            mapping = pmap[(batch_id, original["person_id"])]
            cp = mapping["case_person_id"]
            target = case_persons.setdefault(cp, {"person_id": cp, "display_name": original.get("display_name"),
                "person_type": original.get("person_type", "unknown"), "name_variants": [], "roles": [],
                "identity_status": "active" if mapping["status"] == "confirmed" else "unresolved",
                "pending": [], "revision_log": []})
            if mapping["status"] == "confirmed":
                target["identity_status"] = "active"
            target["name_variants"].extend(original.get("name_variants", []))
            target["roles"].extend(original.get("roles", []))
            target["pending"].extend(original.get("pending", []))
        for original in facts:
            f = dict(original)
            original_id = original["fact_id"]
            f["fact_id"] = f"{info['case_id']}:{batch_id}:{original_id}"
            mappings = [pmap[(batch_id, pid)] for pid in original.get("person_ids", []) if (batch_id, pid) in pmap]
            f["person_ids"] = [m["case_person_id"] for m in mappings]
            f["_person_display"] = [case_persons[m["case_person_id"]]["display_name"] for m in mappings]
            f["_batch_folder"] = folder
            f["_sources"] = [f"{folder}／{mm.get(qm[qid].get('material_id'), {}).get('name', qm[qid].get('material_id'))}，{qm[qid].get('locator')}"
                             for qid in original.get("source_excerpt_ids", []) if qid in qm]
            all_facts.append(f)
        for original in relations:
            if original.get("from_type") != "fact" or original.get("to_type") != "fact":
                continue
            r = dict(original)
            r["relation_id"] = f"{batch_id}:{original['relation_id']}"
            r["from_id"] = f"{info['case_id']}:{batch_id}:{original['from_id']}"
            r["to_id"] = f"{info['case_id']}:{batch_id}:{original['to_id']}"
            all_relations.append(r)
    all_relations.extend(read_jsonl(revision / "cross_batch_relations.jsonl", []))
    for person in case_persons.values():
        for field in ("name_variants", "roles"):
            unique = {}
            for item in person[field]:
                unique.setdefault(canonical_digest(item), item)
            person[field] = list(unique.values())
        person["pending"] = list(dict.fromkeys(person["pending"]))
    return list(case_persons.values()), all_facts, all_relations


def _batch_folders(case_root: Path) -> list[Path]:
    if not Path(case_root).is_dir():
        return []
    return sorted(
        path for path in Path(case_root).iterdir()
        if path.is_dir() and not path.is_symlink()
        and path.name.startswith("输入案件事实-")
        and (path / "work").is_dir()
    )


@contextmanager
def _case_finalize_locks(case_root: Path):
    """Acquire all batch locks first, then the case lock, per Spec 4.4."""
    case_root = Path(case_root)
    merge_lock = case_root / "案件汇总" / "merge.lock"
    for _ in range(5):
        with ExitStack() as stack:
            folders = _batch_folders(case_root)
            for folder in folders:
                stack.enter_context(file_lock(folder / "work" / "batch.lock"))
            stack.enter_context(file_lock(merge_lock))
            if _batch_folders(case_root) != folders:
                continue
            yield
            return
    raise ValueError("批次集合在定稿期间持续变化，请重试")


def finalize_case_merge(case_root: Path, revision_id: str) -> dict:
    case_root = Path(case_root)
    with _case_finalize_locks(case_root):
        info = case_info(case_root)
        revision = _merge_revision(case_root, revision_id)
        manifest = read_json(revision / "manifest.json", {})
        if manifest.get("finalized"):
            raise ValueError("全案修订已封存")
        current_parent = info.get("current_case_revision")
        if manifest.get("parent_revision_id") != current_parent:
            raise ValueError("全案父版本已变化，请重新准备归并")
        sources = read_json(revision / "source_batches.json", [])
        for source in sources:
            if not source["included"]:
                continue
            current = read_json(batch_dir(case_root, source["batch_folder"]) / "output" / "current.json", {})
            if current.get("revision_digest") != source.get("revision_digest"):
                raise ValueError(f"来源批次已变化: {source['batch_folder']}")
            source_revision = revision_dir(case_root, source["batch_folder"], source["revision_id"])
            integrity_errors = verify_revision_integrity(case_root, source_revision, current)
            if integrity_errors:
                raise ValueError(f"来源批次封存校验失败: {source['batch_folder']}；" + "；".join(integrity_errors[:8]))
        person_map = read_json(revision / "person_map.json", [])
        seen_cp = defaultdict(list)
        seen_sources = set()
        for p in person_map:
            source_key = (p.get("batch_id"), p.get("source_person_id"))
            if source_key in seen_sources:
                raise ValueError(f"人物映射来源重复: {source_key}")
            seen_sources.add(source_key)
            if not re.fullmatch(r"CP\d{6}", p.get("case_person_id", "")):
                raise ValueError(f"全案人物编号非法: {p.get('case_person_id')}")
            if p.get("status") not in {"confirmed", "unresolved"}:
                raise ValueError(f"人物映射状态非法: {p.get('status')}")
            seen_cp[p["case_person_id"]].append(p)
        for cp, group in seen_cp.items():
            if len(group) > 1 and any(p.get("status") != "confirmed" for p in group):
                raise ValueError(f"人物 {cp} 未确认却被合并")
            if len(group) > 1 and len({p.get("batch_id") for p in group}) < 2:
                raise ValueError(f"人物 {cp} 不得通过全案映射合并同批次人物")
        expected_sources = set()
        for source in sources:
            if not source.get("included"):
                continue
            source_revision = revision_dir(case_root, source["batch_folder"], source["revision_id"])
            expected_sources.update((source["batch_id"], p.get("person_id"))
                                    for p in read_json(source_revision / "persons.json", []))
        if seen_sources != expected_sources:
            raise ValueError("人物映射未完整覆盖纳入批次的来源人物")
        if not any(s.get("included") for s in sources):
            raise ValueError("没有可纳入全案的已发布批次")
        pending_relations = [r["relation_id"] for r in read_jsonl(revision / "cross_batch_relations.jsonl", [])
                             if r.get("review_status") == "candidate"]
        if pending_relations:
            raise ValueError("跨批关系候选尚未复核: " + "、".join(pending_relations[:20]))
        persons, facts, relations = _aggregate_case(case_root, revision)
        if not facts:
            raise ValueError("全案没有可展示事实，不得发布空汇总")
        report_path = revision / "全案案情大事记.md"
        report_errors = validate_report_projection(revision, report_path, "case_merge", case_root)
        if report_errors:
            raise ValueError("全案报告投影校验未通过: " + "；".join(report_errors))
        review_errors = validate_content_review(revision, "case_merge")
        if review_errors:
            raise ValueError("全案语义复核未通过: " + "；".join(review_errors))
        unresolved_identities = [p for p in person_map if p.get("status") != "confirmed"]
        status = "partial" if (any(not s["included"] or s.get("status") == "partial" for s in sources)
                               or unresolved_identities) else "ready"
        review = read_json(revision / "content_review.json", {})
        validation = {"status": status, "errors": [], "warnings": [
            f"批次未纳入或仍待核: {s['batch_folder']}" for s in sources if not s["included"] or s.get("status") == "partial"] + [
            f"全案人物身份待核: {p['case_person_id']}" for p in unresolved_identities],
            "counts": {"persons": len(persons), "facts": len(facts), "relations": len(relations),
                       "source_batches": len(sources)}}
        work_root = case_root / "案件汇总"
        output = work_root / "output"
        published = output / "全案案情大事记.md"
        index = case_index(case_root)
        batch_record_paths = [batch_dir(case_root, s["batch_folder"]) / "work" / "batch.json"
                              for s in sources]
        for entry in index.get("batches", []):
            record_path = batch_dir(case_root, entry["folder"]) / "work" / "batch.json"
            if record_path not in batch_record_paths:
                batch_record_paths.append(record_path)
        transaction_paths = [revision / "validation.json", revision / "run_summary.json",
                             revision / "manifest.json", published, output / "current.json",
                             work_root / "current.json", case_root / "案件信息.json",
                             case_root / "案件索引.json"] + batch_record_paths
        with file_transaction(case_root, work_root, "finalize_case_merge", transaction_paths):
            write_json(revision / "validation.json", validation)
            write_json(revision / "run_summary.json", {"scope": "case_merge", "revision_id": revision_id,
                "status": status, "completed_stages": ["source_verification", "identity_mapping", "cross_batch_review",
                "semantic_review", "projection", "seal"], "finalized_at": now_iso(), "resumable": False})
            manifest.update({"status": status, "finalized": True, "revision_status": "sealed", "finalized_at": now_iso(),
                             "source_batches": sources, "content_review_status": "passed",
                             "content_reviewer": review["reviewer"], "report": report_path.name})
            manifest["source_digests"].update({"person_map": sha256_file(revision / "person_map.json"),
                "cross_batch_relations": sha256_file(revision / "cross_batch_relations.jsonl"),
                "content_review": sha256_file(revision / "content_review.json")})
            write_json(revision / "manifest.json", manifest)
            digest = seal_revision_integrity(case_root, revision)
            output.mkdir(parents=True, exist_ok=True)
            atomic_bytes(published, report_path.read_bytes())
            current = {"revision_id": revision_id, "revision_digest": digest, "status": status,
                       "report": "全案案情大事记.md", "published_at": now_iso(), "source_batches": sources}
            write_json(output / "current.json", current)
            write_json(work_root / "current.json", current)
            previous_case_revision = info.get("current_case_revision")
            if previous_case_revision and previous_case_revision != revision_id:
                info["superseded_case_revisions"] = sorted(set(
                    info.get("superseded_case_revisions", []) + [previous_case_revision]))
            info["current_case_revision"] = revision_id
            write_json(case_root / "案件信息.json", info)
            for entry in index.get("batches", []):
                source = next((s for s in sources if s["batch_id"] == entry["batch_id"]), None)
                if source and source["included"]:
                    entry["merge_status"] = "merged"
                    entry["included_in_case"] = True
                elif source:
                    entry["merge_status"] = "excluded" if entry.get("merge_status") == "excluded" else "not_merged"
                    entry["included_in_case"] = False
                batch_record_path = batch_dir(case_root, entry["folder"]) / "work" / "batch.json"
                batch_record = read_json(batch_record_path, {})
                batch_record["merge_status"] = entry["merge_status"]
                write_json(batch_record_path, batch_record)
            save_case_index(case_root, index)
    return {"revision_id": revision_id, "status": status, "digest": digest}


def review_case_relation(case_root: Path, revision_id: str, relation_id: str,
                         decision: str, reviewer: str, basis: str) -> dict:
    if decision not in {"confirmed", "rejected"} or not reviewer.strip() or not basis.strip():
        raise ValueError("关系复核须明确 confirmed／rejected、复核人和依据")
    case_root = Path(case_root)
    with file_lock(case_root / "案件汇总" / "merge.lock"):
        revision = _merge_revision(case_root, revision_id)
        if read_json(revision / "manifest.json", {}).get("finalized"):
            raise ValueError("已封存全案修订只读")
        relations = read_jsonl(revision / "cross_batch_relations.jsonl", [])
        relation = next((r for r in relations if r.get("relation_id") == relation_id), None)
        if not relation:
            raise ValueError(f"跨批关系不存在: {relation_id}")
        relation.update({"review_status": decision, "basis": basis,
                         "confirmed_by": reviewer.strip(), "confirmed_at": now_iso()})
        write_jsonl(revision / "cross_batch_relations.jsonl", relations)
        _render_case_candidate_unlocked(case_root, revision)
        return relation


def confirm_case_person(case_root: Path, revision_id: str, case_person_id: str,
                        source_keys: list[str], reviewer: str, basis: str) -> dict:
    if not reviewer.strip() or not basis.strip() or not source_keys:
        raise ValueError("人物确认须指定来源、确认人和依据")
    case_root = Path(case_root)
    with file_lock(case_root / "案件汇总" / "merge.lock"):
        revision = _merge_revision(case_root, revision_id)
        if read_json(revision / "manifest.json", {}).get("finalized"):
            raise ValueError("已封存全案修订只读")
        person_map = read_json(revision / "person_map.json", [])
        if not any(p.get("case_person_id") == case_person_id for p in person_map):
            raise ValueError(f"全案人物不存在: {case_person_id}")
        selected = set(source_keys)
        changed = []
        for person in person_map:
            key = f"{person['batch_id']}:{person['source_person_id']}"
            if key in selected:
                person.update({"case_person_id": case_person_id, "status": "confirmed",
                               "basis": basis, "confirmed_by": reviewer.strip(),
                               "confirmed_at": now_iso(), "inherited_from_revision": None})
                changed.append(key)
        if set(changed) != selected:
            raise ValueError("部分人物确认来源不存在")
        write_json(revision / "person_map.json", person_map)
        history = read_jsonl(revision / "person_map_history.jsonl", [])
        history.append({"revision_id": revision_id, "event": "confirm", "case_person_id": case_person_id,
                        "sources": changed, "reviewer": reviewer.strip(), "basis": basis, "at": now_iso()})
        write_jsonl(revision / "person_map_history.jsonl", history)
        _render_case_candidate_unlocked(case_root, revision)
        return {"case_person_id": case_person_id, "sources": changed, "status": "confirmed"}


def split_case_person(case_root: Path, revision_id: str, case_person_id: str,
                      source_keys: list[str]) -> dict:
    """Split selected batch:person sources from an inherited/confirmed case person."""
    case_root = Path(case_root)
    with file_lock(case_root / "案件汇总" / "merge.lock"):
        revision = _merge_revision(case_root, revision_id)
        if read_json(revision / "manifest.json", {}).get("finalized"):
            raise ValueError("已封存全案修订只读；请准备新归并修订后拆分")
        person_map = read_json(revision / "person_map.json", [])
        selected = set(source_keys)
        if not selected:
            raise ValueError("拆分须指定至少一个 batch_id:source_person_id")
        used = [int(p["case_person_id"][2:]) for p in person_map if re.fullmatch(r"CP\d{6}", p.get("case_person_id", ""))]
        new_id = f"CP{max(used, default=0) + 1:06d}"
        changed = []
        for p in person_map:
            key = f"{p['batch_id']}:{p['source_person_id']}"
            if p.get("case_person_id") == case_person_id and key in selected:
                p.update({"case_person_id": new_id, "status": "unresolved",
                          "basis": f"自 {case_person_id} 拆分，身份须重新确认", "inherited_from_revision": None})
                changed.append(key)
        if set(changed) != selected:
            raise ValueError("部分拆分来源不存在或不属于指定全案人物")
        write_json(revision / "person_map.json", person_map)
        history = read_jsonl(revision / "person_map_history.jsonl", [])
        history.append({"revision_id": revision_id, "event": "split", "from": case_person_id,
                        "to": new_id, "sources": changed, "at": now_iso()})
        write_jsonl(revision / "person_map_history.jsonl", history)
        _render_case_candidate_unlocked(case_root, revision)
        return {"from": case_person_id, "to": new_id, "sources": changed}


def set_batch_exclusion(case_root: Path, batch: str, excluded: bool, reason: str = "") -> dict:
    """Explicitly exclude/re-include a batch and invalidate the published case merge."""
    case_root = Path(case_root)
    root = batch_dir(case_root, batch)
    work_root = root / "work"
    current_path = case_root / "案件汇总" / "current.json"
    with file_lock(work_root / "batch.lock"):
        with file_lock(case_root / "案件汇总" / "merge.lock"):
            merge_status = "excluded" if excluded else (
                "stale" if current_path.exists() else "not_merged")
            paths = [work_root / "batch.json", case_root / "案件索引.json", current_path]
            with file_transaction(case_root, work_root, "set_batch_exclusion", paths):
                _update_batch_record_unlocked(
                    case_root, batch, merge_status=merge_status,
                    exclusion_reason=reason if excluded else None)
                current = read_json(current_path, {})
                if current:
                    current["status"] = "stale"
                    write_json(current_path, current)
    return {"batch": batch, "merge_status": merge_status, "case_status": "stale" if current else "none"}
