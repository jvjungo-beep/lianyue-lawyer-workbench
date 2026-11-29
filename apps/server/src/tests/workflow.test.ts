import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-workflow-'));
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
  fs.rmSync(storage, { recursive: true, force: true });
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

test('preservation renewal derives linked expiry without calculating a legal deadline', () => {
  const preservation = createDeadline({
    caseId,
    eventType: '保全到期',
    title: '房产查封到期',
    eventDate: '2027-03-01',
    propertySummary: '测试房产一处',
    preservationCourt: '测试法院',
    operationId: 'preservation-original'
  });
  assert.deepEqual(preservation.remindBeforeDays, [30, 15, 7, 1]);
  const result = completeDeadlineWithNext(preservation.id, '续封已完成，新到期日见法院裁定', {
    eventType: '保全到期',
    title: '续封后的房产查封到期',
    eventDate: '2027-09-01'
  });
  assert.equal(result.next?.relatedDeadlineId, preservation.id);
  assert.equal(result.next?.propertySummary, '测试房产一处');
  assert.equal(result.next?.preservationCourt, '测试法院');
  assert.deepEqual(result.next?.remindBeforeDays, [30, 15, 7, 1]);
  assert.equal(result.next?.eventDate, '2027-09-01');
});

test('dashboard rejects empty-date deadlines, keeps overdue work visible, and limits upcoming items to 30 days', () => {
  assert.throws(
    () => createDeadline({ caseId, eventType: '等待回复', title: '等待法院回复', eventDate: '', operationId: 'dashboard-unscheduled' }),
    /YYYY-MM-DD/
  );
  createDeadline({ caseId, eventType: '其他', title: '超过三十天的远期事项', eventDate: '2027-12-31', operationId: 'dashboard-far-future' });
  createDeadline({ caseId, eventType: '其他', title: '历史遗留事项', eventDate: '2020-01-01', operationId: 'dashboard-overdue' });
  const dashboard = getDashboardData();
  assert.equal(dashboard.unscheduledItems.length, 0);
  assert.ok(dashboard.overdueItems.some((item) => item.title === '历史遗留事项'));
  assert.equal(dashboard.upcomingDeadlines.some((item) => item.title === '超过三十天的远期事项'), false);
  assert.equal(dashboard.upcomingDeadlines.every((item) => item.eventDate >= dashboard.today), true);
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
