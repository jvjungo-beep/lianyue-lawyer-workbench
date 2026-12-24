import test from 'node:test';
import assert from 'node:assert/strict';
import { RevisionOperationGuard } from './revision';
import * as revisionModel from './revision';

test('deferred Word 返回前正文变化时不得提交旧下载，并提示重新生成', async () => {
  const run = (revisionModel as unknown as {
    runRevisionOperation?: <T>(
      guard: RevisionOperationGuard,
      request: () => Promise<T>,
      commit: (value: T) => void,
      stale: () => void,
    ) => Promise<'committed' | 'stale' | 'busy'>;
  }).runRevisionOperation;
  assert.equal(typeof run, 'function', 'Fill 应使用可测试的异步操作协调器');

  const guard = new RevisionOperationGuard();
  let resolveWord!: (file: File) => void;
  const wordRequest = new Promise<File>((resolve) => {
    resolveWord = resolve;
  });
  const downloads: File[] = [];
  let staleNotice = 0;
  const result = run!(
    guard,
    () => wordRequest,
    (file) => downloads.push(file),
    () => {
      staleNotice++;
    },
  );

  // 模拟请求在途时 values/parties/正文变化。
  guard.invalidateContent();
  const staleFile = new File(['旧稿'], '旧稿.docx');
  resolveWord(staleFile);
  assert.equal(await result, 'stale');
  assert.deepEqual(downloads, []);
  assert.equal(staleNotice, 1);
  assert.equal(guard.busy, false);
});

test('StrictMode effect 重放通过重建 guard 恢复可提交状态，旧 token 全部失效', () => {
  const restart = (revisionModel as unknown as {
    restartRevisionOperation?: (guard: RevisionOperationGuard) => RevisionOperationGuard;
  }).restartRevisionOperation;
  assert.equal(typeof restart, 'function');
  let guard = new RevisionOperationGuard();
  const first = guard.begin();
  assert.ok(first);
  guard = restart!(guard);
  assert.equal(guard.canCommit(first), false);
  const second = guard.begin();
  assert.ok(second);
  guard = restart!(guard);
  assert.equal(guard.canCommit(second), false);
  const third = guard.begin();
  assert.ok(third);
  assert.equal(guard.canCommit(third), true);
  assert.equal(guard.finish(third), true);
});

test('旧请求 finally 不得结束新操作的占用状态', async () => {
  const run = (revisionModel as unknown as {
    runRevisionOperation?: <T>(
      guard: RevisionOperationGuard,
      request: () => Promise<T>,
      commit: (value: T) => void,
      stale: () => void,
    ) => Promise<'committed' | 'stale' | 'busy'>;
  }).runRevisionOperation;
  assert.equal(typeof run, 'function');
  const guard = new RevisionOperationGuard();
  let resolveOld!: (value: string) => void;
  const oldRequest = new Promise<string>((resolve) => {
    resolveOld = resolve;
  });
  const committed: string[] = [];
  const oldRun = run!(guard, () => oldRequest, (value) => committed.push(value), () => {});
  guard.invalidate();
  assert.equal(await run!(guard, async () => '新稿', (value) => committed.push(value), () => {}), 'committed');
  let finishCurrent!: (value: string) => void;
  const currentRequest = new Promise<string>((resolve) => {
    finishCurrent = resolve;
  });
  const currentRun = run!(guard, () => currentRequest, (value) => committed.push(value), () => {});
  resolveOld('旧稿');
  assert.equal(await oldRun, 'stale');
  assert.equal(guard.busy, true, '旧 finally 后新操作仍应处于 pending');
  finishCurrent('当前稿');
  assert.equal(await currentRun, 'committed');
  assert.deepEqual(committed, ['新稿', '当前稿']);
  assert.equal(guard.busy, false);
});
