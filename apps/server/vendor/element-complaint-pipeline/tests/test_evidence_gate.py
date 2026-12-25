#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Evidence gate tests: citations, evidence ids, amounts, dates, levels.

Uses synthetic data under tests/_work/evidence_gate; no real case data.
"""
import copy
import hashlib
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
sys.path.insert(0, str(SKILL / 'scripts'))
import evidence_gate
import validate_pack

WORK = PROJECT / 'tests' / '_work' / 'evidence_gate'
TEXT = (
    '2024年3月1日，原告与被告签订《借款合同》，约定借款本金100,000元，年利率4.2%。'
    '依据《中华人民共和国民法典》第六百七十五条，被告应返还借款。证据1-1《借款合同》证明。'
)


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def base_pack():
    return {
        'mode': 'element',
        'case': {'case_dir': str(WORK)},
        'delivery_level': 'internal',
        'element_map': [{'id': 'EM-001', 'content_type': 'prose', 'status': 'filled', 'value': TEXT}],
        'quality_gate': {
            'citation_verification': {
                'status': 'pass',
                'citations': [{
                    'id': 'C1', 'text': '《中华人民共和国民法典》第六百七十五条',
                    'source': '元典', 'verified': True,
                    'verified_at': '2026-12-17T15:00:00+08:00',
                    'receipt_file': 'evidence/citation-C1.txt',
                    'receipt_hash': sha(WORK / 'evidence' / 'citation-C1.txt'),
                }],
                'pending': [],
            }
        },
        'evidence_ledger': {
            'evidence_catalog': [{
                'id': '证据1-1', 'name': '《借款合同》',
                'source_file': 'evidence/借款合同.txt',
                'sha256': sha(WORK / 'evidence' / '借款合同.txt'),
            }],
            'amount_ledger': [
                {'id': 'AMT-1', 'label': '借款本金', 'value': '100000', 'unit': '元', 'kind': 'amount', 'source': '借款合同'},
                {'id': 'RATE-1', 'label': '年利率', 'value': '4.2', 'unit': '%', 'kind': 'rate', 'source': '借款合同'},
            ],
            'amount_total': {'label': '标的总额', 'value': '100000', 'unit': '元', 'components': ['AMT-1'], 'source': '计算表'},
            'date_ledger': [
                {'id': 'DATE-1', 'value': '2024-03-01', 'meaning': '合同签订日', 'source': '借款合同'},
            ],
            'chronology': ['DATE-1'],
        },
    }


def expect_status(name, pack, want):
    res = evidence_gate.check_pack(pack)
    if res['status'] != want:
        raise AssertionError(f'{name}: want {want}, got {res["status"]}; failures={res["failures"]}; warnings={res["warnings"]}')
    print(f'OK {name}: {res["status"]}')


def main():
    (WORK / 'evidence').mkdir(parents=True, exist_ok=True)
    (WORK / 'evidence' / 'citation-C1.txt').write_text('元典核验：根据《中华人民共和国民法典》第六百七十五条，借款人应当按照约定期限返还借款。', encoding='utf-8')
    (WORK / 'evidence' / '借款合同.txt').write_text('借款合同（测试数据）', encoding='utf-8')
    base = base_pack()
    expect_status('base pass', copy.deepcopy(base), 'pass')

    p = copy.deepcopy(base); p['evidence_ledger']['evidence_catalog'] = []
    expect_status('missing evidence catalog', p, 'fail')
    p = copy.deepcopy(base); p['evidence_ledger']['amount_total']['value'] = '99999'
    expect_status('total mismatch', p, 'fail')
    p = copy.deepcopy(base); p['quality_gate']['citation_verification']['citations'][0]['verified'] = False
    expect_status('citation not verified', p, 'fail')
    p = copy.deepcopy(base); p['evidence_ledger']['date_ledger'] = []
    expect_status('missing date ledger', p, 'fail')
    p = copy.deepcopy(base); del p['quality_gate']['citation_verification']['citations'][0]['receipt_file']
    expect_status('missing receipt (warn)', p, 'warn')
    p = copy.deepcopy(base); p['evidence_ledger']['evidence_catalog'][0].pop('source_file')
    expect_status('missing evidence source (warn)', p, 'warn')
    p = copy.deepcopy(base); p['evidence_ledger']['amount_ledger'] = []
    expect_status('amount not in ledger', p, 'fail')

    # delivery level: check_evidence (filing requires pass; review/internal allow warn)
    for level, evstatus, want_ok in (
        ('internal', 'warn', True), ('review', 'warn', True), ('filing', 'warn', False), ('filing', 'pass', True),
    ):
        pack = {'delivery_level': level, 'quality_gate': {'evidence_checks': {
            'status': evstatus, 'checked_at': '2026-12-17T15:00:00+08:00', 'delivery_level': level}}}
        errors = []
        validate_pack.check_evidence(pack, errors, 'final')
        if (not errors) != want_ok:
            raise AssertionError(f'level {level}/{evstatus}: unexpected errors {errors}')
        print(f'OK level {level}/{evstatus}: ok={not errors}')

    # open-gap policy by delivery level (monkeypatch postfill audit)
    orig = validate_pack.postfill_audit.audit_element
    validate_pack.postfill_audit.audit_element = lambda pack, out: {'status': 'pass'}
    try:
        out = WORK / 'dummy-final.txt'
        out.write_text('dummy', encoding='utf-8')
        for level, want_ok in (('internal', True), ('review', False), ('filing', False)):
            pack = {
                'mode': 'element', 'delivery_level': level, 'status': 'verified',
                'quality_gate': {'evidence_checks': {'status': 'warn', 'checked_at': 'x', 'delivery_level': level}},
                'gaps': [{'id': 'G1', 'status': 'open', 'element_ids': []}],
                'delivery': {'ready': True, 'humanizer_gate': True, 'output_path': str(out),
                             'gaps_acknowledged': True, 'acknowledged_gaps': ['G1']},
                'template': {},
            }
            errors = []
            validate_pack.check_delivery(pack, errors, 'final')
            if (not errors) != want_ok:
                raise AssertionError(f'open gap level {level}: errors={errors}')
            print(f'OK open-gap level {level}: ok={not errors}')
    finally:
        validate_pack.postfill_audit.audit_element = orig

    # receipt separation
    rec = validate_pack.build_receipt({
        'delivery_level': 'internal', 'mode': 'element',
        'quality_gate': {'evidence_checks': {'status': 'pass'}, 'eight_consistency': {'status': 'pass'},
                         'anti_self_admission': {'status': 'pass'}, 'citation_verification': {'status': 'pass'},
                         'checked_by': 'lawyer', 'checked_at': 't'},
        'element_map': [{'id': 'EM-001', 'content_type': 'prose', 'status': 'filled', 'value': 'x', 'clean_id': 'CL-1'}],
        'clean_records': [{'protected_tokens': {'unchanged': True}}],
        'template': {'file': 't', 'sha256': 's'}, 'fill': {'token_check': {'status': 'pass'}},
        'delivery': {'ready': True},
    }, {'status': 'pass'})
    assert 'machine_evidence' in rec and 'lawyer_judgment' in rec
    assert rec['machine_evidence']['evidence_checks']['status'] == 'pass'
    print('OK receipt separates machine_evidence and lawyer_judgment')
    print('ALL EVIDENCE GATE TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())