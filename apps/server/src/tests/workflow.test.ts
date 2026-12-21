import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-workflow-'));
process.env.CASE_STORAGE_ROOT = storage;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const {
  completeDeadlineWithNext,
  createDeadline,
  deleteDeadline,
  editDeadline,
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
  await removeTempDir(storage);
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

test('待办可修改、版本冲突拦截，删除后同庭期重复副本不再显示', () => {
  const futureDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const input = { caseId, eventType: '开庭', title: '重复导入开庭', eventDate: futureDate, eventTime: '14:00', operationId: 'edit-delete-a' };
  const first = createDeadline(input);
  const duplicate = createDeadline({ ...input, operationId: 'edit-delete-b', place: '另一来源写法' });
  assert.equal(duplicate.id, first.id);
  assert.equal(getDashboardData().hearingSchedule?.filter(item => item.caseId === caseId && item.eventDate === futureDate).length, 1);
  const edited = editDeadline(first.id, { expectedUpdatedAt: first.updatedAt, title: '律师修改后的开庭', place: '人工修正地点' });
  assert.equal(edited.locallyEdited, true);
  assert.equal(edited.title, '律师修改后的开庭');
  assert.throws(() => editDeadline(first.id, { expectedUpdatedAt: first.updatedAt, title: '过期修改' }), /其他页面修改/);
  assert.throws(() => editDeadline(first.id, { expectedUpdatedAt: edited.updatedAt, eventDate: '2026-02-30' }), /有效/);
  assert.throws(() => editDeadline(first.id, { expectedUpdatedAt: edited.updatedAt, caseId: 'other' } as never), /不允许修改字段/);
  assert.deepEqual(deleteDeadline(first.id, edited.updatedAt), { id: first.id, caseId, deleted: true, deletedIds: [first.id] });
  assert.equal(listDeadlines(caseId).some(item => item.id === first.id), false);
  assert.throws(() => createDeadline(input), /已经删除|已由律师删除/);
});

test('同日其他事项及时间待核的开庭独立保存和删除', () => {
  const separateCaseId = createNewCase({ caseName: '同日独立节点测试案' }).profile.caseId;
  const input = { caseId: separateCaseId, eventDate: '2020-12-10' };
  const first = createDeadline({ ...input, eventType: '其他', title: '提交证据' });
  const second = createDeadline({ ...input, eventType: '其他', title: '联系当事人' });
  const hearingA = createDeadline({ ...input, eventType: '开庭', title: '时间待核一' });
  const hearingB = createDeadline({ ...input, eventType: '开庭', title: '时间待核二' });

  assert.equal(listDeadlines(separateCaseId).length, 4);
  assert.equal(getDashboardData().overdueItems.filter(item => item.caseId === separateCaseId).length, 4);
  assert.deepEqual(deleteDeadline(first.id, first.updatedAt).deletedIds, [first.id]);
  assert.deepEqual(deleteDeadline(hearingA.id, hearingA.updatedAt).deletedIds, [hearingA.id]);
  assert.deepEqual(new Set(listDeadlines(separateCaseId).map(item => item.id)), new Set([second.id, hearingB.id]));
});

test('result completion works without mandatory result text and can derive next node atomically', () => {
  const current = listDeadlines(caseId)[0];
  const result = completeDeadlineWithNext(current.id, '', {
    eventType: '其他',
    title: '提交代理词',
    eventDate: '2026-12-08'
  });
  assert.equal(result.completed.status, 'done');
  assert.equal(result.next?.eventDate, '2026-12-08');
  assert.equal(listDeadlines(caseId).length, 2);
  const repeated = completeDeadlineWithNext(current.id, '补充可选备注', {
    eventType: '其他',
    title: '提交代理词',
    eventDate: '2026-12-08'
  });
  assert.equal(repeated.completed.result, '补充可选备注');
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

test('dashboard keeps overdue work separate and shows upcoming hearings beyond 30 days', () => {
  assert.throws(
    () => createDeadline({ caseId, eventType: '等待回复', title: '等待法院回复', eventDate: '', operationId: 'dashboard-unscheduled' }),
    /YYYY-MM-DD/
  );
  const { today } = getDashboardData();
  const hearingDate = new Date(`${today}T00:00:00Z`);
  hearingDate.setUTCDate(hearingDate.getUTCDate() + 60);
  const hearing = createDeadline({ caseId, eventType: '开庭', title: '两个月后开庭', eventDate: hearingDate.toISOString().slice(0, 10) });
  const todayItem = createDeadline({ caseId, eventType: '其他', title: '今天核对卷宗', eventDate: today });
  const overdue = createDeadline({ caseId, eventType: '其他', title: '历史遗留事项', eventDate: '2020-01-01' });
  const dashboard = getDashboardData();
  assert.equal(dashboard.unscheduledItems.length, 0);
  assert.ok(dashboard.overdueItems.some((item) => item.id === overdue.id));
  assert.deepEqual(
    dashboard.upcomingDeadlines.filter((item) => [todayItem.id, hearing.id].includes(item.id)).map((item) => item.id),
    [todayItem.id, hearing.id]
  );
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

test('两份同案传票待办不误判为庭审冲突；不同案同日开庭仍计入冲突', () => {
  const conflictCaseA = createNewCase({ caseName: '同案双传票测试案A', caseNumber: '（2026）粤民终83号' }).profile.caseId;
  const conflictCaseB = createNewCase({ caseName: '同日别案测试案B', caseNumber: '（2026）粤03民初999号' }).profile.caseId;
  const { today } = getDashboardData();
  const baseDate = new Date(`${today}T00:00:00Z`);
  baseDate.setUTCDate(baseDate.getUTCDate() + 40);
  const hearingDay = baseDate.toISOString().slice(0, 10);
  const realConflictDate = new Date(`${today}T00:00:00Z`);
  realConflictDate.setUTCDate(realConflictDate.getUTCDate() + 41);
  const realConflictDay = realConflictDate.toISOString().slice(0, 10);

  const baselineConflictDays = getDashboardData().conflictDays;

  // 两份「处理法院文书：开庭传票」不应进入庭审排期，也不应算作庭审冲突
  createDeadline({ caseId: conflictCaseA, eventType: '法院文书', title: '处理法院文书：开庭传票', eventDate: hearingDay, operationId: 'doc-summons-1' });
  createDeadline({ caseId: conflictCaseA, eventType: '法院文书', title: '处理法院文书：开庭传票', eventDate: hearingDay, operationId: 'doc-summons-2' });
  const afterDocs = getDashboardData();
  assert.equal(afterDocs.hearingSchedule?.filter((item) => item.caseId === conflictCaseA && item.eventDate === hearingDay).length, 0);
  assert.equal(afterDocs.conflictDays, baselineConflictDays);

  // 同案同日同时间的两份开庭节点（如两位受托人各收一张传票）不计为冲突
  const sameHearingA = createDeadline({ caseId: conflictCaseA, eventType: '开庭', title: '开庭：梁建忠', eventDate: hearingDay, eventTime: '14:30', place: '第九法庭' });
  const sameHearingB = createDeadline({ caseId: conflictCaseA, eventType: '开庭', title: '开庭：恒丰润', eventDate: hearingDay, eventTime: '14:30', place: '第九法庭' });
  assert.equal(sameHearingB.id, sameHearingA.id);
  const afterSameHearing = getDashboardData();
  assert.equal(afterSameHearing.conflictDays, baselineConflictDays);

  // 不同案件同日开庭（含法庭调查）仍应正确计入冲突
  createDeadline({ caseId: conflictCaseA, eventType: '法庭调查', title: '法庭调查', eventDate: realConflictDay, eventTime: '10:00' });
  createDeadline({ caseId: conflictCaseB, eventType: '开庭', title: '一审开庭', eventDate: realConflictDay, eventTime: '10:00' });
  const afterRealConflict = getDashboardData();
  assert.equal(afterRealConflict.conflictDays, baselineConflictDays + 1);
  assert.equal(afterRealConflict.hearingSchedule?.filter((item) => item.eventDate === realConflictDay).length, 2);
});
