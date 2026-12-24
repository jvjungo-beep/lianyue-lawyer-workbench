#!/usr/bin/env python3
import argparse
import json
import re
from pathlib import Path

p = argparse.ArgumentParser(description="检查有效文本的基本识别质量")
p.add_argument("text"); p.add_argument("--max-replacement", type=int, default=5); p.add_argument("--max-invalid-date", type=int, default=2)
a = p.parse_args(); text = Path(a.text).read_text(encoding="utf-8")
replacement = text.count("�")
invalid_dates = re.findall(r"\b\d{4}[.-](?:1[3-9]|[2-9]\d)[.-]\d{1,2}\b", text)
pending = len(re.findall(r"\[待核：[^\]]*OCR\]", text))
errors = []
if replacement > a.max_replacement: errors.append(f"乱码替换符过多: {replacement}")
if len(invalid_dates) > a.max_invalid_date: errors.append(f"无效日期过多: {len(invalid_dates)}")
if pending: errors.append(f"仍有待 OCR 页面: {pending}")
print(json.dumps({"errors": errors, "replacement": replacement, "invalid_dates": invalid_dates, "ocr_pending": pending}, ensure_ascii=False, indent=2))
raise SystemExit(1 if errors else 0)
