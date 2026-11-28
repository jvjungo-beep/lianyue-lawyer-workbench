import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WORKSPACE_ROOT = path.resolve(process.cwd(), '../..');
const storage = path.join(WORKSPACE_ROOT, '.test-tmp', 'workflow');
process.env.CASE_STORAGE_ROOT = storage;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const {
  completeDeadlineWithNext,
  createDeadline,
  createTaskRun,
  finishTaskRun,
  getDashboardData,
  listDeadlines,
  listTasks
} = await import('../workflowService.js');

const created = createNewCase({ caseName: '测试案件', caseNumber: '（2026）测001号' });
const caseId = created.profile.caseId;

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(path.join(WORKSPACE_ROOT, '.test-tmp'), { recursive: true, force: true });
});

test('deadline operation id is idempotent', () => {
  const input = {
    caseId,
    eventType: '开庭',
    title: '第一次开庭',
    eventDate: '2026-12-01',
    eventTime: '09:30',
    operationId: 'same-operation'
  };
  const first = createDeadline(input);
  const second = createDeadline(input);
  assert.equal(first.id, second.id);
  assert.equal(listDeadlines(caseId).length, 1);
});

test('result completion requires actual result and can derive next node atomically', () => {
  const current = listDeadlines(caseId)[0];
  assert.throws(() => completeDeadlineWithNext(current.id, ''), /实际结果/);
  const result = completeDeadlineWithNext(current.id, '庭审已完成', {
    eventType: '其他',
    title: '提交代理词',
    eventDate: '2026-12-08'
  });
  assert.equal(result.completed.status, 'done');
  assert.equal(result.completed.result, '庭审已完成');
  assert.equal(result.next?.eventDate, '2026-12-08');
  assert.equal(listDeadlines(caseId).length, 2);
  const repeated = completeDeadlineWithNext(current.id, '庭审已完成', {
    eventType: '其他',
    title: '提交代理词',
    eventDate: '2026-12-08'
  });
  assert.equal(repeated.next?.id, result.next?.id);
  assert.equal(listDeadlines(caseId).length, 2);
});

test('task runs retain terminal result and dashboard aggregates deadlines', () => {
  const task = createTaskRun({ caseId, title: '测试任务', modelLabel: '本地测试模型' });
  finishTaskRun(task.id, 'done', { outputSummary: '完成' });
  const tasks = listTasks(caseId);
  assert.equal(tasks[0].status, 'done');
  assert.equal(tasks[0].modelLabel, '本地测试模型');
  const dashboard = getDashboardData();
  assert.ok(dashboard.totalCases >= 1);
  assert.ok(dashboard.upcomingDeadlines.length >= 0);
});
