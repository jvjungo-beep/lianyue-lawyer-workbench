import test from 'node:test';
import assert from 'node:assert/strict';
import { detachChatStreamSubscription, resetChatStreaming } from './chatStreamLifecycle';

function stateCapture() {
  const values: Record<string, unknown> = {};
  const setter = (name: string) => (value: unknown) => { values[name] = value; };
  return { values, setter };
}

test('切页签仅解除该页订阅，保留后台任务与可重新订阅的状态', () => {
  const { values, setter } = stateCapture();
  const controller = new AbortController();
  const abortRef = { current: controller as AbortController | null };
  const changed = detachChatStreamSubscription({ abortRef });

  assert.equal(changed, true);
  assert.equal(controller.signal.aborted, true);
  assert.equal(abortRef.current, null);
  assert.deepEqual(values, {}, '离开视图不得清空任务号、进度或伪报停止');
  assert.equal(typeof resetChatStreaming, 'function', '终态清理仍由显式 reset 负责');
});

test('旧 finally 不得清理新任务的 controller 或 streaming 状态', () => {
  const { values, setter } = stateCapture();
  const oldController = new AbortController();
  const newController = new AbortController();
  const abortRef = { current: newController as AbortController | null };
  const changed = resetChatStreaming({
    abortRef,
    controller: oldController,
    setIsStreaming: setter('isStreaming'),
    setStopRequested: setter('stopRequested'),
    setStreamingStartedAt: setter('startedAt'),
    setStreamingStatus: setter('status'),
    setStreamingText: setter('text'),
    setStreamingTools: setter('tools'),
    setActiveTaskId: setter('taskId')
  });

  assert.equal(changed, false);
  assert.equal(oldController.signal.aborted, false);
  assert.equal(newController.signal.aborted, false);
  assert.equal(abortRef.current, newController);
  assert.deepEqual(values, {});
});
