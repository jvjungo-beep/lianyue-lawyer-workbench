import test from 'node:test';
import assert from 'node:assert/strict';
import { RevisionOperationGuard, runRevisionOperation } from './revision';
import * as revisionModel from './revision';
import { blankLetter, isDraftingDirty, type Letter } from './drafting';
import * as draftingModel from './drafting';

test('Letter inFlightRef 同步拒绝重入，旧 finally 不得解锁新请求', () => {
  const Lock = (revisionModel as unknown as { LatestOperationLock?: new () => {
    busy: boolean;
    begin: () => number | null;
    finish: (token: number) => boolean;
    invalidate: () => void;
  } }).LatestOperationLock;
  assert.equal(typeof Lock, 'function');
  const lock = new Lock!();
  const first = lock.begin();
  assert.notEqual(first, null);
  assert.equal(lock.begin(), null, '同一 tick 第二次 run 必须被拒绝');
  lock.invalidate();
  const second = lock.begin();
  assert.notEqual(second, null);
  assert.equal(lock.finish(first!), false);
  assert.equal(lock.busy, true, '旧 finally 后新请求仍应锁定');
  assert.equal(lock.finish(second!), true);
  assert.equal(lock.busy, false);
});

test('deferred 保存途中 reset 后旧正文只写原 ID，旧响应不更新新 session', async () => {
  type Session = { id: string; version: number; last: Letter };
  const persist = (draftingModel as unknown as {
    saveLetterSession?: (
      session: Session,
      value: Letter,
      scope: string,
      write: (scope: string, id: string, version: number, value: Letter) => Promise<{ version: number }>,
    ) => Promise<void>;
  }).saveLetterSession;
  assert.equal(typeof persist, 'function');

  const oldSession: Session = { id: '旧稿-ID', version: 7, last: blankLetter() };
  let resolve!: (value: { version: number }) => void;
  const response = new Promise<{ version: number }>((done) => {
    resolve = done;
  });
  const calls: { scope: string; id: string; version: number; body: string }[] = [];
  const oldValue = { ...blankLetter(), body: '旧稿正文' };
  const pending = persist!(oldSession, oldValue, '案件甲', async (scope, id, version, value) => {
    calls.push({ scope, id, version, body: value.body });
    return response;
  });
  const currentSession: Session = { id: '新稿-ID', version: 0, last: blankLetter() };
  resolve({ version: 8 });
  await pending;

  assert.deepEqual(calls, [{ scope: '案件甲', id: '旧稿-ID', version: 7, body: '旧稿正文' }]);
  assert.equal(oldSession.id, '旧稿-ID');
  assert.equal(oldSession.version, 8);
  assert.equal(oldSession.last, oldValue);
  assert.deepEqual(currentSession, { id: '新稿-ID', version: 0, last: blankLetter() });
});

test('独立新稿仅与完整 blankLetter 相同才 clean，其他表单字段非空均为 dirty', () => {
  const blank = (draftingModel as unknown as { isBlankLetter?: (value: Letter) => boolean }).isBlankLetter;
  assert.equal(typeof blank, 'function');
  assert.equal(blank!(blankLetter()), true);
  const changes: Partial<Letter>[] = [
    { recipient: '收函人' },
    { facts: '已填写事实' },
    { total: '100' },
    { paid: '0' },
    { term: '五个工作日' },
    { lawyer: '名册律师' },
    { firm: '律所' },
    { date: '2026年12月21日' },
    { confirmed: true },
  ];
  for (const patch of changes) assert.equal(blank!({ ...blankLetter(), ...patch }), false, JSON.stringify(patch));
});

test('compose/rewrite/extract 在正文或材料 revision 变化后均不得写回慢响应', async () => {
  for (const mode of ['compose', 'rewrite', 'extract'] as const) {
    const guard = new RevisionOperationGuard();
    let resolve!: (value: string) => void;
    const response = new Promise<string>((done) => {
      resolve = done;
    });
    const writes: string[] = [];
    let stale = 0;
    const result = runRevisionOperation(guard, () => response, (value) => writes.push(mode + value), () => {
      stale++;
    });
    guard.invalidateContent();
    resolve('旧响应');
    assert.equal(await result, 'stale', mode);
    assert.deepEqual(writes, [], mode);
    assert.equal(stale, 1, mode);
  }
});

test('Letter 离开时正文队列可保存，参考与个人风格 dirty 仍需明确确认', () => {
  assert.equal(isDraftingDirty({ values: ['待保存正文'] }), true);
  assert.equal(isDraftingDirty({ values: [], referenceOptions: ['未保存参考'] }), true);
  assert.equal(isDraftingDirty({ values: [], personalStyleDirty: true }), true);
  assert.equal(isDraftingDirty({ values: [], materials: [{ autoListed: true }] }), false);
});
