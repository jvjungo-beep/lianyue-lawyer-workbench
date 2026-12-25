#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import batch_dir, check_case_tree, revision_dir
from core.fact_runtime import (validate_content_review, validate_report_projection,
                               validate_revision, verify_revision_integrity)
from core.store import read_json


def main():
    p = argparse.ArgumentParser(description="运行只读的结构、来源、投影、语义复核和发布摘要门禁")
    p.add_argument("--case-root", required=True)
    p.add_argument("--batch")
    p.add_argument("--scope", choices=["batch", "case"], default="batch")
    a = p.parse_args()
    root = Path(a.case_root)
    errors, warnings = [], []
    errors.extend(check_case_tree(root))
    if a.scope == "batch":
        if not a.batch:
            p.error("批次门禁需要 --batch")
        base = batch_dir(root, a.batch)
        current = read_json(base / "work" / "current.json")
        if not current:
            errors.append("批次没有已发布修订")
        else:
            revision = revision_dir(root, a.batch, current["revision_id"])
            result = validate_revision(revision, write_result=False)
            errors.extend(result["errors"])
            warnings.extend(result["warnings"])
            stored_validation = read_json(revision / "validation.json", {})
            if stored_validation != result:
                errors.append("封存 validation.json 与只读复核结果不一致")
            errors.extend(validate_content_review(revision, "batch"))
            errors.extend(verify_revision_integrity(root, revision, current))
            if read_json(base / "output" / "current.json", {}) != current:
                errors.append("work 与 output 的 current 指针不一致")
            report = base / "output" / current["report"]
            errors.extend(validate_report_projection(revision, report))
            sealed_report = revision / current["report"]
            if report.is_file() and sealed_report.is_file() and report.read_bytes() != sealed_report.read_bytes():
                errors.append("对外报告与封存报告逐字不一致")
    else:
        current = read_json(root / "案件汇总" / "current.json")
        if not current:
            errors.append("没有全案已发布修订")
        elif current.get("status") == "stale":
            errors.append("全案版本已陈旧")
        else:
            revision = root / "案件汇总" / "revisions" / current["revision_id"]
            for source in current.get("source_batches", []):
                if not source.get("included"):
                    warnings.append(f"未纳入批次: {source['batch_folder']}")
                    continue
                batch_current = read_json(batch_dir(root, source["batch_folder"]) / "output" / "current.json", {})
                if batch_current.get("revision_digest") != source.get("revision_digest"):
                    errors.append(f"来源批次摘要变化: {source['batch_folder']}")
            errors.extend(validate_content_review(revision, "case_merge"))
            errors.extend(verify_revision_integrity(root, revision, current, "case_merge"))
            validation = read_json(revision / "validation.json", {})
            warnings.extend(validation.get("warnings", []))
            report = root / "案件汇总" / "output" / "全案案情大事记.md"
            errors.extend(validate_report_projection(revision, report, "case_merge", root))
            sealed_report = revision / "全案案情大事记.md"
            if report.is_file() and sealed_report.is_file() and report.read_bytes() != sealed_report.read_bytes():
                errors.append("全案对外报告与封存报告逐字不一致")
    result = {"status": "FAIL" if errors else ("PARTIAL" if warnings else "PASS"),
              "errors": sorted(set(errors)), "warnings": sorted(set(warnings))}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
