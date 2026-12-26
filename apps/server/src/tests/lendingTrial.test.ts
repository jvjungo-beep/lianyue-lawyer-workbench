import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { generateLendingTrial } from '../modules/drafting/lendingTrial.js';
import { scanXmlElementTags } from '../modules/drafting/xmlText.js';

const example = { secondPayment: 80000, repaid: 50000 };
const round2 = new URL('../../../../docs/acceptance/2026-12-26/module7-element-complaint-virtual-test/02_第二轮虚拟填表.docx', import.meta.url);

function documentXml(buffer: Buffer) {
  const xml = strFromU8(unzipSync(buffer)['word/document.xml']);
  scanXmlElementTags(xml);
  return xml;
}

function cellTexts(xml: string) {
  return Array.from(xml.matchAll(/<w:tc\b.*?<\/w:tc>/gs), ([cell]) =>
    Array.from(cell.matchAll(/<w:t\b[^>]*>(.*?)<\/w:t>/gs), match => match[1]).join(''));
}

test('离线试填合并六表，逐格核对第二轮原稿并仅允许已确认的诉请、金额格式及证据变更', () => {
  const result = generateLendingTrial(example);
  assert.deepEqual(result, generateLendingTrial(example));
  const xml = documentXml(result);
  assert.match(xml, /虚拟测试，禁止提交/);
  assert.equal(xml.match(/<w:sectPr\b/g)?.length, 1);
  assert.equal(xml.match(/<w:tbl\b/g)?.length, 1);
  assert.equal(xml.match(/☑/g)?.length, 22);
  assert.equal(xml.match(/□/g)?.length, 103);
  const cells = cellTexts(xml);
  assert.equal(cells.length, 86);
  const old = cellTexts(documentXml(readFileSync(round2)));
  assert.equal(old.length, 86);
  const plain = (s: string) => s.replace(/(\d),(?=\d{3})/g, '$1');
  assert.deepEqual(cells.flatMap((c, i) => plain(c) !== old[i] ? [i] : []), [19, 27, 31, 78]);
  assert.match(cells[19], /^（可完整表述诉讼请求.*）1、判令.*2、判令.*3、判令.*暂计人民币150,000元/);
  assert.match(cells[27], /赵丙.*本金150,000元.*仅限本金/);
  assert.match(cells[31], /是☑ 否□.*诉讼费用/);
  assert.equal(cells[78], '详见证据目录');
  const files = unzipSync(result);
  assert.doesNotMatch(strFromU8(files['word/settings.xml']), /docVar|commondata/);
  assert.doesNotMatch(strFromU8(files['docProps/core.xml']), /creator|lastModifiedBy/);
  assert.doesNotMatch(strFromU8(files['docProps/custom.xml']), /<property/);
});

test('第二笔放款和还本独立调整，诉请、事实和标的额始终按同一剩余本金计算', () => {
  for (const [secondPayment, repaid, total, balance] of [
    [1, 120000, 120001, 1],
    [80000, 1, 200000, 199999],
    [63000, 50000, 183000, 133000],
    [80000, 52000, 200000, 148000],
  ]) {
    const cells = cellTexts(documentXml(generateLendingTrial({ secondPayment, repaid }))).map(c => c.replaceAll(',', ''));
    const text = cells.join('\n');
    assert.ok(cells.includes(`${balance}元`));
    assert.ok(text.includes(`约定：${total}元实际提供：${total}元`));
    assert.ok(text.includes(`约定借款${total}元`));
    assert.ok(text.includes(`2025年3月5日，${secondPayment}元`));
    assert.ok(text.includes(`已还本金：${repaid}元`));
    assert.ok(text.includes(`分别转账120000元、${secondPayment}元。陈乙于2026年2月10日归还本金${repaid}元`));
    assert.ok(text.includes(`向原告林甲偿还借款本金${balance}元（`));
    assert.ok(text.includes(`2、判令被告赵丙对陈乙尚欠本金${balance}元承担连带清偿责任`));
    assert.ok(text.includes(`截至2026年3月10日止，尚欠本金${balance}元`));
    assert.ok(text.includes(`是☑　内容：被告赵丙对陈乙尚欠本金${balance}元承担连带清偿责任`));
    assert.ok(text.includes(`两被告均未清偿剩余本金${balance}元。`));
    assert.ok(text.includes('3、判令被告陈乙、赵丙承担本案诉讼费用。'));
    assert.ok(text.includes('一般保证□　连带责任保证☑'));
  }
});

test('旧版双金额接口仅允许两个正整数金额，不接受真实案件字段、字符串或越界值', () => {
  for (const invalid of [null, {}, [], { ...example, caseId: 'extra' }, { ...example, path: 'extra' },
    { secondPayment: 1 }, { repaid: 1 }, { ...example, secondPayment: 80001 }, { ...example, repaid: 120001 }]) {
    assert.throws(() => generateLendingTrial(invalid as typeof example), /仅允许|正整数/);
  }
  for (const value of [0, -1, 1.2, '1', true, null, NaN, Infinity]) {
    for (const field of Object.keys(example)) {
      assert.throws(() => generateLendingTrial({ ...example, [field]: value }), RangeError);
    }
  }
});

test('第四轮单一主表与两张计算附表同源，姓名、证据、金额、续计和签字栏完整', () => {
  const fourth = { ...example, scenario: 'round4' as const };
  const word = generateLendingTrial(fourth);
  assert.deepEqual(word, generateLendingTrial({ ...fourth, claimed: 140000 }));
  const xml = documentXml(word);
  const tables = xml.match(/<w:tbl>.*?<\/w:tbl>/gs)!;
  assert.equal(tables.length, 3);
  const cells = cellTexts(tables[0]);
  assert.equal(cells.length, 90);
  const summary = cells.find(c => c.startsWith('（可完整表述诉讼请求'))!;
  assert.deepEqual(summary.match(/\d、判令/g), ['1、判令', '2、判令', '3、判令', '4、判令', '5、判令', '6、判令']);
  assert.match(summary, /顾丙、魏丁.*沈甲、阿依古丽.*本金140,000元.*1,397元.*附表一.*580元.*4月21日起.*附表二.*律师费5,000元.*方戊.*保全费.*146,977元/);
  assert.ok(cells.includes('详见证据目录'));
  assert.ok(cells.includes('146,977元'));
  assert.equal(cells.filter(c => c.startsWith('姓名：') && c.includes('证件号码：000000')).length, 5);
  assert.doesNotMatch(xml, /林甲|陈乙|赵丙|010-00000000|无息/);
  assert.match(xml, /具状人（签字、盖章）：.*日期：.*附表一.*附表二/s);
  assert.equal(xml.match(/<w:pageBreakBefore\/>/g)?.length, 1);
  assert.equal(cellTexts(tables[1]).at(-1), '1397.00');
  assert.equal(cellTexts(tables[2]).at(-1), '580.00');
  for (const [run] of xml.matchAll(/<w:r>.*?<\/w:r>/gs)) {
    assert.match(run, /w:ascii="宋体" w:hAnsi="宋体" w:eastAsia="宋体" w:cs="宋体"/);
  }
});

test('第四轮变额后独立复算每段到分，保证本金、总额、事实和附表同步变动', () => {
  for (const [secondPayment, repaid] of [[1, 100000], [79999, 1], [70000, 60000], [56789, 45678]]) {
    const xml = documentXml(generateLendingTrial({ secondPayment, repaid, scenario: 'round4' }));
    const [body, term, late] = xml.match(/<w:tbl>.*?<\/w:tbl>/gs)!;
    const advance = 120000 + secondPayment;
    const early = advance - repaid;
    const balance = early - 10000;
    // 日万一与万二，单位整数元折分后取整。
    const cents = (value: number) => Math.floor((value + 50) / 100);
    const termFen = 37200 + cents(advance * 28) + cents(early * 31);
    const lateFen = cents(early * 20) + cents(balance * 20);
    const total = (balance * 100 + termFen + lateFen + 500000) / 100;
    const fields = cellTexts(body).map(c => c.replaceAll(',', ''));
    assert.equal(cellTexts(term).at(-1), (termFen / 100).toFixed(2));
    assert.equal(cellTexts(late).at(-1), (lateFen / 100).toFixed(2));
    const money = Number.isInteger(total) ? String(total) : total.toFixed(2);
    assert.ok(fields.includes(money + '元'));
    assert.ok(fields.some(c => c.includes('暂计人民币' + money + '元')));
    assert.ok(fields.some(c => c.includes('2月1日转账' + secondPayment + '元') && c.includes('尚欠本金' + balance + '元')));
    assert.ok(fields.some(c => c.includes('方戊对顾丙、魏丁尚欠本金' + balance + '元')));
  }
});
