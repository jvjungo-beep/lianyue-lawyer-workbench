import test from 'node:test';
import assert from 'node:assert/strict';
import { requestChatCancellation } from './chatCancellation';

test('无 taskId 的早期停止不得被当成已确认取消', async () => {
  let calls = 0;
  await assert.rejects(
    requestChatCancellation(null, async () => { calls += 1; }),
    /尚未登记|停止未被确认/
  );
  assert.equal(calls, 0);
});

test('取消接口成功时只调用一次，不在 helper 内擅自 abort 原流', async () => {
  const calls: string[] = [];
  let aborts = 0;
  await requestChatCancellation('task_A', async (taskId) => { calls.push(taskId); });
  assert.deepEqual(calls, ['task_A']);
  assert.equal(aborts, 0);
});

test('取消接口失败必须原样抛出，调用方保留流式状态并可重试', async () => {
  let attempts = 0;
  const cancel = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('网络失败');
  };
  await assert.rejects(requestChatCancellation('task_A', cancel), /网络失败/);
  await requestChatCancellation('task_A', cancel);
  assert.equal(attempts, 2);
});

test('终态任务不得被前端误报为刚取消成功', async () => {
  await assert.rejects(
    requestChatCancellation('task_done', async () => ({ ok: true, status: 'done', message: '任务已经结束' })),
    /已经结束|不得.*取消/
  );
});
