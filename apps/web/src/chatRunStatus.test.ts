import test from 'node:test';
import assert from 'node:assert/strict';
import { formatElapsedTime, resolveChatRunView } from './chatRunStatus';

test('chat run view keeps stop and elapsed time visible throughout streaming', () => {
  const view = resolveChatRunView({
    isStreaming: true,
    stopRequested: false,
    cancelled: false,
    status: '正在核对证据',
    startedAt: 1000,
    now: 66000
  });
  assert.equal(view.phase, 'running');
  assert.equal(view.visible, true);
  assert.equal(view.showSpinner, true);
  assert.equal(view.showStop, true);
  assert.equal(view.canStop, true);
  assert.equal(view.statusText, '正在核对证据');
  assert.equal(view.elapsedLabel, '已用时 01:05');
});

test('stop request remains visible and disables duplicate stop clicks', () => {
  const view = resolveChatRunView({
    isStreaming: true,
    stopRequested: true,
    cancelled: false,
    status: '正在停止本次处理…',
    startedAt: 0,
    now: 2000
  });
  assert.equal(view.phase, 'stopping');
  assert.equal(view.showSpinner, true);
  assert.equal(view.showStop, true);
  assert.equal(view.canStop, false);
  assert.equal(view.statusText, '正在停止本次处理…');
});

test('cancelled and failed are visible terminal cards without a perpetual spinner', () => {
  const cancelled = resolveChatRunView({
    isStreaming: false,
    stopRequested: false,
    cancelled: true,
    startedAt: 1000,
    now: 5000
  });
  assert.equal(cancelled.phase, 'cancelled');
  assert.equal(cancelled.visible, true);
  assert.equal(cancelled.showSpinner, false);
  assert.equal(cancelled.showStop, false);
  assert.equal(cancelled.statusText, '已取消');
  assert.equal(cancelled.elapsedLabel, '已用时 00:04');

  const failed = resolveChatRunView({
    isStreaming: true,
    stopRequested: true,
    cancelled: false,
    error: '模型连接失败',
    startedAt: 1000,
    now: 5000
  });
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.showSpinner, false);
  assert.equal(failed.showStop, false);
  assert.equal(failed.errorText, '模型连接失败');
});

test('idle view is hidden and elapsed formatting handles hours and invalid values', () => {
  const idle = resolveChatRunView({ isStreaming: false, stopRequested: false, cancelled: false });
  assert.equal(idle.visible, false);
  assert.equal(idle.phase, 'idle');
  assert.equal(formatElapsedTime(3_723_999), '01:02:03');
  assert.equal(formatElapsedTime(-100), '00:00');
  assert.equal(formatElapsedTime(Number.NaN), '00:00');
});
