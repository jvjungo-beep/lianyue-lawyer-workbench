#!/usr/bin/env python3
import argparse
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.fact_runtime import _aggregate_case, render_batch_revision, render_records
from core.store import read_json, write_json

p = argparse.ArgumentParser(description="为未封存修订生成候选大事记；已封存修订只读")
p.add_argument("--case-root", required=True)
p.add_argument("--batch")
p.add_argument("--revision", required=True)
a = p.parse_args()
root = Path(a.case_root)
if a.batch:
    path, _ = render_batch_revision(root, a.batch, a.revision)
    print(path)
else:
    revision = root / "案件汇总" / "revisions" / a.revision
    if read_json(revision / "manifest.json", {}).get("finalized"):
        raise SystemExit("已封存全案修订只读；请创建新归并修订")
    persons, facts, relations = _aggregate_case(root, revision)
    notes = read_json(revision / "merge_notes.json", [])
    report, chronology = render_records(persons, facts, [], relations, [], notes=notes)
    path = revision / "全案案情大事记.md"
    path.write_text(report, encoding="utf-8")
    write_json(revision / "chronology.json", chronology)
    print(path)
