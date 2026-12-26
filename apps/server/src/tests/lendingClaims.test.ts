import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLendingClaims, formatFen } from '../modules/drafting/lendingClaims.js';
import { round2Parties, round4Parties } from '../modules/drafting/lendingParties.js';
import { calculateSchedule } from '../modules/drafting/lendingSchedule.js';

const simple = { parties: round2Parties, balanceFen: 15000000, asOf: '2026-03-10', schedules: [], lawyerFeeFen: 0 };
const term = calculateSchedule({
  title: '借期利息计算表', dayBasis: 365,
  segments: [
    { start: '2026-02-01', end: '2026-03-31', baseFen: 8000100, rateBps: 365 },
    { start: '2026-01-01', end: '2026-01-31', baseFen: 10000162, rateBps: 365 },
  ],
});
const late = calculateSchedule({
  title: '逾期利息计算表', dayBasis: 365,
  segments: [{ start: '2026-04-01', end: '2026-04-20', baseFen: 8000100, rateBps: 730 }],
});
const complex = {
  parties: round4Parties, balanceFen: 8000100, asOf: '2026-04-20', schedules: [term, late], lawyerFeeFen: 500000,
};

test('金额按整数分分组，整元省略小数，余分补足两位，不丢失大额尾数', () => {
  assert.deepEqual([0, 1, 10, 123456700, Number.MAX_SAFE_INTEGER].map(formatFen),
    ['0', '0.01', '0.10', '1,234,567', '90,071,992,547,409.91']);
  for (const bad of [-1, Infinity, NaN, 0.1, 2 ** 53]) assert.throws(() => formatFen(bad), RangeError);
  assert.throws(() => buildLendingClaims({ ...complex, lawyerFeeFen: Number.MAX_SAFE_INTEGER }), RangeError);
});

test('第二轮无息仅列本金、保证和两被告承担诉讼费用，保留原有全部勾选项', () => {
  const { cells, totalFen } = buildLendingClaims(simple);
  assert.equal(totalFen, simple.balanceFen);
  const lines = cells['3.3.1'];
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^1、判令被告陈乙向原告林甲偿还借款本金150,000元（/);
  assert.match(lines[1], /^2、判令被告赵丙对陈乙尚欠本金150,000元承担连带清偿责任/);
  assert.equal(lines[2], '3、判令被告陈乙、赵丙承担本案诉讼费用。');
  assert.match(lines[3], /暂计人民币150,000元（截至2026年3月10日）/);
  assert.match(cells['3.5.2'].join(''), /尚欠利息0元.*均无息.*是□　否☑/);
  assert.equal(cells['3.8.2'][1], '否☑');
  assert.doesNotMatch(Object.values(cells).flat().join(''), /附表|律师费|保全费/);
  for (const input of [simple, complex]) {
    const result = buildLendingClaims(input).cells;
    assert.equal(Object.keys(result).length, 9);
    for (const [i, count] of [2, 4, 2, 2, 2].entries()) {
      const line = result[`3.${5 + i}.2`].join('');
      assert.equal(line.match(/☑/g)?.length, 1);
      assert.equal(line.match(/[☑□]/g)?.length, count);
    }
  }
});

test('第四轮按附表逐段取分，正文省略中间分段，保证、未来利息和未定费用不重复计价', () => {
  const { cells, totalFen } = buildLendingClaims(complex);
  // 310.01 + 472.01 + 320.00，逐段取分与末尾统一取分相差一分。
  assert.equal(totalFen, 8610302);
  assert.deepEqual(cells['3.11.2'], ['86,103.02元']);
  const lines = cells['3.3.1'];
  assert.equal(lines.length, 7);
  assert.deepEqual(lines.slice(0, 6).map(line => line.slice(0, 2)), ['1、', '2、', '3、', '4、', '5、', '6、']);
  assert.match(lines[0], /顾丙、魏丁共同向原告沈甲、阿依古丽.*示例乙偿还借款本金80,001元/);
  assert.doesNotMatch(lines.slice(1).join(''), /阿依古丽|2月1日|1月31日/);
  assert.match(lines[1], /借期利息782\.02元（自2026年1月1日起.*3\.65%.*2026年3月31日.*详见附表一/);
  assert.match(lines[2], /逾期利息320元（自2026年4月1日起.*尚欠本金.*7\.30%.*暂计至2026年4月20日.*2026年4月21日起.*实际清偿.*详见附表二/);
  assert.match(lines[3], /律师费5,000元（/);
  assert.match(lines[4], /方戊.*尚欠本金80,001元承担连带清偿责任（仅限本金）/);
  assert.match(lines[5], /两借款人负担本案诉讼费、保全费（金额待定）/);
  assert.match(lines[6], /暂计人民币86,103\.02元/);
  assert.match(cells['3.4.2'][0], /尚欠本金80,001元/);
  assert.match(cells['3.5.2'].join(''), /尚欠利息1,102\.02元.*借期利息782\.02元.*附表一.*逾期利息320元.*附表二.*是☑　否□/);
  assert.match(cells['3.7.2'][0], /方戊.*本金80,001元.*仅限本金/);
  assert.match(cells['3.8.2'][0], /是☑.*律师费5,000元/);
  assert.match(cells['3.9.2'][0], /是☑.*两借款人.*保全费/);
  assert.deepEqual(cells['3.10.2'], ['无']);
});

test('拒绝错配的当事人、附表和截止日，不用缺失的数据填报诉请', () => {
  for (const change of [
    { parties: round2Parties }, { schedules: [term] }, { schedules: [late, term] },
    { asOf: '2026-04-21' }, { asOf: '2026-04-31' }, { schedules: [{ ...term, totalFen: 1 }, late] },
  ]) assert.throws(() => buildLendingClaims({ ...complex, ...change }), RangeError);
});

test('第四轮拒绝重复汇总逾期附表，改名、调换次序或借用同一天也不得重复计息', () => {
  for (const schedules of [
    [late, late], [term, term], [late, term], [{ ...late, title: term.title }, late],
    [term, { ...late, title: term.title }],
  ]) assert.throws(() => buildLendingClaims({ ...complex, schedules }), /附表/);
  for (const start of ['2026-03-31', '2026-04-02']) {
    const shifted = calculateSchedule({ ...late, segments: [{ ...late.segments[0], start }] });
    assert.throws(() => buildLendingClaims({ ...complex, schedules: [term, shifted] }), /附表/);
  }
});

test('第四轮校验表内连续性、暂计日期、最后一段本金和逐段金额', () => {
  const part = late.segments[0];
  for (const start of ['2026-04-10', '2026-04-12']) {
    const broken = calculateSchedule({ ...late, segments: [
      { ...part, end: '2026-04-10', trancheId: '甲' },
      { ...part, start, trancheId: '乙' },
    ] });
    assert.throws(() => buildLendingClaims({ ...complex, schedules: [term, broken] }), /附表/);
  }
  const inflated = { ...late, segments: [{ ...part, amountFen: part.amountFen * 2 }], totalFen: late.totalFen * 2 };
  assert.throws(() => buildLendingClaims({ ...complex, schedules: [term, inflated] }), /附表/);
  assert.throws(() => buildLendingClaims({ ...complex, balanceFen: complex.balanceFen + 1 }), /本金/);
  const longer = calculateSchedule({ ...late, segments: [{ ...part, end: '2026-04-21' }] });
  assert.throws(() => buildLendingClaims({ ...complex, schedules: [term, longer], asOf: '2026-04-21' }), /截止日/);
});
