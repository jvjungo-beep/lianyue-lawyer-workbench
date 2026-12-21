import test from 'node:test';
import assert from 'node:assert/strict';
import { changed, revision, RevisionOperationGuard } from './revision';
import { applySuggestion } from './drafting';
test('保留两端相同内容，突出增删改和 Unicode 字符', () => {
  assert.deepEqual(changed('甲方支付款项', '甲方给付款项'), ['甲方', '支', '给', '付款项']);
  assert.deepEqual(changed('同意', '不同意'), ['', '', '不', '同意']);
  assert.deepEqual(changed('请即付', '请付'), ['请', '即', '', '付']);
  assert.deepEqual(changed('😀甲', '😁甲'), ['', '😀', '😁', '甲']);
});
test('仅替换选段，拒绝空建议、无变化和过期原稿', () => {
  const p = revision('甲乙丙', 1, 2, '丁');
  assert.equal(applySuggestion('甲乙丙', p), '甲丁丙');
  assert.throws(() => applySuggestion('甲戊丙', p));
  for (const v of [' ', '乙']) assert.throws(() => revision('甲乙丙', 1, 2, v));
});
test('操作守卫同步阻止双击，每次操作签发新 token', () => {
  const guard = new RevisionOperationGuard();
  const first = guard.begin();
  assert.ok(first);
  assert.equal(guard.begin(), null);
  assert.equal(guard.busy, true);
  assert.equal(guard.canFinish(first), true);
  assert.equal(guard.canCommit(first), true);
  assert.equal(guard.finish(first), true);
  const second = guard.begin();
  assert.ok(second);
  assert.notEqual(second.token, first.token);
  assert.equal(guard.finish(first), false);
  assert.equal(guard.busy, true);
  assert.equal(guard.canFinish(second), true);
  assert.equal(guard.finish(second), true);
  assert.equal(guard.busy, false);
});

test('乱序响应不能写回，旧 finally 不能解锁新操作', async () => {
  const guard = new RevisionOperationGuard();
  const committed: string[] = [];
  const deferred = () => {
    let resolve!: (value: string) => void;
    const promise = new Promise<string>((done) => { resolve = done; });
    return { promise, resolve };
  };
  const run = async (token: NonNullable<ReturnType<RevisionOperationGuard['begin']>>, request: Promise<string>) => {
    try {
      const value = await request;
      if (guard.canCommit(token)) committed.push(value);
    } finally {
      guard.finish(token);
    }
  };
  const slow = deferred();
  const first = guard.begin();
  assert.ok(first);
  const firstRun = run(first, slow.promise);
  guard.invalidate();
  const second = guard.begin();
  assert.ok(second);
  const fast = deferred();
  const secondRun = run(second, fast.promise);
  fast.resolve('新结果');
  await secondRun;
  const third = guard.begin();
  assert.ok(third);
  slow.resolve('旧结果');
  await firstRun;
  assert.deepEqual(committed, ['新结果']);
  assert.equal(guard.canFinish(third), true);
  assert.equal(guard.busy, true);
  assert.equal(guard.finish(third), true);
});

test('内容变化只失效提交资格，仍允许当前操作在 finally 正常解锁', () => {
  const guard = new RevisionOperationGuard();
  const token = guard.begin();
  assert.ok(token);
  const initialRevision = token.contentRevision;
  guard.invalidateContent();
  assert.ok(guard.contentRevision > initialRevision);
  assert.equal(guard.canFinish(token), true);
  assert.equal(guard.canCommit(token), false);
  assert.equal(guard.finish(token), true);
  assert.equal(guard.busy, false);
});

test('切草稿和卸载可立即失效，旧操作无法写回或干扰下一次操作', () => {
  const guard = new RevisionOperationGuard();
  const draft = guard.begin();
  assert.ok(draft);
  guard.invalidate();
  assert.equal(guard.canFinish(draft), false);
  assert.equal(guard.canCommit(draft), false);
  const nextDraft = guard.begin();
  assert.ok(nextDraft);
  assert.equal(guard.finish(draft), false);
  assert.equal(guard.canFinish(nextDraft), true);
  guard.dispose();
  assert.equal(guard.canCommit(nextDraft), false);
  assert.equal(guard.busy, false);
  assert.equal(guard.begin(), null);
});
