import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskStore } from './taskStore';

test('任务后台订阅跨视图保留，轮询失败显示上次成功时间，恢复后更新真实终态', async () => {
  let reads = 0;
  const snapshots = [
    { asOf: 't1', counts: { active: 1, pendingApprovals: 0, unseenDone: 0, failed: 0 }, items: [{ id: 'task-a', status: 'running' }] },
    { asOf: 't2', counts: { active: 0, pendingApprovals: 0, unseenDone: 1, failed: 0 }, items: [{ id: 'task-a', status: 'done', revision: 2 }] }
  ];
  const store = createTaskStore({ loadOverview: async () => {
    reads += 1;
    if (reads === 2 || reads === 3) throw new Error('503');
    return snapshots[reads === 1 ? 0 : 1] as any;
  } });
  const states: any[] = [];
  const unsubscribe = store.subscribe(() => states.push(store.getState()));
  await store.refresh();
  assert.equal(store.getState().overview?.items[0].status, 'running');
  await store.refresh();
  assert.equal(store.getState().readState.phase, 'stale');
  assert.equal(store.getState().readState.lastSuccessAt, 't1');
  assert.equal(store.getState().overview?.items[0].status, 'running');
  await store.refresh();
  await store.refresh();
  assert.equal(store.getState().readState.phase, 'ready');
  assert.equal(store.getState().overview?.items[0].status, 'done');
  unsubscribe();
  const before = reads;
  store.startPolling(() => false);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(reads, before, '隐藏页面不启动普通轮询');
  store.stopPolling();
});

test('顶部刷新不抢任务页，慢旧请求被手动重读抢占，403 清空全部快照', async () => {
  let reply: (data: any) => void = () => {};
  let delayed = false;
  let forbidden = false;
  const snapshot = (id: string) => ({ items: [{ id }], counts: {}, asOf: id } as any);
  const store = createTaskStore({ loadOverview: async bucket => {
    if (forbidden) throw Object.assign(new Error('无权'), { status: 403 });
    return delayed ? new Promise(resolve => { reply = resolve; }) : snapshot(bucket!);
  } });
  store.setBucket('all');
  delayed = true;
  const pending = store.refresh();
  delayed = false;
  await store.refresh();
  await store.refresh('active');
  reply(snapshot('old'));
  await pending;
  assert.equal(store.getState().activeBucket, 'all');
  assert.equal(store.getBucketItems('all')[0].id, 'all');
  assert.equal(store.getBucketItems('active')[0].id, 'active');
  forbidden = true;
  await store.refresh();
  assert.deepEqual(store.getBucketItems('active'), []);
  assert.equal(store.getState().readStateByBucket.active?.data, undefined);
});

test('轮询停止后可重启，连续失败按 5/10/20/30 秒退避且手动重读不被旧请求阻塞', async () => {
  const delays: number[] = [];
  const originalSetTimeout = globalThis.setTimeout;
  (globalThis as any).setTimeout = (callback: () => void, delay?: number) => {
    delays.push(delay || 0);
    return originalSetTimeout(callback, 60_000);
  };
  try {
    let failures = 0;
    const store = createTaskStore({ loadOverview: async () => {
      failures += 1;
      throw new Error('503');
    } });
    store.startPolling(() => true);
    for (const expected of [5000, 10000, 20000, 30000, 30000]) {
      await store.refresh();
      assert.equal(delays.at(-1), expected);
    }
    store.stopPolling();
    const before = failures;
    store.startPolling(() => false);
    await Promise.resolve();
    assert.equal(failures, before, '隐藏重启不得自动发请求');
    store.stopPolling();
    store.dispose();
  } finally {
    (globalThis as any).setTimeout = originalSetTimeout;
  }
});

test('403 会话失效后停止后台自动轮询，手动 refresh 恢复后重新排定轮询', async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const scheduled: Array<{ handle: unknown; delay: number; cleared: boolean }> = [];
  (globalThis as any).setTimeout = (callback: () => void, delay?: number) => {
    const handle = originalSetTimeout(callback, 60_000);
    scheduled.push({ handle, delay: delay || 0, cleared: false });
    return handle;
  };
  (globalThis as any).clearTimeout = (handle: unknown) => {
    const found = scheduled.find(item => item.handle === handle);
    if (found) found.cleared = true;
    originalClearTimeout(handle as any);
  };
  const activeTimers = () => scheduled.filter(item => !item.cleared && item.delay >= 5000);

  try {
    let sessionOk = true;
    let reads = 0;
    const snapshot = { asOf: 't1', counts: { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 }, items: [] };
    const store = createTaskStore({ loadOverview: async () => {
      reads += 1;
      if (!sessionOk) throw Object.assign(new Error('会话失效'), { status: 403, code: 'WORKBENCH_SESSION_REQUIRED' });
      return snapshot as any;
    } });

    await store.refresh();
    store.startPolling(() => true);
    const afterStart = reads;
    assert.ok(activeTimers().length >= 1, '正常态已排定轮询定时器');

    sessionOk = false;
    await store.refresh();
    assert.equal(store.getState().readState.phase, 'forbidden');
    assert.equal(store.getState().readState.errorCode, 'WORKBENCH_SESSION_REQUIRED');
    assert.equal(activeTimers().length, 0, '403 后不得保留任何待触发的后台轮询定时器');

    store.setBucket('failed');
    store.startPolling(() => true);
    await new Promise((resolve) => originalSetTimeout(resolve, 20));
    assert.equal(activeTimers().length, 0, '403 后切桶或重启可见性轮询仍不排定定时器');
    assert.equal(reads, afterStart + 1, '等待期间没有偷偷发出新请求');

    sessionOk = true;
    await store.refresh('failed');
    assert.equal(store.getState().readState.phase, 'ready');
    assert.ok(activeTimers().length >= 1, '手动刷新恢复 ready 后自动恢复后台轮询排期');
    store.dispose();
    assert.equal(activeTimers().length, 0);
  } finally {
    (globalThis as any).setTimeout = originalSetTimeout;
    (globalThis as any).clearTimeout = originalClearTimeout;
  }
});
