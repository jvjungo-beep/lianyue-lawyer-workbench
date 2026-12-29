import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-task-r20-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getDb, ensureWorkbenchUxSchema } = await import('../db.js');
const { createTaskRun, listTaskCenterRecords, finishTaskRun } = await import('../workflowService.js');
getDb();
ensureWorkbenchUxSchema();

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

test('R20 任务投影返回任务ID/线程/审批/事件序号与允许动作；旧任务缺定位只读', async () => {
  const created = createNewCase({ caseName: 'R20任务投影案件' });
  const caseId = created.profile.caseId;
  const a = createTaskRun({ caseId, title: '线程甲任务', threadId: 'thread-a', operationId: 'op-r20-a' });
  const b = createTaskRun({ caseId, title: '线程乙任务', threadId: 'thread-b', operationId: 'op-r20-b' });
  const context = (taskId: string, threadId: string, originTab: string) => {
    getDb().prepare(`INSERT INTO chat_messages(id,case_id,channel,thread_id,role,content,created_at)
      VALUES (?,?,'todos_logs',?,'user','测试消息',?)`).run(`user-${taskId}`, caseId, threadId, new Date().toISOString());
    getDb().prepare(`INSERT INTO ux_task_context(task_id,case_id,channel,thread_id,origin_tab,request_hash,user_message_id,phase,revision)
      VALUES (?,?,?,?,?,?,?,'running',1)`).run(taskId, caseId, 'todos_logs', threadId, originTab, `hash-${taskId}`, `user-${taskId}`);
  };
  context(a.id, 'thread-a', 'todos');
  context(b.id, 'thread-b', 'logs');
  // 旧任务：无 threadId/operationId，只能只读查看。
  const db = getDb();
  const legacyId = 'task_legacy_r20';
  db.prepare(`INSERT INTO task_runs(id,case_id,title,status,created_at,updated_at) VALUES (?,?,?,'done',?,?)`)
    .run(legacyId, caseId, '旧无定位任务', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  // 待审批任务与同案审批单。
  const waiting = createTaskRun({ caseId, title: '待审批任务', threadId: 'thread-c', operationId: 'op-r20-c' });
  context(waiting.id, 'thread-c', 'todos');
  finishTaskRun(waiting.id, 'waiting_approval', { outputSummary: '等待确认' });
  db.prepare(`INSERT INTO agent_approvals(id,fingerprint,tool,session_kind,session_key,args_json,risk,status,created_at)
    VALUES ('appr_r20_fixture','fp_r20','delete_case_log','mcp',?,?, 'high','pending',?)`)
    .run(caseId, JSON.stringify({ caseId, logId: 'log-x' }), new Date().toISOString());
  db.prepare('INSERT INTO ux_task_approvals(task_id,approval_id) VALUES (?,?)').run(waiting.id, 'appr_r20_fixture');

  const all = listTaskCenterRecords(caseId, 100);
  const ta = all.find((task) => task.id === a.id)!;
  const tb = all.find((task) => task.id === b.id)!;
  assert.equal(ta.taskId, a.id);
  assert.equal(ta.threadId, 'thread-a');
  assert.equal(tb.threadId, 'thread-b');
  assert.equal(ta.locationState, 'exact');
  assert.equal(ta.channel, 'todos_logs');
  assert.equal(ta.originTab, 'todos');
  assert.equal(ta.approvalId, undefined, '同案待审不得按时间或案件猜测关联');
  assert.ok((ta.allowedActions || []).includes('cancel'));
  assert.ok((ta.allowedActions || []).includes('view_origin'));
  assert.ok((ta.artifactIds || []).length === 0);
  assert.equal(typeof ta.eventSeq, 'number');
  const tw = all.find((task) => task.id === waiting.id)!;
  assert.equal(tw.status, 'waiting_approval');
  assert.equal(tw.approvalId, 'appr_r20_fixture');
  assert.deepEqual(tw.allowedActions, ['approve', 'reject', 'view_origin']);
  const tl = all.find((task) => task.id === legacyId)!;
  assert.equal(tl.locationState, 'legacy_readonly');
  assert.deepEqual(tl.allowedActions, ['view_only']);
  assert.notEqual(String(ta.threadId), String(tb.threadId));

  // 增量补查只返回事件序号更新后的任务。
  const since = ta.eventSeq || 0;
  const incremental = listTaskCenterRecords(caseId, 100, since + 1);
  assert.equal(incremental.some((task) => task.id === a.id), false);

  db.prepare("UPDATE chat_messages SET channel='assistant' WHERE id=?").run(`user-${a.id}`);
  const wrongChannel = listTaskCenterRecords(caseId, 100).find(task => task.id === a.id)!;
  assert.equal(wrongChannel.locationState, 'legacy_readonly');
  assert.deepEqual(wrongChannel.allowedActions, ['view_only']);
});
