import test from 'node:test';
import assert from 'node:assert/strict';
import { RevisionOperationGuard, runRevisionOperation } from './revision';
import * as revisionModel from './revision';
import { isDraftingDirty } from './drafting';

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
