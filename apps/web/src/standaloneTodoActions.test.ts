import test from 'node:test';
import assert from 'node:assert/strict';
import { runStandaloneTodoAction } from './standaloneTodoActions';

const todo: any = { id: 's7', title: '第七条', eventDate: '2026-12-29', updatedAt: 'v1', status: 'pending', source: 'manual', createdAt: 't' };

test('未立项删除两次点击才发一次请求，改期和办结携带所见版本', async () => {
  const calls: any[] = [];
  const deps = {
    complete: async (id: string, version: string) => calls.push(['complete', id, version]),
    reschedule: async (id: string, date: string, version: string) => calls.push(['reschedule', id, date, version]),
    remove: async (id: string, version: string) => calls.push(['delete', id, version])
  };
  await runStandaloneTodoAction({ action: 'complete', todo }, deps);
  await runStandaloneTodoAction({ action: 'reschedule', todo, eventDate: '2027-01-02' }, deps);
  await assert.rejects(() => runStandaloneTodoAction({ action: 'delete', todo, confirmed: false }, deps), /二次确认/);
  await runStandaloneTodoAction({ action: 'delete', todo, confirmed: true }, deps);
  assert.deepEqual(calls, [['complete', 's7', 'v1'], ['reschedule', 's7', '2027-01-02', 'v1'], ['delete', 's7', 'v1']]);
  await assert.rejects(() => runStandaloneTodoAction({ action: 'reschedule', todo, eventDate: '2026-02-30' }, deps), /有效日期/);
});
