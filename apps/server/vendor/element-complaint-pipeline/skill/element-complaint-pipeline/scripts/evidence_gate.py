#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Machine evidence gate: citations, evidence ids, amounts and dates.

It reads the handoff package, extracts protected tokens from filled text, and
checks them against the cited sources, evidence catalog, amount ledger, total
arithmetic and date ledger. It writes a machine result into
quality_gate.evidence_checks. Hard failures always matter; warnings matter
for the delivery level at final validation (filing requires pass).
"""
import argparse
import datetime as dt
import hashlib
import json
import re
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import token_guard

AMOUNT_UNITS = {'元': Decimal(1), '千元': Decimal(1000), '万元': Decimal(10000), '亿元': Decimal(100000000)}
CN_DIGITS = {'〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}


def _sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def _norm(text):
    return re.sub(r'\s+', '', text or '')


def _all_text(pack):
    chunks = []
    if pack.get('mode') == 'element':
        for e in pack.get('element_map', []):
            if e.get('status') == 'filled' and e.get('value'):
                chunks.append(e['value'])
    else:
        for s in pack.get('document', {}).get('sections', []):
            if s.get('text'):
                chunks.append(s['text'])
    return '\n'.join(chunks)


def _case_dir(pack):
    return Path(pack.get('case', {}).get('case_dir') or '.')


def _resolve(pack, value):
    p = Path(value)
    return p if p.is_absolute() else _case_dir(pack) / p


def _parse_amount_token(token):
    t = token.replace('人民币', '').replace(',', '').replace('，', '')
    m = re.fullmatch(r'(\d+(?:\.\d+)?)(万|亿|千|百)?元(?:整)?', t)
    if not m:
        return None
    factor = {'万': Decimal(10000), '亿': Decimal(100000000), '千': Decimal(1000), '百': Decimal(100), None: Decimal(1)}[m.group(2)]
    try:
        return Decimal(m.group(1)) * factor
    except InvalidOperation:
        return None


def _parse_rate_token(token):
    t = token.replace('％', '%').strip()
    m = re.fullmatch(r'(\d+(?:\.\d+)?)%', t)
    return Decimal(m.group(1)) if m else None


def _ledger_amount(entry):
    """Return (kind, Decimal) for amount in yuan or rate in percent."""
    try:
        value = Decimal(str(entry.get('value')))
    except Exception:
        return None, None
    unit = str(entry.get('unit') or '元').replace('人民币', '').strip()
    kind = entry.get('kind') or ('rate' if unit in ('%', '％') else 'amount')
    if kind == 'rate':
        return (kind, value) if unit in ('%', '％') else (None, None)
    if unit not in AMOUNT_UNITS:
        return None, None
    return kind, value * AMOUNT_UNITS[unit]


def _cn_small(s):
    if not s:
        return None
    if s == '十':
        return 10
    if '十' in s:
        left, _, right = s.partition('十')
        tens = CN_DIGITS.get(left, 1) if left else 1
        if tens is None:
            return None
        ones = CN_DIGITS.get(right, 0) if right else 0
        return tens * 10 + (ones if ones is not None else 0)
    return CN_DIGITS.get(s)


def _canon_date(token):
    t = re.sub(r'\s+', '', token or '')
    m = re.fullmatch(r'(\d{4})年(\d{1,2})月(?:(\d{1,2})日)?', t)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), m.group(3)
        return _valid_date(y, mo, int(d) if d else None)
    m = re.fullmatch(r'(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})', t)
    if m:
        return _valid_date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = re.fullmatch(r'([〇零一二三四五六七八九]{4})年([一二三四五六七八九十]{1,2})月([一二三四五六七八九十]{1,3})日', t)
    if m:
        y = int(''.join(str(CN_DIGITS[c]) for c in m.group(1)))
        mo = _cn_small(m.group(2))
        d = _cn_small(m.group(3))
        return _valid_date(y, mo, d)
    return None


def _valid_date(y, mo, d):
    if mo is None or not (1 <= mo <= 12):
        return None
    if d is None:
        return f'{y:04d}-{mo:02d}'
    try:
        return dt.date(y, mo, d).isoformat()
    except ValueError:
        return None


LAW_SUFFIX = re.compile(r'(法|法典|条例|规定|解释|办法|细则|决定|批复|规则|准则|规范|通知)$')


def _looks_like_law(name):
    """Distinguish statutes from contract/book titles wrapped in 《》."""
    inner = (name or '').strip('《》')
    return bool(LAW_SUFFIX.search(inner))


def _citation_check(pack, text, extracted):
    hard, warn = [], []
    q = pack.get('quality_gate', {})
    cites = (q.get('citation_verification') or {}).get('citations', [])
    tokens = set(extracted['articles']) | {t for t in extracted['law_names'] if _looks_like_law(t)}
    tokens = sorted(tokens)
    cite_texts = [_norm(c.get('text')) for c in cites]
    missing = [t for t in tokens if not any(_norm(t) in ct for ct in cite_texts)]
    for t in missing:
        hard.append({'token': t, 'problem': 'cited in text but no matching verified citation entry'})
    checked = []
    for c in cites:
        cid = c.get('id', '?')
        if c.get('verified') is not True:
            hard.append({'citation': cid, 'problem': 'verified is not true'})
        if not (c.get('source') or '').strip():
            hard.append({'citation': cid, 'problem': 'source missing'})
        if not (c.get('verified_at') or '').strip():
            warn.append({'citation': cid, 'problem': 'verified_at missing'})
        rf = c.get('receipt_file')
        if not rf:
            warn.append({'citation': cid, 'problem': 'receipt_file missing'})
        else:
            rp = _resolve(pack, rf)
            if not rp.exists():
                hard.append({'citation': cid, 'problem': 'receipt_file not found', 'path': str(rp)})
            else:
                rh = c.get('receipt_hash')
                if rh:
                    if _sha(rp) != rh:
                        hard.append({'citation': cid, 'problem': 'receipt_hash mismatch'})
                else:
                    warn.append({'citation': cid, 'problem': 'receipt_hash missing'})
                try:
                    rtext = token_guard.read_text(str(rp))
                except Exception as exc:
                    hard.append({'citation': cid, 'problem': 'receipt unreadable: ' + str(exc)})
                else:
                    if _norm(c.get('text')) not in _norm(rtext):
                        hard.append({'citation': cid, 'problem': 'citation text not found in receipt'})
        checked.append({'id': cid, 'text': c.get('text'), 'verified': c.get('verified') is True,
                        'has_receipt': bool(rf)})
    status = 'fail' if hard else ('warn' if warn else 'pass')
    return {'status': status, 'tokens': tokens, 'missing': missing, 'failures': hard,
            'warnings': warn, 'checked': checked}


def _evidence_check(pack, extracted):
    hard, warn = [], []
    catalog = (pack.get('evidence_ledger') or {}).get('evidence_catalog', [])
    ids = {e.get('id') for e in catalog if e.get('id')}
    tokens = sorted(set(extracted['evidence_ids']))
    missing = [t for t in tokens if t not in ids]
    for t in missing:
        hard.append({'token': t, 'problem': 'evidence id in text but not in evidence_catalog'})
    checked = []
    for e in catalog:
        eid = e.get('id')
        if not eid:
            hard.append({'evidence': '?', 'problem': 'catalog entry missing id'})
            continue
        sf = e.get('source_file')
        if not sf:
            warn.append({'evidence': eid, 'problem': 'source_file missing'})
        else:
            sp = _resolve(pack, sf)
            if not sp.exists():
                hard.append({'evidence': eid, 'problem': 'source_file not found', 'path': str(sp)})
            elif e.get('sha256'):
                if _sha(sp) != e.get('sha256'):
                    hard.append({'evidence': eid, 'problem': 'source_file sha256 mismatch'})
            else:
                warn.append({'evidence': eid, 'problem': 'source_file sha256 missing'})
        checked.append({'id': eid, 'has_source_file': bool(sf), 'has_sha256': bool(e.get('sha256'))})
    status = 'fail' if hard else ('warn' if warn else 'pass')
    return {'status': status, 'tokens': tokens, 'missing': missing, 'failures': hard,
            'warnings': warn, 'checked': checked}


def _amount_check(pack, extracted):
    hard, warn = [], []
    led = pack.get('evidence_ledger') or {}
    entries = led.get('amount_ledger', [])
    by_id = {}
    values = []  # (kind, Decimal)
    for e in entries:
        eid = e.get('id') or '?'
        kind, val = _ledger_amount(e)
        if kind is None:
            hard.append({'entry': eid, 'problem': 'invalid value/unit'})
            continue
        by_id[eid] = (kind, val)
        values.append((kind, val))
        if not (e.get('source') or '').strip():
            warn.append({'entry': eid, 'problem': 'source missing'})
    amount_tokens = sorted(set(extracted['amounts']))
    rate_tokens = sorted(set(extracted['percentages']))
    unledgered = []
    unparseable = []
    for t in amount_tokens:
        parsed = _parse_amount_token(t)
        if parsed is None:
            # allow explicit raw-text entry
            if any(_norm(e.get('text')) == _norm(t) for e in entries if e.get('text')):
                continue
            unparseable.append(t)
            unledgered.append(t)
            continue
        if not any(k == 'amount' and v == parsed for k, v in values):
            unledgered.append(t)
    for t in rate_tokens:
        parsed = _parse_rate_token(t)
        if parsed is None:
            if any(_norm(e.get('text')) == _norm(t) for e in entries if e.get('text')):
                continue
            unparseable.append(t)
            unledgered.append(t)
            continue
        if not any(k == 'rate' and v == parsed for k, v in values):
            unledgered.append(t)
    for t in unledgered:
        hard.append({'token': t, 'problem': 'not represented in amount_ledger'})
    total = led.get('amount_total')
    total_check = {'checked': False}
    if total:
        total_check['checked'] = True
        try:
            total_kind, total_val = _ledger_amount({'value': total.get('value'), 'unit': total.get('unit'), 'kind': 'amount'})
            if total_kind != 'amount':
                hard.append({'amount_total': '?', 'problem': 'invalid total value/unit'})
            comps = total.get('components') or []
            if not comps:
                hard.append({'amount_total': '?', 'problem': 'components empty'})
            s = Decimal(0)
            ok = True
            for cid in comps:
                if cid not in by_id or by_id[cid][0] != 'amount':
                    hard.append({'amount_total': '?', 'problem': 'component missing or not amount', 'component': cid})
                    ok = False
                    continue
                s += by_id[cid][1]
            if ok and total_val is not None and s != total_val:
                hard.append({'amount_total': '?', 'problem': 'component sum mismatch',
                             'sum': str(s), 'total': str(total_val)})
            total_check.update({'sum': str(s) if ok else None, 'total': str(total_val) if total_val is not None else None})
            if not (total.get('source') or '').strip():
                warn.append({'amount_total': '?', 'problem': 'source missing'})
        except Exception as exc:
            hard.append({'amount_total': '?', 'problem': 'total check error: ' + str(exc)})
    amount_entries = [e for e in entries if (e.get('kind') or ('rate' if str(e.get('unit')) in ('%', '％') else 'amount')) == 'amount']
    if len(amount_entries) > 1 and not total:
        warn.append({'amount_total': '?', 'problem': 'multiple amount entries but amount_total missing'})
    status = 'fail' if hard else ('warn' if warn else 'pass')
    return {'status': status, 'amount_tokens': amount_tokens, 'rate_tokens': rate_tokens,
            'unledgered': unledgered, 'unparseable': unparseable, 'total_check': total_check,
            'failures': hard, 'warnings': warn}


def _date_check(pack, extracted):
    hard, warn = [], []
    led = pack.get('evidence_ledger') or {}
    entries = led.get('date_ledger', [])
    by_id = {}
    canon_values = set()
    for e in entries:
        did = e.get('id') or '?'
        canon = _canon_date(e.get('value'))
        if not canon:
            hard.append({'entry': did, 'problem': 'invalid date value', 'value': e.get('value')})
            continue
        by_id[did] = canon
        canon_values.add(canon)
        if not (e.get('source') or '').strip():
            warn.append({'entry': did, 'problem': 'source missing'})
    tokens = sorted(set(extracted['dates']))
    unledgered = []
    unparseable = []
    for t in tokens:
        canon = _canon_date(t)
        if not canon:
            unparseable.append(t)
            unledgered.append(t)
        elif canon not in canon_values:
            unledgered.append(t)
    for t in unledgered:
        hard.append({'token': t, 'problem': 'not represented in date_ledger'})
    chrono = led.get('chronology')
    chronology_result = {'checked': False}
    if chrono:
        chronology_result['checked'] = True
        seq = []
        for did in chrono:
            if did not in by_id:
                hard.append({'chronology': '?', 'problem': 'unknown date id', 'id': did})
                continue
            if len(by_id[did]) != 10:
                hard.append({'chronology': '?', 'problem': 'chronology needs full date', 'id': did})
                continue
            seq.append((did, by_id[did]))
        for (a_id, a), (b_id, b) in zip(seq, seq[1:]):
            if a > b:
                hard.append({'chronology': '?', 'problem': 'date order decreases', 'from': a_id, 'to': b_id})
    status = 'fail' if hard else ('warn' if warn else 'pass')
    return {'status': status, 'tokens': tokens, 'unledgered': unledgered, 'unparseable': unparseable,
            'chronology': chronology_result, 'failures': hard, 'warnings': warn}


def check_pack(pack):
    text = _all_text(pack)
    ext = token_guard.extract(text).get('categories', {})
    citations = _citation_check(pack, text, ext)
    evidence = _evidence_check(pack, ext)
    amounts = _amount_check(pack, ext)
    dates = _date_check(pack, ext)
    failures = citations['failures'] + evidence['failures'] + amounts['failures'] + dates['failures']
    warnings = citations['warnings'] + evidence['warnings'] + amounts['warnings'] + dates['warnings']
    status = 'fail' if failures else ('warn' if warnings else 'pass')
    return {
        'status': status,
        'delivery_level': pack.get('delivery_level', 'internal'),
        'checked_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        'machine': {'citations': citations, 'evidence_ids': evidence, 'amounts': amounts, 'dates': dates},
        'failures': failures,
        'warnings': warnings,
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', required=True)
    ap.add_argument('--update-pack', action='store_true')
    ap.add_argument('--out', default=None)
    args = ap.parse_args(argv)
    pack_path = Path(args.pack)
    pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    res = check_pack(pack)
    body = json.dumps(res, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(body, encoding='utf-8')
    if args.update_pack:
        pack.setdefault('quality_gate', {})['evidence_checks'] = res
        pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    print(body)
    return 0 if res['status'] != 'fail' else 1


if __name__ == '__main__':
    sys.exit(main())