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
