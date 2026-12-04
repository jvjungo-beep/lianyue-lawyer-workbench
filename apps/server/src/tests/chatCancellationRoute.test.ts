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
const { __setDshHarnessFactoryForTests } = await import('../dshBridge.js');
const routes: Array<{ sessionId?: string; prompt: string }> = [];
__setDshHarnessFactoryForTests((options) => {
  assert.ok(options.launch?.args?.includes('sdk'));
  return {
    start: async () => undefined,
    close: async () => undefined,
    run: async (prompt: string, options: { sessionId?: string }) => {
      routes.push({ sessionId: options.sessionId, prompt });
      if (prompt.includes('仿真运行失败')) throw new Error('dsh 仿真运行失败');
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
    method: 'POST', headers: { 'X-Litigation-Workbench': '1' }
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
