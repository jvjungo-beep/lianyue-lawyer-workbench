#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build template adapters for the high-frequency official templates.

Adapter = reviewed mapping from official index items to concrete value cells
and fill actions. The builder matches index items against the real template
structure (not against memory), adds the actual coordinate and the current
cell text, and records coverage. It currently supports mechanism-A templates
(plain 0x25A1 boxes) only; the six high-frequency civil forms are all A.
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import dump_template_map

INDEX = ROOT / 'references' / '67类示范文本索引.json'
ADAPTER_DIR = ROOT / 'references'
HIGH_FREQ = (2, 4, 14, 5, 15, 6)
BOX_TOKEN = re.compile(r'([^\s□☑|/]+)□')


def norm(text):
    s = re.sub(r'\s+', '', text or '')
    s = re.sub(r'[（）()、，,。；;：:"“”]', '', s)
    s = re.sub(r'^\d+[.．、]', '', s)
    return s


def core(text):
    s = norm(text)
    return re.split(r'[（(]', s, maxsplit=1)[0]


def label_score(item, cell_text, col):
    n, nt = norm(item), norm(cell_text)
    c, ct = core(item), core(cell_text)
    score = 0
    if n and n == nt:
        score = 120
    elif n and n in nt:
        score = 100
    elif c and len(c) >= 2 and c in ct:
        score = 80
    elif c and len(c) >= 4 and c[:6] in ct:
        score = 60
    else:
        return 0
    if re.match(r'^\s*\d+\s*[.、]\s*', cell_text):
        score += 20
    if '：' not in cell_text and '\n' not in cell_text:
        score += 10
    if col == 0:
        score += 10
    return score


def option_tokens(text):
    opts = []
    for token in BOX_TOKEN.findall(text or ''):
        token = re.split(r'[。；;！？!?]', token)[-1].strip()
        token = token.strip('/-—– ')
        if token and len(token) <= 30 and token not in opts:
            opts.append(token)
    return opts


def is_pure_checkbox(text):
    if '□' not in (text or ''):
        return False
    if any(x in text for x in ('：', ':', '元', '年', '月', '日', '金额', '内容', '明细')):
        return False
    return True


def build_one(num):
    rec = next(r for r in json.loads(INDEX.read_text(encoding='utf-8-sig')) if r['num'] == num)
    tpl = ROOT / 'assets' / rec['file']
    d = dump_template_map.dump(str(tpl))
    if d['probe']['combo'] != 'A':
        raise SystemExit(f'{num}: checkbox mechanism {d["probe"]["combo"]} not supported by adapter builder')
    cells = []
    by_coord = {}
    for t in d['tables']:
        for c in t['cells']:
            by_coord[(t['index'], c['row'], c['col'])] = c
            if not c['ghost'] and c['text'].strip():
                cells.append((t['index'], c['row'], c['col'], c['text']))
    fields = {}
    coverage = []
    problems = []
    for sec in rec['sections']:
        for item in sec['items']:
            cands = []
            for ti, row, col, text in cells:
                sc = label_score(item, text, col)
                if sc:
                    cands.append((sc, ti, row, col, text))
            if not cands:
                problems.append({'section': sec['title'], 'item': item, 'reason': 'no label candidate'})
                coverage.append({'section': sec['title'], 'item': item, 'disposition': 'not_in_template',
                                 'field_ids': [], 'note': 'builder: no label candidate'})
                continue
            best = max(c[0] for c in cands)
            labels = [c for c in cands if c[0] == best]
            fids = []
            for _, ti, row, col, label_text in labels:
                # value cell = first non-ghost cell to the right in the same row
                value = None
                for c in range(col + 1, d['tables'][ti]['cols']):
                    cell = by_coord.get((ti, row, c))
                    if cell is not None and not cell['ghost']:
                        value = cell
                        break
                if value is None:
                    problems.append({'section': sec['title'], 'item': item, 'reason': 'no value cell right of label', 'label': label_text})
                    continue
                key = (ti, row, value['col'])
                if key not in fields:
                    vtext = value['text']
                    pure = is_pure_checkbox(vtext)
                    opts = option_tokens(vtext) if pure else []
                    if pure and not opts:
                        pure = False
                    fid = f'F{len(fields) + 1:03d}'
                    fields[key] = {
                        'field_id': fid,
                        'section': sec['title'],
                        'item': item,
                        'label_text': label_text,
                        'template_ref': {'table': ti, 'row': row, 'col': value['col']},
                        'expected_before': vtext,
                        'content_type': 'checkbox' if pure else 'prose',
                        'fill_action': 'tick_text_all' if pure else 'set_cell',
                        'options': opts,
                        'items': [item],
                        'notes': '' if pure else 'set_cell 会用最终文本替换该值单元格；请保留单元格内要求的标签/勾选项。',
                    }
                else:
                    f = fields[key]
                    if item not in f['items']:
                        f['items'].append(item)
                fids.append(fields[key]['field_id'])
            if fids:
                coverage.append({'section': sec['title'], 'item': item, 'disposition': 'mapped', 'field_ids': fids, 'note': ''})
            else:
                problems.append({'section': sec['title'], 'item': item, 'reason': 'no value cell for matched label'})
                coverage.append({'section': sec['title'], 'item': item, 'disposition': 'not_in_template', 'field_ids': [], 'note': 'builder: no value cell'})
    # Manual party/agent blocks (documented, not auto fields in v1)
    manual_blocks = []
    for t in d['tables']:
        for c in t['cells']:
            if c['ghost']:
                continue
            if ('姓名：' in c['text'] or '名称：' in c['text']) and c['text'].strip():
                manual_blocks.append({'template_ref': {'table': t['index'], 'row': c['row'], 'col': c['col']},
                                      'cell_text_head': c['text'].splitlines()[0][:40],
                                      'note': '当事人/代理人信息块，adapter v1 不生成自动字段，按 template-map 人工填写。'})
    adapter = {
        'schema_version': '1.0.0',
        'generator': 'adapter_builder.py 1.0.0',
        'generated_at': '2026-12-17',
        'template_num': num,
        'case': rec['case'],
        'template_file': 'assets/' + rec['file'],
        'sha256': hashlib.sha256(tpl.read_bytes()).hexdigest(),
        'checkbox_mechanism': d['probe']['combo'],
        'review_status': 'reviewed' if not problems else 'needs_review',
        'notes': '由实际模板结构生成的字段映射；当事人信息块未纳入 v1 自动字段（见 manual_blocks）。',
        'fields': sorted(fields.values(), key=lambda f: (f['template_ref']['table'], f['template_ref']['row'], f['template_ref']['col'])),
        'coverage': coverage,
        'manual_blocks': manual_blocks,
    }
    return adapter, problems


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--nums', default=','.join(str(x) for x in HIGH_FREQ))
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args(argv)
    nums = [int(x) for x in args.nums.split(',') if x.strip()]
    rc = 0
    for num in nums:
        adapter, problems = build_one(num)
        out = ADAPTER_DIR / f'template-adapter-{num:02d}.json'
        if out.exists() and not args.force:
            print(f'{out.name}: exists, use --force to overwrite')
            rc = 1
            continue
        out.write_text(json.dumps(adapter, ensure_ascii=False, indent=2), encoding='utf-8')
        n_auto = len(adapter['fields'])
        n_cov = len(adapter['coverage'])
        n_mapped = sum(1 for c in adapter['coverage'] if c['disposition'] == 'mapped')
        print(f'{out.name}: fields={n_auto} coverage={n_cov} mapped={n_mapped} problems={len(problems)} review={adapter["review_status"]}')
        for p in problems:
            print('  PROBLEM:', json.dumps(p, ensure_ascii=False))
        if problems:
            rc = 1
    return rc


if __name__ == '__main__':
    sys.exit(main())