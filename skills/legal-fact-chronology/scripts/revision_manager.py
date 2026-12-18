#!/usr/bin/env python3
import argparse
import json
import shutil
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import batch_dir, prepare_batch, revision_dir
from core.fact_runtime import render_batch_revision
from core.store import read_json

p = argparse.ArgumentParser(description="查看修订，或以历史修订为来源创建可审的新处理／纯渲染修订")
p.add_argument("--case-root", required=True)
p.add_argument("--batch")
p.add_argument("--action", choices=["show", "restore", "render-revision"], default="show")
p.add_argument("--target")
a = p.parse_args()
root = Path(a.case_root)
if not a.batch:
    if a.action != "show":
        raise SystemExit("全案恢复请重新 prepare 归并；批次恢复须指定 --batch")
    print(json.dumps(read_json(root / "案件汇总" / "current.json"), ensure_ascii=False, indent=2))
elif a.action == "show":
    print(json.dumps(read_json(batch_dir(root, a.batch) / "work" / "current.json"), ensure_ascii=False, indent=2))
else:
    new_id = prepare_batch(root, a.batch)
    new_revision = revision_dir(root, a.batch, new_id)
    if a.action == "restore":
        if not a.target:
            raise SystemExit("restore 需要 --target")
        source = revision_dir(root, a.batch, a.target)
        if not read_json(source / "manifest.json", {}).get("finalized"):
            raise SystemExit("恢复来源必须是已封存修订")
        for name in ("excerpts.jsonl", "facts.jsonl", "relations.jsonl", "persons.json", "coverage.json"):
            shutil.copyfile(source / name, new_revision / name)
    render_batch_revision(root, a.batch, new_id)
    print(json.dumps({"revision": new_id, "source": a.target if a.action == "restore" else None,
                      "next": "复核候选报告并记录语义复核后 finalize"}, ensure_ascii=False, indent=2))
