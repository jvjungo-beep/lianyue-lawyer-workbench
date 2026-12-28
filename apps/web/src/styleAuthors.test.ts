import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STYLE_AUTHORS_STORAGE_KEY,
  ensureStyleAuthor,
  loadStyleAuthors,
  parseStyleAuthors,
  saveStyleAuthors,
} from './styleAuthors';

const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const fallback = '33333333-3333-4333-8333-333333333333';

class MemoryStorage {
  data = new Map<string, string>();
  writes = 0;
  failRead = false;
  failWrite = false;
  failActiveWrite = false;
  getItem(key: string) {
    if (this.failRead) throw new Error('storage read denied');
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failWrite || (this.failActiveWrite && key.endsWith('.active'))) throw new Error('storage write denied');
    this.writes += 1;
    this.data.set(key, value);
  }
}

test('坏 JSON、null、对象、空数组和无效 UUID 均安全回退到单一默认作者', () => {
  for (const raw of ['{', null, 'null', '{}', '[]', '[{"id":"bad","name":"坏"}]']) {
    assert.deepEqual(parseStyleAuthors(raw, () => fallback), [{ id: fallback, name: '我的风格' }], String(raw));
  }
});

test('部分损坏保留有效项、去除重复 UUID 并规范化姓名', () => {
  const raw = JSON.stringify([
    { id: a, name: '甲' },
    { id: a, name: '重复甲' },
    null,
    { id: 'invalid', name: '无效' },
    { id: b, name: '  乙  ' },
    { id: fallback, name: '' },
  ]);
  assert.deepEqual(parseStyleAuthors(raw, () => fallback), [
    { id: a, name: '甲' },
    { id: b, name: '乙' },
  ]);
});

test('active 不存在时回退首个有效作者，初始化读取绝不直接写存储', () => {
  const storage = new MemoryStorage();
  storage.data.set(STYLE_AUTHORS_STORAGE_KEY, JSON.stringify([{ id: a, name: '甲' }, { id: b, name: '乙' }]));
  storage.data.set(STYLE_AUTHORS_STORAGE_KEY + '.active', JSON.stringify('not-present'));
  const loaded = loadStyleAuthors(storage, { createId: () => fallback });
  assert.deepEqual(loaded, {
    authors: [{ id: a, name: '甲' }, { id: b, name: '乙' }],
    activeId: a,
    readError: false,
  });
  assert.equal(storage.writes, 0);

  const empty = new MemoryStorage();
  assert.deepEqual(loadStyleAuthors(empty, { createId: () => fallback }), {
    authors: [{ id: fallback, name: '我的风格' }],
    activeId: fallback,
    readError: false,
  });
  assert.equal(empty.writes, 0);
});

test('localStorage 读取和写入异常均不抛出，写失败明确报告仅本次会话有效', () => {
  const unreadable = new MemoryStorage();
  unreadable.failRead = true;
  assert.doesNotThrow(() => loadStyleAuthors(unreadable, { createId: () => fallback }));
  assert.deepEqual(loadStyleAuthors(unreadable, { createId: () => fallback }), {
    authors: [{ id: fallback, name: '我的风格' }],
    activeId: fallback,
    readError: true,
  });

  const unwritable = new MemoryStorage();
  unwritable.failWrite = true;
  const result = saveStyleAuthors(unwritable, { authors: [{ id: a, name: '甲' }], activeId: a });
  assert.equal(result.ok, false);
  assert.equal(result.sessionOnly, true);
  assert.match(result.message, /本次会话/);
});

test('作者列表写入成功但 active 失败时准确报告部分持久化，不谎称两者均未保存', () => {
  const storage = new MemoryStorage();
  storage.failActiveWrite = true;
  const state = { authors: [{ id: a, name: '甲' }, { id: b, name: '乙' }], activeId: b };
  const result = saveStyleAuthors(storage, state);
  assert.deepEqual(result, {
    ok: false,
    sessionOnly: true,
    listPersisted: true,
    activePersisted: false,
    message: '作者列表已保存；当前作者选择仅在本次会话有效。',
  });
  assert.deepEqual(loadStyleAuthors(storage, { createId: () => fallback }).authors, state.authors);

  const unwritable = new MemoryStorage();
  unwritable.failWrite = true;
  assert.deepEqual(saveStyleAuthors(unwritable, state), {
    ok: false,
    sessionOnly: true,
    listPersisted: false,
    activePersisted: false,
    message: '无法写入浏览器存储，本次作者及选择变更仅在本次会话有效。',
  });
});

test('显式保存成功分别写入作者和 active，读取可恢复', () => {
  const storage = new MemoryStorage();
  const state = { authors: [{ id: a, name: '甲' }, { id: b, name: '乙' }], activeId: b };
  assert.deepEqual(saveStyleAuthors(storage, state), { ok: true, sessionOnly: false });
  assert.equal(storage.writes, 2);
  assert.deepEqual(loadStyleAuthors(storage, { createId: () => fallback }), { ...state, readError: false });
});

test('首次明确保存才补记默认作者，重复保存不改动已有作者和选择', () => {
  const storage = new MemoryStorage();
  const state = loadStyleAuthors(storage, { createId: () => a });
  assert.equal(storage.writes, 0);
  ensureStyleAuthor(storage, state);
  assert.equal(storage.data.get(STYLE_AUTHORS_STORAGE_KEY + '.active'), a);
  assert.equal(loadStyleAuthors(storage, { createId: () => b }).activeId, a);
  ensureStyleAuthor(storage, state);
  assert.equal(storage.writes, 2);
});

test('存储损坏、其他窗口先保存、读写失败时不静默覆盖或继续保存孤立版本', () => {
  const state = { authors: [{ id: a, name: '我的风格' }], activeId: a };
  for (const raw of ['{', '{}', '[null]', JSON.stringify([{ id: b, name: '乙' }])]) {
    const storage = new MemoryStorage();
    storage.data.set(STYLE_AUTHORS_STORAGE_KEY, raw);
    assert.throws(() => ensureStyleAuthor(storage, state), /未覆盖/);
    assert.equal(storage.data.get(STYLE_AUTHORS_STORAGE_KEY), raw);
    assert.equal(storage.writes, 0);
  }
  for (const key of ['failRead', 'failWrite', 'failActiveWrite'] as const) {
    const storage = new MemoryStorage();
    storage[key] = true;
    assert.throws(() => ensureStyleAuthor(storage, state), /无法读取|尚未保存/);
    storage[key] = false;
    ensureStyleAuthor(storage, state);
    assert.equal(storage.data.get(STYLE_AUTHORS_STORAGE_KEY + '.active'), a);
  }
  const orphan = new MemoryStorage();
  orphan.data.set(STYLE_AUTHORS_STORAGE_KEY + '.active', b);
  assert.throws(() => ensureStyleAuthor(orphan, state), /未覆盖/);
  assert.equal(orphan.writes, 0);
});

test('作者名称上限与读回一致', () => {
  const storage = new MemoryStorage();
  const state = (n: number) => ({ authors: [{ id: a, name: '甲'.repeat(n) }], activeId: a });
  assert.equal(saveStyleAuthors(storage, state(81)).ok, false);
  assert.equal(storage.writes, 0);
  assert.equal(saveStyleAuthors(storage, state(80)).ok, true);
  assert.deepEqual(loadStyleAuthors(storage).authors, state(80).authors);
});
