#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Tests for legal term lock and semantic review.

Run with the bundled Python; no external services. Synthetic data only.
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
S = SKILL / 'scripts'
W = PROJECT / 'tests' / '_work' / 'humanizer_lock'


def run(args, expect=0):
    r = subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True, text=True, encoding='utf-8')
    if (r.returncode == 0) != (expect == 0):
        print('UNEXPECTED EXIT', r.returncode, 'expected', expect)
        print(r.stdout[-2000:]); print(r.stderr[-2000:])
        raise SystemExit(1)
    return r


def write(p, text):
    p.write_text(text, encoding='utf-8')


def test_pass_flow():
    d = W / 'pass_flow'; d.mkdir(parents=True, exist_ok=True)
    orig = d / 'orig.txt'; clean = d / 'clean.txt'
    write(orig, '值得注意的是，出借人不得将借款用于违法活动，借款人应当按约定期限返还借款。')
    write(clean, '出借人不得将借款用于违法活动，借款人应当按约定期限返还借款。')
    terms = d / 'terms.json'
    write(terms, json.dumps([
        {'term': '出借人', 'source': 'KAI 要件/诉请'},
        {'term': '借款人', 'source': 'KAI 要件/诉请'},
        {'term': '不得', 'source': 'KAI 请求权基础'},
    ], ensure_ascii=False, indent=2))
    rec = d / 'record.json'
    r = run([S/'humanizer_diff.py', 'make', '--original-file', orig, '--cleaned-file', clean,
             '--target', 'element_map[EM-001].value', '--record-id', 'CL-9101', '--patterns', '22',
             '--legal-terms', terms, '--out', rec])
    data = json.loads(rec.read_text(encoding='utf-8-sig'))
    assert data['legal_terms']['pass'] is True
    assert data['semantic_review']['confirmed'] is False
    assert data['semantic_review']['flags'] == []
    # diff confirmation must fail before semantic review
    run([S/'humanizer_diff.py', 'confirm', '--record', rec, '--by', 'user'], expect=1)
    run([S/'semantic_review.py', 'confirm', '--record', rec, '--by', 'user'])
    run([S/'humanizer_diff.py', 'confirm', '--record', rec, '--by', 'user'])
    # write-back into a tiny pack
    pack = d / 'pack.json'
    write(pack, json.dumps({
        'mode': 'element', 'protected_terms': [], 'legal_terms': json.loads(terms.read_text(encoding='utf-8')),
        'element_map': [{'id': 'EM-001', 'content_type': 'prose', 'status': 'filled',
                         'raw_value': orig.read_text(encoding='utf-8'), 'value': orig.read_text(encoding='utf-8'), 'clean_id': None}],
        'clean_records': [],
    }, ensure_ascii=False))
    run([S/'write_back.py', '--pack', pack, '--record', rec])
    p = json.loads(pack.read_text(encoding='utf-8-sig'))
    assert p['element_map'][0]['value'] == clean.read_text(encoding='utf-8')
    assert p['element_map'][0]['clean_id'] == 'CL-9101'
    print('OK pass flow: record → semantic review → diff confirm → write_back')


def test_term_replaced():
    d = W / 'term_replaced'; d.mkdir(parents=True, exist_ok=True)
    orig = d / 'orig.txt'; clean = d / 'clean.txt'
    write(orig, '出借人不得将借款用于违法活动。')
    write(clean, '贷款人不得将借款用于违法活动。')
    terms = d / 'terms.json'
    write(terms, json.dumps([{'term': '出借人', 'source': 'KAI'}], ensure_ascii=False))
    rec = d / 'record.json'
    run([S/'humanizer_diff.py', 'make', '--original-file', orig, '--cleaned-file', clean,
         '--target', 'element_map[EM-001].value', '--record-id', 'CL-9102', '--legal-terms', terms, '--out', rec], expect=1)
    data = json.loads(rec.read_text(encoding='utf-8-sig'))
    assert data['legal_terms']['pass'] is False
    assert any(f['type'] == 'legal_term' for f in data['semantic_review']['flags'])
    run([S/'semantic_review.py', 'confirm', '--record', rec, '--by', 'user'], expect=1)
    print('OK term replacement rejected')


def test_semantic_flag():
    d = W / 'semantic_flag'; d.mkdir(parents=True, exist_ok=True)
    orig = d / 'orig.txt'; clean = d / 'clean.txt'
    write(orig, '借款人不得提前还款。')
    write(clean, '借款人可以提前还款。')
    terms = d / 'terms.json'
    write(terms, json.dumps([{'term': '借款人', 'source': 'KAI'}], ensure_ascii=False))
    rec = d / 'record.json'
    run([S/'humanizer_diff.py', 'make', '--original-file', orig, '--cleaned-file', clean,
         '--target', 'element_map[EM-001].value', '--record-id', 'CL-9103', '--legal-terms', terms, '--out', rec])
    data = json.loads(rec.read_text(encoding='utf-8-sig'))
    assert data['legal_terms']['pass'] is True
    assert data['semantic_review']['flags']
    run([S/'semantic_review.py', 'confirm', '--record', rec, '--by', 'user'], expect=1)
    run([S/'semantic_review.py', 'confirm', '--record', rec, '--by', 'user', '--acknowledge-flags'])
    run([S/'humanizer_diff.py', 'confirm', '--record', rec, '--by', 'user'])
    data = json.loads(rec.read_text(encoding='utf-8-sig'))
    assert data['semantic_review']['flags_acknowledged'] is True
    print('OK semantic flag requires explicit acknowledgement')


def main():
    if W.exists():
        shutil.rmtree(W)
    W.mkdir(parents=True)
    test_pass_flow()
    test_term_replaced()
    test_semantic_flag()
    print('ALL HUMANIZER LOCK TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())