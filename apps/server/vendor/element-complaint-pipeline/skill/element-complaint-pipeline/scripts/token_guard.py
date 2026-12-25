#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Protected-token extraction and zero-change comparison.

Protected categories: amounts, dates, numbers, percentages, statute/article
citations, law names, case numbers, evidence ids, evidence page references,
quoted passages, and caller-declared terms (party names, contract numbers...).
The cleaner is never allowed to change any of them.
"""
import argparse
import collections
import json
import re
import sys
from pathlib import Path

try:
    from docx import Document
except Exception:  # pragma: no cover - only needed for .docx input
    Document = None

PATTERNS = {
    'dates': [
        re.compile(r'\d{4}\s*年\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?'),
        re.compile(r'\d{4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}'),
        re.compile(r'[〇零一二三四五六七八九]{4}年[〇零一二三四五六七八九十]{1,2}月[〇零一二三四五六七八九十]{1,3}日'),
    ],
    'amounts': [
        re.compile(r'(?:人民币)?\d[\d,，]*(?:\.\d+)?\s*(?:万|亿|千|百)?元(?:整)?'),
        re.compile(r'[壹贰叁肆伍陆柒捌玖拾佰仟万亿零〇]+元(?:整)?'),
    ],
    'percentages': [re.compile(r'\d+(?:\.\d+)?\s*[%％]')],
    'numbers': [re.compile(r'\d+(?:[.,]\d+)*')],
    'articles': [re.compile(
        r'《[^》\n]{1,120}》\s*第[〇零一二三四五六七八九十百千0-9]+条(?:之[〇零一二三四五六七八九十百千0-9]+)?'
        r'(?:第[〇零一二三四五六七八九十百千0-9]+款)?(?:第[〇零一二三四五六七八九十百千0-9]+项)?'
        r'|第[〇零一二三四五六七八九十百千0-9]+条(?:之[〇零一二三四五六七八九十百千0-9]+)?'
        r'(?:第[〇零一二三四五六七八九十百千0-9]+款)?(?:第[〇零一二三四五六七八九十百千0-9]+项)?')],
    'law_names': [re.compile(r'《[^》\n]{1,120}》')],
    'case_numbers': [re.compile(r'[（(]\s*\d{4}\s*[）)]\s*[\u4e00-\u9fa5A-Za-z0-9]{1,25}?\d+\s*号')],
    'evidence_ids': [re.compile(r'(?:证据|附件)\s*[0-9０-９一二三四五六七八九十]+(?:\s*[-—－/]\s*[0-9０-９]+)*')],
    'evidence_pages': [re.compile(r'(?:证据册)?\s*P\s*\d+(?:\s*[-—－]\s*\d+)?')],
    'quotes': [re.compile(r'“([^”]{1,500})”'), re.compile(r'"([^"]{1,500})"')],
}


def _matches(text, regexes):
    out = []
    for rx in regexes:
        if rx.groups:
            out.extend(m.group(1) for m in rx.finditer(text))
        else:
            out.extend(m.group(0) for m in rx.finditer(text))
    return out


def extract(text, declared_terms=None):
    sig = {}
    for cat, regexes in PATTERNS.items():
        vals = [re.sub(r'\s+', '', v) for v in _matches(text, regexes)]
        sig[cat] = sorted(vals)
    declared = []
    for term in declared_terms or []:
        t = str(term)
        declared.append({'term': t, 'present': t in text})
    return {'categories': sig, 'declared_terms': declared}


def compare(before_text, after_text, declared_terms=None):
    before = extract(before_text, declared_terms)
    after = extract(after_text, declared_terms)
    diffs = {}
    for cat in PATTERNS:
        b = collections.Counter(before['categories'][cat])
        a = collections.Counter(after['categories'][cat])
        missing = sorted((b - a).elements())
        added = sorted((a - b).elements())
        if missing or added:
            diffs[cat] = {'missing': missing, 'added': added}
    declared = []
    after_present = {x['term']: x['present'] for x in after['declared_terms']}
    for item in before['declared_terms']:
        # A term only applies to fields in which it actually appears; a global
        # protected_terms list must not fail every other field.
        if item['present'] and not after_present.get(item['term'], False):
            declared.append({'term': item['term'], 'status': 'missing_in_cleaned'})
    ok = not diffs and not declared
    return {
        'pass': ok,
        'before': before['categories'],
        'after': after['categories'],
        'diff': diffs,
        'declared_issues': declared,
    }


def covered(required_text, actual_text, declared_terms=None):
    """All protected tokens in required_text must still be present in actual_text."""
    before = extract(required_text, declared_terms)
    after = extract(actual_text, declared_terms)
    issues = {}
    for cat, vals in before['categories'].items():
        b = collections.Counter(vals)
        a = collections.Counter(after['categories'].get(cat, []))
        missing = sorted((b - a).elements())
        if missing:
            issues[cat] = missing
    for item in before['declared_terms']:
        if item['present'] and not {x['term']: x['present'] for x in after['declared_terms']}.get(item['term'], False):
            issues.setdefault('declared_terms', []).append(item['term'])
    return {'pass': not issues, 'missing': issues}


def read_text(path):
    p = Path(path)
    if p.suffix.lower() == '.docx':
        if Document is None:
            raise RuntimeError('python-docx is not installed')
        doc = Document(str(p))
        parts = [x.text for x in doc.paragraphs if x.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                for cell in row.cells:
                    if cell.text.strip():
                        parts.append(cell.text)
        return '\n'.join(parts)
    return p.read_text(encoding='utf-8-sig')


def _load_declared(path):
    if not path:
        return []
    data = json.loads(Path(path).read_text(encoding='utf-8-sig'))
    if isinstance(data, dict):
        data = data.get('protected_terms', [])
    return list(data or [])


def main(argv=None):
    ap = argparse.ArgumentParser(description='Protected-token guard')
    sub = ap.add_subparsers(dest='cmd', required=True)
    p1 = sub.add_parser('extract')
    p1.add_argument('--text-file', required=True)
    p1.add_argument('--declared', default=None)
    p1.add_argument('--out', default=None)
    p2 = sub.add_parser('compare')
    p2.add_argument('--before', required=True, help='text, json or docx file')
    p2.add_argument('--after', required=True, help='text, json or docx file')
    p2.add_argument('--declared', default=None)
    p2.add_argument('--out', default=None)
    args = ap.parse_args(argv)

    if args.cmd == 'extract':
        res = extract(read_text(args.text_file), _load_declared(args.declared))
        body = json.dumps(res, ensure_ascii=False, indent=2)
        if args.out:
            Path(args.out).write_text(body, encoding='utf-8')
        print(body)
        return 0
    before = read_text(args.before)
    after = read_text(args.after)
    res = compare(before, after, _load_declared(args.declared))
    body = json.dumps(res, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(body, encoding='utf-8')
    print(body)
    return 0 if res['pass'] else 1


if __name__ == '__main__':
    sys.exit(main())