#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Redacted export + retention report (never modifies the original files).

Creates a redacted copy of the handoff package and optionally of a docx.
Redacts: 18-digit IDs, mobile numbers, bank cards, e-mail addresses, explicit
terms and (by default) handoff protected_terms. Original files stay in place;
the report records hashes and retention notes. The redacted pack is an export
for sharing/research and must not be used for write-back or filing.
"""
import argparse
import copy
import datetime as dt
import hashlib
import json
import re
import sys
from pathlib import Path

PATTERNS = {
    'id_number': re.compile(r'(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])'),
    'phone': re.compile(r'(?<!\d)1[3-9]\d{9}(?!\d)'),
    'bank_card': re.compile(r'(?<!\d)\d{16,19}(?!\d)'),
    'email': re.compile(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'),
}
PLACEHOLDER_NAMES = {'id_number': '证件号', 'phone': '手机号', 'bank_card': '银行卡', 'email': '邮箱'}


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _iter_strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, list):
        for x in obj:
            yield from _iter_strings(x)
    elif isinstance(obj, dict):
        for k, v in obj.items():
            yield from _iter_strings(k)
            yield from _iter_strings(v)


def _redact_obj(obj, replace):
    if isinstance(obj, str):
        return replace(obj)
    if isinstance(obj, list):
        return [_redact_obj(x, replace) for x in obj]
    if isinstance(obj, dict):
        return {_redact_obj(k, replace): _redact_obj(v, replace) for k, v in obj.items()}
    return obj


def collect_mappings(pack, extra_terms, redact_protected=True):
    terms = []
    protected = [str(x) for x in pack.get('protected_terms', []) if len(str(x)) >= 2] if redact_protected else []
    explicit = [str(x) for x in (extra_terms or []) if len(str(x)) >= 2]
    party_terms = []
    pi = pack.get('party_info') or {}
    if isinstance(pi, dict):
        for item in (pi.get('parties') or []):
            if isinstance(item, dict):
                for key in ('name', 'legal_rep', 'id_number', 'phone', 'address', 'residence'):
                    val = str(item.get(key) or '').strip()
                    if len(val) >= 2:
                        party_terms.append(val)
        for item in (pi.get('agents') or []):
            if isinstance(item, dict):
                for key in ('name', 'phone'):
                    val = str(item.get(key) or '').strip()
                    if len(val) >= 2:
                        party_terms.append(val)
    party_terms = sorted(set(party_terms), key=len, reverse=True)
    terms = protected + explicit + party_terms
    terms = sorted(set(terms), key=len, reverse=True)
    mapping = {}
    counts = {'protected_terms': len(protected), 'explicit_terms': len(explicit),
              'party_info_terms': len(party_terms)}
    for i, term in enumerate(terms, 1):
        ph = f'【敏感词{i}】'
        mapping[term] = ph
    # regex categories on the original serialized content; skip matches inside already-mapped terms
    full = '\n'.join(_iter_strings(pack)) + '\n' + '\n'.join(terms)
    used = set()
    for cat, rx in PATTERNS.items():
        for m in rx.finditer(full):
            token = m.group(0)
            if token in used:
                continue
            # skip if inside a longer explicit/protected term already mapped
            if any(token in t for t in mapping):
                continue
            used.add(token)
    # assign regex placeholders by category; keep token identity for counts
    for cat, rx in PATTERNS.items():
        vals = []
        for m in rx.finditer(full):
            token = m.group(0)
            if any(token in t for t in mapping):
                continue
            if token not in vals:
                vals.append(token)
        for i, token in enumerate(vals, 1):
            ph = f'【{PLACEHOLDER_NAMES[cat]}{i}】'
            mapping[token] = ph
        counts[cat] = len(vals)
    return mapping, counts


def _replace_all(text, mapping):
    for old in sorted(mapping, key=len, reverse=True):
        if old in text:
            text = text.replace(old, mapping[old])
    return text


def redact_docx(src, dst, mapping):
    from docx import Document
    doc = Document(str(src))
    def walk(paragraphs):
        for p in paragraphs:
            for r in p.runs:
                if r.text:
                    r.text = _replace_all(r.text, mapping)
            remaining = p.text
            if any(old in remaining for old in mapping):
                new_text = _replace_all(remaining, mapping)
                if p.runs:
                    p.runs[0].text = new_text
                    for r in p.runs[1:]:
                        r.text = ''
                else:
                    p.add_run(new_text)
    walk(doc.paragraphs)
    for table in doc.tables:
        seen = set()
        for row in table.rows:
            for cell in row.cells:
                if id(cell._tc) in seen:
                    continue
                seen.add(id(cell._tc))
                walk(cell.paragraphs)
    doc.save(str(dst))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', required=True)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--docx', default=None)
    ap.add_argument('--terms-file', default=None)
    ap.add_argument('--keep-protected-terms', action='store_true', help='do not redact protected_terms (still redacts regex PII)')
    args = ap.parse_args(argv)
    pack_path = Path(args.pack)
    pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    extra = []
    if args.terms_file:
        data = json.loads(Path(args.terms_file).read_text(encoding='utf-8-sig'))
        extra = data if isinstance(data, list) else data.get('terms', data.get('redact_terms', []))
    mapping, counts = collect_mappings(pack, extra, not args.keep_protected_terms)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    redacted = _redact_obj(copy.deepcopy(pack), lambda s: _replace_all(s, mapping))
    redacted['_redacted'] = True
    redacted['_redaction_note'] = '导出副本，仅用于分享/研究；不得用于回写、填充或提交。'
    redacted_pack = out_dir / (pack_path.stem + '-redacted.json')
    redacted_pack.write_text(json.dumps(redacted, ensure_ascii=False, indent=2), encoding='utf-8')
    # residual scan on the serialized redacted pack
    serialized = redacted_pack.read_text(encoding='utf-8')
    residual = sorted([old for old in mapping if old in serialized])
    docx_out = None
    if args.docx:
        src = Path(args.docx)
        docx_out = out_dir / (src.stem + '-redacted' + src.suffix)
        redact_docx(src, docx_out, mapping)
        try:
            from docx import Document
            d = Document(str(docx_out))
            texts = [p.text for p in d.paragraphs]
            for t in d.tables:
                for row in t.rows:
                    for cell in row.cells:
                        texts.append(cell.text)
            docx_text = '\n'.join(texts)
            residual += sorted([old for old in mapping if old in docx_text])
        except Exception as exc:
            residual.append('docx-read-error: ' + str(exc))
    residual_count = len(residual)
    report = {
        'schema_version': '1.0',
        'created_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        'source_pack': str(pack_path.resolve()),
        'source_pack_sha256': _sha(pack_path),
        'redacted_pack': str(redacted_pack.resolve()),
        'redacted_pack_sha256': _sha(redacted_pack),
        'source_docx': str(Path(args.docx).resolve()) if args.docx else None,
        'redacted_docx': str(docx_out.resolve()) if docx_out else None,
        'redaction': {'protected_terms_redacted': not args.keep_protected_terms,
                      'explicit_terms': len(extra), 'counts': counts,
                      'placeholders': len(mapping)},
        'residual_check': {'passed': residual_count == 0, 'residual_count': residual_count},
        'retention': {
            'originals_retained': True,
            'original_paths': [str(pack_path.resolve())] + ([str(Path(args.docx).resolve())] if args.docx else []),
            'note': '原始交接包与原始文书保留原位；脱敏副本独立存放，仅用于分享/研究；不得用于回写、填充或提交。原始材料按律所档案与案件管理期限留存；共享后请按内部隐私规则清理导出副本。'
        },
    }
    report_path = out_dir / (pack_path.stem + '-redaction-report.json')
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if not residual else 1


if __name__ == '__main__':
    sys.exit(main())
