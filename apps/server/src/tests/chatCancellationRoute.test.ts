import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-chat-cancel-route-')));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const app = await createApp();
const sockets = new Set<import('node:net').Socket>();
const model = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.write(': deliberately hanging\n\n');
});
model.on('connection', (socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});
await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
const modelAddress = model.address();
if (!modelAddress || typeof modelAddress === 'string') throw new Error('mock model address unavailable');
await app.inject({
  method: 'PATCH',
  url: '/api/settings',
  payload: {
    chatProvider: 'openai-compatible',
    chatBaseUrl: `http://127.0.0.1:${modelAddress.port}/v1`,
    chatApiKey: 'mock-only',
    chatModel: 'mock-hang',
    agentEngine: 'direct'
  }
});
await app.listen({ port: 0, host: '127.0.0.1' });
const address = app.server.address();
if (!address || typeof address === 'string') throw new Error('app address unavailable');
const base = `http://127.0.0.1:${address.port}`;

after(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => model.close(() => resolve()));
  await app.close();
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('请求体读完不会误取消聊天；停止接口才真正终止永久等待任务', async () => {
  const { profile } = createNewCase({ caseName: '聊天停止路由测试案' });
  const response = await fetch(`${base}/api/cases/${profile.caseId}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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

  const cancel = await fetch(`${base}/api/tasks/${taskId}/cancel`, { method: 'POST' });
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
