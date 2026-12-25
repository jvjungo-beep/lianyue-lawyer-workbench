#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Semantic-invariance review helper for humanizer clean records.

It cannot prove semantic equivalence. It flags countable semantic-risk signals
(negation, obligation, condition, legal terms) for the reviewer, records the
reviewer's explicit attestation, and refuses confirmation while legal terms
or protected tokens changed. The human confirmation is separate from the
text diff confirmation.
"""
import argparse
import collections
import datetime as dt
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

RISK_PATTERNS = {
    'negation': re.compile(r'并非|不得|不能|无需|没有|不存在|不予|不|未|无|非'),
    'obligation': re.compile(r'应当|必须|可以|有权|无权|负责|承担|享有|负有|应'),
    'condition': re.compile(r'如果|若|除非|否则|但是|仅在|只在|除外|但'),
}
REVIEW_ITEMS = [
    '事实陈述未增删、未改变',
    '主体、身份、法律关系未改变',
    '权利义务、否定范围、条件与因果未改变',
    '时间、金额、期限、履行方式未改变',
    '法条、证据编号、案号、引文未改变',
]


def _counts(pattern, text):
    return collections.Counter(pattern.findall(text or ''))


def scan(original, cleaned, legal_terms_result=None, protected_unchanged=None):
    flags = []
    for name, rx in RISK_PATTERNS.items():
        before = _counts(rx, original)
        after = _counts(rx, cleaned)
        if before != after:
            missing = sorted((before - after).elements())
            added = sorted((after - before).elements())
            flags.append({'type': name, 'before': sum(before.values()), 'after': sum(after.values()),
                          'missing': missing, 'added': added,
                          'note': 'semantic-risk token count changed; review manually'})
    if legal_terms_result and not legal_terms_result.get('pass', True):
        flags.append({'type': 'legal_term', 'issues': legal_terms_result.get('issues', []),
                      'note': 'legal term lock failed'})
    if protected_unchanged is False:
        flags.append({'type': 'protected_tokens', 'note': 'protected token check failed'})
    return {
        'schema_version': '1.0',
        'status': 'pending',
        'flags': flags,
        'review_items': REVIEW_ITEMS,
        'protected_tokens_unchanged': protected_unchanged,
        'legal_terms_preserved': None if legal_terms_result is None else bool(legal_terms_result.get('pass')),
        'reviewed_by': '',
        'reviewed_at': '',
        'confirmed': False,
        'flags_acknowledged': False,
        'note': '',
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('show'); p.add_argument('--record', required=True)
    p = sub.add_parser('confirm'); p.add_argument('--record', required=True); p.add_argument('--by', default='user')
    p.add_argument('--acknowledge-flags', action='store_true'); p.add_argument('--note', default='')
    args = ap.parse_args(argv)
    rec_path = Path(args.record)
    rec = json.loads(rec_path.read_text(encoding='utf-8-sig'))
    sr = rec.get('semantic_review')
    if not isinstance(sr, dict):
        raise SystemExit('record has no semantic_review; rebuild it with humanizer_diff.py make')
    if args.cmd == 'show':
        out = ['## 语义不变复核：' + str(rec.get('id')), '', '复核项：']
        out += ['- ' + x for x in sr.get('review_items', [])]
        flags = sr.get('flags', [])
        out += ['', f'机器风险提示（{len(flags)} 条）：']
        if not flags:
            out.append('- 无（仍需人工确认语义不变）')
        for f in flags:
            out.append('- ' + json.dumps(f, ensure_ascii=False))
        out += ['', f"状态：{sr.get('status')}；确认：{sr.get('confirmed')}；确认人：{sr.get('reviewed_by') or '未确认'}"]
        print('\n'.join(out))
        return 0
    if sr.get('confirmed'):
        print('already confirmed')
        return 0
    if rec.get('legal_terms') and not rec['legal_terms'].get('pass', True):
        raise SystemExit('legal terms not preserved; fix the cleaned text and rebuild the record')
    if sr.get('protected_tokens_unchanged') is False:
        raise SystemExit('protected tokens changed; cannot confirm semantic review')
    if sr.get('flags') and not args.acknowledge_flags:
        raise SystemExit('semantic review has machine flags; review them and pass --acknowledge-flags')
    sr['status'] = 'pass'
    sr['confirmed'] = True
    sr['reviewed_by'] = args.by
    sr['reviewed_at'] = dt.datetime.now().astimezone().isoformat(timespec='seconds')
    sr['flags_acknowledged'] = bool(sr.get('flags'))
    sr['note'] = args.note or sr.get('note', '')
    rec_path.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f"semantic review confirmed: {rec.get('id')} by {args.by}; flags={len(sr.get('flags', []))}")
    return 0


if __name__ == '__main__':
    sys.exit(main())