import type { LendingRuleCalculation, LendingRuleInput, LendingRuleRow } from '@litigation/shared';

const DAY_MS = 86_400_000;
const MIN_CUTOFF = '2026-02-28';
const MAX_CUTOFF = '2026-06-30';
const MATURITY = '2026-03-31';
const OVERDUE_START = '2026-04-01';

interface Tranche {
  tranche: number;
  disbursed: string;
  principalFen: number;
}

interface Repayment {
  date: string;
  principalFen: number;
}

interface Reduction {
  effectiveDay: number;
  principalFen: number;
}

interface ExactRow extends LendingRuleRow {
  numerator: bigint;
}

const TRANCHES: readonly Tranche[] = Object.freeze([
  Object.freeze({ tranche: 1, disbursed: '2026-01-01', principalFen: 8_000_000 }),
  Object.freeze({ tranche: 2, disbursed: '2026-02-01', principalFen: 4_000_000 }),
]);

const REPAYMENTS: readonly Repayment[] = Object.freeze([
  Object.freeze({ date: '2026-02-28', principalFen: 1_000_000 }),
  Object.freeze({ date: '2026-04-10', principalFen: 1_000_000 }),
]);

function dayNumber(date: unknown, label = '日期') {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) {
    throw new RangeError(`${label}必须为 YYYY-MM-DD`);
  }
  const time = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new RangeError(`${label}不是有效日期`);
  }
  return time / DAY_MS;
}

function dateString(day: number) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function assertBoolean(value: unknown, label: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw new RangeError(`${label}必须明确选择是或否`);
}

function assertEnum<T extends string>(value: unknown, values: readonly T[], label: string): asserts value is T {
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new RangeError(`${label}不是支持的选项`);
  }
}

function assertSafeInteger(value: unknown, min: number, max: number, label: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw new RangeError(`${label}必须为 ${min} 至 ${max} 的安全整数`);
  }
}

function validateInput(input: LendingRuleInput) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RangeError('计息参数必须为对象');
  const cutoffDay = dayNumber(input.cutoff, '暂计截止日');
  if (input.cutoff < MIN_CUTOFF || input.cutoff > MAX_CUTOFF) {
    throw new RangeError(`暂计截止日须在 ${MIN_CUTOFF} 至 ${MAX_CUTOFF} 之间`);
  }
  assertBoolean(input.includeStart, '放款首日是否计息');
  assertBoolean(input.includeEnd, '暂计截止日是否计息');
  assertEnum(input.reduction, ['same', 'next'] as const, '还款减本时点');
  assertEnum(input.allocation, ['oldest', 'newest'] as const, '还本抵扣顺序');
  if (input.basis !== 360 && input.basis !== 365) throw new RangeError('年折算天数须为 360 或 365');
  assertEnum(input.rounding, ['segment', 'total'] as const, '金额取分方式');
  assertEnum(input.unit, ['year', 'quarter', 'month', 'day', 'lpr'] as const, '利率单位');
  assertSafeInteger(input.rate, 0, 1_000_000, '固定周期利率');
  assertSafeInteger(input.lprFactor, 1, 1000, 'LPR 倍数');
  assertEnum(input.lpr, ['complete', 'missing'] as const, 'LPR 报价状态');
  if (input.lprReset !== undefined && input.lprReset !== 1 && input.lprReset !== 15) {
    throw new RangeError('LPR 调整生效日须为每季度首月 1 日或 15 日');
  }
  assertBoolean(input.secured, '是否有保证');
  assertEnum(input.agency, ['shared', 'separate', 'multiple', 'none', 'unknown'] as const, '代理方式');
  assertEnum(input.evidence, ['existing', 'generate', 'absent', 'noCount', 'unverified'] as const, '证据目录状态');
  assertEnum(input.special, ['none', 'ambiguous'] as const, '特殊选项状态');
  for (const [value, label] of [[input.fee, '律师费'], [input.penalty, '违约金'], [input.loss, '逾期付款损失'],
    [input.costs, '诉讼及保全费'], [input.continuing, '后续利息']] as const) {
    assertBoolean(value, label);
  }
  if (input.claimedFen !== undefined) assertSafeInteger(input.claimedFen, 0, 100_000_000_000, '律师独立主张金额');
  return cutoffDay;
}

/**
 * 将以“分”为单位的非负有理数精确四舍五入到整数分。
 * 全程使用 BigInt，正好半分时进一分，不经过浮点数。
 */
export function roundFractionToFen(numerator: bigint, denominator: bigint): number {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint' || numerator < 0n || denominator <= 0n) {
    throw new RangeError('取分须使用非负 BigInt 分子和正 BigInt 分母');
  }
  const rounded = (numerator + denominator / 2n) / denominator;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('计算金额超出安全整数范围');
  return Number(rounded);
}

function scaledDecimal(value: bigint, scale: number, minimumDecimals = 2) {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0');
  const integer = scale ? digits.slice(0, -scale) : digits;
  let fraction = scale ? digits.slice(-scale) : '';
  while (fraction.length > minimumDecimals && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  while (fraction.length < minimumDecimals) fraction += '0';
  return (negative ? '-' : '') + integer + (fraction ? '.' + fraction : '');
}

function money(fen: number) {
  return scaledDecimal(BigInt(fen), 2);
}

function fixedRateLabel(input: LendingRuleInput) {
  const names = { year: '年', quarter: '季', month: '月', day: '日' } as const;
  const unit = input.unit as Exclude<LendingRuleInput['unit'], 'lpr'>;
  return `按${names[unit]}利率${scaledDecimal(BigInt(input.rate), 4)}%`;
}

function claimRateLabel(input: LendingRuleInput) {
  return input.unit === 'lpr'
    ? `按一年期贷款市场报价利率（LPR）的${scaledDecimal(BigInt(input.lprFactor), 2)}倍`
    : fixedRateLabel(input);
}

function interestDenominator(input: LendingRuleInput) {
  if (input.unit === 'day') return 1_000_000n;
  if (input.unit === 'lpr') return 1_000_000n * 100n * BigInt(input.basis);
  return 1_000_000n * BigInt(input.basis);
}

function lprResetDate(input: LendingRuleInput) {
  return input.lprReset === 15 ? '2026-04-15' : OVERDUE_START;
}

function rateForDay(input: LendingRuleInput, day: number) {
  if (input.unit !== 'lpr') {
    const multiplier = input.unit === 'quarter' ? 4n : input.unit === 'month' ? 12n : 1n;
    return { numerator: BigInt(input.rate) * multiplier, label: fixedRateLabel(input) };
  }
  const resetDate = lprResetDate(input);
  const resetDay = dayNumber(resetDate);
  const quote = day >= resetDay ? 31_000n : 30_000n;
  const quoteDate = day >= resetDay ? OVERDUE_START : '2026-01-01';
  const factor = BigInt(input.lprFactor);
  const factorText = scaledDecimal(factor, 2);
  const quoteText = scaledDecimal(quote, 4);
  const effectiveText = scaledDecimal(quote * factor, 6);
  return {
    numerator: quote * factor,
    label: `按${quoteDate}一年期LPR ${quoteText}%的${factorText}倍（自${day >= resetDay ? resetDate : '2026-01-01'}生效，年利率${effectiveText}%）`,
  };
}

function allocateRepayments(input: LendingRuleInput, cutoffDay: number) {
  const balances = TRANCHES.map(tranche => tranche.principalFen);
  const reductions = TRANCHES.map(() => [] as Reduction[]);
  const included = REPAYMENTS.filter(repayment => dayNumber(repayment.date) <= cutoffDay);
  for (const repayment of included) {
    const paymentDay = dayNumber(repayment.date);
    let remaining = repayment.principalFen;
    const order = TRANCHES.map((_, index) => index);
    if (input.allocation === 'newest') order.reverse();
    for (const index of order) {
      if (dayNumber(TRANCHES[index].disbursed) > paymentDay || balances[index] === 0) continue;
      const applied = Math.min(remaining, balances[index]);
      if (!applied) continue;
      balances[index] -= applied;
      remaining -= applied;
      reductions[index].push({
        effectiveDay: paymentDay + (input.reduction === 'next' ? 1 : 0),
        principalFen: applied,
      });
      if (remaining === 0) break;
    }
    if (remaining !== 0) throw new RangeError(`${repayment.date} 的还本金额超过当日已放款本金`);
  }
  return { balances, reductions, included };
}

function buildRows(input: LendingRuleInput, cutoffDay: number, reductions: readonly Reduction[][]) {
  const lastInterestDay = cutoffDay - (input.includeEnd ? 0 : 1);
  const resetDate = lprResetDate(input);
  const resetDay = dayNumber(resetDate);
  if (input.unit === 'lpr' && input.lpr === 'missing' && lastInterestDay >= resetDay) {
    throw new RangeError(`缺少 2026-04-01 一年期 LPR 报价，无法计算所选 ${resetDate} 调整生效日及以后的利息`);
  }
  const denominator = interestDenominator(input);
  const exactRows: ExactRow[] = [];

  for (const [index, tranche] of TRANCHES.entries()) {
    const firstInterestDay = dayNumber(tranche.disbursed) + (input.includeStart ? 0 : 1);
    if (firstInterestDay > lastInterestDay) continue;
    const trancheReductions = [...reductions[index]].sort((a, b) => a.effectiveDay - b.effectiveDay);
    let reductionIndex = 0;
    let baseFen = tranche.principalFen;
    while (trancheReductions[reductionIndex]?.effectiveDay <= firstInterestDay) {
      baseFen -= trancheReductions[reductionIndex].principalFen;
      reductionIndex += 1;
    }
    let cursor = firstInterestDay;
    while (cursor <= lastInterestDay) {
      let nextBoundary = lastInterestDay + 1;
      const reduction = trancheReductions[reductionIndex];
      if (reduction && reduction.effectiveDay > cursor) nextBoundary = Math.min(nextBoundary, reduction.effectiveDay);
      if (input.unit === 'lpr' && cursor < resetDay && resetDay <= lastInterestDay) {
        nextBoundary = Math.min(nextBoundary, resetDay);
      }
      if (baseFen > 0 && nextBoundary > cursor) {
        const days = nextBoundary - cursor;
        const rate = rateForDay(input, cursor);
        const numerator = BigInt(baseFen) * rate.numerator * BigInt(days);
        exactRows.push({
          tranche: tranche.tranche,
          start: dateString(cursor),
          end: dateString(nextBoundary - 1),
          days,
          baseFen,
          rateLabel: rate.label,
          amountFen: roundFractionToFen(numerator, denominator),
          numerator,
        });
      }
      cursor = nextBoundary;
      while (trancheReductions[reductionIndex]?.effectiveDay <= cursor) {
        baseFen -= trancheReductions[reductionIndex].principalFen;
        reductionIndex += 1;
      }
    }
  }
  return { exactRows, denominator, lastInterestDay };
}

function calculationNotes(
  input: LendingRuleInput,
  cutoffDay: number,
  included: readonly Repayment[],
  rows: readonly LendingRuleRow[],
  principalFen: number,
  interestFen: number,
  differenceFen: number,
) {
  const notes: string[] = [];
  notes.push('2026-01-01放款80000.00元、2026-02-01放款40000.00元，2026-03-31到期；借期内与逾期均适用同一利率规则。');
  notes.push(`各笔放款起息首日${input.includeStart ? '计入' : '不计入'}，暂计截止日${input.includeEnd ? '计入' : '不计入'}；每行起止日均为实际计入日，内部边界不重复计日。`);
  notes.push(`明确还本按${input.allocation === 'oldest' ? '放款先后顺序' : '后放款优先顺序'}抵扣本金，并自还款${input.reduction === 'same' ? '当日' : '次日'}起按减本后金额计息。`);
  notes.push(`截至${input.cutoff}计入的明确还本：${included.map(item => `${item.date}还本${money(item.principalFen)}元`).join('；')}。`);
  if (input.unit === 'lpr') {
    const resetDate = lprResetDate(input);
    const applied = ['2026-01-01一年期LPR 3.00%', ...(rows.some(row => row.start >= resetDate)
      ? [`2026-04-01一年期LPR 3.10%（自${resetDate}生效）`] : [])];
    const resetDay = input.lprReset === 15 ? 15 : 1;
    notes.push(`${claimRateLabel(input)}；初始报价自1月1日起适用，此后虚拟一年期LPR报价按每季度首月${resetDay}日重定价生效，本次实际适用${applied.join('、')}，按每年${input.basis}天折算。`);
  } else if (input.unit === 'day') {
    notes.push(`${claimRateLabel(input)}，直接按实际计息天数相乘；已记录所选${input.basis}天口径，但日利率不据此再次换算。`);
  } else {
    const conversion = input.unit === 'quarter' ? '，每年按4季换算' : input.unit === 'month' ? '，每年按12个月换算' : '';
    notes.push(`${claimRateLabel(input)}${conversion}，按每年${input.basis}天折算。`);
  }
  const displayedFen = rows.reduce((sum, row) => sum + row.amountFen, 0);
  if (input.rounding === 'segment') {
    notes.push('各段未取整金额分别四舍五入至分后相加；应计总额与逐行展示金额之和的尾差为0分。');
  } else {
    const signedDifference = differenceFen > 0 ? `+${differenceFen}` : String(differenceFen);
    notes.push(`未取整金额汇总后一次四舍五入至分；逐行展示合计${displayedFen}分，应计总额${interestFen}分，尾差${signedDifference}分，不按展示值二次舍入。`);
  }
  const overdueDays = cutoffDay >= dayNumber(OVERDUE_START) ? cutoffDay - dayNumber(OVERDUE_START) + 1 : 0;
  notes.push(!overdueDays ? `截至${input.cutoff}尚未逾期，逾期天数为0天。`
    : `逾期天数自2026-04-01起按自然日计至${input.cutoff}，共${overdueDays}天，不受暂计尾日是否计息影响；2026-03-31当日已到期但未逾期。`);
  notes.push(input.secured
    ? `连带责任保证范围仅为截止日剩余本金${money(principalFen)}元，同一债务不重复计入。`
    : '本次未选择保证责任，不生成保证范围金额。');
  return notes;
}

/** 隔离虚拟合同的确定性计息与还本分配；不读取材料、模型、网络或系统日期。 */
export function calculateLendingRules(input: LendingRuleInput): LendingRuleCalculation {
  const cutoffDay = validateInput(input);
  const { balances, reductions, included } = allocateRepayments(input, cutoffDay);
  const { exactRows, denominator } = buildRows(input, cutoffDay, reductions);
  const displayedFen = exactRows.reduce((sum, row) => sum + row.amountFen, 0);
  const totalNumerator = exactRows.reduce((sum, row) => sum + row.numerator, 0n);
  const interestFen = input.rounding === 'segment'
    ? displayedFen
    : roundFractionToFen(totalNumerator, denominator);
  if (!Number.isSafeInteger(displayedFen) || !Number.isSafeInteger(interestFen)) {
    throw new RangeError('计算金额超出安全整数范围');
  }
  const rows: LendingRuleRow[] = exactRows.map(({ numerator: _numerator, ...row }) => row);
  const principalFen = balances.reduce((sum, amount) => sum + amount, 0);
  const differenceFen = interestFen - displayedFen;
  const overdueDays = cutoffDay >= dayNumber(OVERDUE_START) ? cutoffDay - dayNumber(OVERDUE_START) + 1 : 0;
  return {
    principalFen,
    interestFen,
    differenceFen,
    matured: cutoffDay >= dayNumber(MATURITY),
    overdueDays,
    rateLabel: claimRateLabel(input),
    notes: calculationNotes(input, cutoffDay, included, rows, principalFen, interestFen, differenceFen),
    rows,
  };
}
