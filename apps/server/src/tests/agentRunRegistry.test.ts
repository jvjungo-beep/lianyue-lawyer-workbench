import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-run-registry-'));
process.env.CASE_STORAGE_ROOT = storage;

const { closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, saveCaseRow } = await import('../db.js');
const {
  cancelAgentRun,
  closeAllAgentRuns,
  finishAgentRun,
  getAgentRun,
  listActiveAgentRunIds,
  registerAgentRun,
  setAgentRunCleanup,
  waitForAgentRunCleanup
} = await import('../agentRunRegistry.js');
const {
  createTaskRun,
  finishTaskRun,
  listTasks,
  reconcileInterruptedTaskRuns
} = await import('../workflowService.js');

const created = (() => {
  const rootPath = path.join(storage, 'case_agent_registry_fixture');
  fs.mkdirSync(rootPath, { recursive: true });
  const profile: CaseProfile = {
    caseId: 'case_agent_registry_fixture', caseName: '运行注册表对账测试案件', caseNumber: '', court: '',
    causeOfAction: '', stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [],
    thirdParties: [], templateKey: 'civil_first', autoArchiveThreshold: 0.8, updatedAt: new Date().toISOString()
  };
  saveCaseRow(profile, rootPath, true);
  return { rootPath, profile };
})();
const caseId = created.profile.caseId;

after(async () => {
  await closeAllAgentRuns();
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('registry cancellation is idempotent and wins over a later done/failure completion', async () => {
  const taskId = 'registry_cancel_idempotent';
  const run = registerAgentRun({ taskId, caseId });
  let cleanupCalls = 0;
  setAgentRunCleanup(taskId, async () => {
    cleanupCalls += 1;
  });

  const first = cancelAgentRun(taskId, '用户取消');
  const second = cancelAgentRun(taskId, '重复取消不得重复清理');
  const completion = finishAgentRun(taskId, 'done');
  const repeatedCompletion = finishAgentRun(taskId, 'failed', { reason: '迟到失败' });
  await waitForAgentRunCleanup(taskId);

  assert.equal(first.changed, true);
  assert.equal(second.changed, false);
  assert.equal(completion.record?.status, 'cancelled');
  assert.equal(repeatedCompletion.changed, false);
  assert.equal(repeatedCompletion.alreadyTerminal, true);
  assert.equal(getAgentRun(taskId)?.status, 'cancelled');
  assert.equal(getAgentRun(taskId)?.reason, '用户取消');
  assert.equal(run.signal.aborted, true);
  assert.equal(cleanupCalls, 1);
  assert.equal(listActiveAgentRunIds().includes(taskId), false);
});

test('service shutdown cancels case-scoped active runs and awaits runtime cleanup', async () => {
  const first = registerAgentRun({ taskId: 'registry_shutdown_a', caseId });
  const second = registerAgentRun({ taskId: 'registry_shutdown_b', caseId });
  let cleanedA = false;
  let cleanedB = false;
  setAgentRunCleanup(first.taskId, async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    cleanedA = true;
  });
  setAgentRunCleanup(second.taskId, () => { cleanedB = true; });

  await closeAllAgentRuns('测试服务关闭');
  assert.equal(cleanedA, true);
  assert.equal(cleanedB, true);
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, true);
  assert.equal(getAgentRun(first.taskId)?.status, 'cancelled');
  assert.equal(getAgentRun(first.taskId)?.errorCode, 'AGENT_RUN_SHUTDOWN');
  assert.equal(listActiveAgentRunIds().includes(first.taskId), false);
  assert.equal(listActiveAgentRunIds().includes(second.taskId), false);
});

test('running reconciliation only interrupts stale rows and preserves active/terminal tasks', () => {
  const active = createTaskRun({ caseId, title: '仍在内存注册表中运行' });
  const stale = createTaskRun({ caseId, title: '服务重启遗留 running' });
  const done = createTaskRun({ caseId, title: '已完成任务不得覆盖' });
  finishTaskRun(done.id, 'done', { outputSummary: '完成内容' });

  const interrupted = reconcileInterruptedTaskRuns([active.id]);
  assert.deepEqual(interrupted.map((task) => task.id), [stale.id]);
  assert.equal(interrupted[0].status, 'failed');
  assert.match(interrupted[0].errorMessage || '', /服务重启或连接中断.*已中断/);
  assert.ok(interrupted[0].completedAt);

  let tasks = listTasks(caseId);
  assert.equal(tasks.find((task) => task.id === active.id)?.status, 'running');
  assert.equal(tasks.find((task) => task.id === done.id)?.status, 'done');
  assert.equal(tasks.find((task) => task.id === done.id)?.outputSummary, '完成内容');
  assert.deepEqual(reconcileInterruptedTaskRuns([active.id]), []);

  const staleCancelled = createTaskRun({ caseId, title: '断流遗留任务按取消对账' });
  const cancelled = reconcileInterruptedTaskRuns([active.id], {
    status: 'cancelled',
    reason: '客户端断流且没有活动运行记录，已取消'
  });
  assert.deepEqual(cancelled.map((task) => task.id), [staleCancelled.id]);
  assert.equal(cancelled[0].status, 'cancelled');
  assert.equal(cancelled[0].errorMessage, '客户端断流且没有活动运行记录，已取消');

  finishTaskRun(active.id, 'cancelled', { errorMessage: '测试收尾' });
  tasks = listTasks(caseId);
  assert.equal(tasks.find((task) => task.id === active.id)?.status, 'cancelled');
});
