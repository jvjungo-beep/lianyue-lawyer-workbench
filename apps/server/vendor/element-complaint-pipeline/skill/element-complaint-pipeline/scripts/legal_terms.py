#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Legal term lock: named legal terms must survive humanizer cleaning.

Each term is counted in the raw KAI text and in the cleaned value for the
fields in its scope. A term that appears in the raw text must appear at least
as many times in the cleaned text (unless min_count raises the floor). This
catches synonym replacement (e.g. 出借人 → 贷款人) that token_guard cannot see.
"""
import argparse
import json
import sys
from pathlib import Path


def load_terms(source):
    if isinstance(source, (list, dict)):
        obj = source
    else:
        obj = json.loads(Path(source).read_text(encoding='utf-8-sig'))
    if isinstance(obj, dict):
        obj = obj.get('legal_terms', obj.get('terms', []))
    return normalize_terms(obj)


def normalize_terms(terms):
    out = []
    for t in terms or []:
        if isinstance(t, str):
            t = {'term': t}
        if not isinstance(t, dict) or not str(t.get('term') or '').strip():
            raise ValueError('legal term must be a string or an object with term')
        item = {
            'term': str(t['term']),
            'source': str(t.get('source') or ''),
            'scope': list(t.get('scope') or []),
            'min_count': t.get('min_count'),
            'note': str(t.get('note') or ''),
        }
        out.append(item)
    return out


def _scope_matches(entry, target):
    scope = entry.get('scope') or []
    return not scope or target in scope


def _required_count(entry, before):
    floor = entry.get('min_count')
    try:
        floor = int(floor) if floor is not None else 0
    except Exception:
        floor = 0
    return max(before, floor)


def check_record(terms, target, original, cleaned):
    issues, rows = [], []
    for t in terms or []:
        term = t.get('term')
        if not term or not _scope_matches(t, target):
            continue
        before = (original or '').count(term)
        after = (cleaned or '').count(term)
        required = _required_count(t, before)
        ok = after >= required
        row = {'term': term, 'source': t.get('source', ''), 'before': before,
               'after': after, 'required': required, 'preserved': ok}
        rows.append(row)
        if not ok:
            issues.append({'term': term, 'before': before, 'after': after,
                           'required': required, 'problem': 'legal term not preserved'})
    return {'pass': not issues, 'issues': issues, 'terms': rows}


def check_pack(pack, terms=None):
    terms = terms if terms is not None else load_terms(pack)
    fields = []
    if pack.get('mode') == 'element':
        for e in pack.get('element_map', []):
            if e.get('content_type') != 'prose' or e.get('status') != 'filled':
                continue
            target = f"element_map[{e.get('id')}].value"
            fields.append({'target': target, 'raw': e.get('raw_value'), 'value': e.get('value')})
    else:
        for s in pack.get('document', {}).get('sections', []):
            if (s.get('text') or '').strip() or (s.get('raw_text') or '').strip():
                target = f"document.sections[{s.get('id')}].text"
                fields.append({'target': target, 'raw': s.get('raw_text'), 'value': s.get('text')})
    results = []
    for f in fields:
        res = check_record(terms, f['target'], f['raw'], f['value'])
        results.append({'target': f['target'], **res})
    ok = all(r['pass'] for r in results)
    return {'pass': ok, 'terms': len(terms), 'fields': results,
            'failures': [x for r in results for x in r['issues']]}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', required=True)
    ap.add_argument('--terms-file', default=None)
    ap.add_argument('--update-pack', action='store_true')
    ap.add_argument('--out', default=None)
    args = ap.parse_args(argv)
    pack_path = Path(args.pack)
    pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    if args.terms_file:
        terms = load_terms(args.terms_file)
        if args.update_pack:
            pack['legal_terms'] = terms
            pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    else:
        terms = load_terms(pack)
    report = check_pack(pack, terms)
    body = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(body, encoding='utf-8')
    print(body)
    return 0 if report['pass'] else 1


if __name__ == '__main__':
    sys.exit(main())