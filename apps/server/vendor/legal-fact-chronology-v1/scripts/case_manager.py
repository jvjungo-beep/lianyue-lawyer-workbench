#!/usr/bin/env python3
import argparse
import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import (batch_status, create_batch, create_case, repair_case_index)
from core.fact_runtime import set_batch_exclusion


def main():
    p = argparse.ArgumentParser(description="案件与输入批次管理")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create-case")
    c.add_argument("--library", required=True)
    c.add_argument("--name", required=True)
    b = sub.add_parser("create-batch")
    b.add_argument("--case-root", required=True)
    s = sub.add_parser("status")
    s.add_argument("--case-root", required=True)
    r = sub.add_parser("recover-index")
    r.add_argument("--case-root", required=True)
    r.add_argument("--apply", action="store_true", help="确认 dry-run 建议后才登记有效批次")
    for name in ("exclude-batch", "include-batch"):
        x = sub.add_parser(name)
        x.add_argument("--case-root", required=True)
        x.add_argument("--batch", required=True)
        x.add_argument("--reason", default="")
    a = p.parse_args()
    if a.cmd == "create-case":
        print(create_case(Path(a.library), a.name))
    elif a.cmd == "create-batch":
        print(create_batch(Path(a.case_root)))
    elif a.cmd == "status":
        result = batch_status(Path(a.case_root))
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 1 if result["tree_problems"] else 0
    elif a.cmd == "recover-index":
        print(json.dumps(repair_case_index(Path(a.case_root), a.apply), ensure_ascii=False, indent=2))
    else:
        print(json.dumps(set_batch_exclusion(Path(a.case_root), a.batch,
                                             a.cmd == "exclude-batch", a.reason), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
