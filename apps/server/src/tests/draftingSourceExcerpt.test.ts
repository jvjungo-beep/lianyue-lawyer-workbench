import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDraftingSourceExcerpt } from '../modules/drafting/sourceExcerpt.js';

test('R14 长材料按码点分段：首段两处提示遗漏但请求正文无尾标，尾段完整命中且无半字符或提示混入', () => {
  const prefix = '☀️中文开头，含表情😀与换行。\n';
  const tailMarker = '【尾标-29030-完整命中】';
  const tailChars = Array.from(tailMarker);
  const chars = Array.from(prefix);
  while (chars.length < 29030 - tailChars.length) chars.push(chars.length % 97 === 0 ? '😀' : chars.length % 53 === 0 ? '\n' : '中');
  chars.push(...tailChars);
  assert.equal(chars.length, 29030);
  const pages = [
    { pageNumber: 1, text: chars.slice(0, 14500).join('') },
    { pageNumber: 2, text: '' },
    { pageNumber: 3, text: chars.slice(14500).join('') }
  ];
  const head = buildDraftingSourceExcerpt(pages);
  assert.equal(head.truncated, true);
  assert.equal(head.range, 'head');
  assert.equal(Array.from(head.text).length, 24900);
  assert.equal(head.text.includes(tailMarker), false, '前段实际请求不得包含尾标');
  assert.equal(head.text.includes('仅展示前段'), false, '提示不得混入请求正文');
  assert.equal(/[\ud800-\udbff]$/.test(head.text), false, '按码点截取不得留下半个代理字符');
  assert.match(head.omittedNote, /遗漏后段/);
  assert.match(head.omittedNote, /改选尾段/);
  assert.deepEqual(head.missingTextPages, [2], '缺文字页必须列明');
  assert.equal(head.totalPages, 3);
  assert.equal(head.totalChars, 29030 + '〔第 1 页〕 '.length + 1 + '〔第 3 页〕 '.length);
  assert.equal(head.includedPages.includes(1), true);
  assert.equal(head.pageRange?.from, 1);

  const tail = buildDraftingSourceExcerpt(pages, { range: 'tail' });
  assert.equal(tail.text.includes(tailMarker), true, '尾段必须完整命中尾标');
  assert.equal(Array.from(tail.text).length, 24900);
  assert.equal(tail.truncated, true);
  assert.equal(tail.omittedNote.includes('改选前段'), true);
  assert.equal(tail.text.includes('遗漏前段'), false, '提示不得混入请求正文');
  assert.equal(tail.includedPages.includes(3), true);
  assert.equal(tail.pageRange?.to, 3);
  const bytes = Buffer.from(tail.text, 'utf8').toString('utf8');
  assert.equal(bytes, tail.text, '中文与表情 UTF-8 边界完整');
  assert.deepEqual([...tail.text].join(''), tail.text);
});

test('R14 未截断时不产生假遗漏；边界截断和空文字层分别处理', () => {
  const short = buildDraftingSourceExcerpt([{ pageNumber: 1, text: '短材料' }]);
  assert.equal(short.truncated, false);
  assert.equal(short.omittedChars, 0);
  assert.equal(short.omittedNote, '');
  assert.equal(short.pageRange?.from, 1);
  assert.throws(() => buildDraftingSourceExcerpt([{ pageNumber: 1, text: '   ' }]), /无可用文字层/);
  const emoji = buildDraftingSourceExcerpt([{ pageNumber: 1, text: '😀'.repeat(200) }], { limit: 101 });
  assert.equal(Array.from(emoji.text).length, 101);
  assert.equal(/[\ud800-\udbff]$/.test(emoji.text), false);
});
