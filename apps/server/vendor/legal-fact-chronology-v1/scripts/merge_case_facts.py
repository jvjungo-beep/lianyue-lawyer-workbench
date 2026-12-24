#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.fact_runtime import (REVIEW_CONFIRMATION, _merge_revision, _render_case_candidate,
                               finalize_case_merge, prepare_case_merge, record_content_review,
                               split_case_person)


def main():
    p = argparse.ArgumentParser(description="跨批次全案事实归并")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("prepare")
    a.add_argument("--case-root", required=True)
    for name in ("render", "review", "finalize", "split-person"):
        x = sub.add_parser(name)
        x.add_argument("--case-root", required=True)
        x.add_argument("--revision", required=True)
        if name == "review":
            x.add_argument("--reviewer", required=True)
            x.add_argument("--confirmation", required=True, help=f"必须完整填写：{REVIEW_CONFIRMATION}")
            x.add_argument("--notes", default="")
        if name == "split-person":
            x.add_argument("--case-person", required=True)
            x.add_argument("--source", action="append", required=True, help="batch_id:source_person_id，可重复")
    args = p.parse_args()
    root = Path(args.case_root)
    if args.cmd == "prepare":
        result = {"revision": prepare_case_merge(root)}
    elif args.cmd == "render":
        result = {"report": str(_render_case_candidate(root, _merge_revision(root, args.revision))[0])}
    elif args.cmd == "review":
        result = record_content_review(_merge_revision(root, args.revision), args.reviewer,
                                       args.confirmation, "case_merge", args.notes)
    elif args.cmd == "split-person":
        result = split_case_person(root, args.revision, args.case_person, args.source)
    else:
        result = finalize_case_merge(root, args.revision)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
