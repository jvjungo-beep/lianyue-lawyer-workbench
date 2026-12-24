#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.fact_runtime import validate_report_projection
from core.store import read_json

p = argparse.ArgumentParser(description="逐字校验报告及 chronology 是否等于当前结构化实体投影")
p.add_argument("--report", required=True)
p.add_argument("--revision", required=True)
a = p.parse_args()
revision = Path(a.revision)
manifest = read_json(revision / "manifest.json", {})
scope = manifest.get("scope", "batch")
case_root = revision.parents[2] if scope == "case_merge" else None
errors = validate_report_projection(revision, Path(a.report), scope, case_root)
print(json.dumps({"status": "FAIL" if errors else "PASS", "errors": errors}, ensure_ascii=False, indent=2))
raise SystemExit(1 if errors else 0)
