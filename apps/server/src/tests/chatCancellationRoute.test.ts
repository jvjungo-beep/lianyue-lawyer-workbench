import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-chat-cancel-route-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(root, 'wechat-private-mock');

const { createApp } = await import('../index.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const { saveCaseRow } = await import('../db.js');
const app = await createApp();
const { resetWorkbenchSessionForTest } = await import('../workbenchSession.js');
const bootstrapTicket = resetWorkbenchSessionForTest('chat-recovery-test-ticket-123456');
const bootstrap = await app.inject({ method: 'POST', url: '/api/workbench/session/bootstrap', payload: { ticket: bootstrapTicket } });
const sessionCookie = String(bootstrap.headers['set-cookie'] || '').split(';')[0];
const csrfToken = bootstrap.json().csrfToken as string;
const sessionHeaders = { cookie: sessionCookie, 'x-litigation-csrf-token': csrfToken, 'x-litigation-workbench': '1' };
const { __setDshHarnessFactoryForTests } = await import('../dshBridge.js');
const routes: Array<{ sessionId?: string; prompt: string }> = [];
let releaseBackgroundRun: (() => void) | undefined;
let backgroundRunCount = 0;
__setDshHarnessFactoryForTests((options) => {
  assert.ok(options.launch?.args?.includes('sdk'));
  return {
    start: async () => undefined,
    close: async () => undefined,
    run: async (prompt: string, options: { sessionId?: string }) => {
      routes.push({ sessionId: options.sessionId, prompt });
      if (prompt.includes('仿真运行失败')) throw new Error('dsh 仿真运行失败');
      if (prompt.includes('后台断流测试')) {
        backgroundRunCount += 1;
        return new Promise((resolve) => {
          releaseBackgroundRun = () => resolve({ finalResponse: '后台任务已完成' });
        });
      }
      if (prompt.includes('永久等待测试')) return new Promise(() => {});
      return { finalResponse: '仿真 dsh 已完成' };
    }
  } as unknown as import('@deepseek-ai/dsh-sdk-client').DeepSeekHarness;
});
const settings = await app.inject({
  method: 'PATCH',
  url: '/api/settings',
  headers: { 'x-litigation-workbench': '1' },
  payload: {
    chatProvider: 'openai-compatible',
    chatBaseUrl: 'http://127.0.0.1:9/v1',
    chatApiKey: 'mock-only',
    chatModel: 'mock-dsh',
    agentEngine: 'direct'
  }
});
assert.equal(settings.json().agentEngine, 'dsh');
await app.listen({ port: 0, host: '127.0.0.1' });
const address = app.server.address();
if (!address || typeof address === 'string') throw new Error('app address unavailable');
const base = `http://127.0.0.1:${address.port}`;

function seedChatCase(caseId: string, caseName: string): CaseProfile {
  const profile: CaseProfile = {
    caseId, caseName, caseNumber: '', court: '', causeOfAction: '', stage: '一审', ourPosition: 'plaintiff',
    ourParties: [], opponentParties: [], thirdParties: [], templateKey: 'civil_first',
    autoArchiveThreshold: 0.8, updatedAt: new Date().toISOString()
  };
  const caseRoot = path.join(root, caseId);
  fs.mkdirSync(caseRoot, { recursive: true });
  saveCaseRow(profile, caseRoot, true);
  return profile;
}

after(async () => {
  await app.close();
  __setDshHarnessFactoryForTests();
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('请求体读完不会误取消聊天；停止接口才真正终止永久等待任务', async () => {
  const profile = seedChatCase('case_chat_cancel_fixture', '聊天停止路由测试案');
  const response = await fetch(`${base}/api/cases/${profile.caseId}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
    body: JSON.stringify({ message: '永久等待测试', skillId: 'case-qa' })
  });
  assert.equal(response.status, 200);
  const reader = response.body?.getReader();
  assert.ok(reader);
  const first = await reader.read();
  assert.equal(first.done, false);
  const startText = new TextDecoder().decode(first.value);
  assert.match(startText, /event: start/);
  const taskId = startText.match(/"taskId":"([^"]+)"/)?.[1];
  assert.ok(taskId);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const running = (await (await fetch(`${base}/api/tasks?limit=1`)).json()).tasks[0];
  assert.equal(running.id, taskId);
  assert.equal(running.status, 'running', '请求体正常读完不得被当成客户端断流');

  const cancel = await fetch(`${base}/api/tasks/${taskId}/cancel`, {
    method: 'POST', headers: sessionHeaders
  });
  assert.equal(cancel.status, 200);
  let terminal = '';
  for (let attempt = 0; attempt < 30; attempt++) {
    const current = (await (await fetch(`${base}/api/tasks?limit=1`)).json()).tasks[0];
    if (current.status !== 'running') {
      terminal = current.status;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(terminal, 'cancelled');
  await reader.cancel().catch(() => undefined);
});

test('dsh 运行失败返回 error/failed，绝不回退到直连或持久化成功助手消息', async () => {
  const profile = seedChatCase('case_chat_exhaust_fixture', 'dsh 失败测试案');
  const response = await fetch(`${base}/api/cases/${profile.caseId}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
    body: JSON.stringify({ message: '仿真运行失败不得成功', skillId: 'case-qa' })
  });
  assert.equal(response.status, 200);
  const streamText = await response.text();
  assert.match(streamText, /event: error/);
  assert.doesNotMatch(streamText, /event: done/);
  assert.match(streamText, /dsh 仿真运行失败/);

  const messages = (await (await fetch(`${base}/api/cases/${profile.caseId}/messages`)).json()).messages as Array<{
    role: string;
    content: string;
  }>;
  assert.deepEqual(messages.map((message) => message.role), ['user']);
  assert.equal(messages.some((message) => message.content.includes('已完成处理')), false);
  const tasks = (await (await fetch(`${base}/api/tasks?limit=1`)).json()).tasks as Array<{ status: string }>;
  assert.equal(tasks[0].status, 'failed');
});

test('SSE 断开后后台任务继续，运行中禁止删线程，恢复订阅取得同一终态', async () => {
  const profile = seedChatCase('case_chat_recovery_fixture', '后台断流恢复测试案');
  const operationId = 'op-chat-recovery';
  const response = await fetch(`${base}/api/cases/${profile.caseId}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
    body: JSON.stringify({ message: '后台断流测试', skillId: 'case-qa', operationId, threadId: 'default', originTab: 'assistant' })
  });
  const reader = response.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  const taskId = first.match(/"taskId":"([^"]+)"/)?.[1]!;
  assert.ok(taskId);
  await reader.cancel();
  await new Promise((resolve) => setTimeout(resolve, 80));
  const progress = await fetch(`${base}/api/tasks/${taskId}/progress`, { headers: sessionHeaders });
  assert.equal(progress.status, 200);
  assert.equal((await progress.json()).task.status, 'running');
  const { findBusyThreadTask } = await import('../modules/system/chatRunService.js');
  assert.equal(findBusyThreadTask(profile.caseId, 'assistant', 'default')?.id, taskId);
  const remove = await fetch(`${base}/api/cases/${profile.caseId}/chat/threads/default?channel=assistant`, {
    method: 'DELETE', headers: { 'X-Litigation-Workbench': '1' }
  });
  assert.equal(remove.status, 409);
  for (let attempt = 0; attempt < 60 && !releaseBackgroundRun; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(backgroundRunCount, 1, '替身必须已真正进入受控等待点');
  releaseBackgroundRun?.();
  let terminal = '';
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const current = (await (await fetch(`${base}/api/tasks/${taskId}/progress`, { headers: sessionHeaders })).json()).task;
    if (current.status !== 'running') { terminal = current.status; break; }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(terminal, 'done');
  assert.equal(backgroundRunCount, 1);
  const messages = (await (await fetch(`${base}/api/cases/${profile.caseId}/messages?channel=assistant&threadId=default`)).json()).messages;
  assert.deepEqual(messages.map((item: any) => item.role), ['user', 'assistant']);
  const replay = await fetch(`${base}/api/cases/${profile.caseId}/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
    body: JSON.stringify({ message: '后台断流测试', operationId, threadId: 'default' })
  });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).taskId, taskId);
  assert.equal(backgroundRunCount, 1);
  const { startChatRun } = await import('../modules/system/chatRunService.js');
  assert.throws(() => startChatRun({
    caseId: profile.caseId, message: '后台断流测试', channel: 'assistant', threadId: 'default', operationId,
    originTab: 'assistant', skillId: 'case-qa', apiBase: 'http://127.0.0.1:65534'
  }), (error: any) => error.code === 'OPERATION_ALREADY_STARTED', '回包端口不属于业务摘要，换端口重连不得误判为不同请求');
});

test('清空对话轮换 dsh 会话，后续案件对话不再读取已清空的上下文', async () => {
  const profile = seedChatCase('case_chat_reset_fixture', '清空案件对话测试案');
  const prefix = '/api/cases/' + profile.caseId;
  const headers = { 'content-type': 'application/json', 'x-litigation-workbench': '1' };
  const chat = async (message: string) => (await fetch(base + prefix + '/chat', {
    method: 'POST', headers, body: JSON.stringify({ message, skillId: 'case-qa' })
  })).text();
  assert.match(await chat('旧对话标记'), /event: done/);
  assert.equal((await fetch(base + prefix + '/messages', {
    method: 'DELETE', headers: { 'x-litigation-workbench': '1' }
  })).status, 200);
  assert.match(await chat('新对话标记'), /event: done/);
  const [before, after] = routes.slice(-2);
  assert.notEqual(before.sessionId, after.sessionId);
  assert.doesNotMatch(after.prompt, /旧对话标记/);
});

test('带桌面会话的聊天按署名绑定，静态直连头与另一署名都不能停止任务', async () => {
  const { caseId } = seedChatCase('case_chat_owner', '会话归属案');
  const owner = { ...sessionHeaders, 'x-litigation-work-author': 'owner-a', 'x-litigation-direct-user': '1' };
  const other = { ...owner, 'x-litigation-work-author': 'owner-b' };
  const send = await fetch(`${base}/api/cases/${caseId}/chat`, {
    method: 'POST', headers: { ...owner, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '永久等待测试', operationId: 'owned-operation', skillId: 'case-qa' })
  });
  const reader = send.body!.getReader();
  const taskId = new TextDecoder().decode((await reader.read()).value).match(/"taskId":"([^"]+)"/)?.[1];
  assert.ok(taskId);
  const { getDb } = await import('../db.js');
  const { privateScopeForRequest } = await import('../modules/system/privateScope.js');
  const scope = privateScopeForRequest({ headers: owner });
  assert.ok(scope);
  assert.equal(getDb().prepare('SELECT scope_id FROM ux_task_context WHERE task_id=?').get(taskId)?.scope_id, scope.scopeId);
  const url = `${base}/api/tasks/${taskId}/cancel`;
  const denied = await fetch(url, { method: 'POST', headers: { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' } });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'WORKBENCH_SESSION_REQUIRED');
  assert.ok([403, 404].includes((await fetch(url, { method: 'POST', headers: other })).status));
  assert.equal(getDb().prepare('SELECT status FROM task_runs WHERE id=?').get(taskId)?.status, 'running');
  const stopped = await fetch(url, { method: 'POST', headers: owner });
  assert.equal(stopped.status, 200);
  await reader.cancel();
});
