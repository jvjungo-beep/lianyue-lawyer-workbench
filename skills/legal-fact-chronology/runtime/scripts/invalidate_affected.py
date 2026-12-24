#!/usr/bin/env python3
from __future__ import annotations
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import (_update_batch_record_unlocked, batch_dir, now_iso, revision_dir)
from core.store import file_lock, file_transaction, read_json, read_jsonl, write_json

STAGE_MAP = {
    "ocr_text": ["effective_text", "affected_Q", "affected_P", "affected_F", "affected_R", "coverage", "T", "semantic_review"],
    "page_locator": ["affected_Q_locators", "affected_F_links", "T_sources", "semantic_review"],
    "person_merge": ["P_mapping", "affected_F_persons", "affected_R", "T", "semantic_review"],
    "person_split": ["P_mapping", "affected_F_persons", "affected_R", "T", "semantic_review"],
    "fact_revision": ["affected_F", "affected_Q_reverse_links", "coverage", "affected_R", "T", "semantic_review"],
    "render": ["T", "report", "semantic_review"],
}


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="计算 Q/P/F/R/T 受影响子集并生成恢复清单；不改写历史修订")
    p.add_argument("--case-root", required=True)
    p.add_argument("--batch", required=True)
    p.add_argument("--revision")
    p.add_argument("--change-type", required=True, choices=list(STAGE_MAP))
    p.add_argument("--material")
    p.add_argument("--block")
    p.add_argument("--fact", action="append", default=[])
    p.add_argument("--person", action="append", default=[])
    return p


def run(case_root: Path, batch: str, change_type: str, revision_id: str | None = None,
        material: str | None = None, block: str | None = None,
        facts: list[str] | None = None, persons: list[str] | None = None) -> dict:
    root = Path(case_root)
    base = batch_dir(root, batch)
    facts = facts or []
    persons = persons or []
    with file_lock(base / "work" / "batch.lock"):
        with file_lock(root / "案件汇总" / "merge.lock"):
            current = read_json(base / "work" / "current.json", {})
            revision_id = revision_id or current.get("revision_id")
            if not revision_id:
                raise SystemExit("没有可分析的修订")
            revision = revision_dir(root, batch, revision_id)
            q = read_jsonl(revision / "excerpts.jsonl", [])
            p_rows = read_json(revision / "persons.json", [])
            f = read_jsonl(revision / "facts.jsonl", [])
            r = read_jsonl(revision / "relations.jsonl", [])
            chronology = read_json(revision / "chronology.json", {"events": []})
            affected_q = {row["excerpt_id"] for row in q
                          if (material and row.get("material_id") == material)
                          or (block and block in row.get("block_ids", []))}
            affected_f = set(facts)
            affected_f.update(
                row["fact_id"] for row in f
                if affected_q.intersection(row.get("source_excerpt_ids", []))
                or (material and material in row.get("material_ids", []))
                or (block and block in row.get("block_ids", [])))
            affected_p = set(persons)
            if change_type in {"ocr_text", "page_locator"}:
                affected_p.update(
                    row["person_id"] for row in p_rows
                    if any(affected_q.intersection(item.get("source_excerpt_ids", []))
                           for item in row.get("name_variants", []) + row.get("roles", [])))
            affected_entities = affected_q | affected_f | affected_p | ({material} if material else set())
            affected_r = {row["relation_id"] for row in r
                          if row.get("from_id") in affected_entities
                          or row.get("to_id") in affected_entities}
            affected_t = {row["event_id"] for row in chronology.get("events", [])
                          if affected_f.intersection(row.get("fact_ids", []))}
            if change_type == "render":
                affected_q.clear()
                affected_f.clear()
                affected_p.clear()
                affected_r.clear()
                affected_t = {row["event_id"] for row in chronology.get("events", [])}
            plan = {"batch": batch, "analyzed_revision": revision_id, "change_type": change_type,
                    "created_at": now_iso(),
                    "affected": {"Q": sorted(affected_q), "P": sorted(affected_p),
                                 "F": sorted(affected_f), "R": sorted(affected_r),
                                 "T": sorted(affected_t)},
                    "preserved": {"Q": sorted({row["excerpt_id"] for row in q} - affected_q),
                                  "P": sorted({row["person_id"] for row in p_rows} - affected_p),
                                  "F": sorted({row["fact_id"] for row in f} - affected_f),
                                  "R": sorted({row["relation_id"] for row in r} - affected_r)},
                    "rerun_stages": STAGE_MAP[change_type],
                    "recovery": "新建处理修订，继承未受影响实体，只重跑 rerun_stages；历史修订保持只读"}
            record = read_json(base / "work" / "batch.json", {})
            merge_status = ("stale" if record.get("merge_status") == "merged"
                            else record.get("merge_status", "not_merged"))
            current_path = root / "案件汇总" / "current.json"
            paths = [base / "work" / "invalidation.json", base / "work" / "batch.json",
                     root / "案件索引.json", current_path]
            with file_transaction(root, base / "work", "invalidate_affected", paths):
                write_json(base / "work" / "invalidation.json", plan)
                _update_batch_record_unlocked(root, batch, merge_status=merge_status)
                case_current = read_json(current_path)
                if case_current:
                    case_current["status"] = "stale"
                    write_json(current_path, case_current)
            return plan


def main(argv: list[str] | None = None) -> int:
    a = build_parser().parse_args(argv)
    plan = run(Path(a.case_root), a.batch, a.change_type, a.revision, a.material,
               a.block, a.fact, a.person)
    print(json.dumps(plan, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
