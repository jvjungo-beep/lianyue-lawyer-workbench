import test from 'node:test';
import assert from 'node:assert/strict';
import { req, setWorkbenchCsrfToken } from './api/client';
import { api } from './api';

test('审批、操作回查、人工删除和聊天均携带会话、内存 CSRF 及署名', async (t) => {
  const csrf = 'fake-test-browser-csrf-0123456789';
  setWorkbenchCsrfToken(csrf);
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(init);
    return url.endsWith('/chat') ? new Response('event: done\ndata: {}\n\n') : Response.json({});
  });
  try {
    await api.listAgentApprovals('pending');
    await api.getAgentApproval('a');
    await api.cancelTask('t');
    await api.deleteDeadline('d', { expectedUpdatedAt: 'v' });
    await api.getEvidenceListOperation('c', 'op');
    await req('/api/cases/c/todos-logs/delete', { method: 'POST' });
    await req('/api/documents/d', { method: 'DELETE' });
    await req('/api/standalone-todos/d', { method: 'DELETE' });
    await api.streamChat('c', { message: '测试' }, {});
    assert.equal(calls.length, 9);
    for (const call of calls) {
      const headers = new Headers(call.headers);
      assert.equal(headers.get('x-litigation-csrf-token'), csrf);
      assert.equal(headers.get('x-litigation-work-author'), 'unattributed');
      assert.equal(call.credentials, 'include');
    }
  } finally { setWorkbenchCsrfToken(''); }
});
