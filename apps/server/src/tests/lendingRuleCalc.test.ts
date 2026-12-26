import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lendingRuleDefaults, type LendingRuleInput } from '@litigation/shared';
import { calculateLendingRules, roundFractionToFen } from '../modules/drafting/lendingRuleCalc.js';

function input(overrides: Partial<LendingRuleInput> = {}): LendingRuleInput {
  return { ...lendingRuleDefaults, ...overrides };
}

test('固定虚拟合同按分笔、还本次日起减本及实际计息首尾日生成精确附表', () => {
  const result = calculateLendingRules(Object.freeze(input()));
  assert.equal(result.principalFen, 10_000_000);
  assert.equal(result.interestFen, 113_500);
  assert.equal(result.differenceFen, 0);
  assert.equal(result.matured, true);
  assert.equal(result.overdueDays, 20);
  assert.equal(result.rateLabel, '按年利率3.65%');
  assert.deepEqual(result.rows, [
    { tranche: 1, start: '2026-01-01', end: '2026-02-28', days: 59, baseFen: 8_000_000, rateLabel: '按年利率3.65%', amountFen: 47_200 },
    { tranche: 1, start: '2026-03-01', end: '2026-04-10', days: 41, baseFen: 7_000_000, rateLabel: '按年利率3.65%', amountFen: 28_700 },
    { tranche: 1, start: '2026-04-11', end: '2026-04-20', days: 10, baseFen: 6_000_000, rateLabel: '按年利率3.65%', amountFen: 6_000 },
    { tranche: 2, start: '2026-02-01', end: '2026-04-20', days: 79, baseFen: 4_000_000, rateLabel: '按年利率3.65%', amountFen: 31_600 },
  ]);
  assert.match(result.notes.join('\n'), /放款先后顺序.*还款次日/);
  assert.match(result.notes.join('\n'), /2026-02-28还本10000\.00元；2026-04-10还本10000\.00元/);
  assert.match(result.notes.join('\n'), /剩余本金100000\.00元.*不重复计入/);
});

test('还款当日减本、后放款优先和首尾日开关均只改变对应实际计息段', () => {
  const same = calculateLendingRules(input({ reduction: 'same' }));
  assert.equal(same.interestFen, 113_300);
  assert.deepEqual(same.rows.filter(row => row.tranche === 1).map(row => [row.start, row.end, row.baseFen]), [
    ['2026-01-01', '2026-02-27', 8_000_000],
    ['2026-02-28', '2026-04-09', 7_000_000],
    ['2026-04-10', '2026-04-20', 6_000_000],
  ]);

  const newest = calculateLendingRules(input({ allocation: 'newest' }));
  assert.deepEqual(newest.rows.map(row => [row.tranche, row.start, row.end, row.baseFen]), [
    [1, '2026-01-01', '2026-04-20', 8_000_000],
    [2, '2026-02-01', '2026-02-28', 4_000_000],
    [2, '2026-03-01', '2026-04-10', 3_000_000],
    [2, '2026-04-11', '2026-04-20', 2_000_000],
  ]);
  assert.equal(newest.interestFen, 113_500);

  const openEnds = calculateLendingRules(input({ includeStart: false, includeEnd: false }));
  assert.equal(openEnds.interestFen, 111_300);
  assert.equal(openEnds.rows[0].start, '2026-01-02');
  assert.equal(openEnds.rows.find(row => row.tranche === 2)?.start, '2026-02-02');
  assert.ok(openEnds.rows.every(row => row.end <= '2026-04-19'));
});

test('只引用截止日已经发生的还本，截止日前本金和附表均不受未来还款影响', () => {
  const result = calculateLendingRules(input({ cutoff: '2026-04-09' }));
  assert.equal(result.principalFen, 11_000_000);
  assert.equal(result.interestFen, 102_400);
  assert.equal(JSON.stringify(result).includes('2026-04-10'), false);
  assert.deepEqual(result.rows.filter(row => row.tranche === 1).map(row => [row.start, row.end, row.baseFen]), [
    ['2026-01-01', '2026-02-28', 8_000_000],
    ['2026-03-01', '2026-04-09', 7_000_000],
  ]);
});

test('到期与自然日逾期天数独立于计息尾日选项，3月31日到期但不算逾期', () => {
  const before = calculateLendingRules(input({ cutoff: '2026-03-30' }));
  const due = calculateLendingRules(input({ cutoff: '2026-03-31' }));
  const aprilOpen = calculateLendingRules(input({ cutoff: '2026-04-01', includeEnd: false, unit: 'lpr', lpr: 'missing' }));
  assert.deepEqual([before.matured, before.overdueDays], [false, 0]);
  assert.deepEqual([due.matured, due.overdueDays], [true, 0]);
  assert.deepEqual([aprilOpen.matured, aprilOpen.overdueDays], [true, 1]);
  assert.ok(aprilOpen.rows.every(row => row.end <= '2026-03-31'));
  assert.match(aprilOpen.notes.join('\n'), /共1天.*不受暂计尾日是否计息影响/);
});

test('LPR 按季度重定价，只有实际涉及4月计息且报价缺失时才拒绝', () => {
  const complete = calculateLendingRules(input({ cutoff: '2026-04-02', unit: 'lpr', lprFactor: 150 }));
  assert.equal(complete.rateLabel, '按一年期贷款市场报价利率（LPR）的1.50倍');
  assert.ok(complete.rows.some(row => /3\.00%.*1\.50倍.*4\.50%/.test(row.rateLabel)));
  assert.ok(complete.rows.some(row => /3\.10%.*1\.50倍.*4\.65%/.test(row.rateLabel)));
  for (const row of complete.rows) {
    assert.equal(row.start <= '2026-03-31' && row.end >= '2026-04-01', false);
  }
  assert.doesNotThrow(() => calculateLendingRules(input({ cutoff: '2026-04-01', includeEnd: false, unit: 'lpr', lpr: 'missing' })));
  assert.throws(() => calculateLendingRules(input({ cutoff: '2026-04-01', unit: 'lpr', lpr: 'missing' })), /缺少.*2026-04-01.*LPR/);
  assert.throws(() => calculateLendingRules(input({ cutoff: '2026-04-02', includeEnd: false, unit: 'lpr', lpr: 'missing' })), /调整生效日及以后/);
  assert.throws(() => calculateLendingRules(input({ cutoff: '2026-04-01', unit: 'lpr', lpr: 'missing', lprReset: undefined })), /2026-04-01/);
});

test('LPR 可在每季度首月15日生效，调整日前沿用旧报价且不引用未来取值', () => {
  const beforeReset = calculateLendingRules(input({ cutoff: '2026-04-14', unit: 'lpr', lpr: 'missing', lprReset: 15 }));
  assert.ok(beforeReset.rows.every(row => /2026-01-01一年期LPR 3\.00%/.test(row.rateLabel)));
  assert.doesNotMatch(beforeReset.notes.join('\n'), /3\.10%/);
  assert.match(beforeReset.notes.join('\n'), /虚拟一年期LPR报价按每季度首月15日重定价生效/);
  assert.doesNotThrow(() => calculateLendingRules(input({
    cutoff: '2026-04-15', includeEnd: false, unit: 'lpr', lpr: 'missing', lprReset: 15,
  })));
  assert.throws(() => calculateLendingRules(input({
    cutoff: '2026-04-15', unit: 'lpr', lpr: 'missing', lprReset: 15,
  })), /2026-04-15.*调整生效日/);

  const reset = calculateLendingRules(input({ cutoff: '2026-04-20', unit: 'lpr', lprFactor: 100, lprReset: 15 }));
  assert.ok(reset.rows.some(row => row.end === '2026-04-14' && /2026-01-01.*3\.00%/.test(row.rateLabel)));
  assert.ok(reset.rows.some(row => row.start === '2026-04-15' && /2026-04-01.*3\.10%.*自2026-04-15生效/.test(row.rateLabel)));
  assert.ok(reset.rows.every(row => !(row.start <= '2026-04-14' && row.end >= '2026-04-15')));
  assert.match(reset.notes.join('\n'), /3\.10%（自2026-04-15生效）/);
});

test('固定年、季、月、日利率及360/365天口径均按整数比例换算', () => {
  const common = { cutoff: '2026-02-28', rate: 10_000 } as const;
  assert.equal(calculateLendingRules(input({ ...common, unit: 'year' })).interestFen, 16_000);
  assert.equal(calculateLendingRules(input({ ...common, unit: 'quarter' })).interestFen, 64_000);
  assert.equal(calculateLendingRules(input({ ...common, unit: 'month' })).interestFen, 192_000);
  assert.equal(calculateLendingRules(input({ ...common, unit: 'day' })).interestFen, 5_840_000);
  assert.equal(calculateLendingRules(input({ ...common, unit: 'year', basis: 360 })).interestFen, 16_222);
  assert.equal(calculateLendingRules(input({ ...common, unit: 'day', basis: 360 })).interestFen, 5_840_000);
});

test('BigInt 精确取分覆盖两段各0.005元，逐段与汇总取分保留可解释尾差', () => {
  assert.equal(roundFractionToFen(1n, 2n), 1);
  assert.equal(roundFractionToFen(1n, 2n) + roundFractionToFen(1n, 2n), 2);
  assert.equal(roundFractionToFen(2n, 2n), 1);
  const segment = calculateLendingRules(input({ rate: 2, rounding: 'segment' }));
  const total = calculateLendingRules(input({ rate: 2, rounding: 'total' }));
  assert.equal(segment.interestFen, 7);
  assert.equal(segment.differenceFen, 0);
  assert.equal(total.rows.reduce((sum, row) => sum + row.amountFen, 0), 7);
  assert.equal(total.interestFen, 6);
  assert.equal(total.differenceFen, -1);
  assert.match(total.notes.join('\n'), /逐行展示合计7分，应计总额6分，尾差-1分.*不按展示值二次舍入/);
  assert.throws(() => roundFractionToFen(-1n, 2n), RangeError);
  assert.throws(() => roundFractionToFen(1n, 0n), RangeError);
});

test('非法日期、数值、枚举与布尔值在计算层独立拒绝', () => {
  for (const cutoff of ['2026-02-29', '2026-04-31', '2026-2-28', '2026-02-27', '2026-07-01', '2026-03-01T00:00:00Z']) {
    assert.throws(() => calculateLendingRules(input({ cutoff })), RangeError);
  }
  for (const rate of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => calculateLendingRules(input({ rate })), RangeError);
  }
  for (const lprFactor of [0, 1.5, 1001, NaN]) {
    assert.throws(() => calculateLendingRules(input({ lprFactor })), RangeError);
  }
  assert.throws(() => calculateLendingRules(input({ basis: 366 as 365 })), /360 或 365/);
  assert.throws(() => calculateLendingRules(input({ unit: 'week' as 'year' })), /利率单位/);
  assert.throws(() => calculateLendingRules(input({ lprReset: 10 as 1 })), /1 日或 15 日/);
  assert.throws(() => calculateLendingRules(input({ includeStart: 1 as unknown as boolean })), /放款首日/);
  assert.throws(() => calculateLendingRules(input({ claimedFen: Infinity })), /律师独立主张金额/);
});

test('无保证时不生成保证金额说明，有保证时只说明剩余本金', () => {
  const unsecured = calculateLendingRules(input({ secured: false }));
  assert.match(unsecured.notes.at(-1) ?? '', /未选择保证责任/);
  assert.doesNotMatch(unsecured.notes.at(-1) ?? '', /连带责任保证范围/);
  const secured = calculateLendingRules(input({ secured: true, cutoff: '2026-03-31' }));
  assert.match(secured.notes.at(-1) ?? '', /仅为截止日剩余本金110000\.00元/);
});
