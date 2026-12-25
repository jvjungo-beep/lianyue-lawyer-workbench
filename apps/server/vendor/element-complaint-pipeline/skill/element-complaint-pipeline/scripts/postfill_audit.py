#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Independent post-fill audit of the final deliverable.

Checks the filled docx cell-by-cell against the handoff package, verifies the
template source hash is unchanged, runs protected-token coverage and residual
AI-tell lint. This is the machine gate behind 'no bypass of humanizer'.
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
import ai_tell_lint
import token_guard

LABEL_BLANK = re.compile(r'(姓名|名称|住所地|联系电话|出生日期|统一社会信用代码|法定代表人|负责人|职务|民族)：\s*$', re.M)


def _sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def _compact(s):
    return re.sub(r'\s+', '', s or '')


def _read(path):
    return token_guard.read_text(path)


def _cell_is_ticked(cell):
    if '☑' in cell.text:
        return True
    return 'w:char="00FE"' in cell._tc.xml


def _party_audit(pack, doc):
    """Verify prefilled party/agent information against the output docx."""
    raw = pack.get('party_info')
    if not raw:
        return None
    import party_info as party_mod
    try:
        info = party_mod.normalize_info(raw)
    except ValueError as exc:
        return {'status': 'fail', 'failures': [{'problem': 'party_info invalid: ' + str(exc)}],
                'warnings': [], 'blocks': []}
    party_groups = {}
    for p in info['parties']:
        party_groups.setdefault((p['role'], p['kind']), []).append(p)
    have_agents = 'agents' in info
    agents = info.get('agents', [])
    failures, warnings, blocks = [], [], []
    found = party_mod.doc_blocks(doc)
    found_parties = [b for b in found if b[3] != party_mod.AGENT_ROLE]
    found_agents = [b for b in found if b[3] == party_mod.AGENT_ROLE]
    found_by_key = {}
    for b in found_parties:
        found_by_key.setdefault((b[3], b[4]), []).append(b)

    def check(txt, role, field, need):
        if _compact(need) not in _compact(txt):
            failures.append({'problem': 'party_info value missing in output', 'role': role,
                             'field': field, 'value': need})

    def blank_warnings(txt, role, kind, t, r, c):
        for m in LABEL_BLANK.finditer(txt):
            warnings.append({'problem': 'blank label in party block', 'role': role, 'kind': kind,
                             'field': m.group(1), 'table': t, 'row': r, 'col': c})

    def check_party(p, txt, role, kind, t, r, c, idx, block_type):
        if block_type != 'aux':
            for k in ('name', 'address', 'residence', 'id_type', 'id_number', 'employer', 'position',
                      'phone', 'ethnicity', 'register_place', 'legal_rep', 'credit_code'):
                if p.get(k):
                    check(txt, role, k, p[k])
            if p.get('gender'):
                check(txt, role, 'gender', p['gender'] + '☑')
            if p.get('birth_date'):
                check(txt, role, 'birth_date', p['birth_date'])
        if '类型：' in txt:
            ot = p.get('org_type')
            for o in (ot if isinstance(ot, list) else ([ot] if ot else [])):
                check(txt, role, 'org_type', o + '☑')
        if '所有制性质：' in txt and p.get('ownership'):
            for tok in party_mod.OWNERSHIP_TOKENS:
                if tok in p['ownership']:
                    check(txt, role, 'ownership', tok + '☑')
        blank_warnings(txt, role, kind, t, r, c)
        blocks.append({'table': t, 'row': r, 'col': c, 'role': role, 'kind': kind,
                       'party_index': idx, 'block_type': block_type})

    for key, plist in party_groups.items():
        found_blocks = found_by_key.get(key) or []
        if not found_blocks:
            for idx, p in enumerate(plist):
                warnings.append({'problem': 'party_info has no matching block in template',
                                 'role': key[0], 'kind': key[1], 'party_index': idx})
            continue
        mains, auxes = [], []
        for (t, r, c, role, kind) in found_blocks:
            try:
                txt = doc.tables[t].cell(r, c).text
            except Exception:
                continue
            item = (t, r, c, role, kind, txt)
            if '姓名：' in txt or '名称：' in txt:
                mains.append(item)
            else:
                auxes.append(item)
        if not mains:
            mains, auxes = auxes, []
        for i, (t, r, c, role, kind, txt) in enumerate(mains):
            if i >= len(plist):
                warnings.append({'problem': 'extra party block beyond party_info list (left unfilled)',
                                 'table': t, 'row': r, 'col': c, 'role': role, 'kind': kind})
                blank_warnings(txt, role, kind, t, r, c)
                continue
            check_party(plist[i], txt, role, kind, t, r, c, i, 'main')
        for i, (t, r, c, role, kind, txt) in enumerate(auxes):
            if i >= len(plist):
                warnings.append({'problem': 'extra party block beyond party_info list (left unfilled)',
                                 'table': t, 'row': r, 'col': c, 'role': role, 'kind': kind})
                blank_warnings(txt, role, kind, t, r, c)
                continue
            check_party(plist[i], txt, role, kind, t, r, c, i, 'aux')
        for i in range(len(mains), len(plist)):
            warnings.append({'problem': 'party_info has no matching block in template',
                             'role': key[0], 'kind': key[1], 'party_index': i})
    if have_agents:
        if not found_agents:
            warnings.append({'problem': 'agents provided but template has no agent block'})
        elif not agents:
            for (t, r, c, role, kind) in found_agents:
                try:
                    txt = doc.tables[t].cell(r, c).text
                except Exception:
                    continue
                check(txt, '代理人', 'exists', '无☑')
                blank_warnings(txt, '代理人', 'agent', t, r, c)
                blocks.append({'table': t, 'row': r, 'col': c, 'role': role, 'kind': 'agent'})
        else:
            for i, (t, r, c, role, kind) in enumerate(found_agents):
                try:
                    txt = doc.tables[t].cell(r, c).text
                except Exception:
                    continue
                if i >= len(agents):
                    warnings.append({'problem': 'extra agent block beyond agents list (left unfilled)',
                                     'table': t, 'row': r, 'col': c})
                    continue
                a = agents[i]
                check(txt, '代理人', 'exists', '有☑')
                for k in ('name', 'unit', 'position', 'phone'):
                    if a.get(k):
                        check(txt, '代理人', k, a[k])
                if a.get('authority'):
                    check(txt, '代理人', 'authority', a['authority'] + '☑')
                blank_warnings(txt, '代理人', 'agent', t, r, c)
                blocks.append({'table': t, 'row': r, 'col': c, 'role': role, 'kind': 'agent',
                               'agent_index': i})
    return {'status': 'pass' if not failures else 'fail', 'failures': failures,
            'warnings': warnings, 'blocks': blocks}

def audit_element(pack, docx_path):
    try:
        from docx import Document
    except Exception as exc:
        raise SystemExit('python-docx is required: ' + str(exc))
    doc_path = Path(docx_path)
    if not doc_path.exists():
        return {'status': 'fail', 'failures': [{'problem': 'output docx not found', 'path': str(doc_path)}]}
    template_file = pack.get('template', {}).get('file')
    source = ROOT / template_file if template_file and not Path(template_file).is_absolute() else Path(template_file or '')
    template_ok = source.exists() and _sha(source) == pack.get('template', {}).get('sha256')
    doc = Document(str(doc_path))
    failures = []
    warnings = []
    manual = []
    counts = {'filled': 0, 'not_applicable': 0, 'pending_verification': 0}
    prose_texts = []
    for e in pack.get('element_map', []):
        ref = e.get('template_ref') or {}
        try:
            table = doc.tables[int(ref['table'])]
            cell = table.cell(int(ref['row']), int(ref['col']))
        except Exception as exc:
            failures.append({'element_id': e.get('id'), 'problem': 'bad template_ref: ' + str(exc)})
            continue
        status = e.get('status')
        counts[status] = counts.get(status, 0) + 1
        val = e.get('value') or ''
        if status == 'filled':
            ctype = e.get('content_type')
            if ctype == 'checkbox':
                if val and val not in cell.text:
                    failures.append({'element_id': e.get('id'), 'problem': 'checkbox option text not present'})
                if not _cell_is_ticked(cell):
                    failures.append({'element_id': e.get('id'), 'problem': 'checkbox cell has no tick mark'})
            else:
                if _compact(val) not in _compact(cell.text):
                    failures.append({'element_id': e.get('id'), 'problem': 'element value not found in target cell'})
                chk = token_guard.covered(val, cell.text, pack.get('protected_terms') or [])
                if not chk['pass']:
                    failures.append({'element_id': e.get('id'), 'problem': 'protected token missing in cell', 'missing': chk['missing']})
            if ctype == 'prose':
                prose_texts.append(val)
        elif status == 'not_applicable':
            if '/' not in cell.text:
                failures.append({'element_id': e.get('id'), 'problem': 'not_applicable cell has no / marker'})
            if not (e.get('notes') or '').strip():
                failures.append({'element_id': e.get('id'), 'problem': 'not_applicable requires notes reason'})
        elif status == 'pending_verification':
            if '待核实' not in cell.text:
                failures.append({'element_id': e.get('id'), 'problem': 'pending item has no 待核实 marker in cell'})
        for m in LABEL_BLANK.finditer(cell.text):
            warnings.append({'element_id': e.get('id'), 'problem': 'blank label field', 'label': m.group(1)})
    lint = ai_tell_lint.lint('\n'.join(prose_texts))
    if not lint['pass']:
        failures.append({'problem': 'residual strong AI tells found', 'findings': lint['findings']})
    party = _party_audit(pack, doc)
    if party:
        failures.extend(party.get('failures', []))
        warnings.extend(party.get('warnings', []))
    return {
        'status': 'pass' if not failures and template_ok else 'fail',
        'mode': 'element',
        'output': str(doc_path),
        'template_integrity': {'source_unchanged': bool(template_ok), 'sha256': pack.get('template', {}).get('sha256')},
        'element_checks': {'counts': counts, 'failures': failures},
        'ai_tells': lint,
        'party_info': party,
        'warnings': warnings,
        'manual_checks': manual,
    }


def audit_traditional(pack):
    doc = pack.get('document', {})
    out_path = doc.get('output_path')
    failures, warnings = [], []
    if not out_path or not Path(out_path).exists():
        failures.append({'problem': 'traditional output path missing or file not found', 'path': out_path})
        out_text = ''
    else:
        out_text = _read(out_path)
    prose = []
    for sec in doc.get('sections', []):
        text = sec.get('text', '')
        if not text:
            continue
        prose.append(text)
        if out_text and _compact(text) not in _compact(out_text):
            failures.append({'section_id': sec.get('id'), 'problem': 'section text not found in output'})
        if out_text:
            chk = token_guard.covered(text, out_text, pack.get('protected_terms') or [])
            if not chk['pass']:
                failures.append({'section_id': sec.get('id'), 'problem': 'protected token missing in output', 'missing': chk['missing']})
    lint = ai_tell_lint.lint('\n'.join(prose))
    if not lint['pass']:
        failures.append({'problem': 'residual strong AI tells found', 'findings': lint['findings']})
    return {
        'status': 'pass' if not failures else 'fail',
        'mode': 'traditional',
        'output': out_path,
        'element_checks': None,
        'ai_tells': lint,
        'warnings': warnings,
        'failures': failures,
        'manual_checks': [{'item': 'traditional format read-through by lawyer'}],
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', required=True)
    ap.add_argument('--docx', default=None)
    ap.add_argument('--out', default=None)
    args = ap.parse_args(argv)
    pack = json.loads(Path(args.pack).read_text(encoding='utf-8-sig'))
    if pack.get('mode') == 'traditional':
        report = audit_traditional(pack)
    else:
        docx_path = args.docx or pack.get('fill', {}).get('output_docx')
        report = audit_element(pack, docx_path)
    body = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(body, encoding='utf-8')
    print(body)
    return 0 if report['status'] == 'pass' else 1


if __name__ == '__main__':
    sys.exit(main())
