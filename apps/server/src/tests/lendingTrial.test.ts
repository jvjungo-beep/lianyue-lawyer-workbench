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

test('离线试填可重复生成，86 格文本与第二轮样张一致，保留原分节、空栏并标注虚拟测试', () => {
  const result = generateLendingTrial(example);
  assert.deepEqual(result, generateLendingTrial(example));
  const xml = documentXml(result);
  assert.match(xml, /虚拟测试，禁止提交/);
  assert.equal(xml.match(/<w:sectPr\b/g)?.length, 5);
  assert.equal(xml.match(/<w:tbl\b/g)?.length, 6);
  assert.equal(xml.match(/☑/g)?.length, 22);
  assert.equal(xml.match(/□/g)?.length, 103);
  const cells = cellTexts(xml);
  assert.equal(cells.length, 86);
  assert.deepEqual(cells, cellTexts(documentXml(readFileSync(round2))));
  const files = unzipSync(result);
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
    const cells = cellTexts(documentXml(generateLendingTrial({ secondPayment, repaid })));
    const text = cells.join('\n');
    assert.ok(cells.includes(`${balance}元`));
    assert.ok(text.includes(`约定：${total}元实际提供：${total}元`));
    assert.ok(text.includes(`约定借款${total}元`));
    assert.ok(text.includes(`2025年3月5日，${secondPayment}元`));
    assert.ok(text.includes(`已还本金：${repaid}元`));
    assert.ok(text.includes(`分别转账120000元、${secondPayment}元。陈乙于2026年2月10日归还本金${repaid}元`));
    assert.ok(text.includes(`向原告林甲偿还借款本金人民币${balance}元。`));
    assert.ok(text.includes(`对被告陈乙的上述${balance}元本金债务承担连带清偿责任。`));
    assert.ok(text.includes(`截至2026年3月10日止，尚欠本金${balance}元`));
    assert.ok(text.includes(`赵丙对陈乙尚欠本金${balance}元承担连带清偿责任。`));
    assert.ok(text.includes(`两被告均未清偿剩余本金${balance}元。`));
    assert.ok(text.includes('3. 判令被告陈乙、赵丙承担本案诉讼费用。'));
    assert.ok(text.includes('一般保证□　连带责任保证☑'));
  }
});

test('只接受两个正整数金额，不接受真实案件字段、字符串或越界值', () => {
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
