import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from './api/client';
import {
  runStandaloneTodoAction,
  runStandaloneTodoActionAndRefresh,
  shouldRefreshStandaloneTodoAfterFailure,
  standaloneTodoActionFailureMessage
} from './standaloneTodoActions';

const todo: any = { id: 's7', title: '第七条', eventDate: '2026-12-29', updatedAt: 'v1', status: 'pending', source: 'manual', createdAt: 't' };

test('未立项删除两次点击才发一次请求，改期和办结携带所见版本', async () => {
  const calls: any[] = [];
  const deps = {
    complete: async (id: string, version: string) => { calls.push(['complete', id, version]); return { todo: { ...todo, id, updatedAt: version, status: 'done' } }; },
    reschedule: async (id: string, date: string, version: string) => { calls.push(['reschedule', id, date, version]); return { todo: { ...todo, id, eventDate: date, updatedAt: version } }; },
    remove: async (id: string, version: string) => { calls.push(['delete', id, version]); return { todo: { ...todo, id, updatedAt: version, status: 'cancelled' } }; }
  };
  await runStandaloneTodoAction({ action: 'complete', todo }, deps);
  await runStandaloneTodoAction({ action: 'reschedule', todo, eventDate: '2027-01-02' }, deps);
  await assert.rejects(() => runStandaloneTodoAction({ action: 'delete', todo, confirmed: false }, deps), /二次确认/);
  await runStandaloneTodoAction({ action: 'delete', todo, confirmed: true }, deps);
  assert.deepEqual(calls, [['complete', 's7', 'v1'], ['reschedule', 's7', '2027-01-02', 'v1'], ['delete', 's7', 'v1']]);
  await assert.rejects(() => runStandaloneTodoAction({ action: 'reschedule', todo, eventDate: '2026-02-30' }, deps), /有效日期/);
});

test('未立项回执必须匹配原 ID 与目标状态，刷新失败与写回执分开', async () => {
  await assert.rejects(() => runStandaloneTodoAction({ action: 'complete', todo }, {
    complete: async () => ({ todo: { ...todo, status: 'pending' } }),
    reschedule: async () => ({}), remove: async () => ({})
  }), /结果待核实/);

  const outcome = await runStandaloneTodoActionAndRefresh({ action: 'complete', todo }, {
    complete: async () => ({ todo: { ...todo, status: 'done' } }),
    reschedule: async () => ({}), remove: async () => ({})
  }, async () => { throw new Error('列表 503'); });
  assert.equal(outcome.todo.status, 'done');
  assert.match(String(outcome.refreshError), /列表 503/);
});

test('未立项 409/404 重读，400 原位纠正，其他失败只核实不重发', () => {
  assert.match(standaloneTodoActionFailureMessage('complete', new ApiError('版本变化', 409)), /其他页面变更/);
  assert.match(standaloneTodoActionFailureMessage('delete', new ApiError('不存在', 404)), /不存在/);
  assert.equal(standaloneTodoActionFailureMessage('reschedule', new ApiError('日期无效', 400)), '日期无效');
  assert.match(standaloneTodoActionFailureMessage('complete', new ApiError('断线', 0)), /结果待核实/);
  assert.equal(shouldRefreshStandaloneTodoAfterFailure(new ApiError('冲突', 409)), true);
  assert.equal(shouldRefreshStandaloneTodoAfterFailure(new ApiError('无效', 400)), false);
  assert.equal(shouldRefreshStandaloneTodoAfterFailure(new ApiError('失权', 403)), false);
  assert.equal(shouldRefreshStandaloneTodoAfterFailure(new ApiError('断线', 0)), true);
});
