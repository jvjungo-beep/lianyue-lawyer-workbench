import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-chat-threads-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'case-storage');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const {
  clearChatMessages,
  closeDb,
  createChatThread,
  deleteChatThread,
  insertChatMessage,
  listChatMessages,
  listChatThreads,
  renameChatThread
} = await import('../db.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createApp } = await import('../index.js');

const app = await createApp();
const UI_HEADERS = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

test('多对话线程支持新建、自动命名、跨案/跨线程隔离与向后兼容旧消息', async () => {
  const caseA = createNewCase({ caseName: '测试案A' });
  const caseB = createNewCase({ caseName: '测试案B' });

  // 1) 插入无 threadId 的存量消息 -> 应合成 default 历史对话
  insertChatMessage({
    id: 'msg_legacy_1',
    caseId: caseA.profile.caseId,
    channel: 'assistant',
    role: 'user',
    content: '帮我核对还款记录第3页转账',
    createdAt: '2026-12-19T10:00:00.000Z'
  });

  const legacyThreads = listChatThreads(caseA.profile.caseId, 'assistant');
  assert.equal(legacyThreads.length, 1);
  assert.equal(legacyThreads[0].id, 'default');
  assert.equal(legacyThreads[0].title, '帮我核对还款记录第3页转账');
  assert.equal(legacyThreads[0].messageCount, 1);

  // 2) 创建新线程并在首条用户消息后自动命名
  const t1 = createChatThread(caseA.profile.caseId, 'assistant');
  assert.equal(t1.title, '新对话');
  insertChatMessage({
    id: 'msg_t1_1',
    caseId: caseA.profile.caseId,
    channel: 'assistant',
    threadId: t1.id,
    role: 'user',
    content: '计算本案违约金和一年期LPR四倍利息口径差异明细表',
    createdAt: '2026-12-20T09:00:00.000Z'
  });

  const afterInsert = listChatThreads(caseA.profile.caseId, 'assistant');
  assert.equal(afterInsert.length, 2);
  assert.equal(afterInsert[0].id, t1.id);
  assert.ok(afterInsert[0].title.startsWith('计算本案违约金和一年期'));

  // 3) 消息按 threadId 严格隔离
  assert.equal(listChatMessages(caseA.profile.caseId, 'assistant', 'default').length, 1);
  assert.equal(listChatMessages(caseA.profile.caseId, 'assistant', t1.id).length, 1);
  assert.equal(listChatMessages(caseA.profile.caseId, 'assistant').length, 2);

  // 4) 跨案重命名与删除均被拦截
  assert.equal(renameChatThread(caseB.profile.caseId, 'assistant', t1.id, '越权改名'), null);
  assert.equal(deleteChatThread(caseB.profile.caseId, 'assistant', t1.id), false);

  // 5) 清空 t1 不影响 default 存量历史
  clearChatMessages(caseA.profile.caseId, 'assistant', t1.id);
  assert.equal(listChatMessages(caseA.profile.caseId, 'assistant', t1.id).length, 0);
  assert.equal(listChatMessages(caseA.profile.caseId, 'assistant', 'default').length, 1);

  // 6) HTTP 路由验证（重命名 default + 新建 + 删除）
  const renameRes = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${caseA.profile.caseId}/chat/threads/default`,
    headers: UI_HEADERS,
    payload: { channel: 'assistant', title: '微信转账核对' }
  });
  assert.equal(renameRes.statusCode, 200);
  assert.equal(renameRes.json().thread.title, '微信转账核对');

  const listRes = await app.inject({
    method: 'GET',
    url: `/api/cases/${caseA.profile.caseId}/chat/threads?channel=assistant`,
    headers: UI_HEADERS
  });
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.json().threads.length, 2);

  const delRes = await app.inject({
    method: 'DELETE',
    url: `/api/cases/${caseA.profile.caseId}/chat/threads/${t1.id}?channel=assistant`,
    headers: { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' }
  });
  assert.equal(delRes.statusCode, 200);
  assert.equal(listChatThreads(caseA.profile.caseId, 'assistant').length, 1);
});
