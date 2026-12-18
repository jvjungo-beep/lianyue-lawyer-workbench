#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import import_effective_text, prepare_batch, revision_dir
from core.fact_runtime import (REVIEW_CONFIRMATION, finalize_batch, record_content_review,
                               render_batch_revision)


def main():
    p = argparse.ArgumentParser(description="批次事实流程")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("prepare", "render", "review", "finalize"):
        x = sub.add_parser(name)
        x.add_argument("--case-root", required=True)
        x.add_argument("--batch", required=True)
        if name != "prepare":
            x.add_argument("--revision", required=True)
        if name == "review":
            x.add_argument("--reviewer", required=True)
            x.add_argument("--confirmation", required=True, help=f"必须完整填写：{REVIEW_CONFIRMATION}")
            x.add_argument("--notes", default="")
    x = sub.add_parser("import-text")
    for arg in ("--case-root", "--batch", "--revision", "--material", "--text"):
        x.add_argument(arg, required=True)
    x.add_argument("--verification")
    x.add_argument("--raw-ocr")
    x.add_argument("--correction-ledger")
    a = p.parse_args()
    root = Path(a.case_root)
    if a.cmd == "prepare":
        print(json.dumps({"revision": prepare_batch(root, a.batch)}, ensure_ascii=False))
    elif a.cmd == "import-text":
        import_effective_text(root, a.batch, a.revision, a.material, Path(a.text),
                              Path(a.verification) if a.verification else None,
                              Path(a.raw_ocr) if a.raw_ocr else None,
                              Path(a.correction_ledger) if a.correction_ledger else None)
        print("OK")
    elif a.cmd == "render":
        print(render_batch_revision(root, a.batch, a.revision)[0])
    elif a.cmd == "review":
        revision = revision_dir(root, a.batch, a.revision)
        record = record_content_review(revision, a.reviewer, a.confirmation, "batch", a.notes)
        print(json.dumps(record, ensure_ascii=False, indent=2))
    else:
        print(json.dumps(finalize_batch(root, a.batch, a.revision), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
