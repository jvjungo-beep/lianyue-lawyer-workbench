#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Scan the 67 official element templates and build an inventory.

The scan is read-only: it never modifies assets/. It records the real file
count, sha256, table/cell counts, declared section/item counts, checkbox
mechanism combinations, pre-ticks and style fonts. The inventory is the
structural basis for template routing and element mapping.
"""
import argparse
import collections
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
ASSETS = ROOT / 'assets'
INDEX = ROOT / 'references' / '67类示范文本索引.json'

W_T = re.compile(r'<w:t(?:\s[^>]*)?>(.*?)</w:t>', re.S)
RUN = re.compile(r'<w:r>(?:(?!</w:r>).)*?</w:r>', re.S)
SYM = re.compile(r'<w:sym[^>]*w:char="([0-9A-Fa-f]+)"')


def probe_checkboxes(path):
    xml = zipfile.ZipFile(path).read('word/document.xml').decode('utf-8', 'ignore')
    body = ''.join(W_T.findall(xml))
    a = body.count('□')
    c = len(SYM.findall(xml))
    b = 0
    for r in RUN.findall(xml):
        t = ''.join(W_T.findall(r))
        if '£' not in t:
            continue
        m = re.search(r'w:ascii="([^"]+)"', r)
        if m and 'Wingdings' in m.group(1):
            b += t.count('£')
    combo = ('A' if a else '') + ('B' if b else '') + ('C' if c else '') or '无方框'
    return {'A': a, 'B': b, 'C': c, 'combo': combo,
            'pretick': body.count('☑'), 'bullet': body.count('●')}


def style_fonts(path):
    styles = zipfile.ZipFile(path).read('word/styles.xml').decode('utf-8', 'ignore')
    return sorted(set(re.findall(r'w:eastAsia="([^"]+)"', styles)))


def scan_one(path, rec):
    from docx import Document
    doc = Document(str(path))
    pr = probe_checkboxes(path)
    sections = rec.get('sections', [])
    item_count = sum(len(s.get('items', [])) for s in sections)
    return {
        'file': path.name,
        'num': rec.get('num'),
        'case': rec.get('case'),
        'area': rec.get('area'),
        'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
        'bytes': path.stat().st_size,
        'tables': len(doc.tables),
        'table_rows': sum(len(t.rows) for t in doc.tables),
        'paragraphs': len([p for p in doc.paragraphs if p.text.strip()]),
        'declared_sections': len(sections),
        'declared_items': item_count,
        'sections': sections,
        'checkbox': pr,
        'style_fonts': style_fonts(path),
    }


def build_md(inv):
    rows = inv['templates']
    s = inv['summary']
    lines = ['# 官方要素式模板实查清单', '',
             '> 本文件由 `scripts/template_inventory.py` 实测生成，勿手改。', '']
    lines += ['## 汇总', '']
    lines += [f'- 文件总数：**{s["files"]}**（全部为官方索引模板）',
              f'- 模板索引条目：{s["index_entries"]}',
              f'- 勾选机制组合：' + ' / '.join(f'{k} × {v}' for k, v in s['checkbox_combos'].items()),
              f'- 带示例性预勾 ☑ 的模板：' + ('、'.join(f'{n}号' for n in s['pretick_nums']) or '无'),
              f'- 官方模板声明要素项：最少 {s["items_min"]}，最多 {s["items_max"]}', '']
    lines += ['## 全部模板', '',
              '| 序号 | 案由/文件名 | 表 | 行 | 声明分节 | 声明要素 | 勾选机制 | 预勾 |',
              '|---|---|---:|---:|---:|---:|:---:|---:|']
    for t in rows:
        lines.append(f"| {t['num']} | {t['case']} | {t['tables']} | {t['table_rows']} | "
                     f"{t['declared_sections']} | {t['declared_items']} | {t['checkbox']['combo']} | "
                     f"{t['checkbox']['pretick']} |")
    return '\n'.join(lines) + '\n'


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--out-json', default=str(ROOT / 'references' / 'template-inventory.json'))
    ap.add_argument('--out-md', default=str(ROOT / 'references' / 'template-inventory.md'))
    args = ap.parse_args(argv)
    index = json.loads(INDEX.read_text(encoding='utf-8-sig'))
    by_file = {r['file']: r for r in index}
    files = sorted(ASSETS.glob('*.docx'))
    extra = [p.name for p in files if p.name not in by_file]
    missing = [name for name in by_file if name not in {p.name for p in files}]
    if extra or missing:
        print('assets/index mismatch:', 'extra=' + str(extra), 'missing=' + str(missing))
        return 1
    rows = [scan_one(p, by_file[p.name]) for p in files]
    combos = collections.Counter(t['checkbox']['combo'] for t in rows)
    inv = {
        'schema_version': '1.0.0',
        'source': 'references/67类示范文本索引.json + assets/*.docx',
        'summary': {
            'files': len(rows),
            'official': len(rows),
            'index_entries': len(index),
            'checkbox_combos': dict(sorted(combos.items())),
            'pretick_nums': [t['num'] for t in rows if t['checkbox']['pretick']],
            'items_min': min((t['declared_items'] for t in rows), default=0),
            'items_max': max((t['declared_items'] for t in rows), default=0),
        },
        'templates': rows,
    }
    Path(args.out_json).write_text(json.dumps(inv, ensure_ascii=False, indent=2), encoding='utf-8')
    Path(args.out_md).write_text(build_md(inv), encoding='utf-8')
    print(f"files={len(rows)} official={len(rows)}")
    print('checkbox:', dict(sorted(combos.items())))
    print('pretick:', inv['summary']['pretick_nums'])
    print(f'item counts: {inv["summary"]["items_min"]}..{inv["summary"]["items_max"]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())