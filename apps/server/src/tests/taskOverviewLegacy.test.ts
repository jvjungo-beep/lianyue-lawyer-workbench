import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-task-overview-legacy-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getDb, ensureWorkbenchUxSchema } = await import('../db.js');
const { createTaskRun, finishTaskRun } = await import('../workflowService.js');
const { getTaskOverview, markTaskSeen } = await import('../modules/system/taskOverview.js');
getDb();
ensureWorkbenchUxSchema();
after(async () => { await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

function context(taskId: string, caseId: string, scopeId: string | null, assistant = false) {
  for (const role of assistant ? ['user', 'assistant'] : ['user']) {
    getDb().prepare('INSERT INTO chat_messages(id,case_id,role,channel,thread_id,content,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(`${role}-${taskId}`, caseId, role, 'assistant', 'default', '测试消息', new Date().toISOString());
  }
  getDb().prepare(`INSERT INTO ux_task_context(task_id,case_id,channel,thread_id,scope_id,request_hash,user_message_id,assistant_message_id,phase,revision)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(taskId, caseId, 'assistant', 'default', scopeId, `hash-${taskId}`, `user-${taskId}`, assistant ? `assistant-${taskId}` : null, assistant ? 'done' : 'running', assistant ? 2 : 1);
}

test('bucket=all 展示无 ux_task_context 的历史与微信任务（legacy_readonly），不污染计数与跨署名隔离', () => {
  const caseId = createNewCase({ caseName: '历史任务汇总隔离案' }).profile.caseId;

  // v0.194 前历史任务：没有 ux_task_context，含 running / done / failed / cancelled。
  const legacyRunning = createTaskRun({ caseId, title: '历史仍在跑但无定位', operationId: 'legacy-running' });
  const legacyDone = createTaskRun({ caseId, title: '历史已完成', operationId: 'legacy-done' });
  finishTaskRun(legacyDone.id, 'done');
  const legacyFailed = createTaskRun({ caseId, title: '历史失败任务', operationId: 'legacy-failed' });
  finishTaskRun(legacyFailed.id, 'failed');
  const legacyCancelled = createTaskRun({ caseId, title: '历史已取消', operationId: 'legacy-cancelled' });
  finishTaskRun(legacyCancelled.id, 'cancelled');

  // 微信通道形态任务：createTaskRun + finishTaskRun(waiting_approval)，无 ux_task_context。
  const wechatTask = createTaskRun({ caseId, title: '微信远程：核对保全期限', inputSummary: '核对保全期限' });
  finishTaskRun(wechatTask.id, 'waiting_approval', { outputSummary: '微信远程受理，待工作台确认执行' });

  // 当前分区带完整上下文的任务。
  const currentRunning = createTaskRun({ caseId, title: '本会话运行中', operationId: 'scope-a-running' });
  context(currentRunning.id, caseId, 'scope-a');
  const currentDoneUnseen = createTaskRun({ caseId, title: '本会话完成未读', operationId: 'scope-a-done' });
  context(currentDoneUnseen.id, caseId, 'scope-a', true);
  finishTaskRun(currentDoneUnseen.id, 'done');

  // 其他分区任务（带非空 scope_id）：任何桶都不得泄露给 scope-a。
  const otherScopeRunning = createTaskRun({ caseId, title: '他方分区运行中任务', operationId: 'scope-b-running' });
  context(otherScopeRunning.id, caseId, 'scope-b');
  const otherScopeLegacyDone = createTaskRun({ caseId, title: '他方分区已完成任务', operationId: 'scope-b-done' });
  context(otherScopeLegacyDone.id, caseId, 'scope-b', true);
  finishTaskRun(otherScopeLegacyDone.id, 'done');

  // scope_id IS NULL 的上下文任务：沿用既有共享可见语义（先标已读避免混入未读断言）。
  const nullScopeDone = createTaskRun({ caseId, title: '无分区绑定上下文任务', operationId: 'null-scope-done' });
  context(nullScopeDone.id, caseId, null, true);
  finishTaskRun(nullScopeDone.id, 'done');
  markTaskSeen('scope-a', nullScopeDone.id, 2, `assistant-${nullScopeDone.id}`);

  const overview = getTaskOverview({ scopeId: 'scope-a', bucket: 'all', limit: 100 });
  const ids = new Set(overview.items.map(item => item.id));
  for (const visibleId of [legacyRunning.id, legacyDone.id, legacyFailed.id, legacyCancelled.id, wechatTask.id, currentRunning.id, currentDoneUnseen.id, nullScopeDone.id]) {
    assert.equal(ids.has(visibleId), true, `bucket=all 应包含 ${visibleId}`);
  }
  assert.equal(ids.has(otherScopeRunning.id), false, '他方非空 scope_id 任务不得泄露');
  assert.equal(ids.has(otherScopeLegacyDone.id), false, '他方已完成任务不得泄露');

  for (const item of overview.items.filter(item => [legacyRunning.id, legacyDone.id, legacyFailed.id, legacyCancelled.id, wechatTask.id].includes(item.id))) {
    assert.equal(item.locationState, 'legacy_readonly', `${item.title} 应标 legacy_readonly`);
    assert.deepEqual(item.allowedActions, ['view_only'], '旧任务只读，不开放取消/跳转原会话动作');
    assert.equal(item.assistantMessageId, undefined);
  }

  // 计数与专属桶严格只统计带网页会话上下文的任务，不受 5 条历史/微信任务影响。
  assert.deepEqual(overview.counts, { active: 1, pendingApprovals: 0, unseenDone: 1, failed: 0 });
  assert.deepEqual(getTaskOverview({ scopeId: 'scope-a', bucket: 'active' }).items.map(item => item.id), [currentRunning.id]);
  assert.deepEqual(getTaskOverview({ scopeId: 'scope-a', bucket: 'failed' }).items, []);
  assert.deepEqual(getTaskOverview({ scopeId: 'scope-a', bucket: 'unseenDone' }).items.map(item => item.id), [currentDoneUnseen.id]);

  // unseenDone 桶只含满足 assistantMessageId 与 seen_revision 条件的上下文完成项，绝不含旧任务。
  const unseenIds = getTaskOverview({ scopeId: 'scope-a', bucket: 'unseenDone' }).items.map(item => item.id);
  assert.equal(unseenIds.includes(currentDoneUnseen.id), true);
  for (const legacyId of [legacyDone.id, wechatTask.id]) assert.equal(unseenIds.includes(legacyId), false);

  // 分页游标在 bucket=all 混合新旧任务下稳定推进且不重复。
  const page1 = getTaskOverview({ scopeId: 'scope-a', bucket: 'all', limit: 3 });
  const page2 = getTaskOverview({ scopeId: 'scope-a', bucket: 'all', limit: 3, cursor: page1.nextCursor });
  assert.equal(page1.items.length, 3);
  assert.ok(page2.items.every(item => !page1.items.some(first => first.id === item.id)));
  assert.throws(() => getTaskOverview({ scopeId: 'scope-a', bucket: 'active', cursor: page1.nextCursor }),
    (error: any) => error.code === 'INVALID_CURSOR');

  // 旧任务不能伪造已读或越权标记：无 assistantMessageId 一律 RESULT_CHANGED。
  assert.throws(() => markTaskSeen('scope-a', legacyDone.id, 1), (error: any) => error.code === 'RESULT_CHANGED');

  // scope-b 视角看不到 scope-a 上下文任务，但仍可见无分区的旧任务。
  const viewB = getTaskOverview({ scopeId: 'scope-b', bucket: 'all', limit: 100 });
  const idsB = new Set(viewB.items.map(item => item.id));
  assert.equal(idsB.has(currentRunning.id), false);
  assert.equal(idsB.has(otherScopeRunning.id), true);
  assert.equal(idsB.has(legacyDone.id), true);
});
