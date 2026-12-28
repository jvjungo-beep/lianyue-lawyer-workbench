import type { LendingTrialPreview, LendingTrialRequest } from '@litigation/shared';
import { z } from 'zod';
import { buildLendingClaims, formatFen } from './lendingClaims.js';
import { round2Parties, round4Parties } from './lendingParties.js';
import { reviewLending, type LendingReviewIssue } from './lendingReview.js';
import { calculateSchedule } from './lendingSchedule.js';

const payment = z.number().int().min(1).max(80000);
const repaid = z.number().int().min(1).max(120000);
const claimed = z.number().int().min(0).max(200000).optional();
const round2 = z.object({ secondPayment: payment, repaid }).strict();

// 保留 v0.169 的双金额入口。扩展参数只随显式场景启用。
export const trialSchema = z.union([
  round2.extend({
    scenario: z.literal('round2'), claimed,
    variant: z.enum(['missingClause', 'missingCount', 'unknownAgency', 'noAgent', 'conflict', 'doubleTotal']).optional(),
  }),
  z.object({ scenario: z.literal('round4'), secondPayment: payment, repaid: repaid.max(100000), claimed }).strict(),
  round2.transform(input => ({ ...input, scenario: 'round2' as const })),
]);

export type TrialInput = z.input<typeof trialSchema>;
const yuan = (n: number) => formatFen(n * 100) + '元';
const first = 120000;
const latePayment = 10000;
const feeFen = 500000;

function explain(issue: LendingReviewIssue): LendingTrialPreview['issues'][number] {
  const { code, slots, path } = issue;
  let message: string;
  if (issue.code === 'conflict') {
    message = '第二笔放款有不同记录，' + issue.candidates.map(c => c.source + '记载' + yuan(c.yuan)).join('，') + '。核对前不取任一金额。';
  } else if (issue.code === 'difference') {
    const field = path === 'total' ? '标的总额（保证本金不得重复计入）' : path === 'agreed' ? '约定金额' : '主张本金';
    message = field + '为' + yuan(issue.supplied) + '，核对值为' + yuan(issue.checked) + '，相差' + yuan(Math.abs(issue.delta)) + '。';
  } else if (path.startsWith('clauses')) {
    message = '借款合同的利率条款缺少条号。';
  } else if (path.startsWith('evidence')) {
    message = '证据目录中的放款转账回单缺少份数。';
  } else {
    message = '委托代理情况尚未明确，不能自动勾选“无”。';
  }
  return { code, message, slots };
}

// 异常演示只作用于第二轮输入副本，不根据冲突候选项倒推本金或擅改独立诉请。
function checkRound2(input: LendingTrialRequest) {
  const { secondPayment, repaid, variant } = input;
  const conflict = variant === 'conflict';
  const agent = variant === 'noAgent' ? null : round2Parties.agent;
  const amount = (yuan: number) => [{ yuan }];
  const supplied = input.claimed ?? (conflict ? null : first + secondPayment - repaid);
  const result = reviewLending({
    agreed: amount(first + secondPayment),
    advances: [amount(first), conflict ? [
      { yuan: secondPayment, source: '转账回单' },
      { yuan: secondPayment === 70000 ? 80000 : 70000, source: '借款台账' },
    ] : amount(secondPayment)],
    repaid: amount(repaid),
    claimed: supplied === null ? [] : amount(supplied),
    total: supplied === null ? [] : amount(variant === 'doubleTotal' ? supplied + (first + secondPayment - repaid) : supplied),
    clauses: [{ contract: '借款合同', terms: '借期内及逾期均无息', rateClause: true,
      article: variant === 'missingClause' ? undefined : '第三条' }],
    evidence: [{ name: '放款转账回单', count: variant === 'missingCount' ? undefined : 2 }],
    agency: variant === 'unknownAgency' ? 'unknown' : agent ? 'present' : 'none',
    agent: agent ? { ...agent, title: '律师', note: '具体详见授权委托书' } : undefined,
  });
  // 联动金额未能计算时，仅报告导致它暂停的源冲突。
  const issues = result.issues
    .filter(i => !(supplied === null && (i.path === 'claimed' || i.path === 'total')))
    .map(explain);
  return { balance: result.balance ?? null, claimed: supplied, issues, parties: { ...round2Parties, agent } };
}

function checkRound4(input: LendingTrialRequest) {
  const balance = first + input.secondPayment - input.repaid - latePayment;
  const supplied = input.claimed ?? balance;
  const issues = supplied === balance ? [] : [explain({
    code: 'difference', path: 'claimed', supplied, checked: balance, delta: supplied - balance,
    slots: ['CLM-00', 'CLM-01', 'CLM-04', 'CLM-08', 'FCT-summary', 'FCT-06', 'FCT-08'],
  })];
  return { balance, claimed: supplied, issues, parties: round4Parties };
}

// 第四轮虚拟合同按放款当日起息、还本次日调减本金。所有期间含首尾日。
function schedulesForRound4(advanced: number, balance: number) {
  const beforeLatePayment = balance + latePayment;
  return [
    calculateSchedule({ title: '借期利息计算表', dayBasis: 365, segments: [
      { start: '2026-01-01', end: '2026-01-31', baseFen: first * 100, rateBps: 365 },
      { start: '2026-02-01', end: '2026-02-28', baseFen: advanced * 100, rateBps: 365 },
      { start: '2026-03-01', end: '2026-03-31', baseFen: beforeLatePayment * 100, rateBps: 365 },
    ] }),
    calculateSchedule({ title: '逾期利息计算表', dayBasis: 365, segments: [
      { start: '2026-04-01', end: '2026-04-10', baseFen: beforeLatePayment * 100, rateBps: 730 },
      { start: '2026-04-11', end: '2026-04-20', baseFen: balance * 100, rateBps: 730 },
    ] }),
  ];
}

export function prepareLendingTrial(input: LendingTrialRequest) {
  const fourth = input.scenario === 'round4';
  const { balance, claimed, issues, parties } = fourth ? checkRound4(input) : checkRound2(input);
  const preview: LendingTrialPreview = { balance, claimed, issues, claims: [], summary: '', totalFen: null, schedules: [] };
  if (issues.length || balance === null || claimed !== balance) return { preview };
  const advanced = first + input.secondPayment;
  const schedules = fourth ? schedulesForRound4(advanced, balance) : [];
  const lawyerFeeFen = fourth ? feeFen : 0;
  const { cells, totalFen } = buildLendingClaims({
    parties, balanceFen: balance * 100, asOf: fourth ? '2026-04-20' : '2026-03-10', schedules, lawyerFeeFen,
  });
  const lines = cells['3.3.1'];
  return {
    preview: { ...preview, claims: lines.slice(0, -1), summary: lines[lines.length - 1], totalFen, schedules },
    plan: { parties, cells, advanced, balance, schedules, lawyerFeeFen, latePayment: fourth ? latePayment : 0, first },
  };
}
