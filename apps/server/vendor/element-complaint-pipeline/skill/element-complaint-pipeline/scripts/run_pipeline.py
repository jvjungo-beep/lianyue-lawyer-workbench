#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""S0–S6 stage runner for one document or a case-level pack.

Heavy/creative stages (S1 KAI content, S2 mapping, S4 humanizer) remain
manual by design; the runner validates their gates and automates machine
steps: preflight (S0), evidence gate (S3), fill/wrapper (S5), post-fill audit
and final gate (S6). Use --finalize at S6 only after lawyer sign-off.
"""
import argparse
import copy
import datetime as dt
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
sys.path.insert(0, str(HERE))
import pyproc


def _default_skills_root():
    override = os.environ.get('ELEMENT_COMPLAINT_PIPELINE_SKILLS_ROOT', '').strip()
    if override:
        return override
    candidate = SKILL.parent
    if (candidate / 'kai-5.9.4').exists():
        return str(candidate)
    return str(Path.home() / '.dsh' / 'skills')


def _load(p):
    return json.loads(Path(p).read_text(encoding='utf-8-sig'))


def _save(p, obj):
    Path(p).write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding='utf-8')


def _step(cmd, r):
    return {'cmd': [str(a) for a in cmd], 'returncode': r.returncode,
            'stdout_tail': pyproc.tail(r.stdout, 1200), 'stderr_tail': pyproc.tail(r.stderr, 1200)}


def _run(args, cwd=None):
    r = pyproc.run_py(args, cwd=cwd)
    return _step(args, r)


def _archive(path, ts):
    """Move an existing artifact aside; never silently leave a stale formal receipt."""
    path = Path(path)
    if not path.exists():
        return None
    dest = path.with_name(path.stem + '.superseded-' + ts + path.suffix)
    n = 1
    while dest.exists():
        dest = path.with_name(path.stem + '.superseded-' + ts + '-' + str(n) + path.suffix)
        n += 1
    os.replace(path, dest)
    return dest


def _finalize(pack_path, pipe, pack, audit_ok):
    """Validate a candidate delivery declaration, then commit atomically.

    The real handoff is never written with status=verified before the final
    gate has accepted the candidate. On failure the real pack records blocked
    and ready=false, a failed report is written, and any old formal receipt is
    archived so it cannot be mistaken for the current result.
    """
    ts = dt.datetime.now().astimezone().isoformat(timespec='seconds')
    stamp = dt.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    cand = copy.deepcopy(pack)
    output = ((cand.get('fill') or {}).get('output_docx') if cand.get('mode') == 'element'
              else (cand.get('document') or {}).get('output_path'))
    prev = cand.get('delivery') or {}
    cand['delivery'] = {'ready': True, 'humanizer_gate': True, 'output_path': output,
                        'acknowledged_gaps': prev.get('acknowledged_gaps', []),
                        'gaps_acknowledged': prev.get('gaps_acknowledged', False),
                        'receipt_path': str(pipe / 'gate-receipt.json'),
                        'delivered_at': ts}
    cand['status'] = 'verified'
    cand.pop('final_gate', None)

    cand_path = pipe / ('.handoff.final-candidate.' + str(os.getpid()) + '.json')
    cand_receipt = pipe / ('.gate-receipt.final-candidate.' + str(os.getpid()) + '.json')
    failed_candidate = cand_receipt.with_name(cand_receipt.stem + '.failed' + cand_receipt.suffix)
    _save(cand_path, cand)
    cmd = [HERE / 'validate_pack.py', '--pack', cand_path, '--stage', 'final', '--out', cand_receipt]
    r = pyproc.run_py(cmd)
    step = _step(cmd, r)
    ok = (r.returncode == 0) and bool(audit_ok)
    errors = []
    if not ok:
        src_obj = None
        if failed_candidate.exists():
            src_obj = _load(failed_candidate)
        elif r.stdout:
            src_obj, _ = pyproc.parse_json(r.stdout)
        if isinstance(src_obj, dict):
            errors = list(src_obj.get('errors') or [])
        if not errors:
            errors = ['postfill_audit failed' if not audit_ok else 'validate_pack --stage final failed']
            if (r.stderr or '').strip():
                errors.append('stderr: ' + pyproc.tail(r.stderr, 500))

    if ok:
        os.replace(cand_path, pack_path)
        os.replace(cand_receipt, pipe / 'gate-receipt.json')
        _archive(pipe / 'gate-receipt.failed.json', stamp)
        if failed_candidate.exists():
            failed_candidate.unlink()
        return True, step

    # Failure: keep details in gate-receipt.failed.json, never a formal receipt.
    if failed_candidate.exists():
        os.replace(failed_candidate, pipe / 'gate-receipt.failed.json')
    else:
        _save(pipe / 'gate-receipt.failed.json',
              {'stage': 'final', 'pass': False, 'errors': errors, 'warnings': [],
               'generated_at': ts})
    _archive(pipe / 'gate-receipt.json', stamp)
    for leftover in (cand_path, cand_receipt):
        if leftover.exists():
            leftover.unlink()
    pack['status'] = 'blocked'
    d = pack.get('delivery') or {}
    d['ready'] = False
    pack['delivery'] = d
    pack['final_gate'] = {'status': 'fail', 'checked_at': ts, 'errors': errors[:100],
                          'failed_receipt': 'gate-receipt.failed.json'}
    _save(pack_path, pack)
    step['errors'] = errors[:20]
    return False, step


def _doc_steps(pack_path, stage, skills_root, finalize):
    pack_path = Path(pack_path).resolve()
    pack = _load(pack_path)
    pipe = pack_path.parent
    steps = []
    ok = True
    if stage == 'S0':
        steps.append(_run([HERE / 'preflight.py', '--skills-root', skills_root, '--out', pipe / 'preflight.json']))
        ok = steps[-1]['returncode'] == 0
        return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
    if stage == 'S1':
        missing = [k for k in ('case', 'content_source') if not pack.get(k)]
        ok = not missing
        steps.append({'note': 'S1 is manual (KAI 01/02/03); content_source/case fields present', 'missing': missing})
        return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
    if stage == 'S2':
        steps.append(_run([HERE / 'validate_pack.py', '--pack', pack_path, '--stage', 'draft']))
        ok = steps[-1]['returncode'] == 0
        return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
    if stage == 'S3':
        steps.append(_run([HERE / 'evidence_gate.py', '--pack', pack_path, '--update-pack', '--out', pipe / 'evidence-report.json']))
        if steps[-1]['returncode'] == 0:
            steps.append(_run([HERE / 'validate_pack.py', '--pack', pack_path, '--stage', 'precheck']))
        ok = steps[-1]['returncode'] == 0
        return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
    if stage == 'S4':
        steps.append(_run([HERE / 'validate_pack.py', '--pack', pack_path, '--stage', 'clean']))
        ok = steps[-1]['returncode'] == 0
        return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
    if stage == 'S5':
        steps.append(_run([HERE / 'validate_pack.py', '--pack', pack_path, '--stage', 'fill_pre']))
        if steps[-1]['returncode'] != 0:
            cur = _load(pack_path)
            if pack.get('mode') != 'traditional' and not ((cur.get('fill') or {}).get('plan_file')):
                steps.append({'note': 'fill.plan_file missing; run: adapter.py fill-plan --pack <handoff.json> --out <fill-plan.json> --update-pack'})
            return {'pack': str(pack_path), 'pass': False, 'steps': steps}
        if pack.get('mode') == 'traditional':
            steps.append(_run([HERE / 'traditional_output.py', '--pack', pack_path]))
        else:
            fill = pack.get('fill') or {}
            plan = fill.get('plan_file')
            if not plan:
                steps.append({'note': 'fill.plan_file missing; run: adapter.py fill-plan --pack <handoff.json> --out <fill-plan.json> --update-pack'})
                return {'pack': str(pack_path), 'pass': False, 'steps': steps}
            steps.append(_run([HERE / 'apply_fill_plan.py', '--plan', plan, '--pack', pack_path, '--update-pack',
                               '--report', pipe / 'fill-report.json']))
        if steps[-1]['returncode'] == 0:
            steps.append(_run([HERE / 'validate_pack.py', '--pack', pack_path, '--stage', 'filled']))
        ok = steps[-1]['returncode'] == 0
        return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
    if stage == 'S6':
        audit_path = pipe / 'audit-report.json'
        steps.append(_run([HERE / 'postfill_audit.py', '--pack', pack_path, '--out', audit_path]))
        audit_ok = steps[-1]['returncode'] == 0
        audit = _load(audit_path) if audit_path.exists() else None
        pack = _load(pack_path)
        if audit is not None:
            if pack.get('mode') == 'element':
                pack.setdefault('fill', {})['audit'] = {'status': audit.get('status'), 'residual_ai_tells': (audit.get('ai_tells') or {}).get('findings', [])}
            else:
                pack.setdefault('document', {})['audit'] = {'status': audit.get('status'), 'failures': audit.get('failures', []), 'ai_tells': audit.get('ai_tells', {})}
        if finalize:
            if audit is None:
                # Do not let an old pass audit authorize a final commit.
                if pack.get('mode') == 'element':
                    pack.setdefault('fill', {})['audit'] = {'status': 'fail', 'residual_ai_tells': []}
                else:
                    pack.setdefault('document', {})['audit'] = {'status': 'fail', 'failures': ['audit-report.json missing'], 'ai_tells': {}}
            ok, step = _finalize(pack_path, pipe, pack, audit_ok)
            steps.append(step)
            return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
        if audit is not None:
            _save(pack_path, pack)
        ok = audit_ok
        steps.append({'note': 'S6 audited; rerun with --finalize after delivery sign-off to write gate-receipt.json'})
        return {'pack': str(pack_path), 'pass': ok, 'steps': steps}
    return {'pack': str(pack_path), 'pass': False, 'steps': [{'error': 'unknown stage'}]}


def main(argv=None):
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument('--pack')
    g.add_argument('--case-pack')
    ap.add_argument('--stage', required=True, choices=('S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'))
    ap.add_argument('--skills-root', default=_default_skills_root(),
                    help='folder containing the three source skills (or set ELEMENT_COMPLAINT_PIPELINE_SKILLS_ROOT)')
    ap.add_argument('--finalize', action='store_true', help='S6 only: validate a candidate delivery and atomically commit verified status + receipt')
    ap.add_argument('--report', default=None)
    args = ap.parse_args(argv)
    results = []
    if args.case_pack:
        cp_path = Path(args.case_pack).resolve()
        cp = _load(cp_path)
        if args.stage == 'S0':
            r = _run([HERE / 'preflight.py', '--skills-root', args.skills_root, '--out', cp_path.parent / 'preflight.json'])
            results.append({'case_pack': str(cp_path), 'pass': r['returncode'] == 0, 'steps': [r]})
        else:
            for d in cp.get('documents', []):
                hp = cp_path.parent / d['handoff_file']
                results.append({'document_id': d.get('document_id'), **_doc_steps(hp, args.stage, args.skills_root, args.finalize)})
    else:
        results.append(_doc_steps(args.pack, args.stage, args.skills_root, args.finalize))
    ok = all(r.get('pass') for r in results)
    report = {'runner': 'run_pipeline.py 1.0.0', 'stage': args.stage, 'pass': ok,
              'generated_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'), 'results': results}
    body = json.dumps(report, ensure_ascii=False, indent=2)
    if args.report:
        Path(args.report).write_text(body, encoding='utf-8')
    print(body)
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
