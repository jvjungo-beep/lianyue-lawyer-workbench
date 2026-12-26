import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { randomUUID } from 'node:crypto';
import { draftStore, internalWord, materialExcerpt } from '../modules/drafting/index.js';

test('材料与旧 DOC 转换结果仅在超长时标明截断，提示包含在摘录上限内', () => {
  const exact = '甲'.repeat(25000);
  assert.equal(materialExcerpt(exact), exact);
  const excerpt = materialExcerpt(exact + '尾');
  assert.equal(excerpt, '甲'.repeat(24900) + '\n〔仅展示前段，须核对原件〕');
  assert.ok(excerpt.length <= 25000);
});

test('draft versions are immutable, reject stale edits and isolate case scopes', () => {
  const root = mkdtempSync(join(tmpdir(), 'ly-letter-'));
  const store = draftStore(root, '');
  const id = randomUUID();
  assert.equal(store.save(id, 0, 'first'), 1);
  assert.throws(() => store.save(id, 0, 'other'));
  assert.equal(store.save(id, 1, 'second'), 2);
  assert.equal(store.read(id, 1), 'first');
  assert.equal(store.list()[0].version, 2);
  assert.throws(() => draftStore(root, 'another').read(id, 1));
  assert.throws(() => store.read('../', 1));
});
test('reject linked draft folder', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'ly-link-'));
  symlinkSync(tmpdir(), join(root, '.letter-drafts'));
  assert.throws(() => draftStore(root, '').list());
});
test('Word export always marks internal drafts and escapes user content', async () => {
  const zip = unzipSync(await internalWord('甲方 & 乙方<测试>'));
  const xml = strFromU8(zip['word/document.xml']);
  assert.match(xml, /内部草稿/);
  assert.match(xml, /&amp;/);
  assert.match(xml, /&lt;测试&gt;/);
});

test('律师函导出保留序号与金额之间的换页、垂直制表和换行，其他非法字符定位到段', async () => {
  for (const separator of ['\f', '\v', '\n', '\r\n']) {
    const zip = unzipSync(await internalWord('摘要见附表1' + separator + '100.00元'));
    const xml = strFromU8(zip['word/document.xml']);
    const paragraphs = [...xml.matchAll(/<w:p>[\s\S]*?<\/w:p>/g)].map(([p]) => p.replace(/<[^>]*>/g, ''));
    assert.deepEqual(paragraphs.slice(2), ['摘要见附表1', '100.00元']);
  }
  for (const invalid of ['\u0000', '\u001f', '\ud800', '\uffff']) {
    await assert.rejects(internalWord('第一段\n附表1' + invalid + '100.00元'), {
      statusCode: 400, message: /第 2 段.*XML 1\.0/,
    });
  }
});
