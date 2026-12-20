#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""017 contract tests for runner/case_pack encoding, S5 fill registration,
party_info hard failure, atomic S6 finalize, evidence packaging, preflight defaults."""
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
S = SKILL / 'scripts'
W = PROJECT / 'tests' / '_work' / 'runner_contract'
SKILLS_ROOT = PROJECT / 'tests' / 'fixtures' / 'source-skills'
ENV = dict(os.environ, PYTHONUTF8='1', PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1',
           ELEMENT_COMPLAINT_PIPELINE_SKILLS_ROOT=str(SKILLS_ROOT))


def must(cond, msg):
    if not cond:
        raise AssertionError(msg)


def load(p):
    return json.loads(Path(p).read_text(encoding='utf-8-sig'))


def save(p, obj):
    Path(p).parent.mkdir(parents=True, exist_ok=True)
    Path(p).write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding='utf-8')


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def run_utf8(args, cwd=None):
    return subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True,
                          text=True, encoding='utf-8', errors='replace', env=ENV, cwd=cwd)


def legacy_env():
    env = {k: v for k, v in os.environ.items() if k.upper() not in ('PYTHONUTF8', 'PYTHONIOENCODING')}
    env['PYTHONIOENCODING'] = 'gbk:replace'
    env['PYTHONDONTWRITEBYTECODE'] = '1'
    return env


def run_legacy(args):
    r = subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True, env=legacy_env())
    return r.returncode, r.stdout.decode('gbk', 'replace'), r.stderr.decode('gbk', 'replace')


def plen(*args):
    return [a for a in args]


def build_clean_02(dest):
    """Build a minimal but validate_pack-clean 02 pack that can pass a fresh S5."""
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    r = run_utf8([S / 'init_pack.py', '--case-dir', dest, '--case-name', 'runner-contract-02',
                  '--cause', '民间借贷', '--role', '原告', '--mode', 'element', '--force'])
    must(r.returncode == 0, 'init_pack 02 failed: ' + r.stdout[-800:] + r.stderr[-800:])
    pipe = dest / '工作底稿' / '要素式流水线'
    pack_path = pipe / 'handoff.json'
    pack = load(pack_path)
    must(pack.get('template', {}).get('adapter_file'), '02 adapter was not auto-loaded')
    stub = load(pack['template']['adapter_stub_file'])
    em = []
    for e in stub:
        if e.get('content_type') == 'prose':
            e.update({'content_type': 'not_applicable', 'status': 'not_applicable', 'value': '/',
                      'raw_value': None, 'notes': 'synthetic contract fixture', 'fill_action': 'none'})
        else:
            must(e.get('content_type') == 'checkbox', 'unexpected adapter field type ' + str(e.get('content_type')))
            e['status'] = 'filled'
            e['value'] = (e.get('options') or ['是'])[0]
        em.append(e)
    pack['element_map'] = em
    pack['template']['labels_reviewed'] = True
    q = pack['quality_gate']
    q['status'] = 'pass'
    q['eight_consistency']['status'] = 'pass'
    for item in q['eight_consistency']['items']:
        item['status'] = 'pass'
    q['anti_self_admission'] = {'status': 'pass', 'removed': [], 'retained': [], 'note': 'synthetic'}
    q['citation_verification'] = {'status': 'pass', 'citations': [], 'pending': []}
    q['checked_by'] = 'runner-contract-test'
    q['checked_at'] = '2026-12-18T00:00:00+08:00'
    q['evidence_checks'] = {'status': 'warn', 'checked_at': '2026-12-18T00:00:00+08:00', 'delivery_level': 'internal'}
    pack['legal_terms'] = [{'term': '本金', 'source': 'KAI 要件/诉请', 'scope': [], 'min_count': None, 'note': ''}]
    pack['delivery_level'] = 'internal'
    pack['status'] = 'cleaned'
    save(pack_path, pack)
    r = run_utf8([S / 'validate_pack.py', '--pack', pack_path, '--stage', 'clean'])
    must(r.returncode == 0, 'synthetic clean 02 fixture invalid: ' + r.stdout[-1500:])
    return pipe, pack_path


def test_preflight_evidence():
    r = run_utf8([S / 'preflight.py'])
    must(r.returncode == 0, 'preflight from work copy without --skills-root failed: ' + r.stdout[-1200:])
    j = json.loads(r.stdout)
    must(j.get('pass') is True, 'preflight pass missing')
    ev = j.get('evidence') or {}
    must(ev.get('receipts') == 37, 'preflight evidence receipts != 37: ' + str(ev))
    must(ev.get('manifest') is True, 'preflight evidence manifest not checked')
    for rel in ('SKILL.md', 'references/retainer-templates.md', 'references/retainer-review.md', 'references/retainer-templates.json'):
        text = (SKILL / rel).read_text(encoding='utf-8', errors='ignore')
        must('validation/014_legal' not in text, 'stale project path remains in ' + rel)
    must((SKILL / 'references' / 'legal-verification' / '014_legal_receipts' / 'LR-014-001.json').exists(),
         'packaged legal receipt missing')
    print('OK preflight: work-copy default skills-root + 37 packaged receipts + manifest')


def test_no_utf8_env_and_force():
    # run_pipeline S3 with the legacy (gbk) child-output environment
    base = PROJECT / 'tests' / '_work' / 'baseline_e2e' / '工作底稿' / '要素式流水线' / 'handoff.json'
    rc, out, err = run_legacy([S / 'run_pipeline.py', '--pack', base, '--stage', 'S3', '--skills-root', SKILLS_ROOT])
    must(rc == 0, 'run_pipeline S3 under legacy env failed: ' + out[-800:] + err[-800:])
    must('Traceback' not in err and 'Traceback' not in out, 'traceback in legacy runner output')
    rep = json.loads(out)
    must(rep.get('pass') is True, 'legacy S3 pass false')
    step = (rep.get('results') or [{}])[0].get('steps', [{}])[0]
    must(isinstance(step.get('stdout_tail'), str) and isinstance(step.get('stderr_tail'), str),
         'stdout_tail/stderr_tail must be strings (None would crash)')

    # case_pack init under legacy env, then re-enter with --force (P2-8)
    cdir = W / 'case_pack_force'
    if cdir.exists():
        shutil.rmtree(cdir)
    cdir.mkdir(parents=True)
    rc, out, err = run_legacy([S / 'case_pack.py', 'init', '--case-dir', cdir, '--case-name', '重入测试',
                               '--cause', '民间借贷', '--role', '原告', '--force'])
    must(rc == 0, 'case_pack init legacy failed: ' + out[-800:] + err[-800:])
    must('Traceback' not in err, 'case_pack init traceback')
    cp = cdir / '工作底稿' / '要素式流水线' / 'case-pack.json'
    must(cp.exists(), 'case-pack.json missing')
    rc, out, err = run_legacy([S / 'case_pack.py', 'init', '--case-dir', cdir, '--case-name', '重入测试',
                               '--cause', '民间借贷', '--role', '原告', '--force'])
    must(rc == 0, 'case_pack init --force re-entry failed: ' + out[-1200:] + err[-1200:])
    must('Traceback' not in err, 'case_pack re-entry traceback')
    rc, out, err = run_legacy([S / 'case_pack.py', 'validate', '--case-pack', cp, '--stage', 'draft'])
    must('Traceback' not in err, 'case_pack validate legacy traceback: ' + err[-500:])
    v = json.loads(out)
    must(isinstance(v.get('documents'), list) and len(v['documents']) == 1, 'case_pack validate JSON malformed')
    print('OK legacy env (gbk): run_pipeline S3 + case_pack init/--force/validate are structured JSON')


def test_traditional_converter_legacy():
    d = W / 'trad_legacy'
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    text = '原告于2024年3月1日向被告交付借款100000元，被告到期未还。'
    pack = {'mode': 'traditional', 'protected_terms': [], 'legal_terms': [], 'evidence_ledger': {},
            'document': {'format': 'markdown', 'sections': [{'id': 'D1', 'title': '事实与理由', 'raw_text': text,
                                                               'text': text, 'clean_id': 'CL-1'}], 'output_path': ''}}
    pp = d / 'handoff.json'
    save(pp, pack)
    fake = d / 'fake_converter.py'
    fake.write_text("import sys\nfrom docx import Document\nargs = sys.argv[1:]\nmd = args[0]\nout = args[args.index('-o') + 1]\ntext = open(md, encoding='utf-8').read()\ndoc = Document()\ndoc.add_paragraph(text)\ndoc.save(out)\nprint('转换完成：' + out)\n", encoding='utf-8')
    out = d / 'traditional.docx'
    rc, so, se = run_legacy([S / 'traditional_output.py', '--pack', pp, '--output', out, '--kai-converter', fake])
    must(rc == 0, 'traditional_output with kai converter under legacy env failed: ' + so[-800:] + se[-800:])
    must(out.exists(), 'traditional output missing')
    p2 = load(pp)
    must(p2['document']['audit']['status'] == 'pass', 'traditional audit not pass')
    print('OK traditional_output --kai-converter under legacy env (gbk) + audit pass')


def test_fresh_s5_registration():
    pipe, pack_path = build_clean_02(W / 'fresh_02')
    pack = load(pack_path)
    must(not (pack.get('fill') or {}).get('plan_file'), 'fixture unexpectedly has fill.plan_file before registration')
    # Before registration the S5 gate must close (reproduces P0-2).
    r = run_utf8([S / 'validate_pack.py', '--pack', pack_path, '--stage', 'fill_pre'])
    must(r.returncode != 0 and 'fill' in r.stdout, 'fill_pre passed without a registered plan')
    plan_path = pipe / 'fill-plan.json'
    r = run_utf8([S / 'adapter.py', 'fill-plan', '--pack', pack_path, '--copy', 'work.docx',
                  '--output', 'filled.docx', '--out', plan_path, '--update-pack'])
    must(r.returncode == 0, 'adapter fill-plan --update-pack failed: ' + r.stdout[-800:] + r.stderr[-800:])
    pack2 = load(pack_path)
    fill = pack2.get('fill') or {}
    must(fill.get('plan_file') == str(plan_path.resolve()), 'fill.plan_file not registered: ' + str(fill))
    must(fill.get('fill_status') == 'pending' and fill.get('plan_source') == 'adapter', 'fill registration shape wrong')
    must(fill.get('plan_sha256') == sha(plan_path), 'plan_sha256 mismatch')
    r = run_utf8([S / 'validate_pack.py', '--pack', pack_path, '--stage', 'fill_pre'])
    must(r.returncode == 0, 'fill_pre failed after registration: ' + r.stdout[-1200:])
    # --pack is now mandatory (P2-10): omitting it refuses before any write.
    r = run_utf8([S / 'apply_fill_plan.py', '--plan', plan_path])
    must(r.returncode != 0 and '--pack' in (r.stdout + r.stderr), 'apply_fill_plan ran without --pack')
    r = run_utf8([S / 'run_pipeline.py', '--pack', pack_path, '--stage', 'S5', '--skills-root', SKILLS_ROOT])
    must(r.returncode == 0, 'run_pipeline S5 on fresh adapter pack failed: ' + r.stdout[-1500:] + r.stderr[-1500:])
    rep = json.loads(r.stdout)
    must(rep.get('pass') is True, 'run_pipeline S5 pass false')
    r = run_utf8([S / 'validate_pack.py', '--pack', pack_path, '--stage', 'filled'])
    must(r.returncode == 0, 'validate filled after fresh S5 failed: ' + r.stdout[-1200:])
    p3 = load(pack_path)
    must(p3['fill'].get('fill_status') == 'pass' and p3['fill'].get('plan_sha256') == sha(plan_path),
         'apply did not preserve plan metadata/pass state')
    print('OK fresh 02: adapter fill-plan --update-pack -> fill_pre -> run_pipeline S5 -> filled; --pack required')
    return pipe, pack_path


def test_party_info_hard_fail(pipe, pack_path):
    bad = load(pack_path)
    bad['party_info'] = {'parties': [{'role': '原告', 'kind': 'natural', 'gender': '未知'}]}
    badp = pipe / 'handoff_bad_party.json'
    save(badp, bad)
    before = sha(badp)
    badplan = pipe / 'bad-party-plan.json'
    if badplan.exists(): badplan.unlink()
    r = run_utf8([S / 'adapter.py', 'fill-plan', '--pack', badp, '--out', badplan, '--copy', 'work_bad.docx',
                  '--output', 'filled_bad.docx', '--update-pack'])
    must(r.returncode != 0, 'invalid party_info was accepted with exit 0')
    must(not badplan.exists(), 'invalid party_info wrote a plan file')
    must(sha(badp) == before, 'invalid party_info changed the pack')
    must(('fill-plan' in (r.stdout + r.stderr)) and ('gender' in (r.stdout + r.stderr)),
         'party_info error text missing: ' + (r.stdout + r.stderr)[-500:])
    print('OK invalid party_info: non-zero exit, no plan written, pack unchanged')


def test_final_gate_transaction():
    src = PROJECT / 'tests' / '_work' / 'baseline_e2e' / '工作底稿' / '要素式流水线'
    d = W / 'final_fail' / 'pipe'
    if d.parent.exists(): shutil.rmtree(d.parent)
    d.parent.mkdir(parents=True)
    shutil.copytree(src, d)
    pp = d / 'handoff.json'
    must((d / 'gate-receipt.json').exists(), 'baseline should have a formal receipt before the failure test')
    p = load(pp)
    p['delivery_level'] = 'filing'   # evidence_checks is warn -> final must fail
    save(pp, p)
    r = run_utf8([S / 'run_pipeline.py', '--pack', pp, '--stage', 'S6', '--finalize', '--skills-root', SKILLS_ROOT])
    must(r.returncode != 0, 'finalize with filing+evidence warn unexpectedly passed')
    rep = json.loads(r.stdout)
    must(rep.get('pass') is False, 'runner report pass should be false')
    p2 = load(pp)
    must(p2.get('status') == 'blocked', 'failed finalize left status=' + str(p2.get('status')))
    must((p2.get('delivery') or {}).get('ready') is False, 'failed finalize left delivery.ready true')
    must((p2.get('final_gate') or {}).get('status') == 'fail' and (p2.get('final_gate') or {}).get('errors'),
         'final_gate failure detail missing')
    must(not (d / 'gate-receipt.json').exists(), 'failed finalize left a formal gate-receipt.json')
    must((d / 'gate-receipt.failed.json').exists(), 'gate-receipt.failed.json missing')
    must(list(d.glob('gate-receipt.superseded-*.json')), 'old formal receipt was not archived as superseded')
    fed = load(d / 'gate-receipt.failed.json')
    must(fed.get('pass') is False and fed.get('errors'), 'failed receipt content wrong')
    must(not list(d.glob('.handoff.final-candidate.*')) and not list(d.glob('.gate-receipt.final-candidate.*')),
         'candidate temp files leaked after failure')
    # fix the condition and re-finalize: blocked -> verified, new formal receipt generated
    p2['delivery_level'] = 'internal'
    save(pp, p2)
    r = run_utf8([S / 'run_pipeline.py', '--pack', pp, '--stage', 'S6', '--finalize', '--skills-root', SKILLS_ROOT])
    must(r.returncode == 0, 'finalize after fix failed: ' + r.stdout[-1500:] + r.stderr[-1500:])
    p3 = load(pp)
    must(p3.get('status') == 'verified' and (p3.get('delivery') or {}).get('ready') is True, 'recovery did not verify')
    must('final_gate' not in p3, 'stale final_gate left on verified pack')
    must((d / 'gate-receipt.json').exists() and load(d / 'gate-receipt.json').get('pass') is True,
         'formal receipt missing after recovery')
    must(not (d / 'gate-receipt.failed.json').exists(), 'failed receipt still current after recovery')
    print('OK S6 finalize failure: blocked/ready=false/no formal receipt/failed+superseded; recovery verifies')

    # Direct validate_pack final failure also must not write a formal receipt.
    d2 = W / 'direct_fail' / 'pipe'
    if d2.parent.exists(): shutil.rmtree(d2.parent)
    d2.parent.mkdir(parents=True)
    shutil.copytree(src, d2)
    pp2 = d2 / 'handoff.json'
    q = load(pp2)
    q['delivery_level'] = 'filing'
    save(pp2, q)
    go = d2 / 'gate-receipt.json'
    before_receipt = sha(go)
    r = run_utf8([S / 'validate_pack.py', '--pack', pp2, '--stage', 'final', '--out', go])
    must(r.returncode != 0, 'direct validate final with filing+warn passed')
    must(not go.exists(), 'direct validate final failure wrote the formal receipt path')
    must((d2 / 'gate-receipt.failed.json').exists(), 'direct validate final failure did not write failed report')
    must(list(d2.glob('gate-receipt.superseded-*.json')), 'direct validate failure did not archive old receipt')
    res = json.loads(r.stdout)
    must('receipt' not in res, 'failed validation result must not carry a receipt')
    print('OK direct validate_pack final failure: no formal receipt, failed report + old receipt superseded')


def main():
    if W.exists(): shutil.rmtree(W)
    W.mkdir(parents=True)
    # Fresh baseline e2e is the fixture for legacy-env and final-gate tests.
    r = run_utf8([PROJECT / 'tests' / 'baseline_e2e.py'])
    must(r.returncode == 0, 'baseline_e2e failed before contract tests: ' + r.stdout[-1200:] + r.stderr[-1200:])
    test_preflight_evidence()
    test_no_utf8_env_and_force()
    test_traditional_converter_legacy()
    pipe, pack_path = test_fresh_s5_registration()
    test_party_info_hard_fail(pipe, pack_path)
    test_final_gate_transaction()
    print('ALL RUNNER CONTRACT TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())
