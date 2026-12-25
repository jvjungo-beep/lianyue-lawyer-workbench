#!/usr/bin/env python3
import argparse
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.fact_runtime import _merge_revision, _render_case_candidate, render_batch_revision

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
    revision = _merge_revision(root, a.revision)
    path, _ = _render_case_candidate(root, revision)
    print(path)
