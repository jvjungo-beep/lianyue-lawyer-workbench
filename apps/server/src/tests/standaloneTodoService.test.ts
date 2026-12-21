import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-standalone-todo-'));
process.env.CASE_STORAGE_ROOT = storage;
const { closeDb } = await import('../db.js');
const {
  completeStandaloneTodo,
  completeStandaloneTodosBySourceIntakeId,
  createStandaloneTodo,
  cancelStandaloneTodo,
  getStandaloneTodo,
  listStandaloneTodos,
  rescheduleStandaloneTodo
} = await import('../standaloneTodoService.js');

after(() => {
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('未立项待办可创建、按日期排序、operationId 幂等', () => {
  const later = createStandaloneTodo({
    title: '开庭',
    eventDate: '2026-12-22',
    eventTime: '09:30',
    place: '东莞中院第六法庭',
    notes: '来源第1页：法庭调查',
    source: 'intake',
    sourceIntakeId: 'intake_demo',
    operationId: 'intake-standalone:intake_demo:sha:hearing:2026-12-22:09:30'
  });
  const earlier = createStandaloneTodo({ title: '保全到期', eventDate: '2026-12-10' });
  assert.equal(later.status, 'pending');
  assert.equal(earlier.status, 'pending');

  const duplicate = createStandaloneTodo({
    title: '重复提交',
    eventDate: '2026-12-22',
    operationId: 'intake-standalone:intake_demo:sha:hearing:2026-12-22:09:30'
  });
  assert.equal(duplicate.id, later.id, '同一 operationId 必须返回原待办');

  const list = listStandaloneTodos('pending');
  assert.deepEqual(list.map((item) => item.eventDate), ['2026-12-10', '2026-12-22']);
});

test('未立项待办可单独完成，正式归档后按收件项批量完成', () => {
  const one = createStandaloneTodo({
    title: '开庭 A',
    eventDate: '2026-12-20',
    sourceIntakeId: 'intake_archive_me'
  });
  const two = createStandaloneTodo({
    title: '保全 B',
    eventDate: '2026-12-21',
    sourceIntakeId: 'intake_archive_me'
  });
  assert.equal(completeStandaloneTodo(one.id, one.updatedAt).status, 'done');
  assert.equal(listStandaloneTodos('pending').some((item) => item.id === one.id), false);

  const changed = completeStandaloneTodosBySourceIntakeId('intake_archive_me');
  assert.equal(changed, 1);
  assert.equal(listStandaloneTodos('pending').some((item) => item.id === two.id), false);
});

test('未立项待办拒绝非法日期和时间', () => {
  assert.throws(() => createStandaloneTodo({ title: '坏日期', eventDate: '2026-02-30' }), /日期/);
  assert.throws(() => createStandaloneTodo({ title: '坏时间', eventDate: '2026-12-22', eventTime: '25:00' }), /时间/);
});

test('未立项待办延期保留原日期并拒绝旧版本覆盖', () => {
  const todo = createStandaloneTodo({ title: '需要改期', eventDate: '2027-01-10', notes: '律师原定日期' });
  const moved = rescheduleStandaloneTodo(todo.id, '2027-01-15', todo.updatedAt);
  assert.equal(moved.eventDate, '2027-01-15');
  assert.match(moved.notes || '', /2027-01-10.*2027-01-15/);
  assert.notEqual(moved.updatedAt, todo.updatedAt);
  assert.throws(
    () => rescheduleStandaloneTodo(todo.id, '2027-01-20', todo.updatedAt),
    (error: Error & { statusCode?: number }) => error.statusCode === 409
  );
  assert.throws(() => rescheduleStandaloneTodo(todo.id, '2027-02-30', moved.updatedAt), /日期/);
});

test('未立项待办删除保留取消墓碑，迟到完成和重复导入都不能复活提醒', () => {
  const todo = createStandaloneTodo({
    title: '只取消提醒',
    eventDate: '2027-02-10',
    operationId: 'standalone-cancel-tombstone'
  });
  const cancelled = cancelStandaloneTodo(todo.id, todo.updatedAt);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(getStandaloneTodo(todo.id)?.status, 'cancelled');
  assert.equal(listStandaloneTodos('pending').some((item) => item.id === todo.id), false);
  assert.throws(
    () => completeStandaloneTodo(todo.id, cancelled.updatedAt),
    (error: Error & { statusCode?: number }) => error.statusCode === 409
  );
  const duplicate = createStandaloneTodo({
    title: '重复材料再次导入',
    eventDate: '2027-02-11',
    operationId: 'standalone-cancel-tombstone'
  });
  assert.equal(duplicate.id, todo.id);
  assert.equal(duplicate.status, 'cancelled');
});

test('未立项待办完成必须基于最新版本，过期请求返回冲突', () => {
  const todo = createStandaloneTodo({ title: '并发完成', eventDate: '2027-03-10' });
  const moved = rescheduleStandaloneTodo(todo.id, '2027-03-11', todo.updatedAt);
  assert.throws(
    () => completeStandaloneTodo(todo.id, todo.updatedAt),
    (error: Error & { statusCode?: number }) => error.statusCode === 409
  );
  assert.equal(completeStandaloneTodo(todo.id, moved.updatedAt).status, 'done');
});
