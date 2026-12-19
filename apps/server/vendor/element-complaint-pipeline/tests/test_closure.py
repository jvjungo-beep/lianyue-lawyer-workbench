#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Engineering-closure tests: snapshot/rollback, traditional wrapper, redaction,
case-level pack, S0-S6 runner. Synthetic data only, all under tests/_work."""
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
S = SKILL / 'scripts'
W = PROJECT / 'tests' / '_work' / 'closure'
SKILLS_ROOT = PROJECT / 'tests' / 'fixtures' / 'source-skills'


def run(args, expect=None):
    r = subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True, text=True, encoding='utf-8', errors='replace')
    if expect is not None and (r.returncode == 0) != (expect == 0):
        print('UNEXPECTED EXIT', r.returncode, 'expected', expect)
        print(r.stdout[-2500:]); print(r.stderr[-2500:])
        raise SystemExit(1)
    return r


def write(p, text):
    Path(p).parent.mkdir(parents=True, exist_ok=True)
    Path(p).write_text(text, encoding='utf-8')


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def test_writeback_snapshot():
    d = W / 'writeback'; d.mkdir(parents=True, exist_ok=True)
    pack_path = d / 'handoff.json'; draft = d / 'draft.md'; record = d / 'record.json'
    write(pack_path, json.dumps({
        'mode': 'element', 'protected_terms': [], 'legal_terms': [], 'evidence_ledger': {},
        'element_map': [{'id': 'EM-001', 'content_type': 'prose', 'status': 'filled',
                         'raw_value': '原文', 'value': '原文', 'clean_id': None}],
        'clean_records': [],
    }, ensure_ascii=False))
    write(draft, '原文')
    write(record, json.dumps({
        'id': 'CL-1', 'target': 'element_map[EM-001].value', 'original': '原文', 'cleaned': '改文',
        'confirmed': True, 'confirmed_by': 'user', 'confirmed_at': '2026-12-17T16:00:00+08:00',
        'protected_tokens': {'unchanged': True}, 'legal_terms': {'pass': True},
        'semantic_review': {'confirmed': True},
    }, ensure_ascii=False))
    r = run([S/'write_back.py', '--pack', pack_path, '--record', record, '--kai-draft', draft], expect=0)
    info = json.loads(r.stdout)
    snap = Path(info['snapshot_dir'])
    assert (snap / 'manifest.json').exists()
    assert (draft.read_text(encoding='utf-8') == '改文')
    p = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    assert p['element_map'][0]['value'] == '改文'
    assert p.get('writeback_history')
    run([S/'rollback_write.py', '--snapshot', snap], expect=0)
    assert draft.read_text(encoding='utf-8') == '原文'
    p2 = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    assert p2['element_map'][0]['value'] == '原文'
    print('OK write_back snapshot + rollback')


def test_traditional_wrapper():
    d = W / 'traditional'; d.mkdir(parents=True, exist_ok=True)
    pack_path = d / 'handoff.json'
    text = '原告于2024年3月1日向被告交付借款100,000元，被告到期未还。'
    write(pack_path, json.dumps({
        'mode': 'traditional', 'protected_terms': [], 'legal_terms': [], 'evidence_ledger': {},
        'document': {'format': 'markdown', 'sections': [{'id': 'D1', 'title': '事实与理由', 'raw_text': text, 'text': text, 'clean_id': 'CL-1'}], 'output_path': ''},
    }, ensure_ascii=False))
    out = d / 'traditional.docx'
    run([S/'traditional_output.py', '--pack', pack_path, '--output', out], expect=0)
    assert out.exists()
    p = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    assert p['document']['audit']['status'] == 'pass'
    assert p['document']['output_path'] == str(out.resolve())
    print('OK traditional wrapper: docx + audit pass')


def test_redaction():
    d = W / 'redact'; d.mkdir(parents=True, exist_ok=True)
    pack_path = d / 'handoff.json'
    sensitive = '原告张三，身份证号110105199001011234，电话13800138000，邮箱zhang@example.com，借款100,000元。'
    pack = {
        'mode': 'element', 'protected_terms': ['张三', '100,000元'], 'legal_terms': [], 'evidence_ledger': {},
        'element_map': [{'id': 'EM-001', 'content_type': 'prose', 'status': 'filled', 'raw_value': sensitive, 'value': sensitive}],
        'case': {'name': '张三诉某公司案'},
    }
    write(pack_path, json.dumps(pack, ensure_ascii=False))
    from docx import Document
    doc = Document(); doc.add_paragraph(sensitive); src_docx = d / 'source.docx'; doc.save(str(src_docx))
    before = sha(pack_path)
    out_dir = d / 'export'
    r = run([S/'redact_export.py', '--pack', pack_path, '--docx', src_docx, '--out-dir', out_dir], expect=0)
    rep = json.loads((out_dir / 'handoff-redaction-report.json').read_text(encoding='utf-8-sig'))
    assert rep['residual_check']['passed'] is True
    red_json = (out_dir / 'handoff-redacted.json').read_text(encoding='utf-8')
    for token in ('张三', '110105199001011234', '13800138000', 'zhang@example.com', '100,000元'):
        assert token not in red_json, token
    assert '张三' not in json.dumps(rep, ensure_ascii=False)
    from docx import Document
    red_doc = Document(str(out_dir / 'source-redacted.docx'))
    red_text = '\n'.join(p.text for p in red_doc.paragraphs)
    for token in ('张三', '110105199001011234', '13800138000', 'zhang@example.com', '100,000元'):
        assert token not in red_text, token
    assert sha(pack_path) == before
    assert rep['retention']['originals_retained'] is True
    print('OK redacted export (json + docx) + retention report; originals unchanged')


def test_case_pack():
    d = W / 'case_pack'
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    run([S/'case_pack.py', 'init', '--case-dir', d, '--case-name', '案件包测试', '--cause', '民间借贷', '--role', '原告', '--force'], expect=0)
    cp_path = d / '工作底稿' / '要素式流水线' / 'case-pack.json'
    cp = json.loads(cp_path.read_text(encoding='utf-8-sig'))
    assert len(cp['documents']) == 1
    # shared terms copied into a newly added document
    cp['shared']['legal_terms'] = [{'term': '借款本金', 'source': 'KAI'} ]
    cp['shared']['protected_terms'] = ['张三', '100,000元']
    write(cp_path, json.dumps(cp, ensure_ascii=False, indent=2))
    run([S/'case_pack.py', 'add-document', '--case-pack', cp_path, '--document-type', '民事答辩状', '--mode', 'traditional'], expect=0)
    cp = json.loads(cp_path.read_text(encoding='utf-8-sig'))
    assert len(cp['documents']) == 2
    doc2 = cp_path.parent / cp['documents'][1]['handoff_file']
    p2 = json.loads(doc2.read_text(encoding='utf-8-sig'))
    assert p2['legal_terms'] == cp['shared']['legal_terms']
    assert p2['protected_terms'] == cp['shared']['protected_terms']
    r = run([S/'case_pack.py', 'validate', '--case-pack', cp_path, '--stage', 'draft', '--out', d / 'validate.json'], expect=1)
    report = json.loads((d / 'validate.json').read_text(encoding='utf-8-sig'))
    assert len(report['documents']) == 2 and report['pass'] is False
    print('OK case-level pack: init/add-document/shared sync/aggregate validation')


def test_runner():
    # Build a valid full document handoff using the baseline e2e fixture, then run stages.
    run([PROJECT / 'tests' / 'baseline_e2e.py'], expect=0)
    pack = PROJECT / 'tests' / '_work' / 'baseline_e2e' / '工作底稿' / '要素式流水线' / 'handoff.json'
    for stage in ('S0', 'S1', 'S2', 'S3', 'S4'):
        r = run([S/'run_pipeline.py', '--pack', pack, '--stage', stage, '--skills-root', SKILLS_ROOT], expect=0)
        assert json.loads(r.stdout)['pass'] is True
    r = run([S/'run_pipeline.py', '--pack', pack, '--stage', 'S5', '--skills-root', SKILLS_ROOT], expect=0)
    assert json.loads(r.stdout)['pass'] is True
    r = run([S/'run_pipeline.py', '--pack', pack, '--stage', 'S6', '--skills-root', SKILLS_ROOT, '--finalize'], expect=0)
    rep = json.loads(r.stdout)
    assert rep['pass'] is True and rep['results'][0]['pass'] is True
    final = json.loads(pack.read_text(encoding='utf-8-sig'))
    assert final['status'] == 'verified'
    print('OK S0-S6 runner (single document, finalize)')


def main():
    if W.exists(): shutil.rmtree(W)
    W.mkdir(parents=True)
    test_writeback_snapshot()
    test_traditional_wrapper()
    test_redaction()
    test_case_pack()
    test_runner()
    print('ALL CLOSURE TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())
