#!/usr/bin/env python3
import argparse
import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import (batch_status, create_batch, create_case,
                               migrate_batch_contract, repair_case_index)
from core.fact_runtime import set_batch_exclusion
from core.store import recover_transactions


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
    recovery = sub.add_parser("recover")
    recovery.add_argument("--case-root", required=True)
    migration = sub.add_parser("migrate")
    migration.add_argument("--case-root", required=True)
    migration.add_argument("--batch", required=True)
    migration.add_argument("--apply", action="store_true")
    for name in ("exclude-batch", "include-batch"):
        x = sub.add_parser(name)
        x.add_argument("--case-root", required=True)
        x.add_argument("--batch", required=True)
        x.add_argument("--reason", default="")
    a = p.parse_args()
    if a.cmd == "create-case":
        result = {"case_root": str(create_case(Path(a.library), a.name))}
    elif a.cmd == "create-batch":
        result = {"batch_root": str(create_batch(Path(a.case_root)))}
    elif a.cmd == "status":
        result = batch_status(Path(a.case_root))
        print(json.dumps({"status": "success", "data": result}, ensure_ascii=False, indent=2))
        return 1 if result["tree_problems"] else 0
    elif a.cmd == "recover-index":
        result = repair_case_index(Path(a.case_root), a.apply)
    elif a.cmd == "recover":
        result = {"recovered": recover_transactions(Path(a.case_root))}
    elif a.cmd == "migrate":
        result = migrate_batch_contract(Path(a.case_root), a.batch, a.apply)
        print(json.dumps({"status": "success", "data": result}, ensure_ascii=False, indent=2))
        return 1 if result.get("status") == "migration_review_required" else 0
    else:
        result = set_batch_exclusion(Path(a.case_root), a.batch, a.cmd == "exclude-batch", a.reason)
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
