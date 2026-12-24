#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.fact_runtime import validate_revision

p = argparse.ArgumentParser(description="校验人物、事实、来源和覆盖账")
p.add_argument("--revision", required=True)
a = p.parse_args()
result = validate_revision(Path(a.revision))
print(json.dumps(result, ensure_ascii=False, indent=2))
raise SystemExit(1 if result["errors"] else 0)
