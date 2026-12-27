import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-task-r20-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getDb } = await import('../db.js');
const { createTaskRun, listTaskCenterRecords, finishTaskRun } = await import('../workflowService.js');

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
  // 旧任务：无 threadId/operationId，只能只读查看。
  const db = getDb();
  const legacyId = 'task_legacy_r20';
  db.prepare(`INSERT INTO task_runs(id,case_id,title,status,created_at,updated_at) VALUES (?,?,?,'done',?,?)`)
    .run(legacyId, caseId, '旧无定位任务', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  // 待审批任务与同案审批单。
  const waiting = createTaskRun({ caseId, title: '待审批任务', threadId: 'thread-c', operationId: 'op-r20-c' });
  finishTaskRun(waiting.id, 'waiting_approval', { outputSummary: '等待确认' });
  db.prepare(`INSERT INTO agent_approvals(id,fingerprint,tool,session_kind,session_key,args_json,risk,status,created_at)
    VALUES ('appr_r20_fixture','fp_r20','delete_case_log','mcp',?,?, 'high','pending',?)`)
    .run(caseId, JSON.stringify({ caseId, logId: 'log-x' }), new Date().toISOString());

  const all = listTaskCenterRecords(caseId, 100);
  const ta = all.find((task) => task.id === a.id)!;
  const tb = all.find((task) => task.id === b.id)!;
  assert.equal(ta.taskId, a.id);
  assert.equal(ta.threadId, 'thread-a');
  assert.equal(tb.threadId, 'thread-b');
  assert.equal(ta.locationState, 'exact');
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
});
