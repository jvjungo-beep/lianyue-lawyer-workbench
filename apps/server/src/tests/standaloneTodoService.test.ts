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
  listStandaloneTodos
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
  assert.equal(completeStandaloneTodo(one.id).status, 'done');
  assert.equal(listStandaloneTodos('pending').some((item) => item.id === one.id), false);

  const changed = completeStandaloneTodosBySourceIntakeId('intake_archive_me');
  assert.equal(changed, 1);
  assert.equal(listStandaloneTodos('pending').some((item) => item.id === two.id), false);
});

test('未立项待办拒绝非法日期和时间', () => {
  assert.throws(() => createStandaloneTodo({ title: '坏日期', eventDate: '2026-02-30' }), /日期/);
  assert.throws(() => createStandaloneTodo({ title: '坏时间', eventDate: '2026-12-22', eventTime: '25:00' }), /时间/);
});
