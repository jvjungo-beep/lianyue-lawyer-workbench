import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeadlineStatus } from '@litigation/shared';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-workflow-defects-')));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const {
  completeDeadlineWithNext,
  createDeadline,
  createTaskRun,
  finishTaskRun,
  listDeadlines,
  listTasks,
  setDeadlineStatus
} = await import('../workflowService.js');
const { isClosedCaseName } = await import('../localCaseScanner.js');
const { closeDb } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

test('结案否定短语不误判，明确肯定仍能识别', () => {
  for (const value of ['未结案', '待结案', '尚未结案', '并非已结案', '不能认定为已结案', '不代表已结案', '避免提前结案']) {
    assert.equal(isClosedCaseName(value), false, value);
  }
  for (const value of ['已结案', '结案归档', '2026/已结案/某案', '未结案但本次已结案']) {
    assert.equal(isClosedCaseName(value), true, value);
  }
});

test('节点状态运行时枚举和 expectedUpdatedAt 强制校验，取消后的旧完成与旧派生节点被拒绝', () => {
  const caseId = createNewCase({ caseName: '节点版本测试案' }).profile.caseId;
  const original = createDeadline({ caseId, eventType: '其他', title: '待办甲', eventDate: '2099-01-01' });
  assert.throws(() => setDeadlineStatus(original.id, 'not-a-status' as DeadlineStatus, '', original.updatedAt), /状态/);
  assert.throws(() => setDeadlineStatus(original.id, 'cancelled', '', 'stale-version'), (error: Error & { statusCode?: number }) => {
    assert.equal(error.statusCode, 409);
    return true;
  });
  const cancelled = setDeadlineStatus(original.id, 'cancelled', '用户取消', original.updatedAt);
  assert.throws(() => setDeadlineStatus(original.id, 'done', '迟到完成', original.updatedAt), /版本|变更|刷新|取消|终态/);
  assert.throws(() => completeDeadlineWithNext(original.id, '迟到完成', {
    eventType: '其他', title: '迟到派生', eventDate: '2099-01-02'
  }, original.updatedAt), /版本|变更|刷新|取消|终态/);
  assert.equal(listDeadlines(caseId).length, 1);

  const reopened = setDeadlineStatus(original.id, 'pending', '', cancelled.updatedAt);
  const completed = completeDeadlineWithNext(original.id, '本次有效完成', {
    eventType: '其他', title: '有效派生', eventDate: '2099-01-02'
  }, reopened.updatedAt);
  assert.equal(completed.completed.status, 'done');
  assert.equal(completed.next?.title, '有效派生');
});

test('任务运行时状态拒绝非法枚举，取消后迟到的 done 不得覆盖终态', () => {
  const caseId = createNewCase({ caseName: '任务终态测试案' }).profile.caseId;
  const task = createTaskRun({ caseId, title: '虚构任务' });
  assert.throws(() => finishTaskRun(task.id, 'bogus' as never), /状态/);
  finishTaskRun(task.id, 'cancelled', { errorMessage: '用户取消', expectedUpdatedAt: task.updatedAt });
  assert.throws(() => finishTaskRun(task.id, 'done', { outputSummary: '迟到结果', expectedUpdatedAt: task.updatedAt }), /版本|取消|终态/);
  assert.equal(listTasks(caseId).find(item => item.id === task.id)?.status, 'cancelled');
});
