/** 第五轮为隔离的虚拟合同。仅传枚举、日期和整数参数，不传姓名、材料、路径或案件标识。 */
export interface LendingRuleInput {
  cutoff: string; // 2026-02-28 至 2026-06-30
  includeStart: boolean; // 各笔放款首日
  includeEnd: boolean; // 暂计截止日
  reduction: 'same' | 'next';
  allocation: 'oldest' | 'newest'; // 两次还款均明确为还本，按放款先后选择抵扣
  basis: 360 | 365;
  rounding: 'segment' | 'total';
  unit: 'year' | 'quarter' | 'month' | 'day' | 'lpr';
  rate: number; // 固定周期利率，百万分之一为单位，36500 表示 3.65%
  lprFactor: number; // 百分之一倍，100 表示一倍
  lpr: 'complete' | 'missing'; // 虚拟一年期报价，1 月和 4 月首日取值
  lprReset?: 1 | 15; // 4 月报价在当季首月的生效日，LPR 模式须显式传入
  secured: boolean;
  agency: 'shared' | 'separate' | 'multiple' | 'none' | 'unknown';
  evidence: 'existing' | 'generate' | 'absent' | 'noCount' | 'unverified';
  special: 'none' | 'ambiguous';
  fee: boolean;
  penalty: boolean;
  loss: boolean;
  costs: boolean;
  continuing: boolean;
  claimedFen?: number; // 独立主张的标的总额，不覆盖核算值
}

export const lendingRuleDefaults: Readonly<LendingRuleInput> = Object.freeze({
  cutoff: '2026-04-20', includeStart: true, includeEnd: true, reduction: 'next',
  allocation: 'oldest', basis: 365, rounding: 'segment', unit: 'year', rate: 36500,
  lprFactor: 100, lpr: 'complete', lprReset: 1, secured: true, agency: 'shared', evidence: 'existing',
  special: 'none', fee: true, penalty: false, loss: false, costs: true, continuing: true,
});

export interface LendingRuleRow {
  tranche: number;
  start: string;
  end: string;
  days: number;
  baseFen: number;
  rateLabel: string;
  amountFen: number;
}

export interface LendingRuleCalculation {
  principalFen: number;
  interestFen: number;
  differenceFen: number; // 应计总额减逐行展示金额之和
  matured: boolean;
  overdueDays: number;
  rateLabel: string;
  notes: string[];
  rows: LendingRuleRow[];
}

export interface LendingRuleItem {
  label: string;
  amountFen: number | null;
  included: boolean;
  reason: string;
}

export interface LendingRulePreview {
  calculation: LendingRuleCalculation | null;
  items: LendingRuleItem[];
  totalFen: number | null;
  issues: { message: string; slots: string[] }[];
  claims: string[];
  summary: string;
  agency: string[];
  evidence: string[];
}
