#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import batch_dir
from core.store import read_json

p = argparse.ArgumentParser(description="检查渐进加载路线")
p.add_argument("--case-root", required=True); p.add_argument("--batch", required=True)
a = p.parse_args(); root = batch_dir(Path(a.case_root), a.batch)
current = read_json(root / "work" / "current.json")
if current:
    revision = root / "work" / "revisions" / current["revision_id"]
else:
    revisions = sorted((root / "work" / "revisions").glob("r*"))
    if not revisions: raise SystemExit("没有候选修订")
    revision = revisions[-1]
routes = read_json(revision / "routes.json", [])
resources = {"base": True, "ocr": any(r.get("route") in {"ocr", "mixed_per_page"} or r.get("pending") for r in routes), "complex": len(routes) > 3}
print(json.dumps(resources, ensure_ascii=False, indent=2))
