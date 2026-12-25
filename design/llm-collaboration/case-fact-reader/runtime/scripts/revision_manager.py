#!/usr/bin/env python3
import argparse
import json
import shutil
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import batch_dir, now_iso, prepare_batch, revision_dir
from core.fact_runtime import render_batch_revision
from core.store import read_json, write_json

p = argparse.ArgumentParser(description="查看修订，或以历史修订为来源创建可审的新处理／纯渲染修订")
p.add_argument("--case-root", required=True)
p.add_argument("--batch")
p.add_argument("--action", choices=["show", "restore", "render-revision", "abandon"], default="show")
p.add_argument("--target")
a = p.parse_args()
root = Path(a.case_root)
if not a.batch:
    if a.action != "show":
        raise SystemExit("全案恢复请重新 prepare 归并；批次恢复须指定 --batch")
    print(json.dumps(read_json(root / "案件汇总" / "current.json"), ensure_ascii=False, indent=2))
elif a.action == "show":
    print(json.dumps(read_json(batch_dir(root, a.batch) / "work" / "current.json"), ensure_ascii=False, indent=2))
elif a.action == "abandon":
    if not a.target:
        raise SystemExit("abandon 需要 --target")
    revision = revision_dir(root, a.batch, a.target)
    manifest = read_json(revision / "manifest.json", {})
    if manifest.get("finalized"):
        raise SystemExit("已封存修订不得放弃")
    manifest.update({"status": "abandoned", "revision_status": "abandoned", "abandoned_at": now_iso()})
    write_json(revision / "manifest.json", manifest)
    print(json.dumps({"revision": a.target, "revision_status": "abandoned"}, ensure_ascii=False, indent=2))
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
        manifest = read_json(new_revision / "manifest.json", {})
        manifest["restore"] = {"source_revision": a.target,
                               "source_digest": read_json(source / "manifest.json", {}).get("publication_digest"),
                               "scope": ["Q", "P", "F", "R", "coverage"],
                               "requires_semantic_review": True}
        write_json(new_revision / "manifest.json", manifest)
    render_batch_revision(root, a.batch, new_id)
    print(json.dumps({"revision": new_id, "source": a.target if a.action == "restore" else None,
                      "next": "复核候选报告并记录语义复核后 finalize"}, ensure_ascii=False, indent=2))
