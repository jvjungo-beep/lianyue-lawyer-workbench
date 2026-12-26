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
