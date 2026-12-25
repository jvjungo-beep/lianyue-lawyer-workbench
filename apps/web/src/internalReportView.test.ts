import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InternalReportView } from './components/InternalReportView';

test('InternalReportView 渲染人类可读内部报告：合同地图、发现、拟修订条款、复核与追问', () => {
  const data: Record<string, unknown> = {
    review_protocol_version: 'llm-review/1.3',
    reviewed_at: '2026-12-22T12:00:00',
    role: '乙方',
    review_mode: 'full-fix',
    effective_scale: 'standard',
    source_file_sha256: 'a'.repeat(64),
    disclaimer: '本底稿不是已核验的法律意见，须执业律师复核。',
    reviewer: { label: '测试模型桩' },
    contract_understanding: {
      contract_type: '设备买卖合同',
      type_reasoning: '一方交付设备，一方支付价款。',
      our_role: '乙方',
      review_purpose: 'actual_transaction',
      quality_profile: 'commercial',
      transaction_purpose: '取得设备用于经营使用。',
      depth_reasoning: '标准审查。',
      summary: '乙方购买一台设备。',
      subject_matter: '设备一台，价款 12,000 元。',
      parties: [{ name: '测试卖方甲', capacity: '出卖人' }],
      classification: [{ axis: 'typicality', assessment: '典型设备买卖。' }],
      four_functions: [{ module: '交易内容', block_ids: ['body/0'], assessment: '有型号和价款。', gaps: ['质量标准缺失'] }],
      performance_chain: [{ step: '交付', actor: '甲方', timing: '2026-12-22', action: '交付设备', standard_or_deliverable: '设备', evidence: '签收单', failure_handling: '未约定' }],
      key_timeline: ['交付日为 2026-12-22。'],
      key_amount_chain: ['总价 12,000 元。'],
      files_and_precedence: ['仅见正文。'],
      cross_references: ['付款条款未引用验收标准。'],
      preliminary_red_flags: ['付款期限不明确。']
    },
    findings: [{
      id: 'F1', priority: 'orange', title: '付款期限不明确', category: '付款义务可操作性',
      module: '交易方式', issue_nature: 'clarity', opinion_type: 'suggest', lenses: ['reality_vs_ideal'], action: 'replace',
      block_ids: ['body/8'], quote: '乙方应在收货后及时付款。', related_quotes: [],
      analysis: '付款起算点不明确。', agreed_consequence: '易生争议。', statutory_analysis: '可依法确定，待核验。',
      legal_basis_candidates: ['民法典候选条文（待核验）'], recommendation: '改为验收后 3 个工作日。',
      options: { primary: '验收合格后 3 个工作日内付款。', fallback: '签收后付款。', bottom_line: '留存书面催告。' }
    }],
    edits: [{ finding_id: 'F1', action: 'replace', block_id: 'body/8', revised: '乙方应于设备验收合格后3个工作日内支付全部价款12,000元。', reason: '明确付款期限。' }],
    self_review: { counterparty_perspective: '对方可能主张已及时付款。', adjudicator_perspective: '期限难以认定。', executor_perspective: '财务不知何时付款。', consistency_check: '金额一致。' },
    questions: [{ id: 'Q1', related_finding_ids: ['F1'], issue: '验收标准', ask: '请确认验收标准。', why_it_matters: '影响付款起算。' }],
    assumptions: ['假设价款含税。'],
    not_reviewed: ['未核实甲方履约能力。'],
    recommended_next_step: 'negotiate',
    overall_conclusion: '建议先确认验收标准，再协商修订付款和违约责任后签署。',
    scale_triggers: [{ kind: 'model', scale: 'standard', reason: '模型建议 standard' }],
    gate_profile: { requested_scale: 'auto', proposed_scale: 'standard', effective_scale: 'standard', active_gates: [{ id: 'G-06' }, { id: 'G-10' }], always_gate_ids: ['G-06', 'G-10'] }
  };
  const review = { originalFileName: '测试合同.docx' } as unknown as import('@litigation/shared').ContractReviewRecord;
  const html = renderToStaticMarkup(React.createElement(InternalReportView, { review, data, onClose: () => {} }));
  for (const phrase of ['内部审查工作底稿', '八轴定性', '四大功能模块', '履约链', '付款期限不明确', '问题分析', 'A 争取/首选', '拟写入合同修订版的条款文本', '乙方应于设备验收合格后3个工作日内支付全部价款12,000元。', '换成对方', 'Q1', '请确认验收标准', '总体意见', '审查尺度与门禁画像', 'G-06']) {
    assert.ok(html.includes(phrase), '人类可读报告缺少：' + phrase);
  }
  assert.match(html, /不写入合同正文|不写入合同/);
});
