#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Deterministic template routing for the pipeline.

Uses the vendored official index and template_library; never guesses paths.
Can emit a coverage skeleton so every declared official element gets a
disposition (filled / not_applicable / pending_verification / not_in_template).
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import template_library as tl


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def route_by_cause(cause):
    hits = tl.find(cause, top=None)
    path = tl.find_template(cause)  # raises KeyError on no/ambiguous match
    best = hits[0]
    rec = {
        'num': best['num'],
        'case': best['case'],
        'area': best['area'],
        'file': 'assets/' + best['file'],
        'abs_path': path,
        'sha256': _sha(path),
        'matched_by': 'find_template',
        'sections': best['sections'],
    }
    return rec


def coverage_skeleton(sections):
    rows = []
    for sec in sections:
        for item in sec.get('items', []):
            rows.append({'section': sec['title'], 'item': item, 'disposition': 'pending', 'element_id': None, 'note': ''})
    return rows


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--cause', default=None, help='cause of action hint for find_template')
    ap.add_argument('--num', type=int, default=None, help='official template number 1-67')
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--elements', default=None)
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--out', default=None)
    ap.add_argument('--coverage-out', default=None)
    args = ap.parse_args(argv)

    if args.check:
        problems = tl.check()
        print('OK: 67 official templates and index agree' if not problems else 'PROBLEMS:\n  - ' + '\n  - '.join(problems))
        return 0 if not problems else 1
    if args.list:
        for r in tl.list_templates():
            print(f"{r['num']:>2}  {r['area']:<14} {r['case']:<32} {r['file']}")
        return 0
    if args.elements:
        for s in tl.elements_of(args.elements):
            print('· ' + s['title'] + '：' + '、'.join(s['items']))
        return 0
    if not args.cause and args.num is None:
        ap.error('one of --cause, --num, --list, --elements, --check is required')
    if args.num is not None:
        recs = [r for r in tl.list_templates() if r['num'] == args.num]
        if not recs:
            raise SystemExit(f'no template with num={args.num}')
        cause = recs[0]['case']
    else:
        cause = args.cause
    try:
        rec = route_by_cause(cause)
    except KeyError as e:
        print(json.dumps({'error': str(e), 'candidates': [
            {'num': r['num'], 'case': r['case'], 'area': r['area']} for r in tl.find(cause, top=None)
        ]}, ensure_ascii=False, indent=2))
        return 2
    print(json.dumps(rec, ensure_ascii=False, indent=2))
    if args.out:
        Path(args.out).write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding='utf-8')
    if args.coverage_out:
        Path(args.coverage_out).write_text(json.dumps(coverage_skeleton(rec['sections']), ensure_ascii=False, indent=2), encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())