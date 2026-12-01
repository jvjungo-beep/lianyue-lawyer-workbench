import test, { after, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-run-control-'));
process.env.CASE_STORAGE_ROOT = storage;

const { runtimeConfig } = await import('../config.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb } = await import('../db.js');
const {
  __getDshHarnessPoolSizeForTests,
  __setDshHarnessFactoryForTests,
  closeAllDshHarnesses,
  runAgentTurn
} = await import('../dshBridge.js');
const { cancelAgentRun, getAgentRun, getAgentRunControlError } = await import('../agentRunRegistry.js');

const created = createNewCase({ caseName: '取消与超时测试案件', caseNumber: '（2026）测取消号' });
const caseId = created.profile.caseId;
const configSnapshot = { ...runtimeConfig };
let directFallbackRequests = 0;

// If a cancelled/timed-out dsh turn incorrectly falls back, it reaches this
// probe and could even return a successful direct answer. Every dsh test asserts
// that no request arrives here.
const directProbe = http.createServer(async (req, res) => {
  directFallbackRequests += 1;
  for await (const _chunk of req) { /* drain request */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '备用通道结果' } }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise<void>((resolve) => directProbe.listen(0, '127.0.0.1', resolve));
const directAddress = directProbe.address();
assert.ok(directAddress && typeof directAddress === 'object');
const directBaseUrl = `http://127.0.0.1:${directAddress.port}/v1`;

function installNeverReturningHarness(runImpl?: () => Promise<{ finalResponse: string }>) {
  const state = { startCalls: 0, runCalls: 0, closeCalls: 0 };
  const harness = {
    start: async () => { state.startCalls += 1; },
    run: () => {
      state.runCalls += 1;
      return runImpl ? runImpl() : new Promise<{ finalResponse: string }>(() => {});
    },
    close: async () => { state.closeCalls += 1; },
    client: { request: async () => ({}) }
  } as unknown as DeepSeekHarness;
  __setDshHarnessFactoryForTests(() => harness);
  return state;
}

async function waitFor(condition: () => boolean, message: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function assertControlCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error) => {
    assert.equal(getAgentRunControlError(error)?.code, code);
    return true;
  });
}

function startTurn(taskId: string, guards: { timeoutMs?: number; idleTimeoutMs?: number; heartbeatIntervalMs?: number } = {}) {
  const heartbeats: Array<{ taskId?: string; caseId: string; elapsedMs: number; idleMs: number }> = [];
  const statuses: string[] = [];
  const promise = runAgentTurn({
    caseId,
    taskId,
    userMessage: '核对本案证据',
    callbacks: {
      onStatus: (message) => statuses.push(message),
      onHeartbeat: (heartbeat) => heartbeats.push(heartbeat)
    },
    dshStartupSettleMs: 0,
    ...guards
  });
  return { promise, heartbeats, statuses };
}

beforeEach(() => {
  directFallbackRequests = 0;
  Object.assign(runtimeConfig, {
    allowCloudModels: true,
    agentEngine: 'dsh',
    chatProvider: 'deepseek',
    chatBaseUrl: directBaseUrl,
    chatApiKey: 'synthetic-key',
    deepseekApiKey: 'synthetic-key',
    chatModel: 'deepseek-flash'
  });
});

afterEach(async () => {
  await closeAllDshHarnesses();
  __setDshHarnessFactoryForTests();
  Object.assign(runtimeConfig, configSnapshot);
});

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  directProbe.closeAllConnections();
  await new Promise<void>((resolve) => directProbe.close(() => resolve()));
  fs.rmSync(storage, { recursive: true, force: true });
});

test('cancel closes the exact pooled runtime, emits heartbeats, and never falls back to direct', async () => {
  const harness = installNeverReturningHarness();
  const taskId = 'task_control_cancel';
  const turn = startTurn(taskId, { timeoutMs: 0, idleTimeoutMs: 0, heartbeatIntervalMs: 10 });
  await waitFor(() => harness.runCalls === 1, 'harness.run was not entered');
  await waitFor(() => turn.heartbeats.length > 0, 'heartbeat callback was not emitted');
  assert.equal(__getDshHarnessPoolSizeForTests(), 1);

  const cancellation = cancelAgentRun(taskId, { reason: '用户停止本次处理' });
  assert.equal(cancellation.changed, true);
  assert.equal(cancellation.record?.status, 'cancelling');
  await assertControlCode(turn.promise, 'AGENT_RUN_CANCELLED');

  assert.equal(harness.closeCalls, 1);
  assert.equal(harness.runCalls, 1);
  assert.equal(__getDshHarnessPoolSizeForTests(), 0);
  assert.equal(directFallbackRequests, 0);
  assert.equal(turn.statuses.some((status) => status.includes('备用通道')), false);
  assert.equal(turn.heartbeats[0].taskId, taskId);
  assert.equal(turn.heartbeats[0].caseId, caseId);
  assert.equal(getAgentRun(taskId)?.status, 'cancelled');
});

test('whole-turn timeout aborts a hanging harness.run and cleans up without direct fallback', async () => {
  const harness = installNeverReturningHarness();
  const turn = startTurn('task_control_total_timeout', {
    timeoutMs: 40,
    idleTimeoutMs: 0,
    heartbeatIntervalMs: 0
  });
  await assertControlCode(turn.promise, 'AGENT_RUN_TIMEOUT');
  assert.equal(harness.runCalls, 1);
  assert.equal(harness.closeCalls, 1);
  assert.equal(__getDshHarnessPoolSizeForTests(), 0);
  assert.equal(directFallbackRequests, 0);
  assert.equal(getAgentRun('task_control_total_timeout')?.status, 'failed');
});

test('idle timeout aborts a silent harness.run and does not start another engine', async () => {
  const harness = installNeverReturningHarness();
  const turn = startTurn('task_control_idle_timeout', {
    timeoutMs: 0,
    idleTimeoutMs: 40,
    heartbeatIntervalMs: 0
  });
  await assertControlCode(turn.promise, 'AGENT_RUN_IDLE_TIMEOUT');
  assert.equal(harness.runCalls, 1);
  assert.equal(harness.closeCalls, 1);
  assert.equal(__getDshHarnessPoolSizeForTests(), 0);
  assert.equal(directFallbackRequests, 0);
});

test('a dsh runtime error after run starts does not fall back to direct', async () => {
  const harness = installNeverReturningHarness(() => Promise.reject(new Error('runtime broken after start')));
  const turn = startTurn('task_control_runtime_failure', {
    timeoutMs: 0,
    idleTimeoutMs: 0,
    heartbeatIntervalMs: 0
  });
  await assert.rejects(turn.promise, /runtime broken after start/);
  assert.equal(harness.runCalls, 1);
  assert.equal(harness.closeCalls, 1);
  assert.equal(__getDshHarnessPoolSizeForTests(), 0);
  assert.equal(directFallbackRequests, 0);
  assert.equal(getAgentRun('task_control_runtime_failure')?.status, 'failed');
});

test('a recoverable pre-start failure retains the original single direct fallback', async () => {
  const state = { startCalls: 0, runCalls: 0, closeCalls: 0 };
  const harness = {
    start: async () => {
      state.startCalls += 1;
      throw new Error('synthetic startup failure');
    },
    run: () => {
      state.runCalls += 1;
      return Promise.resolve({ finalResponse: 'dsh 不应执行' });
    },
    close: async () => { state.closeCalls += 1; },
    client: { request: async () => ({}) }
  } as unknown as DeepSeekHarness;
  __setDshHarnessFactoryForTests(() => harness);
  const turn = startTurn('task_control_startup_fallback', {
    timeoutMs: 0,
    idleTimeoutMs: 0,
    heartbeatIntervalMs: 0
  });

  const result = await turn.promise;
  assert.equal(result.engineUsed, 'direct');
  assert.equal(result.finalText, '备用通道结果');
  assert.equal(state.startCalls, 1);
  assert.equal(state.runCalls, 0);
  assert.equal(state.closeCalls, 1);
  assert.equal(directFallbackRequests, 1);
  assert.equal(turn.statuses.some((status) => status.includes('备用通道')), true);
});

test('cancel wins a completion race even when harness.run resolves immediately afterwards', async () => {
  let resolveRun!: (result: { finalResponse: string }) => void;
  const result = new Promise<{ finalResponse: string }>((resolve) => { resolveRun = resolve; });
  const harness = installNeverReturningHarness(() => result);
  const taskId = 'task_control_cancel_race';
  const turn = startTurn(taskId, { timeoutMs: 0, idleTimeoutMs: 0, heartbeatIntervalMs: 0 });
  await waitFor(() => harness.runCalls === 1, 'harness.run was not entered');

  cancelAgentRun(taskId, '先取消，再收到迟到结果');
  resolveRun({ finalResponse: '迟到结果不得完成任务' });
  await assertControlCode(turn.promise, 'AGENT_RUN_CANCELLED');
  assert.equal(getAgentRun(taskId)?.status, 'cancelled');
  assert.equal(harness.closeCalls, 1);
  assert.equal(directFallbackRequests, 0);
});

test('direct engine passes AbortSignal into the HTTP stream and stops after partial output', async () => {
  let requests = 0;
  let disconnected = 0;
  const hangingModel = http.createServer(async (req, res) => {
    requests += 1;
    for await (const _chunk of req) { /* drain request */ }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.on('close', () => {
      if (!res.writableEnded) disconnected += 1;
    });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '部分回答' } }] })}\n\n`);
    // Deliberately keep the response open.
  });
  await new Promise<void>((resolve) => hangingModel.listen(0, '127.0.0.1', resolve));
  const address = hangingModel.address();
  assert.ok(address && typeof address === 'object');
  const controller = new AbortController();
  try {
    Object.assign(runtimeConfig, {
      agentEngine: 'direct',
      chatBaseUrl: `http://127.0.0.1:${address.port}/v1`
    });
    const turn = runAgentTurn({
      caseId,
      taskId: 'task_control_direct_signal',
      userMessage: '开始回答后停止',
      signal: controller.signal,
      timeoutMs: 0,
      idleTimeoutMs: 0,
      heartbeatIntervalMs: 0,
      callbacks: {
        onDelta: () => controller.abort(new Error('律师停止直连流'))
      }
    });
    await assertControlCode(turn, 'AGENT_RUN_CANCELLED');
    await waitFor(() => disconnected === 1, 'direct HTTP response was not aborted');
    assert.equal(requests, 1);
  } finally {
    hangingModel.closeAllConnections();
    await new Promise<void>((resolve) => hangingModel.close(() => resolve()));
  }
});
