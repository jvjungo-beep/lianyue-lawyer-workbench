import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { lendingRuleDefaults as defaults } from '@litigation/shared';
import { openRuleVersionCheck } from '../modules/drafting/lendingRuleVersions.js';

const privateRoot = () => mkdtempSync(join(tmpdir(), 'm7-version-'));

test('同一输入生成两次后从首版另存人工排版，三份独立可回读', () => {
  const root = privateRoot();
  const store = openRuleVersionCheck(root);
  const original = store.generate(defaults);
  const second = store.generate({ ...defaults });
  assert.notEqual(original.id, second.id);
  assert.equal(original.sha256, second.sha256);
  assert.equal(original.parent, null);
  const entries = unzipSync(original.bytes);
  const key = 'word/document.xml';
  const source = strFromU8(entries[key]);
  const edit = source.replace(/<w:spacing w:before="\d+"/, '<w:spacing w:before="64"');
  assert.notEqual(edit, source);
  entries[key] = strToU8(edit);
  const edited = store.copy(original.id, Buffer.from(zipSync(entries)));
  assert.equal(edited.status, 'edited-unchecked');
  assert.equal(edited.parent, original.id);
  assert.notEqual(edited.sha256, original.sha256);
  assert.deepEqual(edited.input, defaults);
  assert.equal(edited.template, original.template);
  const reopened = openRuleVersionCheck(root);
  for (const v of [original, second, edited]) {
    assert.deepEqual(reopened.read(v.id), v);
    if (process.platform !== 'win32') assert.equal(statSync(join(root, v.id + '.json')).mode & 0o077, 0);
  }
  assert.deepEqual(readdirSync(root).sort(), [original, second, edited].map(v => v.id + '.json').sort());
});

test('核对失败、不完整包、标记丢失、同名发布冲突和读回异常不提供新稿', () => {
  const root = privateRoot();
  const store = openRuleVersionCheck(root);
  const original = store.generate(defaults);
  assert.throws(() => store.generate({ ...defaults, claimedFen: 1 }), /校验/);
  assert.throws(() => store.generate({ ...defaults, caseId: 'x' }));
  assert.throws(() => store.generate(defaults, original.id), { statusCode: 409 });
  assert.throws(() => store.copy(original.id, Buffer.from(zipSync({}))), /正文/);
  const entries = unzipSync(original.bytes);
  const key = 'word/document.xml';
  entries[key] = strToU8(strFromU8(entries[key]).replaceAll('禁止提交', '普通文本'));
  assert.throws(() => store.copy(original.id, Buffer.from(zipSync(entries))), /标记/);
  assert.throws(() => store.copy(randomUUID(), original.bytes));
  assert.deepEqual(readdirSync(root), [original.id + '.json']);
  assert.deepEqual(store.read(original.id), original);
  const id = randomUUID();
  for (const suffix of ['.tmp', ' (冲突副本).json']) writeFileSync(join(root, id + suffix), '{}');
  assert.throws(() => store.read(id), { code: 'ENOENT' });
  const { bytes: _bytes, ...rest } = original;
  writeFileSync(join(root, id + '.json'), JSON.stringify({ ...rest, id, content: 'eA==' }), { mode: 0o600 });
  assert.throws(() => store.read(id), /不一致/);
});

test('不向同步目录或已被替换的私有目录发布，不创建备用位置', () => {
  const parent = privateRoot();
  const sync = join(parent, 'Nutstore Files');
  mkdirSync(sync, { mode: 0o700 });
  assert.throws(() => openRuleVersionCheck(sync).generate(defaults), /坚果云/);
  assert.deepEqual(readdirSync(sync), []);
  const root = join(parent, 'private');
  assert.throws(() => openRuleVersionCheck(root), { code: 'ENOENT' });
  mkdirSync(root, { mode: 0o700 });
  const store = openRuleVersionCheck(root);
  const saved = store.generate(defaults);
  const moved = join(parent, 'moved');
  renameSync(root, moved);
  mkdirSync(root, { mode: 0o700 });
  assert.throws(() => store.generate(defaults), /目录/);
  assert.deepEqual(readdirSync(root), []);
  assert.deepEqual(openRuleVersionCheck(moved).read(saved.id), saved);
});
