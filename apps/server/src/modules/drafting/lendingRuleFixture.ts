import type { LendingRuleInput } from '@litigation/shared';

// 同一套虚拟材料供计息、来源核对及 Word 填写使用，不读取案卷或名册。
interface Tranche {
  tranche: number;
  disbursed: string;
  principalFen: number;
}

export interface Repayment {
  date: string;
  principalFen: number;
}

export const maturity = '2026-03-31';
export const tranches: readonly Tranche[] = Object.freeze([
  Object.freeze({ tranche: 1, disbursed: '2026-01-01', principalFen: 8_000_000 }),
  Object.freeze({ tranche: 2, disbursed: '2026-02-01', principalFen: 4_000_000 }),
]);
export const repayments: readonly Repayment[] = Object.freeze([
  Object.freeze({ date: '2026-02-28', principalFen: 1_000_000 }),
  Object.freeze({ date: '2026-04-10', principalFen: 1_000_000 }),
]);
export const lawyers = Object.freeze([
  Object.freeze({ name: '程己', phone: '010-00000001', power: '一般授权□　特别授权☑ 具体详见授权委托书' }),
  Object.freeze({ name: '许庚', phone: '010-00000002', power: '一般授权☑　特别授权□' }),
]);

// 顺序对应两名虚拟原告。多人共同代理时，样例明确指定第二名律师。
export function plaintiffContacts(mode: LendingRuleInput['agency']) {
  if (mode === 'shared') return [lawyers[0], lawyers[0]];
  if (mode === 'separate') return [lawyers[0], lawyers[1]];
  if (mode === 'multiple') return [lawyers[1], lawyers[1]];
  return [null, null];
}
