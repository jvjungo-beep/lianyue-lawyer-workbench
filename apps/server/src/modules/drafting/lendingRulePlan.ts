import type { LendingRuleCalculation, LendingRuleInput, LendingRuleItem, LendingRulePreview } from '@litigation/shared';
import { z } from 'zod';
import { formatFen } from './lendingClaims.js';
import { round4Parties } from './lendingParties.js';
import { calculateLendingRules } from './lendingRuleCalc.js';

// 规则演练有独立入口，旧试填请求继续拒绝利率等附加字段。
export const lendingRuleSchema = z.object({
  cutoff: z.string().regex(/^2026-\d\d-\d\d$/).refine(s => {
    const t = Date.parse(s + 'T00:00:00Z');
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s && s >= '2026-02-28' && s <= '2026-06-30';
  }),
  includeStart: z.boolean(), includeEnd: z.boolean(),
  reduction: z.enum(['same', 'next']), allocation: z.enum(['oldest', 'newest']),
  basis: z.union([z.literal(360), z.literal(365)]), rounding: z.enum(['segment', 'total']),
  unit: z.enum(['year', 'quarter', 'month', 'day', 'lpr']),
  rate: z.number().int().min(0).max(1_000_000), lprFactor: z.number().int().min(1).max(1000),
  lpr: z.enum(['complete', 'missing']), lprReset: z.union([z.literal(1), z.literal(15)]).optional(),
  secured: z.boolean(),
  agency: z.enum(['shared', 'separate', 'multiple', 'none', 'unknown']),
  evidence: z.enum(['existing', 'generate', 'absent', 'noCount', 'unverified']),
  special: z.enum(['none', 'ambiguous']),
  fee: z.boolean(), penalty: z.boolean(), loss: z.boolean(), costs: z.boolean(), continuing: z.boolean(),
  claimedFen: z.number().int().min(0).max(100_000_000_000).optional(),
}).strict().refine(value => value.unit !== 'lpr' || value.lprReset !== undefined) satisfies z.ZodType<LendingRuleInput>;

const money = (fen: number) => formatFen(fen) + '元';
const plaintiffs = round4Parties.plaintiffs.map(p => p.name);
const borrowers = round4Parties.borrowers.map(p => p.name).join('、');
const guarantor = round4Parties.guarantors[0].name;

function agencyLines(mode: LendingRuleInput['agency']) {
  if (mode === 'unknown') return [];
  if (mode === 'none') return ['有□', '姓名：', '单位：　　　职务：　　　联系电话：', '代理权限：一般授权□　特别授权□', '无☑'];
  const lawyers = [
    { name: '程己', phone: '010-00000001', power: '一般授权□　特别授权☑ 具体详见授权委托书' },
    { name: '许庚', phone: '010-00000002', power: '一般授权☑　特别授权□' },
  ];
  return ['有☑', ...lawyers.slice(0, mode === 'shared' ? 1 : 2).flatMap((lawyer, i) => [
    '委托人：' + (mode === 'separate' ? plaintiffs[i] : plaintiffs.join('、')),
    '姓名：' + lawyer.name, '单位：A市示例律师事务所　职务：律师　联系电话：' + lawyer.phone,
    '代理权限：' + lawyer.power,
  ]), '无□'];
}

function evidenceLines(input: LendingRuleInput) {
  if (input.evidence === 'absent') return [];
  const twice = input.cutoff >= '2026-04-10';
  return [
    '借款合同（1份）　证明借款期限、利率及还款约定。',
    input.evidence === 'unverified' ? '放款依据待核验，暂不能证明交付。'
      : '放款转账回单（' + (input.evidence === 'noCount' ? '份数待核' : '2份') + '）　证明两笔款项的交付。',
    twice ? '还本凭证（2份）　证明2月28日及4月10日的还本。' : '还本凭证（1份）　证明2月28日的还本。',
    ...(input.secured ? ['保证合同（1份）　证明' + guarantor + '的保证方式和本金范围。'] : []),
    ...(input.fee ? ['律师费发票及付款凭证（各1份）　证明律师费支出。'] : []),
    ...(input.penalty && input.cutoff >= '2026-04-01' ? ['违约金确认单（1份）　证明独立违约金项目及金额。'] : []),
    ...(input.loss && input.cutoff >= '2026-04-01' ? ['损失结算单（1份）　证明另一独立逾期付款损失。'] : []),
  ];
}

/** 各行代表不同请求，保证、后续利息及诉费仅用于核对。 */
export function lendingRuleItems(input: LendingRuleInput, calc: Pick<LendingRuleCalculation, 'principalFen' | 'interestFen'>) {
  const items: LendingRuleItem[] = [];
  function add(label: string, amountFen: number | null, included: boolean, reason: string) {
    items.push({ label, amountFen, included, reason });
  }
  add('尚欠本金', calc.principalFen, true, '两笔放款扣除已还本金');
  add('暂计利息', calc.interestFen, true, '按附表计算至指定截止日');
  if (input.penalty) add('违约金', 20000, true, '单独约定的违约金');
  if (input.loss) add('逾期付款损失', 30000, true, '独立损失，不与违约金重合');
  if (input.fee) add('律师费', 200000, true, '已主张且金额明确');
  if (input.costs) {
    add('诉讼费', 50000, false, '另列负担人');
    add('保全费', 10000, false, '另列负担人');
  }
  if (input.secured) add('同债保证', calc.principalFen, false, '只覆盖已列本金');
  if (input.continuing && (input.unit === 'lpr' || input.rate > 0)) add('后续利息', null, false, '暂计范围以外');
  const totalFen = items.reduce((sum, item) => item.included ? sum + item.amountFen! : sum, 0);
  return { items, totalFen };
}

function dateText(iso: string) {
  const [year, month, day] = iso.split('-').map(Number);
  return year + '年' + month + '月' + day + '日';
}

function requests(input: LendingRuleInput, calc: LendingRuleCalculation, items: LendingRuleItem[]) {
  const pay = '被告' + borrowers + '共同向两原告';
  const claims = [pay + '偿还借款本金' + money(calc.principalFen)];
  const cutoff = dateText(input.cutoff);
  const continued = items.some(x => x.label === '后续利息');
  if (calc.interestFen || continued) {
    const first = calc.rows.reduce((start, row) => row.start < start ? row.start : start, input.cutoff);
    const next = new Date(Date.parse(input.cutoff + 'T00:00:00Z') + (input.includeEnd ? 86400000 : 0));
    const accrual = continued
      ? '，自' + dateText(next.toISOString().slice(0, 10)) + '起按上述标准续计至本金实际清偿之日止' : '';
    const standard = calc.rateLabel.replace(/^按/, '') + (input.unit === 'lpr'
      ? '（首期自1月1日起适用，此后每季首日取虚拟报价，于当月' + input.lprReset + '日生效）' : '');
    claims.push(pay + '支付利息暂计' + money(calc.interestFen) + '（以各笔未还本金为基数，首笔自' + dateText(first) +
      '起，各笔分别按' + standard + '计息，暂计至' + cutoff + (input.includeEnd ? '（含当日）' : '（不含当日）') +
      '，具体计算方式详见附表一' + accrual + '）');
  }
  for (const item of items) {
    if (['违约金', '逾期付款损失', '律师费'].includes(item.label)) {
      claims.push(pay + '支付' + item.label + money(item.amountFen!));
    }
  }
  if (input.secured) claims.push('被告' + guarantor + '仅就第一项所列尚欠本金向两原告承担连带保证责任');
  if (input.costs) claims.push('被告' + borrowers + '共同负担本案诉讼费500元、保全费100元');
  return claims.map((claim, i) => (i + 1) + '、判令' + claim + '。');
}

export function previewLendingRules(input: LendingRuleInput): LendingRulePreview {
  const issues: LendingRulePreview['issues'] = [];
  const issue = (message: string, ...slots: string[]) => issues.push({ message, slots });
  if (input.agency === 'unknown') issue('请核对委托关系，不能将未知视为无代理。', 'AGT-01', 'NP-07');
  if (input.evidence === 'absent') issue('未找到虚拟证据目录，请选择引用或生成目录。', 'FCT-18');
  if (input.evidence === 'noCount') issue('目录中的放款转账回单缺少份数。', 'FCT-18');
  if (input.evidence === 'unverified') issue('放款事实缺少核验依据，不能据此起草。', 'FCT-06', 'FCT-18', 'CLM-01');
  if (input.rate === 0 && input.unit !== 'lpr' && input.continuing) {
    issue('固定利率为零，请取消续计或核对利率。', 'CLM-02', 'FCT-05');
  }
  if (input.special === 'ambiguous') {
    issue('请核对组织类型与所有制的联动选项。', 'OP-08', 'OP-09');
    issue('提前还款与解除合同的并选关系未确定。', 'CLM-03');
    issue('请分别核对还款方式和登记类型，不自动合并选项。', 'FCT-07', 'FCT-13');
  }
  let calculation: LendingRuleCalculation | null = null;
  try {
    calculation = calculateLendingRules(input);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    issue(error.message, 'FCT-05', 'CLM-02', 'CLM-08');
  }
  const result: LendingRulePreview = {
    issues, calculation, items: [], totalFen: null, claims: [], summary: '',
    agency: agencyLines(input.agency), evidence: evidenceLines(input),
  };
  if (!calculation) return result;
  if (!calculation.matured) issue('尚未到期。本例没有提前还款请求，仅核算金额。', 'FCT-04', 'CLM-03');
  if ((input.penalty || input.loss) && !calculation.overdueDays) {
    issue('本例两项独立违约费用自4月1日起发生，请调整截止日或取消该项。', 'FCT-09', 'CLM-07');
    return result;
  }
  const { items, totalFen } = lendingRuleItems(input, calculation);
  result.items = items;
  result.totalFen = totalFen;
  if (input.claimedFen !== undefined && input.claimedFen !== totalFen) {
    issue('独立主张总额' + money(input.claimedFen) + '，分项核算' + money(totalFen) + '，相差' +
      money(Math.abs(input.claimedFen - totalFen)) + '。请逐项核对计入范围。', 'CLM-00', 'CLM-08');
  }
  if (!issues.length) {
    result.claims = requests(input, calculation, items);
    result.summary = '以上诉讼请求暂计人民币' + money(totalFen) + '（截至' + dateText(input.cutoff) + '）。';
  }
  return result;
}
