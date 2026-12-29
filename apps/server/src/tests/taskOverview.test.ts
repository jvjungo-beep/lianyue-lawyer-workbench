import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-task-overview-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getDb, ensureWorkbenchUxSchema } = await import('../db.js');
const { createTaskRun, finishTaskRun } = await import('../workflowService.js');
const { getTaskOverview, markTaskSeen } = await import('../modules/system/taskOverview.js');
getDb();
ensureWorkbenchUxSchema();
after(async () => { await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

function context(taskId: string, caseId: string, assistant = false) {
  for (const role of assistant ? ['user', 'assistant'] : ['user']) {
    getDb().prepare('INSERT INTO chat_messages(id,case_id,role,content,created_at) VALUES (?,?,?,?,?)')
      .run(`${role}-${taskId}`, caseId, role, '测试消息', new Date().toISOString());
  }
  getDb().prepare(`INSERT INTO ux_task_context(task_id,case_id,channel,thread_id,request_hash,user_message_id,assistant_message_id,phase,revision)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(taskId, caseId, 'assistant', 'default', `hash-${taskId}`, `user-${taskId}`, assistant ? `assistant-${taskId}` : null, assistant ? 'done' : 'running', assistant ? 2 : 1);
}

test('汇总按全量任务计算，显式已读幂等且旧运行任务不被前 500 条吞掉', () => {
  const caseId = createNewCase({ caseName: '任务汇总隔离案' }).profile.caseId;
  const active = createTaskRun({ caseId, title: '早期仍运行', operationId: 'op-old-active' });
  context(active.id, caseId);
  const done = createTaskRun({ caseId, title: '后台已完成', operationId: 'op-done' });
  context(done.id, caseId, true);
  finishTaskRun(done.id, 'done');
  const failed = createTaskRun({ caseId, title: '失败任务', operationId: 'op-failed' });
  context(failed.id, caseId);
  finishTaskRun(failed.id, 'failed');
  for (let index = 0; index < 505; index += 1) {
    const item = createTaskRun({ caseId, title: `历史 ${index}`, operationId: `op-history-${index}` });
    context(item.id, caseId, true);
    finishTaskRun(item.id, 'done');
  }
  const overview = getTaskOverview({ scopeId: 'scope-a', bucket: 'all', limit: 100 });
  assert.equal(overview.counts.active, 1);
  assert.equal(overview.counts.failed, 1);
  assert.equal(overview.counts.unseenDone, 506);
  const activeOnly = getTaskOverview({ scopeId: 'scope-a', bucket: 'active', limit: 100 });
  assert.deepEqual(activeOnly.items.map((item) => item.id), [active.id]);
  const seen = markTaskSeen('scope-a', done.id, 2, `assistant-${done.id}`);
  assert.equal(seen.seenRevision, 2);
  assert.deepEqual(markTaskSeen('scope-a', done.id, 2, `assistant-${done.id}`), seen);
  assert.equal(getTaskOverview({ scopeId: 'scope-a', bucket: 'all', limit: 100 }).counts.unseenDone, 505);
  assert.throws(() => markTaskSeen('scope-a', done.id, 1, `assistant-${done.id}`), (error: any) => error.code === 'RESULT_CHANGED');
  const firstPage = getTaskOverview({ scopeId: 'scope-a', bucket: 'all', limit: 2 });
  const secondPage = getTaskOverview({ scopeId: 'scope-a', bucket: 'all', limit: 2, cursor: firstPage.nextCursor });
  assert.equal(firstPage.items.length, 2);
  assert.equal(secondPage.items.length, 2);
  assert.ok(firstPage.nextCursor);
  assert.equal(secondPage.items.some(item => firstPage.items.some(first => first.id === item.id)), false);
  assert.throws(() => getTaskOverview({ scopeId: 'scope-a', bucket: 'failed', cursor: firstPage.nextCursor }),
    (error: any) => error.code === 'INVALID_CURSOR');
});
