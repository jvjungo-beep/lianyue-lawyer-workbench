#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Case-level pack: wrap one or more document handoffs of the same case.

Case pack lives at <case_dir>/工作底稿/要素式流水线/case-pack.json and points
to documents/<DOC-ID>/handoff.json. It holds shared protected terms, legal
terms and the evidence ledger skeleton; adding a document copies non-empty
shared fields into the new document pack when its own fields are empty.
"""
import argparse
import datetime as dt
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import pyproc
PIPELINE_REL = Path('工作底稿') / '要素式流水线'
PINNED = {'pipeline': '1.2.0', 'kai': '5.9.4', 'element_complaint_filler': '1.4.4', 'humanizer': '1.0.0'}


def _load(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def _save(path, obj):
    Path(path).write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding='utf-8')


def _schedule(documents):
    n = 1
    used = {d.get('document_id') for d in documents}
    while f'DOC-{n:03d}' in used:
        n += 1
    return f'DOC-{n:03d}'


def _add_document(case_pack, case_pack_path, document_type, mode, cause=None, template_file=None, force=False):
    pipeline_dir = Path(case_pack_path).parent
    doc_id = _schedule(case_pack.get('documents', []))
    doc_dir = pipeline_dir / 'documents' / doc_id
    cmd = [sys.executable, str(HERE / 'init_pack.py'),
           '--case-dir', case_pack['case']['case_dir'], '--case-name', case_pack['case']['name'],
           '--cause', cause or case_pack['case']['cause_of_action'], '--role', case_pack['case']['role'],
           '--mode', mode, '--document-type', document_type, '--pipeline-dir', str(doc_dir)]
    if case_pack['case'].get('court'):
        cmd += ['--court', case_pack['case']['court']]
    if template_file:
        cmd += ['--template-file', template_file]
    if case_pack.get('delivery_level'):
        cmd += ['--delivery-level', case_pack['delivery_level']]
    if force:
        cmd.append('--force')
    r = pyproc.run_cmd(cmd)  # cmd already starts with sys.executable
    if r.returncode != 0:
        raise SystemExit('init_pack failed for ' + doc_id + ': ' + pyproc.tail(r.stderr or r.stdout, 1500))
    handoff = doc_dir / 'handoff.json'
    doc_pack = _load(handoff)
    shared = case_pack.get('shared') or {}
    for key in ('protected_terms', 'legal_terms'):
        if shared.get(key) and not doc_pack.get(key):
            doc_pack[key] = shared[key]
    if shared.get('evidence_ledger') and doc_pack.get('evidence_ledger') == {'evidence_catalog': [], 'amount_ledger': [], 'amount_total': None, 'date_ledger': [], 'chronology': []}:
        doc_pack['evidence_ledger'] = shared['evidence_ledger']
    _save(handoff, doc_pack)
    entry = {'document_id': doc_id, 'document_type': document_type, 'mode': mode,
             'handoff_file': (Path('documents') / doc_id / 'handoff.json').as_posix(),
             'document_dir': str(doc_dir), 'status': 'draft'}
    case_pack.setdefault('documents', []).append(entry)
    return entry


def cmd_init(args):
    case_dir = Path(args.case_dir).resolve()
    pipeline_dir = case_dir / PIPELINE_REL
    pipeline_dir.mkdir(parents=True, exist_ok=True)
    case_pack_path = pipeline_dir / 'case-pack.json'
    if case_pack_path.exists() and not args.force:
        raise SystemExit(f'case-pack already exists: {case_pack_path}')
    now = dt.datetime.now().astimezone().isoformat(timespec='seconds')
    case_pack = {
        'schema_version': '1.0.0',
        'case_pack_id': f'{args.case_name}-{dt.datetime.now().strftime("%Y%m%d-%H%M%S")}',
        'created_at': now, 'updated_at': now,
        'case': {'name': args.case_name, 'case_dir': str(case_dir), 'cause_of_action': args.cause,
                 'role': args.role, 'court': args.court},
        'source_versions': PINNED,
        'delivery_level': args.delivery_level,
        'shared': {'protected_terms': [], 'legal_terms': [],
                   'evidence_ledger': {'evidence_catalog': [], 'amount_ledger': [], 'amount_total': None,
                                       'date_ledger': [], 'chronology': []}},
        'documents': [], 'status': 'active',
    }
    if args.no_first_document is False:
        _add_document(case_pack, case_pack_path, args.document_type, args.mode,
                      cause=args.cause, template_file=args.template_file, force=args.force)
    _save(case_pack_path, case_pack)
    print(json.dumps({'case_pack': str(case_pack_path), 'documents': [d['document_id'] for d in case_pack['documents']]},
                     ensure_ascii=False, indent=2))
    return 0


def cmd_add(args):
    case_pack_path = Path(args.case_pack).resolve()
    case_pack = _load(case_pack_path)
    entry = _add_document(case_pack, case_pack_path, args.document_type, args.mode,
                          cause=args.cause, template_file=args.template_file)
    case_pack['updated_at'] = dt.datetime.now().astimezone().isoformat(timespec='seconds')
    _save(case_pack_path, case_pack)
    print(json.dumps(entry, ensure_ascii=False, indent=2))
    return 0


def cmd_validate(args):
    case_pack_path = Path(args.case_pack).resolve()
    case_pack = _load(case_pack_path)
    base = case_pack_path.parent
    results = []
    all_ok = True
    for d in case_pack.get('documents', []):
        hid = d.get('handoff_file')
        hp = base / hid if hid else None
        if not hp or not hp.exists():
            results.append({'document_id': d.get('document_id'), 'pass': False, 'errors': ['handoff_file missing']})
            all_ok = False
            continue
        pack = _load(hp)
        errs = []
        if pack.get('case', {}).get('name') != case_pack['case']['name']:
            errs.append('case.name mismatch')
        if pack.get('case', {}).get('cause_of_action') != case_pack['case']['cause_of_action']:
            errs.append('case.cause_of_action mismatch')
        if pack.get('source_versions') != case_pack.get('source_versions'):
            errs.append('source_versions mismatch')
        r = pyproc.run_py([HERE / 'validate_pack.py', '--pack', str(hp), '--stage', args.stage])
        out, parse_err = pyproc.parse_json(r.stdout)
        if parse_err or not isinstance(out, dict):
            out = {'pass': False, 'errors': ['validate_pack output unreadable: ' + str(parse_err)
                                             + '; stderr: ' + pyproc.tail(r.stderr, 500)]}
        ok = not errs and r.returncode == 0 and out.get('pass') is True
        all_ok = all_ok and ok
        results.append({'document_id': d.get('document_id'), 'document_type': d.get('document_type'),
                        'pass': ok, 'metadata_errors': errs, 'validation': out})
    report = {'case_pack': str(case_pack_path), 'stage': args.stage, 'pass': all_ok, 'documents': results}
    body = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(body, encoding='utf-8')
    print(body)
    return 0 if all_ok else 1


def cmd_info(args):
    case_pack = _load(args.case_pack)
    print(json.dumps({'case_pack_id': case_pack.get('case_pack_id'), 'case': case_pack.get('case'),
                      'documents': case_pack.get('documents'), 'delivery_level': case_pack.get('delivery_level'),
                      'shared_terms': len((case_pack.get('shared') or {}).get('legal_terms', []))},
                     ensure_ascii=False, indent=2))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('init')
    p.add_argument('--case-dir', required=True); p.add_argument('--case-name', required=True); p.add_argument('--cause', required=True)
    p.add_argument('--role', default='原告'); p.add_argument('--court', default='')
    p.add_argument('--document-type', default='民事起诉状'); p.add_argument('--mode', choices=('element', 'traditional'), default='element')
    p.add_argument('--delivery-level', choices=('internal', 'review', 'filing'), default='internal')
    p.add_argument('--template-file', default=''); p.add_argument('--no-first-document', action='store_true'); p.add_argument('--force', action='store_true')
    p = sub.add_parser('add-document')
    p.add_argument('--case-pack', required=True); p.add_argument('--document-type', required=True)
    p.add_argument('--mode', choices=('element', 'traditional'), default='element'); p.add_argument('--cause', default=None)
    p.add_argument('--template-file', default='')
    p = sub.add_parser('validate')
    p.add_argument('--case-pack', required=True); p.add_argument('--stage', required=True, choices=('draft', 'precheck', 'clean', 'fill_pre', 'filled', 'final'))
    p.add_argument('--out', default=None)
    p = sub.add_parser('info'); p.add_argument('--case-pack', required=True)
    args = ap.parse_args(argv)
    return {'init': cmd_init, 'add-document': cmd_add, 'validate': cmd_validate, 'info': cmd_info}[args.cmd](args)


if __name__ == '__main__':
    sys.exit(main())