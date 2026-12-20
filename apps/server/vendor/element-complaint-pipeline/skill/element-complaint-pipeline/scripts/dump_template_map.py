#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Dump the actual structure of one official template as JSON.

The official form, not a remembered layout, is the authority for element
mapping. The agent must read this dump before building the fill plan.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
from fill_helpers import discover_template_style
from probe_checkboxes import probe as probe_file
import template_library as tl


def _sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def dump(path):
    from docx import Document
    from docx.oxml.ns import qn
    p = Path(path)
    doc = Document(str(p))
    W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    paragraphs = [{'index': i, 'style': x.style.name, 'text': x.text.strip()}
                  for i, x in enumerate(doc.paragraphs) if x.text.strip()]
    tables = []
    for ti, table in enumerate(doc.tables):
        seen = {}
        cells = []
        # Keep the full layout grid alive: repeated table.cell() calls rebuild
        # proxies, so id() on a temporary proxy can collide with a different tc.
        grid = table._cells
        ncols = len(table.columns)
        for ri in range(len(table.rows)):
            for ci in range(ncols):
                cell = grid[ri * ncols + ci]
                cid = id(cell._tc)
                ghost = cid in seen
                if not ghost:
                    seen[cid] = (ri, ci)
                style = ''
                if cell.paragraphs:
                    pPr = cell.paragraphs[0]._element.find(f'{{{W}}}pPr')
                    if pPr is not None:
                        ps = pPr.find(f'{{{W}}}pStyle')
                        if ps is not None:
                            style = ps.get(qn('w:val'))
                cells.append({
                    'row': ri, 'col': ci, 'ghost': ghost,
                    'ghost_of': None if not ghost else seen[cid],
                    'style': style, 'text': cell.text,
                })
        tables.append({'index': ti, 'rows': len(table.rows), 'cols': len(table.columns), 'cells': cells})
    return {
        'file': p.name,
        'sha256': _sha(p),
        'style': discover_template_style(str(p)),
        'paragraphs': paragraphs,
        'tables': tables,
        'probe': probe_file(str(p)),
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--template', default=None, help='path to a template docx')
    ap.add_argument('--cause', default=None)
    ap.add_argument('--num', type=int, default=None)
    ap.add_argument('--out', required=True)
    args = ap.parse_args(argv)
    if args.template:
        path = args.template
    elif args.num is not None:
        path = str(ROOT / 'assets' / [r for r in tl.list_templates() if r['num'] == args.num][0]['file'])
    elif args.cause:
        path = tl.find_template(args.cause)
    else:
        ap.error('one of --template/--cause/--num is required')
    data = dump(path)
    Path(args.out).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'out': args.out, 'tables': len(data['tables']),
                      'style': data['style'], 'probe': data['probe']}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())