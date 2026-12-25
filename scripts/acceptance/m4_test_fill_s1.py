#!/usr/bin/env python3
"""M4 acceptance helper: use synthetic parameters to turn S1's six skipped
rule findings into reviewed, executable revisions.

TEST ONLY.  Every party name, identifier, price, date and clause value in this
script is invented for an isolated acceptance run.  The public source sample is
never modified; a clearly marked synthetic input copy and outputs are written
to the caller-provided temporary directory.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from copy import deepcopy
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = REPO_ROOT / 'skills' / 'contract-review-3.4.1' / 'scripts'
sys.path.insert(0, str(SCRIPTS))

from docx import Document  # noqa: E402
from document_model import docx_blocks, file_hash, text_hash  # noqa: E402
from file_parser import parse_any_file  # noqa: E402
from risk_engine import analyze  # noqa: E402
from revision_plan import build_revision_plan, validate_plan  # noqa: E402
from docx_redliner import emit_versions  # noqa: E402
from privacy import sanitize  # noqa: E402
from report_writer import render_markdown  # noqa: E402
from safe_io import write_text  # noqa: E402
from rules import _build_rules  # noqa: E402
from legal_sources import legal_status  # noqa: E402

S1_SHA256 = '43ec7f4d03ba5a0c92cacc30bc534112ba0eb85f8475c06d0c21e04ae88053e4'
SIX_TARGETS = [
    'breach_vague', 'unlimited_liability', 'payment_vague',
    'confidentiality_missing', 'duration_missing', 'assignment_restriction',
]
TEST_PARAMETERS = {
    'seller': '测试卖方甲（虚构主体）',
    'seller_id': 'TEST-SELLER-0001',
    'buyer': '测试买方乙（虚构主体）',
    'buyer_id': 'TEST-BUYER-0002',
    'item_model': 'TEST-MODEL-01',
    'price_yuan': '12000.00',
    'price_upper_cn': '壹万贰仟元整',
    'sign_date': '2026-12-22',
    'delivery_date': '2026-12-22',
    'payment_days_after_acceptance': 3,
    'invoice_days_after_payment': 3,
    'late_rate_per_day': '0.05%',
    'late_cap_ratio': '10%',
    'confidentiality_years_after_termination': 3,
    'purpose': 'synthetic acceptance test only; not a real transaction or legal opinion',
}


def _fill_source(source: Path, target: Path) -> None:
    doc = Document(source)
    replacements = {
        0: '买卖合同（二手物品）——测试填充稿（非真实交易）',
        1: '售方(甲方)：测试卖方甲（虚构主体）',
        2: '证件号码：TEST-SELLER-0001（测试数据）',
        3: '购方(乙方)：测试买方乙（虚构主体）',
        4: '证件号码：TEST-BUYER-0002（测试数据）',
        5: '甲、乙双方在公平、公正的原则下，经商议甲方自愿现将型号TEST-MODEL-01的测试标的物转让给乙方，协议如下：',
        6: '第一条：该物品型号为TEST-MODEL-01；颜色：测试黑；成色：九成新（测试数据）。',
        7: '第二条：该物品质量：该物品于2025年6月1日购买，因双方交易物品为二手物品，故双方签订协议时均对此物品状况表示认同（测试数据）。',
        8: '第三条：物品价格：经双方协商该测试标的物的转让价为人民币￥12,000.00元（大写人民币壹万贰仟元整）。',
        11: '2、甲方向乙方转让物品时向买受人提供正常有效的二代本人身份证件，并留存一份复印件；同时说明TEST-MODEL-01的现状，包括有无任何缺陷、毛病，是否维修过、维修过哪里、在哪里维修过等。',
        12: '3、乙方在购买时应认真检查甲方所提供的本人证件、物品手续是否齐全，并且应对所购物品的功能及外观进行认真检查、确认。乙方在购买该TEST-MODEL-01合同生效后，享有其完全自主支配权。',
        16: '第七条：解决合同纠纷的方式：双方友好协商，协商不成可向合同履行地人民法院起诉，提起补偿或赔偿。',
        18: '第九条：合同文本：本合同一式贰份，双方各执壹份。',
        20: '甲方：测试卖方甲（签名）',
        21: '2026年12月22日',
        22: '乙方：测试买方乙（签名）',
        23: '2026年12月22日',
    }
    for index, value in replacements.items():
        paragraph = doc.paragraphs[index]
        if paragraph.runs:
            paragraph.runs[0].text = value
            for run in paragraph.runs[1:]:
                run.text = ''
        else:
            paragraph.add_run(value)
    doc.save(target)


def _location(text: str, needle: str) -> dict:
    start = text.index(needle)
    end = start + len(needle)
    return {'start': start, 'end': end, 'text_hash': text_hash(needle)}


REVISIONS = {
    'breach_vague': (
        '本合同签订后，任何一方迟延交付或迟延付款的，每逾期一日按逾期部分对应金额的0.05%向守约方支付违约金；'
        '其中卖方迟延交付的基数为合同总价款人民币12,000元，买方迟延付款的基数为逾期未付款金额，'
        '累计不超过对应基数的10%。一方有其他违约行为的，应赔偿守约方因此遭受的实际损失及合理维权费用。'
    ),
    'unlimited_liability': (
        '任何一方因违约承担的赔偿责任，以本合同总价款人民币12,000元为上限，且不包括间接损失、预期利润损失；'
        '但造成对方人身损害、因故意或重大过失造成对方财产损失、违反保密或知识产权义务的，不适用前述责任限制。'
    ),
    'payment_vague': (
        '第五条：结算方式：乙方应于2026年12月22日验收TEST-MODEL-01合格后3个工作日内，'
        '一次性向甲方书面指定的收款账户支付全部价款人民币12,000元（大写：壹万贰仟元整）；'
        '甲方应于收款后3个工作日内向乙方开具等额合法发票。'
    ),
    'confidentiality_missing': (
        '双方对本合同内容及履约中知悉的对方商业秘密、交易信息承担保密义务，'
        '保密期限自本合同生效之日起至合同终止后3年止；依法应披露、已合法公开或一方独立取得的信息除外。'
    ),
    'duration_missing': (
        '本合同自双方签字之日起生效，至双方全部义务履行完毕之日终止。'
        '甲方应于2026年12月22日完成TEST-MODEL-01的交付；乙方按本合同第五条约定付款。'
    ),
    'assignment_restriction': (
        '未经对方事先书面同意，任何一方不得将本合同项下的权利或义务全部或部分转让给第三人；'
        '但一方因合并、分立等法定承继，或依法行使债权转让权利的除外。受让方应承继转让方在本合同项下的相应义务。'
    ),
}


def _reviewed_result(filled: Path):
    text = parse_any_file(str(filled))
    result = analyze(text, my_role='甲方', mode='full-fix', filename=filled.name)
    result['test_fill'] = {
        'synthetic': True,
        'purpose': TEST_PARAMETERS['purpose'],
        'parameters': deepcopy(TEST_PARAMETERS),
        'source_sha256': file_hash(filled),
    }
    risks = {risk['id']: risk for risk in result['risks']}
    injected = []
    if 'duration_missing' not in risks:
        # The rule treats any yyyy-mm date as a term.  Once the synthetic
        # signature date is filled it stops flagging, even though no delivery
        # deadline was agreed.  The reviewed test plan therefore restores the
        # originally raised gap explicitly and records that test-only step.
        rule = next(x for x in _build_rules() if x['id'] == 'duration_missing')
        legal = legal_status(rule['legal_basis'])
        risks['duration_missing'] = {
            'id': 'duration_missing', 'category': rule['name'], 'severity': rule['severity'],
            'matched': ['测试填充签字日期后旧规则误认为已有期限，但双方未约定交付/履行截止日'],
            'anchors': [], 'evidence_locations': [], 'missing': True, 'manual_only': False,
            'recommendation': rule['recommendation'], 'legal_basis': legal['display'],
            'legal_review': legal, 'clause': rule.get('clause', []),
            'fix_scope': 'in', 'status': 'proposed', 'test_only_restored_gap': True,
        }
        result['risks'].append(risks['duration_missing'])
        result['total_risks'] = len(result['risks'])
        result['medium'] = sum(x['severity'] == 'medium' for x in result['risks'])
        injected.append('duration_missing')
    result['test_fill']['restored_review_gaps'] = injected

    # Replace only the genuinely defective sentence for each overlapping hit.
    risks['breach_vague']['evidence_locations'] = [
        _location(text, '本合同签订后，任何一方违约，都应当承担违约金____________元。')
    ]
    risks['unlimited_liability']['evidence_locations'] = [
        _location(text, '若违约金不足以弥补守约方损失的，违约方应当赔偿给守约方造成的一切损失(包括直接损失、可得利益损失及主张权利的费用等)。')
    ]
    # The purchase preamble uses “转让” for goods, not assignment of contract
    # rights.  For this synthetic writeback exercise, record a reviewed
    # anti-assignment clause as a new term instead of replacing sale clauses.
    risks['assignment_restriction']['evidence_locations'] = []
    risks['assignment_restriction']['missing'] = True

    active_targets = [rid for rid in SIX_TARGETS if rid in risks]
    for rid, revised in REVISIONS.items():
        if rid not in active_targets:
            continue
        risk = risks[rid]
        risk['revised'] = revised
        risk['revision_source'] = {
            'kind': 'test_parameters_synthetic',
            'version': 's1-test-fill-1',
            'clause_ids': [],
            'text_sha256': text_hash(revised),
            'parameters': deepcopy(TEST_PARAMETERS),
        }
        risk['standard_clauses'] = []
        risk['manual_only'] = False
        risk['recommendation'] = '按合成测试参数形成的完整拟修订（仅测试，不是法律意见）；需逐项复核。'
        risk['status'] = 'proposed'

    base = build_revision_plan(str(filled), result)
    merged = deepcopy(base)
    for entry in merged['entries']:
        if entry['status'] == 'ready':
            entry['reviewed'] = True
        if entry['risk_id'] in set(active_targets):
            revised = entry['revised']
            if not revised.strip() or re.search(r'【[^】]*】|_{2,}', revised):
                raise ValueError(f'test revision still has pending field: {entry["risk_id"]}')
            entry['status'] = 'ready'
            entry['reviewed'] = True
            entry['reasons'] = []
    validated = validate_plan(str(filled), result, merged)
    return result, validated, base


def main() -> int:
    parser = argparse.ArgumentParser(description='S1 synthetic-parameter writeback acceptance helper')
    parser.add_argument('--source', required=True, type=Path, help='original public S1 sample DOCX')
    parser.add_argument('--out-dir', required=True, type=Path, help='new/empty temporary output directory')
    args = parser.parse_args()
    source = args.source.resolve()
    out = args.out_dir.resolve()
    if file_hash(source) != S1_SHA256:
        raise SystemExit('输入不是登记的原公开样本 S1，拒绝执行测试（不修改原件）')
    out.mkdir(parents=True, exist_ok=True)
    filled = out / 'S1_测试填充版_二手物品买卖合同.docx'
    if filled.exists():
        raise SystemExit('输出目录已有测试填充稿；请使用新的临时输出目录，避免覆盖')
    _fill_source(source, filled)
    if file_hash(source) != S1_SHA256:
        raise SystemExit('原公开样本在生成测试填充稿期间发生变化，停止')

    result, plan, base = _reviewed_result(filled)
    plan_path = out / 'S1_测试已核对修订计划_脱敏.json'
    plan_text = json.dumps(plan, ensure_ascii=False, indent=2).replace(str(REPO_ROOT) + '/', '')
    write_text(plan_path, plan_text, [filled])

    emitted = emit_versions(str(filled), result, str(out), plan)
    result['emitted'] = emitted
    report_md = out / 'S1_测试修订报告.md'
    write_text(report_md, render_markdown(result), [filled])

    by_id = {x['risk_id']: x for x in plan['entries']}
    active = [rid for rid in SIX_TARGETS if rid in by_id]
    cleared_by_input = [rid for rid in SIX_TARGETS if rid not in by_id]
    finalized = {}
    for rid in active:
        entry = by_id.get(rid)
        if entry is None:
            raise SystemExit(f'缺少目标条目 {rid}')
        finalized[rid] = {
            'status': entry['status'],
            'reviewed': entry.get('reviewed'),
            'has_placeholder': bool(re.search(r'【[^】]*】|_{2,}', entry.get('revised', ''))),
            'action': entry['edits'][0]['action'],
            'revised': entry['revised'],
        }

    # Read back outputs and verify key user-visible assertions.
    from docx import Document
    redline_path = emitted['redline']['path']
    clean_path = emitted['clean']['path']
    clean_text = parse_any_file(clean_path)
    redline_text = parse_any_file(redline_path)
    remaining_placeholders = re.findall(r'【[^】]*】|_{3,}', clean_text)
    clauses_present = {rid: item['revised'] in clean_text for rid, item in finalized.items()}
    signature_index = clean_text.index('甲方：测试卖方甲（签名）')
    all_appended_before_signature = all(
        clean_text.find(item['revised']) < signature_index
        for item in finalized.values() if item['action'] == 'append'
    )
    summary = {
        'synthetic': True,
        'restored_review_gaps': result.get('test_fill', {}).get('restored_review_gaps', []),
        'source_sha256': file_hash(source),
        'filled_source_sha256': file_hash(filled),
        'reviews': [
            {'id': rv['id'], 'grade': rv['grade'], 'findings': [f['title'] for f in rv['findings']]}
            for rv in result.get('clause_reviews', [])
        ],
        'base_plan_statuses': {e['risk_id']: {'status': e['status'], 'reasons': e['reasons']} for e in base['entries'] if e['risk_id'] in SIX_TARGETS},
        'cleared_before_write': cleared_by_input,
        'finalized_six': finalized,
        'emitted': {
            'redline': {k: emitted['redline'][k] for k in ('applied', 'appended', 'readback_verified', 'compatibility')},
            'clean': {k: emitted['clean'][k] for k in ('applied', 'appended', 'readback_verified', 'compatibility')},
        },
        'checks': {
            'no_placeholders_in_clean_text': remaining_placeholders == [],
            'all_written_revisions_present': all(clauses_present.values()),
            'clauses_present': clauses_present,
            'all_original_six_accounted': sorted(active + cleared_by_input) == sorted(SIX_TARGETS),
            'no_skipped_outputs': emitted['redline']['skipped'] == [] and emitted['clean']['skipped'] == [],
            'clean_matches_redline_final_text': clean_text == redline_text,
            'all_appended_before_signature': all_appended_before_signature,
            'source_unchanged': bool(source.is_file() and file_hash(source) == S1_SHA256),
        },
        'sha256': {'redline': file_hash(redline_path), 'clean': file_hash(clean_path), 'plan': file_hash(plan_path), 'report': file_hash(report_md)},
        'files': {'filled_source': filled.name, 'plan': plan_path.name, 'report': report_md.name, 'redline': Path(redline_path).name, 'clean': Path(clean_path).name},
    }
    summary_path = out / 'S1_测试写回摘要.json'
    write_text(summary_path, json.dumps(sanitize(summary), ensure_ascii=False, indent=2), [filled])
    print(json.dumps({'summary': str(summary_path), 'checks': summary['checks'], 'emitted': summary['emitted']}, ensure_ascii=False))
    return 0 if all(summary['checks'].values()) else 1


if __name__ == '__main__':
    raise SystemExit(main())
