#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build, confirm and render the three-part humanizer clean record.

Three parts: original text / cleaned text / changed points. Confirmation is
refused while protected tokens changed. A clean record is the only accepted
evidence that humanizer reviewed a prose field.
"""
import argparse
import datetime as dt
import difflib
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import token_guard
import legal_terms
import semantic_review


def split_units(text):
    parts = re.split(r'(?<=[。！？；;！?])|\n+', text)
    return [p for p in parts if p.strip()]


def build_changes(original, cleaned):
    a, b = split_units(original), split_units(cleaned)
    sm = difflib.SequenceMatcher(None, a, b)
    changes = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            continue
        changes.append({
            'original': ''.join(a[i1:i2]).strip(),
            'cleaned': ''.join(b[j1:j2]).strip(),
        })
    return changes


def _read(p):
    return Path(p).read_text(encoding='utf-8-sig')


def _ids(value, allowed=range(1, 25)):
    if not value:
        return []
    items = []
    for x in re.split(r'[,，\s]+', value.strip()):
        if not x:
            continue
        n = int(x)
        if n not in allowed:
            raise SystemExit(f'pattern id out of range: {n}')
        items.append(str(n))
    return sorted(set(items), key=int)


def cmd_make(args):
    original, cleaned = _read(args.original_file), _read(args.cleaned_file)
    declared = []
    if args.declared:
        data = json.loads(_read(args.declared))
        declared = data.get('protected_terms', data) if isinstance(data, dict) else data
    tokens = token_guard.compare(original, cleaned, declared)
    terms = legal_terms.load_terms(args.legal_terms) if args.legal_terms else []
    lt_result = legal_terms.check_record(terms, args.target, original, cleaned)
    sr = semantic_review.scan(original, cleaned, lt_result, tokens['pass'])
    changes = build_changes(original, cleaned)
    unified = '\n'.join(difflib.unified_diff(
        original.splitlines(), cleaned.splitlines(),
        fromfile='原文', tofile='改后', lineterm=''))
    record = {
        'id': args.record_id,
        'target': args.target,
        'original': original,
        'cleaned': cleaned,
        'changes': changes,
        'patterns_applied': _ids(args.patterns),
        'exemptions': _ids(args.exemptions),
        'note': args.note or '',
        'confirmed': False,
        'confirmed_by': '',
        'confirmed_at': '',
        'protected_tokens': {
            'before': tokens['before'],
            'after': tokens['after'],
            'unchanged': tokens['pass'],
            'diff': tokens['diff'],
            'declared_issues': tokens['declared_issues'],
        },
        'legal_terms': lt_result,
        'semantic_review': sr,
        'diff': unified,
    }
    Path(args.out).write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'record': args.out, 'changes': len(changes), 'token_unchanged': tokens['pass'],
                      'legal_terms_preserved': lt_result['pass'], 'semantic_flags': len(sr['flags'])},
                     ensure_ascii=False))
    return 0 if tokens['pass'] and lt_result['pass'] else 1


def cmd_confirm(args):
    p = Path(args.record)
    rec = json.loads(p.read_text(encoding='utf-8-sig'))
    if not rec.get('protected_tokens', {}).get('unchanged'):
        raise SystemExit('protected tokens changed; refusing to confirm. Fix the cleaned text and rebuild the record.')
    if not (rec.get('legal_terms') or {}).get('pass'):
        raise SystemExit('legal term lock failed; refusing to confirm. Fix the cleaned text and rebuild the record.')
    if not (rec.get('semantic_review') or {}).get('confirmed'):
        raise SystemExit('semantic review not confirmed; run semantic_review.py show/confirm first.')
    rec['confirmed'] = True
    rec['confirmed_by'] = args.by
    rec['confirmed_at'] = args.at or dt.datetime.now().astimezone().isoformat(timespec='seconds')
    p.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'confirmed {rec.get("id")} by {args.by}')
    return 0


def cmd_render(args):
    rec = json.loads(Path(args.record).read_text(encoding='utf-8-sig'))
    out = [f"## 清洗记录 {rec.get('id')} / {rec.get('target')}", '', '### 原文', '', rec.get('original', ''), '',
           '### 改后', '', rec.get('cleaned', ''), '', '### 改动点', '']
    if not rec.get('changes'):
        out.append('- 无文字改动（已核对，无需清理）')
    for i, ch in enumerate(rec.get('changes', []), 1):
        out.append(f"{i}. 原文：{ch.get('original', '')}")
        out.append(f"   改后：{ch.get('cleaned', '')}")
        out.append(f"   说明：{ch.get('note', '') or '仅表层清理，事实与法律内容未变'}")
    out += ['', f"- 适用痕迹类别：{','.join(rec.get('patterns_applied', [])) or '无'}",
            f"- 豁免类别：{','.join(rec.get('exemptions', [])) or '无'}",
            f"- 受保护符号：{'零变化' if rec.get('protected_tokens', {}).get('unchanged') else '有变化（禁止确认）'}",
            f"- 法律术语锁：{'保留' if (rec.get('legal_terms') or {}).get('pass') else '有变化（禁止确认）'}",
            f"- 语义复核：{'已确认（' + str((rec.get('semantic_review') or {}).get('reviewed_by') or 'user') + '）' if (rec.get('semantic_review') or {}).get('confirmed') else '未确认'}",
            f"- 确认：{'已确认（' + str(rec.get('confirmed_by')) + '）' if rec.get('confirmed') else '未确认（不得回写）'}"]
    text = '\n'.join(out)
    if args.out:
        Path(args.out).write_text(text, encoding='utf-8')
    print(text)
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('make')
    p.add_argument('--original-file', required=True)
    p.add_argument('--cleaned-file', required=True)
    p.add_argument('--target', required=True, help='e.g. element_map[EM-003].value or document.sections[D1].text')
    p.add_argument('--record-id', required=True)
    p.add_argument('--patterns', default='')
    p.add_argument('--exemptions', default='')
    p.add_argument('--note', default='')
    p.add_argument('--declared', default=None)
    p.add_argument('--legal-terms', default=None, help='JSON list of legal terms or handoff package containing legal_terms')
    p.add_argument('--out', required=True)
    p = sub.add_parser('confirm')
    p.add_argument('--record', required=True)
    p.add_argument('--by', default='user')
    p.add_argument('--at', default='')
    p = sub.add_parser('render')
    p.add_argument('--record', required=True)
    p.add_argument('--out', default=None)
    args = ap.parse_args(argv)
    return {'make': cmd_make, 'confirm': cmd_confirm, 'render': cmd_render}[args.cmd](args)


if __name__ == '__main__':
    sys.exit(main())
