#!/usr/bin/env python3
import argparse
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import prepare_batch

p = argparse.ArgumentParser(description="归一化一个已建立案件下的新输入批次")
p.add_argument("--case-root", required=True); p.add_argument("--batch", required=True)
a = p.parse_args()
print(prepare_batch(Path(a.case_root), a.batch))
