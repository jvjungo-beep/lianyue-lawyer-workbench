import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api';

test('未立项待办前端请求携带版本、明确日期和直接用户确认头', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body: unknown; directUser?: string }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      directUser: new Headers(init?.headers).get('x-litigation-direct-user') || undefined
    });
    return Response.json({ todo: { id: 'todo/一' } });
  };
  try {
    await api.completeStandaloneTodo('todo/一', 'version-complete');
    await api.rescheduleStandaloneTodo('todo/一', '2027-04-15', 'version-move');
    await api.deleteStandaloneTodo('todo/一', 'version-delete');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    {
      url: '/api/standalone-todos/todo%2F%E4%B8%80/complete', method: 'POST',
      body: { expectedUpdatedAt: 'version-complete' }, directUser: '1'
    },
    {
      url: '/api/standalone-todos/todo%2F%E4%B8%80', method: 'PATCH',
      body: { eventDate: '2027-04-15', expectedUpdatedAt: 'version-move' }, directUser: '1'
    },
    {
      url: '/api/standalone-todos/todo%2F%E4%B8%80', method: 'DELETE',
      body: { expectedUpdatedAt: 'version-delete' }, directUser: '1'
    }
  ]);
});
