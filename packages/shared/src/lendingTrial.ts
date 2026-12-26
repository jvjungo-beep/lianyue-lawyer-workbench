// 模块 7 仅限固定虚拟输入。外部请求不携带当事人、案卷或模板。
export type LendingTrialVariant = 'missingClause' | 'missingCount' | 'unknownAgency' | 'noAgent' | 'conflict' | 'doubleTotal';
export type LendingTrialRequest = {
  scenario: 'round2' | 'round4';
  secondPayment: number;
  repaid: number;
  claimed?: number; // 独立主张的本金，整数元。省略时联动。
  variant?: LendingTrialVariant; // 仅第二轮
};

export interface LendingTrialPreview {
  balance: number | null; // 核对本金，整数元，来源冲突时暂停核算
  claimed: number | null; // 主张本金，整数元
  claims: string[]; // 已带数字编号，不含末行合计
  totalFen: number | null;
  summary: string; // 末行合计
  issues: { code: 'missing' | 'invalid' | 'conflict' | 'difference'; message: string; slots: readonly string[] }[];
  schedules: {
    title: string;
    totalFen: number;
    dayBasis: number;
    segments: { start: string; end: string; baseFen: number; rateBps: number; days: number; amountFen: number }[];
  }[];
}
