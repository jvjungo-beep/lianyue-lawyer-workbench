import test from 'node:test';
import assert from 'node:assert/strict';
import { resetChatStreaming } from './chatStreamLifecycle';

function stateCapture() {
  const values: Record<string, unknown> = {};
  const setter = (name: string) => (value: unknown) => { values[name] = value; };
  return { values, setter };
}

test('切页签时完整 abort 并复位所有流式字段', () => {
  const { values, setter } = stateCapture();
  const controller = new AbortController();
  const abortRef = { current: controller as AbortController | null };
  const changed = resetChatStreaming({
    abortRef,
    setIsStreaming: setter('isStreaming'),
    setStopRequested: setter('stopRequested'),
    setStreamingStartedAt: setter('startedAt'),
    setStreamingStatus: setter('status'),
    setStreamingText: setter('text'),
    setStreamingTools: setter('tools'),
    setActiveTaskId: setter('taskId')
  });

  assert.equal(changed, true);
  assert.equal(controller.signal.aborted, true);
  assert.equal(abortRef.current, null);
  assert.deepEqual(values, {
    isStreaming: false,
    stopRequested: false,
    startedAt: null,
    status: '',
    text: '',
    tools: [],
    taskId: null
  });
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
