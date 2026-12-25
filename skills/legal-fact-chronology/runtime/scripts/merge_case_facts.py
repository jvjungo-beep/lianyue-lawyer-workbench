#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.fact_runtime import (REVIEW_CONFIRMATION, _merge_revision, _render_case_candidate,
                               confirm_case_person, finalize_case_merge, prepare_case_merge,
                               record_content_review, review_case_relation, split_case_person)


def main():
    p = argparse.ArgumentParser(description="跨批次全案事实归并")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("prepare")
    a.add_argument("--case-root", required=True)
    for name in ("render", "review", "finalize", "split-person", "confirm-person", "review-relation"):
        x = sub.add_parser(name)
        x.add_argument("--case-root", required=True)
        x.add_argument("--revision", required=True)
        if name == "review":
            x.add_argument("--reviewer", required=True)
            x.add_argument("--confirmation", required=True, help=f"必须完整填写：{REVIEW_CONFIRMATION}")
            x.add_argument("--notes", default="")
            x.add_argument("--defects")
            x.add_argument("--block-results", required=True)
        if name in {"split-person", "confirm-person"}:
            x.add_argument("--case-person", required=True)
            x.add_argument("--source", action="append", required=True, help="batch_id:source_person_id，可重复")
        if name == "confirm-person":
            x.add_argument("--reviewer", required=True)
            x.add_argument("--basis", required=True)
        if name == "review-relation":
            x.add_argument("--relation", required=True)
            x.add_argument("--decision", choices=["confirmed", "rejected"], required=True)
            x.add_argument("--reviewer", required=True)
            x.add_argument("--basis", required=True)
    args = p.parse_args()
    root = Path(args.case_root)
    if args.cmd == "prepare":
        result = {"revision": prepare_case_merge(root)}
    elif args.cmd == "render":
        result = {"report": str(_render_case_candidate(root, _merge_revision(root, args.revision))[0])}
    elif args.cmd == "review":
        defects = json.loads(Path(args.defects).read_text(encoding="utf-8")) if args.defects else []
        block_results = json.loads(Path(args.block_results).read_text(encoding="utf-8"))
        if not isinstance(block_results, list):
            raise ValueError("逐块复核结果必须为 JSON 数组")
        result = record_content_review(_merge_revision(root, args.revision), args.reviewer,
                                       args.confirmation, "case_merge", args.notes, defects, block_results)
    elif args.cmd == "split-person":
        result = split_case_person(root, args.revision, args.case_person, args.source)
    elif args.cmd == "confirm-person":
        result = confirm_case_person(root, args.revision, args.case_person, args.source,
                                     args.reviewer, args.basis)
    elif args.cmd == "review-relation":
        result = review_case_relation(root, args.revision, args.relation, args.decision,
                                      args.reviewer, args.basis)
    else:
        result = finalize_case_merge(root, args.revision)
    print(json.dumps({"status": "success", "data": result}, ensure_ascii=False, indent=2, default=str))
    return 0


def run() -> int:
    try:
        return main()
    except ValueError as exc:
        code, exit_code, message = "E_VALIDATION", 1, str(exc)
    except ImportError as exc:
        code, exit_code, message = "E_DEPENDENCY", 3, str(exc)
    except OSError as exc:
        code, exit_code, message = "E_STORAGE", 5, str(exc)
    except Exception as exc:
        code, exit_code, message = "E_INTERNAL", 70, str(exc)
    print(json.dumps({"status": "error", "errors": [{"error_code": code, "message": message}]},
                     ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(run())
