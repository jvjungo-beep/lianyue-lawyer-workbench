import test from 'node:test';
import assert from 'node:assert/strict';
import { localDateString, makeFilingDraft, parseMoneyToCents } from '@litigation/shared';
import { makeFixedFeePlan, moneyFromCents, workflowStatusFromPage } from './kinglexFiling';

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
  const base = {
    applicant: '合成承办', leadLawyer: '合成律师', category: 'civil' as const, caseTitle: '合成案', causeOfAction: '服务合同纠纷',
    stage: '一审', position: 'plaintiff' as const, attorney: '合成承办', team: '合成团队', acceptDate: '2026-11-30',
    categoryPath: '民事/合同纠纷/服务合同纠纷', scopeStages: '一审、二审', businessSupervisor: '合成主管', sourceOriginator: '合成开拓人',
    allocationReview: '合成无分配', subjectAmount: '120000.55', subjectAmountReason: '', feeMode: 'fixed' as const, feeAmount: '80,000.00',
    upfrontFee: '', riskRate: '', paymentMethod: 'one_time' as const, receivableCondition: '合成约定',
    feePlans: makeFixedFeePlan(8000000, '合成约定'), planDifferenceReason: '', foreign: false, publicInterest: false, legalAid: false, legalAidDisabledEvidence: '',
    clients: [{ name: '合成甲', aliases: [] }], opponents: [{ name: '合成乙', aliases: [] }], noOpponentReason: '',
    clientMatch: 'matched' as const, clientReference: '合成档案', conflictCleared: false, conflictEvidence: '',
    duplicateOutcome: 'unchecked' as const, duplicateEvidence: '', existingProjectId: '', groupConfirmed: false, formReviewed: false,
    reviewer: '合成承办', localDate: '2026-11-30', testNote: '合成测试标记'
  };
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
