import type { LendingParties } from './lendingParties.js';
import { calculateSchedule, type LendingSchedule } from './lendingSchedule.js';

interface ClaimsInput {
  parties: LendingParties;
  balanceFen: number;
  asOf: string;
  /** 第二轮为空，第四轮按附表一（借期）、附表二（逾期）排列。 */
  schedules: LendingSchedule[];
  lawyerFeeFen: number;
}

export function formatFen(fen: number): string {
  if (!Number.isSafeInteger(fen) || fen < 0) throw new RangeError('金额须为非负安全整数分');
  const digits = String(fen).padStart(3, '0');
  const yuan = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return digits.endsWith('00') ? yuan : yuan + '.' + digits.slice(-2);
}

function dateText(iso: string) {
  const [year, month, day] = iso.split('-');
  return `${year}年${Number(month)}月${Number(day)}日`;
}

function nextDay(iso: string) {
  return new Date(Date.parse(iso + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
}

// 固定样例只有一笔连续计息的债务，不能套用通用附表允许不同期次并行的规则。
function interestClaim(schedule: LendingSchedule, overdue: boolean, asOf: string, balanceFen: number) {
  const { segments, totalFen, dayBasis } = schedule;
  const name = overdue ? '逾期利息' : '借期利息';
  const start = overdue ? '2026-04-01' : '2026-01-01';
  const end = overdue ? '2026-04-20' : '2026-03-31';
  if (schedule.title !== name + '计算表' || dayBasis !== 365 || !segments.length ||
      segments.some(s => s.rateBps !== (overdue ? 730 : 365))) {
    throw new RangeError('试填附表名称、顺序或计息标准不符');
  }
  if (overdue && end !== asOf) throw new RangeError('逾期附表与暂计截止日不一致');
  const checked = calculateSchedule(schedule);
  if (checked.totalFen !== totalFen || segments.some((s, i) =>
    s.days !== checked.segments[i].days || s.amountFen !== checked.segments[i].amountFen)) {
    throw new RangeError('试填附表分段天数、金额或合计不符');
  }
  const ordered = [...segments].sort((a, b) => a.start.localeCompare(b.start));
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (first.start !== start || last.end !== end ||
      ordered.some((s, i) => i > 0 && s.start !== nextDay(ordered[i - 1].end))) {
    throw new RangeError('试填附表计息期间不符、重叠或断档');
  }
  if (overdue && last.baseFen !== balanceFen) throw new RangeError('逾期附表末段基数与未还本金不一致');
  const rate = (first.rateBps / 100).toFixed(2);
  const basis = `以尚欠本金为基数，按年利率${rate}%、一年${dayBasis}天折算`;
  const period = overdue
    ? `暂计至${dateText(end)}，自${dateText(nextDay(end))}起按上述标准续计至本金实际清偿之日止`
    : `计至${dateText(end)}`;
  const table = overdue ? '附表二' : '附表一';
  return `${name}${formatFen(totalFen)}元（自${dateText(start)}起，${basis}，${period}，详见${table}）`;
}

/** 仅适配两轮虚拟样例。保证范围与费用负担来自样例设定，不适用于真实案件。 */
export function buildLendingClaims({ parties, balanceFen, asOf, schedules, lawyerFeeFen }: ClaimsInput) {
  const { plaintiffs, borrowers, guarantors } = parties;
  const round4 = schedules.length === 2;
  const count = round4 ? 2 : 1;
  if (plaintiffs.length !== count || borrowers.length !== count || guarantors.length !== 1 ||
      guarantors[0].role !== '连带责任保证人' || (round4 ? lawyerFeeFen <= 0 : schedules.length !== 0 || lawyerFeeFen !== 0)) {
    throw new RangeError('试填当事人、费用与附表组合不符');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || new Date(asOf + 'T00:00:00Z').toISOString().slice(0, 10) !== asOf) {
    throw new RangeError('暂计截止日无效');
  }
  const cutoff = dateText(asOf);
  const principal = formatFen(balanceFen) + '元';
  const fee = formatFen(lawyerFeeFen) + '元';
  const interest = schedules.map((s, i) => interestClaim(s, i === 1, asOf, balanceFen));
  const interestFen = schedules.reduce((sum, s) => sum + s.totalFen, 0);
  const totalFen = balanceFen + interestFen + lawyerFeeFen;
  const total = formatFen(totalFen) + '元';
  const lender = plaintiffs.map(p => p.name).join('、');
  const borrower = borrowers.map(p => p.name).join('、');
  const pay = '两借款人共同向两原告支付';
  const guarantee = `被告${guarantors[0].name}对${borrower}尚欠本金${principal}承担连带清偿责任（仅限本金）`;
  const expenses = round4 ? '两借款人负担本案诉讼费、保全费（金额待定）'
    : `被告${borrower}、${guarantors[0].name}承担本案诉讼费用`;
  const claims = [
    `被告${borrower}${round4 ? '共同' : ''}向原告${lender}偿还借款本金${principal}（截至${cutoff}的未还余额）`,
    ...interest.map(line => pay + line),
    ...(round4 ? [pay + `律师费${fee}（实现债权的费用）`] : []),
    guarantee,
    expenses,
  ];
  const cells: Record<string, string[]> = {
    '3.3.1': [
      ...claims.map((line, i) => `${i + 1}、判令${line}。`),
      `以上诉讼请求暂计人民币${total}（截至${cutoff}）。`,
    ],
    '3.4.2': [`截至${cutoff}止，尚欠本金${principal}（人民币，下同；如外币需特别注明）`],
    '3.5.2': [
      `截至${cutoff}止，尚欠利息${formatFen(interestFen)}元；`,
      round4 ? '计算方式：' + interest.join('；') + '。' : '计算方式：借期内和逾期均无息，不主张任何利息。',
      '是否请求支付至实际清偿之日止：' + (round4 ? '是☑　否□' : '是□　否☑'),
    ],
    '3.6.2': ['是□    提前还款（加速到期）□ / 解除合同□', '否☑'],
    '3.7.2': [`是☑　内容：${guarantee}。`, '否□'],
    '3.8.2': round4 ? [`是☑　明细：${pay}律师费${fee}。`, '否□'] : ['是□    明细：', '否☑'],
    '3.9.2': [`是☑ 否□　${expenses}。`],
    '3.10.2': ['无'],
    '3.11.2': [total],
  };
  return { cells, totalFen };
}
