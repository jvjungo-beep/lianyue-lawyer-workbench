import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-chat-runs-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(root, 'wechat');
const { createApp } = await import('../index.js');
const { createNewCase } = await import('../caseManager.js');
const { createChatThread, getDb, listChatMessages } = await import('../db.js');
const { createTaskRun, reconcileInterruptedTaskRuns } = await import('../workflowService.js');
const { __setDshHarnessFactoryForTests } = await import('../dshBridge.js');
const app = await createApp();
const headers = { ...await bootstrapTestWorkbenchSession(app), 'x-litigation-work-author': 'alpha' };
const other = { ...headers, 'x-litigation-work-author': 'beta' };
const anon = { 'x-litigation-workbench': '1' };
const db = getDb();
const caseId = createNewCase({ caseName: '后台对话测试' }).profile.caseId;
const caseB = createNewCase({ caseName: '异案测试' }).profile.caseId;
const url = '/api/cases/' + caseId;
const chat = (payload: object, auth: Record<string, string> = headers) =>
  app.inject({ method: 'POST', url: url + '/chat', headers: auth, payload });
const get = (url: string, auth: Record<string, string> = headers) => app.inject({ url, headers: auth });
let calls = 0;
__setDshHarnessFactoryForTests((options) => {
  assert.ok(options.launch?.args?.some(arg => arg === 'sdk' || arg === 'sdk-minimal'));
  return {
    start: async () => undefined, close: async () => undefined,
    run: async (_: string, opts: { sessionId: string; onNotification: (event: unknown) => void }) => {
      calls++;
      const emit = (type: string, data: object, sessionId = opts.sessionId) =>
        opts.onNotification({ method: 'session/event', params: { sessionId, event: { type, data } } });
      emit('text_delta', { text: '合成答复' });
      emit('tool/call', { name: 'mcp__litigation_mcp__request_delete_case_todos_or_logs', callId: 'call1' });
      emit('tool/result', { message: { toolCallId: 'call1', content: [{ type: 'text', text: JSON.stringify({
        code: 'APPROVAL_REQUIRED', approvalId: 'approval-a', args: 'SENSITIVE_RAW'
      }) }] } });
      emit('tool/result', { name: 'export_evidence_list', result: { documentId: 'doc-a', artifactId: 'doc-b' } });
      emit('tool/result', { name: 'other', result: { approvalId: 'approval-b', documentId: 'doc-c' } }, 'other-session');
      emit('tool/result', { name: 'other', result: { approvalId: 'approval-b' } });
      emit('text_delta', { text: '，正文提及 doc-c' });
      return { finalResponse: '结束' };
    }
  } as unknown as import('@deepseek-ai/dsh-sdk-client').DeepSeekHarness;
});
await app.inject({ method: 'PATCH', url: '/api/settings', headers, payload: {
  chatProvider: 'openai-compatible', chatBaseUrl: 'http://127.0.0.1:9/v1', chatApiKey: 'mock-only', chatModel: 'mock-dsh'
} });
after(async () => {
  await app.close();
  __setDshHarnessFactoryForTests();
  fs.rmSync(root, { recursive: true, force: true });
});
for (const [id, owner] of [['doc-a', caseId], ['doc-b', caseB], ['doc-c', caseId]]) {
  db.prepare(`INSERT INTO documents(id,case_id,folder_path,file_name,original_file_name,rel_path,ext,mime_type,size_bytes,sha256,created_at,updated_at)
    VALUES (?,?,'',?,?,?,'txt','text/plain',0,'fixture','2026','2026')`).run(id, owner, id, id, id);
}

test('引用、消息和线程必须同案同频道，异案和非法引用均不接单', async () => {
  for (const referencedDocIds of [['doc-b'], [null], 'doc-a']) {
    const result = await chat({ message: '非法引用', referencedDocIds });
    assert.equal(result.statusCode, 400);
  }
  const thread = createChatThread(caseB, 'assistant');
  assert.equal((await get(url + '/messages?threadId=' + thread.id)).statusCode, 404);
  const logs = createChatThread(caseId, 'todos_logs');
  assert.equal((await get(url + '/messages?channel=assistant&threadId=' + logs.id)).statusCode, 404);
  assert.equal(calls, 0);
});

test('SDK 结构化回执和全部 SSE 修订号，分区回查、幂等重放与已读', async () => {
  for (const [id, owner] of [['approval-a', caseId], ['approval-b', caseB]]) {
    db.prepare(`INSERT INTO agent_approvals(id,fingerprint,tool,session_kind,session_key,args_json,risk,status,created_at)
      VALUES (?,?,'delete_deadline','mcp',?,'{"secret":"SENSITIVE_RAW"}','high','pending',?)`)
      .run(id, id, owner, new Date().toISOString());
  }
  const request = { message: '仅甲可见', operationId: 'chat-op-a', channel: 'todos_logs', threadId: 'default', originTab: 'logs' };
  const response = await chat(request);
  const events = response.body.trim().split('\n\n').map(block => {
    const [name, data] = block.split('\n');
    return { name: name.slice(7), ...JSON.parse(data.slice(6)) };
  });
  assert.equal(events[0].name, 'start');
  assert.equal(events.at(-1).name, 'done', response.body);
  for (const type of ['tool', 'delta', 'status']) assert.ok(response.body.includes('event: ' + type));
  for (let index = 1; index < events.length; index++) assert.ok(events[index].revision > events[index - 1].revision);
  const { taskId } = events[0];
  const lookup = '/api/tasks/by-operation/chat-op-a';
  const progress = '/api/tasks/' + taskId + '/progress';
  const snapshot = await get(progress);
  assert.equal(snapshot.headers['cache-control'], 'no-store');
  const { task, revision, phase, assistantMessageId, userMessageId } = snapshot.json();
  assert.equal(phase, 'done');
  assert.equal(revision, events.at(-1).revision);
  assert.equal(assistantMessageId, events.at(-1).message.id);
  assert.equal(task.userMessageId, userMessageId);
  assert.equal(task.originTab, 'logs');
  assert.deepEqual(task.artifactIds, ['doc-a']);
  assert.deepEqual(task.approvalIds, ['approval-a']);
  assert.doesNotMatch(snapshot.body, /SENSITIVE_RAW/);
  assert.equal((await get(lookup + '?caseId=' + caseB)).json().task, null);
  assert.equal((await get(lookup + '?caseId=' + caseId)).json().task.id, taskId);
  for (const auth of [anon, other]) {
    for (const api of ['/api/tasks', lookup, '/api/dashboard', url + '/messages?channel=todos_logs&threadId=default', url + '/chat/threads?channel=todos_logs']) {
      assert.doesNotMatch((await get(api, auth)).body, /仅甲可见|chat-op-a|合成答复/);
    }
    assert.ok([403, 404].includes((await get(progress, auth)).statusCode));
    const replay = await chat(request, auth);
    assert.equal(replay.statusCode, 409);
    assert.equal(replay.json().taskId, undefined);
  }
  assert.equal((await chat(request)).json().code, 'OPERATION_ALREADY_STARTED');
  assert.equal((await chat({ ...request, message: '变更意图' })).json().code, 'OPERATION_CONFLICT');
  assert.equal(calls, 1);
  const overview = '/api/tasks/overview?bucket=pendingApprovals';
  const pending = await get(overview);
  assert.equal(pending.json().counts.pendingApprovals, 2);
  assert.equal(pending.json().counts.unseenDone, 0);
  assert.equal(pending.json().approvals.find((a: { approvalId: string }) => a.approvalId === 'approval-a').taskId, taskId);
  assert.doesNotMatch(pending.body, /SENSITIVE_RAW/);
  assert.doesNotMatch((await get(overview, other)).body, /approval-a|仅甲可见/);
  db.prepare("UPDATE agent_approvals SET status='rejected' WHERE id='approval-a'").run();
  assert.equal((await get(overview)).json().counts.unseenDone, 1);
  const see = (auth: Record<string, string>, id: string) => app.inject({ method: 'POST', headers: auth,
    url: '/api/tasks/' + taskId + '/seen', payload: { revision, assistantMessageId: id } });
  assert.ok([403, 404].includes((await see(other, assistantMessageId)).statusCode));
  assert.equal((await see(headers, 'stale')).json().code, 'RESULT_CHANGED');
  assert.equal((await see(headers, assistantMessageId)).statusCode, 200);
  assert.equal((await get(overview)).json().counts.unseenDone, 0);
});

test('助手消息写入失败时回滚并记 PERSIST_FAILED，停止及重放不重复执行', async () => {
  const start = calls;
  db.exec(`CREATE TEMP TRIGGER fail_answer BEFORE INSERT ON chat_messages WHEN NEW.role='assistant'
    BEGIN SELECT RAISE(ABORT, '模拟落盘失败'); END`);
  const reply = await chat({ message: '写入失败', operationId: 'persist-failed' });
  db.exec('DROP TRIGGER fail_answer');
  assert.match(reply.body, /event: error/);
  const taskId = (await get('/api/tasks/by-operation/persist-failed')).json().task.id;
  const snapshot = (await get('/api/tasks/' + taskId + '/progress')).json();
  assert.equal(snapshot.terminalCode, 'PERSIST_FAILED');
  assert.deepEqual(snapshot.task.approvalIds, ['approval-a']);
  assert.deepEqual(snapshot.task.artifactIds, ['doc-a']);
  assert.equal(snapshot.phase, 'failed');
  assert.equal(snapshot.task.status, 'failed');
  assert.equal(snapshot.assistantMessageId, undefined);
  assert.deepEqual(listChatMessages(caseId, 'assistant', 'default').map(m => m.role), ['user']);
  assert.equal((await app.inject({ method: 'POST', url: '/api/tasks/' + taskId + '/cancel', headers })).json().status, 'failed');
  assert.equal(calls, start + 1);
});

test('中断收口同步进度，保留有执行者的任务', () => {
  const tasks = ['active', 'interrupted'].map(title => createTaskRun({ caseId, title }));
  for (const task of tasks) db.prepare(`INSERT INTO ux_task_context(task_id,case_id,channel,thread_id,request_hash,phase,revision)
    VALUES (?,?,'assistant','default','hash','queued',7)`).run(task.id, caseId);
  assert.deepEqual(reconcileInterruptedTaskRuns([tasks[0].id]).map(t => t.id), [tasks[1].id]);
  const row = db.prepare('SELECT phase,revision FROM ux_task_context WHERE task_id=?').get(tasks[1].id)!;
  assert.equal(row.phase, 'failed');
  assert.equal(row.revision, 8);
});
