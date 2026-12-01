import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FILING_APPROVER, FILING_PROXY_TRIAL_OPTIONS, FILING_PUBLIC_INTEREST_OPTIONS,
  defaultFilingDraft, localDateString, makeFilingDraft, parseMoneyToCents, resolveFilingFee
} from '@litigation/shared';
import {
  KINGLEX_CATEGORY_OPTIONS, categoryOptionsFor, makeFixedFeePlan, moneyFromCents,
  uniqueCategoryPathForCause, workflowStatusFromPage
} from './kinglexFiling';

function syntheticInput() {
  return {
    applicant: '合成承办', leadLawyer: '合成律师', category: 'civil' as const, caseTitle: '合成案', causeOfAction: '服务合同纠纷',
    stage: '一审', position: 'plaintiff' as const, attorney: '合成承办', team: '合成团队', acceptDate: '2026-11-30',
    categoryPath: '民事/合同纠纷/服务合同纠纷', scopeStages: '一审、二审', businessSupervisor: '合成主管', sourceOriginator: '合成开拓人',
    allocationReview: '合成无分配', proxyPermission: 'general' as const, subjectAmount: '120000.55', subjectAmountReason: '', feeMode: 'fixed' as const, feeAmount: '80,000.00',
    upfrontFee: '', riskRate: '', paymentMethod: 'one_time' as const, receivableCondition: '合成约定',
    feePlans: makeFixedFeePlan(8000000, '合成约定'), planDifferenceReason: '', foreign: false, publicInterest: false, publicInterestKind: 'non_public' as const, legalAid: false, legalAidDisabledEvidence: '',
    clients: [{ name: '合成甲', aliases: [] }], opponents: [{ name: '合成乙', aliases: [] }], noOpponentReason: '',
    clientMatch: 'matched' as const, clientReference: '合成档案', conflictCleared: false, conflictEvidence: '',
    duplicateOutcome: 'unchecked' as const, duplicateEvidence: '', existingProjectId: '', groupConfirmed: false, formReviewed: false,
    reviewer: '合成承办', localDate: '2026-11-30', testNote: '合成测试标记'
  };
}

test('金额按分精确保留，接受常见千分位和万元，拒绝不完整解析', () => {
  assert.equal(parseMoneyToCents('80,000元'), 8000000);
  assert.equal(parseMoneyToCents('1280.50元'), 128050);
  assert.equal(parseMoneyToCents('0.01'), 1);
  assert.equal(parseMoneyToCents('0.1万元'), 100000);
  assert.equal(parseMoneyToCents('8万'), 8000000);
  assert.equal(parseMoneyToCents(''), null);
  for (const value of ['1.005', '1e5', '-1', '前期3万元加回款5%', '八十万', '0x10']) {
    assert.throws(() => parseMoneyToCents(value), /金额/);
  }
  assert.equal(moneyFromCents(128050), '1280.50');
  assert.deepEqual(makeFixedFeePlan(128050, '合成条件')[0].amountCents, 128050);
});

test('受理日期使用本机日历日，而非 UTC 前一天', () => {
  assert.equal(localDateString(new Date(2026, 10, 30, 1)), '2026-11-30');
});

test('页面和批准共用同一完整字段来源，不编造查重或利冲依据', () => {
  const base = syntheticInput();
  const draft = makeFilingDraft(base);
  assert.equal(draft.feeAmountCents, 8000000);
  assert.equal(draft.subjectAmountCents, 12000055);
  assert.equal(draft.businessSupervisor, '合成主管');
  assert.deepEqual(draft.scopeStages, ['一审', '二审']);
  assert.equal(draft.duplicate.evidence, '');
  assert.equal(draft.conflict.reviewer, '');
  assert.equal(draft.conflict.checkedAt, '');
  assert.equal(draft.testNote, '合成测试标记');
  assert.deepEqual(makeFilingDraft({ ...base, category: 'retainer', opponents: [], noOpponentReason: '合成常法无对方' }).opponents, []);
  assert.throws(() => makeFilingDraft({ ...base, riskRate: '101', feeMode: 'risk' }), /风险比例/);
});

test('流程状态只允许明确映射，不能靠包含文字猜测', () => {
  assert.equal(workflowStatusFromPage('审批中'), 'pending');
  assert.equal(workflowStatusFromPage('状态：已通过'), 'approved');
  assert.throws(() => workflowStatusFromPage('某案审批中，请查看'), /准确选择/);
});

test('固定与半风险共用费用来源，字段互斥且旧风险草稿不猜前期金额', () => {
  const base = syntheticInput();
  const fixed = makeFilingDraft({ ...base, feeAmount: '80000', upfrontFee: '999', riskRate: '88' });
  assert.equal(fixed.feeAmountCents, 8000000);
  assert.equal(fixed.upfrontFeeCents, null);
  assert.equal(fixed.riskPercent, null);
  assert.equal(fixed.feeTerms, '固定收费：80000元');

  const fee = resolveFilingFee({ feeMode: 'risk', feeAmount: '999999', upfrontFee: '30000', riskRate: '5%' });
  const risk = makeFilingDraft({ ...base, feeMode: 'risk', feeAmount: '999999', upfrontFee: '30000', riskRate: '5%', paymentMethod: 'installments' });
  assert.equal(risk.feeAmountCents, null);
  assert.equal(risk.upfrontFeeCents, 3000000);
  assert.equal(risk.riskPercent, 5);
  assert.equal(risk.paymentMethod, '');
  assert.deepEqual(risk.feePlans, []);
  assert.equal(fee.feeDesc, '前期30000元，按执行回款5%');
  assert.equal(fee.upfrontFee, '30000元');
  assert.equal(fee.riskRate, '5%');
  assert.equal(risk.feeTerms, fee.feeDesc);

  const legacy = makeFilingDraft({ ...base, feeMode: 'risk', upfrontFee: '', riskRate: '5%' });
  assert.equal(legacy.upfrontFeeCents, null);
  assert.equal(legacy.feeTerms, '', '缺前期金额时不生成看似完整的费用条款');
});

test('真实类别、审级、公益三态与默认审批人均有结构化来源', () => {
  assert.equal(KINGLEX_CATEGORY_OPTIONS.length, 143);
  assert.equal(new Set(KINGLEX_CATEGORY_OPTIONS).size, 143);
  assert.ok(categoryOptionsFor('civil').includes('民事案件>合同纠纷>服务合同纠纷'));
  assert.equal(uniqueCategoryPathForCause('civil', '服务合同纠纷'), '民事案件>合同纠纷>服务合同纠纷');
  assert.equal(uniqueCategoryPathForCause('civil', '不存在的合成案由'), '');
  const nonLit = makeFilingDraft({ ...syntheticInput(), category: 'non_litigation', categoryPath: '非诉/专项>公司业务>其他公司业务' });
  assert.deepEqual(nonLit.categoryPath, ['非诉/专项', '公司业务', '其他公司业务']);
  assert.equal(FILING_PROXY_TRIAL_OPTIONS.length, 21);
  assert.equal(new Set(FILING_PROXY_TRIAL_OPTIONS.map((option) => option.label)).size, 21);
  assert.deepEqual(FILING_PUBLIC_INTEREST_OPTIONS.map((option) => option.pageValue), ['0', '1', '2']);
  const publicInterest = makeFilingDraft({ ...syntheticInput(), publicInterest: false, publicInterestKind: 'with_subsidy' });
  assert.equal(publicInterest.caseFlags.publicInterest, true);
  assert.equal(publicInterest.caseFlags.publicInterestKind, 'with_subsidy');
  assert.deepEqual(defaultFilingDraft('civil').approver, { ...DEFAULT_FILING_APPROVER });
  assert.deepEqual(defaultFilingDraft('civil').scopeStages, [], '无当前阶段时不擅自默认审级');
});
