import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateSchedule, renderScheduleAppendix } from '../modules/drafting/lendingSchedule.js';
import { scanXmlElementTags } from '../modules/drafting/xmlText.js';

const april = { start: '2026-04-01', end: '2026-04-30', baseFen: 10000000, rateBps: 365 };
const may = { start: '2026-05-01', end: '2026-05-31', baseFen: 8000000, rateBps: 365 };
const june = { start: '2026-06-01', end: '2026-06-10', baseFen: 8000000, rateBps: 730 };
const input = { title: '借期利息计算表', segments: [april, may], dayBasis: 365 as const };

test('第三轮虚拟样张按还本前后基数和逾期费率分别计算，不续算未来金额', () => {
  const term = calculateSchedule(input);
  assert.deepEqual(term.segments, [
    { ...april, days: 30, amountFen: 30000 },
    { ...may, days: 31, amountFen: 24800 },
  ]);
  assert.equal(term.totalFen, 54800);
  const overdue = calculateSchedule({ ...input, title: '逾期利息计算表', segments: [june] });
  assert.equal(overdue.totalFen, 16000);
  assert.equal(overdue.segments[0].days, 10);
  assert.equal(may.baseFen + term.totalFen + overdue.totalFen, 8070800);
});

test('闰年跨月按自然日计算，空档不计，输入顺序不变，360 天口径逐段半分进一分', () => {
  const a = { start: '2024-02-28', end: '2024-03-01', baseFen: 500, rateBps: 3600 };
  const b = { ...a, start: '2024-03-04', end: '2024-03-04' };
  const segments = Object.freeze([b, a]);
  const result = calculateSchedule({ title: '违约金计算表', dayBasis: 360, segments });
  assert.deepEqual(result.segments, [{ ...b, days: 1, amountFen: 1 }, { ...a, days: 3, amountFen: 2 }]);
  assert.equal(result.totalFen, 3);
  assert.equal(calculateSchedule({ ...input, dayBasis: 360, segments: [{ ...b, baseFen: 499 }] }).totalFen, 0);
});

test('拒绝不合法的日期、区间、基数、费率或折算天数', () => {
  for (const start of ['2026-02-29', '2026-04-31', '2026-4-01', '0000-01-01', '2026-05-01', '2026-04-01T00:00:00Z']) {
    assert.throws(() => calculateSchedule({ ...input, segments: [{ ...april, start }] }), RangeError);
  }
  for (const bad of [NaN, Infinity, -1, 0.01, 2 ** 53]) {
    assert.throws(() => calculateSchedule({ ...input, segments: [{ ...april, baseFen: bad }] }), RangeError);
    assert.throws(() => calculateSchedule({ ...input, segments: [{ ...april, rateBps: bad }] }), RangeError);
  }
  assert.throws(() => calculateSchedule({ ...input, segments: [] }), RangeError);
  assert.throws(() => calculateSchedule({ ...input, dayBasis: 366 as 365 }), RangeError);
});

test('同期拒绝逆序重叠及边界日重复，独立分期分别计费并展示期次', () => {
  const a = { ...april, trancheId: '甲' };
  const b = { ...april, trancheId: '乙' };
  for (const segments of [[may, { ...april, end: may.start }], [a, b, a], [a, april], [a, { ...b, trancheId: ' ' }]]) {
    assert.throws(() => calculateSchedule({ ...input, segments }), /重叠|期次/);
  }
  const schedule = calculateSchedule({ ...input, title: '逾期付款损失计算表', segments: [a, b] });
  assert.equal(schedule.totalFen, 60000);
  assert.match(renderScheduleAppendix([schedule]), /期次.*甲.*乙.*600\.00/);
});

test('大额中间乘积保持整数精度，单段和多段合计越界均拒绝', () => {
  const max = { ...april, baseFen: Number.MAX_SAFE_INTEGER, rateBps: 120000 };
  const data = { ...input, dayBasis: 360 as const, segments: [max] };
  const schedule = calculateSchedule(data);
  assert.equal(schedule.totalFen, max.baseFen);
  assert.match(renderScheduleAppendix([schedule]), /90071992547409\.91/);
  assert.throws(() => calculateSchedule({ ...data, segments: [{ ...max, rateBps: 120001 }] }), /安全整数/);
  assert.throws(() => calculateSchedule({ ...data, segments: [max, may] }), /安全整数/);
});

test('附表整组另起一页，标题与表头不孤立，表头重复，行不拆分，数字及文字均用宋体', () => {
  assert.equal(renderScheduleAppendix([]), '');
  const xml = renderScheduleAppendix([
    calculateSchedule(input),
    calculateSchedule({ ...input, title: '逾期利息<&>', dayBasis: 360, segments: [june] }),
  ]);
  scanXmlElementTags(xml);
  assert.match(xml, /附表一　借期利息计算表.*3\.65%.*548\.00.*附表二　逾期利息&lt;&amp;&gt;.*÷360.*7\.30%.*162\.22/);
  assert.equal(xml.match(/虚拟测试，禁止提交/g)?.length, 2);
  assert.equal(xml.match(/<w:pageBreakBefore\/>/g)?.length, 1);
  assert.equal(xml.match(/<w:tbl>/g)?.length, 2);
  assert.equal(xml.match(/<w:tblHeader\/>/g)?.length, 2);
  assert.equal(xml.match(/<w:right w:w="90" w:type="dxa"\/><\/w:tblCellMar>/g)?.length, 2);
  assert.equal(xml.match(/<w:cantSplit\/>/g)?.length, 7);
  for (const [p] of xml.matchAll(/<w:p>.*?<\/w:p>/gs)) {
    if (/附表|虚拟测试|起始日/.test(p)) assert.match(p, /<w:keepNext\/>/);
    assert.match(p, /<w:r><w:rPr><w:rFonts w:ascii="宋体" w:hAnsi="宋体" w:eastAsia="宋体" w:cs="宋体"\/>/);
  }
  assert.doesNotMatch(xml, /<w:sectPr|<w:body/);
});
