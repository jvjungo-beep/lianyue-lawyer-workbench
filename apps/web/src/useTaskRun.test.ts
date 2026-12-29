import test from 'node:test';
import assert from 'node:assert/strict';
import { canMarkSeen, observeProgress } from './useTaskRun';

const tick = () => new Promise(resolve => setTimeout(resolve, 15));

test('原 SSE 在线时不发进度轮询，断流后才读取指定任务', async () => {
  let online = true;
  let reads = 0;
  const stop = observeProgress('task-a', async () => {
    reads += 1;
    return { task: { id: 'task-a', status: 'done' }, revision: 1, phase: 'done', startedAt: 't1' } as any;
  }, () => {}, () => {}, () => true, () => online);
  await tick();
  assert.equal(reads, 0);
  online = false;
  stop();
});

test('进度 403/404 停止自动读取并提示不可用，成功终态也不重复轮询', async () => {
  let reads = 0;
  let unavailable = false;
  const stopDenied = observeProgress('task-denied', async () => {
    reads += 1;
    throw Object.assign(new Error('无权'), { status: 403 });
  }, () => {}, value => { unavailable = value; });
  await tick();
  stopDenied();
  assert.equal(reads, 1);
  assert.equal(unavailable, true);
  await tick();
  assert.equal(reads, 1);

  let doneReads = 0;
  const stopDone = observeProgress('task-done', async () => {
    doneReads += 1;
    return { task: { id: 'task-done', status: 'done' }, revision: 2, phase: 'done', startedAt: 't1' } as any;
  }, () => {}, () => {});
  await tick();
  stopDone();
  assert.equal(doneReads, 1);
  await tick();
  assert.equal(doneReads, 1);
});

test('只有可见且真实渲染的完成答复可以标记已读', () => {
  const task: any = { status: 'done', assistantMessageId: 'message-a', revision: 2 };
  assert.equal(canMarkSeen(task, 'visible', true), true);
  assert.equal(canMarkSeen(task, 'hidden', true), false);
  assert.equal(canMarkSeen(task, 'visible', false), false);
  assert.equal(canMarkSeen({ ...task, status: 'running' }, 'visible', true), false);
});
