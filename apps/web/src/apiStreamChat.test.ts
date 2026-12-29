import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from './api';

function sseResponse(events: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

test('streamChat emits the task id and treats cancellation as a terminal state', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => sseResponse([
    'event: start\ndata: {"taskId":"task_stop"}\n\n',
    'event: cancelled\ndata: {"message":"已停止本次处理"}\n\n'
  ]);
  try {
    let started = '';
    let cancelled = '';
    let error = '';
    await api.streamChat('case_test', { message: '停止测试' }, {
      onStart: (taskId) => { started = taskId; },
      onCancelled: (message) => { cancelled = message || ''; },
      onError: (message) => { error = message; }
    });
    assert.equal(started, 'task_stop');
    assert.equal(cancelled, '已停止本次处理');
    assert.equal(error, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamChat reports an EOF without a terminal event instead of spinning forever', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => sseResponse([
    'event: status\ndata: {"message":"正在处理"}\n\n'
  ]);
  try {
    let error = '';
    await api.streamChat('case_test', { message: '断流测试' }, {
      onError: (message) => { error = message; }
    });
    assert.match(error, /连接已中断/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamChat 普通 abort 只解除订阅，不得伪报服务端已停止', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = async (_input, init) => {
    controller.abort();
    throw new DOMException('Aborted', 'AbortError');
  };
  try {
    let cancelled = false;
    let error = '';
    const outcome = await api.streamChat('case_test', { message: '中断测试' }, {
      onCancelled: () => { cancelled = true; },
      onError: (message) => { error = message; }
    }, controller.signal);
    assert.equal(outcome.outcome, 'aborted');
    assert.equal(cancelled, false);
    assert.equal(error, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('streamChat 在分片之间解除订阅时不得误报 done 或 cancelled', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = async () => sseResponse([
    'event: status\ndata: {"message":"正在处理"}\n\n',
    'event: done\ndata: {"message":{"id":"m1"}}\n\n'
  ]);
  try {
    let cancelled = '';
    const outcome = await api.streamChat('case_test', { message: '分片中断测试' }, {
      onStatus: () => { controller.abort(); },
      onCancelled: (message) => { cancelled = message || ''; }
    }, controller.signal);
    assert.equal(outcome.outcome, 'aborted');
    assert.equal(cancelled, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
