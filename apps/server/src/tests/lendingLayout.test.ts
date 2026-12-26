import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { applyLendingLayout, normalizeLendingFonts } from '../modules/drafting/lendingLayout.js';
import { decodeXmlEntities, scanXmlElementTags } from '../modules/drafting/xmlText.js';

const template = new URL('../../vendor/element-complaint-pipeline/skill/element-complaint-pipeline/assets/02-民间借贷纠纷民事起诉状.docx', import.meta.url);
const main = 'word/document.xml';
const font = '<w:rFonts w:ascii="宋体" w:hAnsi="宋体" w:eastAsia="宋体" w:cs="宋体"/>';

function cells(xml: string) {
  return Array.from(xml.matchAll(/<w:tc\b.*?<\/w:tc>/gs), ([tc]) =>
    Array.from(tc.matchAll(/<w:t\b[^>]*>(.*?)<\/w:t>/gs), m => decodeXmlEntities(m[1])).join(''));
}

test('多方试填合并六表，逐格保留长地址、空栏、手填线、提示与勾选，标题和落款防孤行', () => {
  const files = unzipSync(readFileSync(template));
  const address = '虚拟长地址'.repeat(24) + '&amp;甲座&lt;01&gt;☑';
  const before = strFromU8(files[main])
    .replace('（民间借贷纠纷）</w:t>', '（民间借贷纠纷）</w:t><w:br/><w:t>虚拟测试，禁止提交</w:t>')
    .replace(/<w:tr\b.*?<\/w:tr>/gs, row => {
      const label = cells(row)[0];
      if (label === '原告（自然人）') return row + row.replace('姓名：', '姓名：甲二' + address);
      if (label === '被告（自然人）') return row + row.replace('姓名：', '姓名：乙二') + row.replace('姓名：', '姓名：乙三');
      if (label.startsWith('（可完整表述诉讼请求')) {
        return row.replace('</w:tc>', '<w:p><w:r><w:t>1、虚拟诉请正文</w:t></w:r></w:p></w:tc>');
      }
      return row;
    });
  files[main] = strToU8(before);
  applyLendingLayout(files);
  const xml = strFromU8(files[main]);
  assert.equal(cells(xml).length, 90);
  assert.deepEqual(cells(xml), cells(before));
  assert.equal(xml.match(/<w:u /g)?.length, before.match(/<w:u /g)?.length);
  assert.equal(xml.match(/<w:sectPr>/g)?.length, 1);
  assert.equal(xml.match(/<w:tbl>/g)?.length, 1);
  assert.equal(xml.match(/<w:gridSpan w:val="2"\/>/g)?.length, 8);
  assert.equal(xml.match(/<w:cantSplit\/>/g)?.length, 49);
  assert.doesNotMatch(xml, /nextPage|w:hRule="exact"|w:lineRule="exact"|w:startChars|w:noWrap/);
  assert.match(xml, /w:hanging="440"/);
  assert.match(xml, /虚拟测试，禁止提交/);
  const paragraphs = xml.match(/<w:p>.*?<\/w:p>/gs)!;
  for (const p of paragraphs) {
    assert.match(p, /<w:kinsoku\/>/);
    if (p.includes('（可完整表述')) assert.match(p, /<w:spacing w:val="-5"\/>/);
  }
  for (const title of ['当事人信息', '诉讼请求', '事实与理由', '对纠纷解决方式的意愿', '是否考虑先行调解', '具状人（签字、盖章）：']) {
    assert.match(paragraphs.find(p => p.includes('>' + title + '</w:t>'))!, /<w:keepNext\/>/);
  }
  const rows = xml.match(/<w:tr>.*?<\/w:tr>/gs)!;
  const start = rows.findIndex(row => cells(row)[0] === '诉讼请求');
  for (const row of rows.slice(start, start + 9)) {
    for (const [p] of row.matchAll(/<w:p>.*?<\/w:p>/gs)) assert.match(p, /<w:keepNext\/>/);
  }
  assert.doesNotMatch(rows[start + 9], /<w:keepNext\/>/);
  for (const row of rows.slice(-4)) {
    for (const [p] of row.matchAll(/<w:p>.*?<\/w:p>/gs)) assert.match(p, /<w:keepNext\/>/);
  }
  assert.match(paragraphs.at(-1)!, />日期：<\/w:t>/);
  for (const [name, data] of Object.entries(files)) {
    if (!name.startsWith('word/') || !name.endsWith('.xml')) continue;
    const part = strFromU8(data);
    scanXmlElementTags(part);
    assert.ok(!part.includes('宋体-简'));
    for (const [prop] of part.matchAll(/<w:rPr>.*?<\/w:rPr>/gs)) assert.ok(prop.includes(font), name);
    for (const [run] of part.matchAll(/<w:r>.*?<\/w:r>/gs)) assert.ok(run.includes(font), name);
  }
  assert.match(strFromU8(files['word/fontTable.xml']), /<w:font w:name="宋体">/);
  assert.doesNotMatch(strFromU8(files['word/theme/theme1.xml']), /typeface="(?!宋体")/);
});

test('补入附表后再次统一宋体，保留强调与字号，重复执行不变', () => {
  const files = { [main]: strToU8('<w:p><w:r><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:b/><w:sz w:val="22"/></w:rPr><w:t>☑</w:t></w:r><w:r><w:t>123</w:t></w:r></w:p>') };
  normalizeLendingFonts(files);
  const xml = strFromU8(files[main]);
  scanXmlElementTags(xml);
  assert.equal(xml.split(font).length, 3);
  assert.match(xml, /<w:b\/><w:sz w:val="22"\/>/);
  assert.doesNotMatch(xml, /asciiTheme/);
  normalizeLendingFonts(files);
  assert.equal(strFromU8(files[main]), xml);
});

test('原件缺虚拟标记时不得输出重排结果', () => {
  const files = unzipSync(readFileSync(template));
  const original = files[main];
  assert.throws(() => applyLendingLayout(files), /虚拟标记/);
  assert.equal(files[main], original);
});
