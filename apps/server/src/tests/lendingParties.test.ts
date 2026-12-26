import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { buildLendingParties, round2Parties, round4Parties, type LendingParties } from '../modules/drafting/lendingParties.js';
import { scanXmlElementTags } from '../modules/drafting/xmlText.js';

function load(path: string) {
  return strFromU8(unzipSync(readFileSync(new URL(path, import.meta.url)))['word/document.xml']);
}
const source = load('../../vendor/element-complaint-pipeline/skill/element-complaint-pipeline/assets/02-民间借贷纠纷民事起诉状.docx');

function rows(xml: string) {
  return Array.from(xml.matchAll(/<w:tbl\b.*?<\/w:tbl>/gs), ([table]) => table.match(/<w:tr\b.*?<\/w:tr>/gs) ?? []);
}

test('一原告、一借款人、无保证人时不增加空行，明确无代理仍保留空白栏', () => {
  const { xml, cells } = buildLendingParties(source, { ...round2Parties, guarantors: [], agent: null });
  assert.equal(xml, source);
  assert.doesNotMatch(cells['1.3.2'].join(''), /010-00000000/);
  assert.deepEqual(Object.keys(cells), ['1.3.2', '2.1.2', '2.2.2']);
  assert.deepEqual(cells['2.1.2'], ['有□', '姓名：', '单位：　　　　职务：　　　　联系电话：', '代理权限：一般授权□　特别授权□', '无☑']);
});

test('第二轮双方、保证人与律师各格沿用参考稿', () => {
  const reference = rows(load('../../../../docs/acceptance/2026-12-26/module7-element-complaint-virtual-test/02_第二轮虚拟填表.docx'));
  const { xml, cells } = buildLendingParties(source, round2Parties);
  assert.deepEqual(rows(xml).map(t => t.length), reference.map(t => t.length));
  assert.deepEqual(Object.keys(cells), ['1.3.2', '2.1.2', '2.2.2', '2.3.2']);
  for (const [key, lines] of Object.entries(cells)) {
    const [table, row, column] = key.split('.').map(Number);
    const cell = reference[table - 1][row - 1].match(/<w:tc\b.*?<\/w:tc>/gs)![column - 1];
    assert.equal(lines.join(''), cell.replace(/<[^>]*>/g, ''));
  }
});

test('第四轮只复制自然人行，长姓名和两处地址完整，借款人与保证人分列且无旧样例残留', () => {
  const { xml, cells } = buildLendingParties(source, round4Parties);
  scanXmlElementTags(xml);
  const [first, second, ...rest] = rows(source);
  assert.deepEqual(rows(xml), [
    [first[0], first[1], first[2], first[2], first[3]],
    [second[0], second[1], second[1], second[1], second[2], second[3]], ...rest,
  ]);
  assert.deepEqual(Object.keys(cells), ['1.3.2', '1.4.2', '2.1.2', '2.2.2', '2.3.2', '2.4.2']);
  const long = round4Parties.plaintiffs[1];
  assert.equal(cells['1.4.2'][0], '姓名：阿依古丽·星河·云杉·海棠·示例乙');
  assert.deepEqual(cells['1.4.2'].slice(4), [
    '住所地（户籍所在地）：' + long.address, '经常居住地：' + long.residence, '证件类型：居民身份证', '证件号码：' + long.idNumber,
  ]);
  assert.equal(cells['2.2.2'][0], '姓名：顾丙（共同借款人）');
  assert.equal(cells['2.3.2'][0], '姓名：魏丁（共同借款人）');
  assert.equal(cells['2.4.2'][0], '姓名：方戊（连带责任保证人）');
  assert.equal(cells['2.1.2'].at(-1), '无☑');
  assert.doesNotMatch(Object.values(cells).flat().join(''), /林甲|陈乙|赵丙|周丁|律师事务所|010-00000000/);
});

test('追加第三原告及第二保证人时坐标按各表独立增长', () => {
  const { xml, cells } = buildLendingParties(source, {
    ...round4Parties,
    plaintiffs: [...round4Parties.plaintiffs, ...round2Parties.plaintiffs],
    guarantors: [...round4Parties.guarantors, ...round2Parties.guarantors],
  });
  assert.deepEqual(rows(xml).slice(0, 2).map(t => t.length), [6, 7]);
  assert.equal(cells['1.5.2'][0], '姓名：林甲');
  assert.equal(cells['2.5.2'][0], '姓名：赵丙（连带责任保证人）');
});

test('缺少必要当事人、代理情况未知、坐标错位或重复扩行时拒绝生成', () => {
  for (const change of [{ plaintiffs: [] }, { borrowers: [] }, { guarantors: null }, { agent: undefined },
    { plaintiffs: [{ ...round2Parties.plaintiffs[0], name: '   ' }] }]) {
    assert.throws(() => buildLendingParties(source, { ...round2Parties, ...change } as LendingParties), TypeError);
  }
  for (const bad of [source.replaceAll('原告', '错位'), source + '<w:tbl></w:tbl>', buildLendingParties(source, round4Parties).xml]) {
    assert.throws(() => buildLendingParties(bad, round2Parties), /候选模板/);
  }
});
