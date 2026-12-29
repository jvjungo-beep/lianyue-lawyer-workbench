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
    await api.previewDeadlineDelete('d', 'v');
    await api.getDeadlineCompletion('d', 'op');
    await api.approveAgentApproval('a', '律师', { confirmationToken: 'once', targetDigest: 'digest' });
    await api.rejectAgentApproval('b', '保留');
    await api.listPrivateDrafts();
    await api.getPrivateDraft('draft');
    await api.putPrivateDraft('draft', { expectedVersion: 0 });
    await api.settlePrivateDraft('draft', { action: 'submitted' });
    await api.getCaseCreateOperation('op');
    for (const path of ['/tasks/overview', '/tasks/t/progress', '/tasks/t/seen', '/team-collab/v2/drafts',
      '/cases/c/logs/export-v2','/cases/c/logs/export-v2/timeline']) {
      await req('/api' + path, { headers: { 'X-Litigation-Direct-User': '0' } });
    }
    assert.equal(calls.length, 24);
    for (const call of calls) {
      const headers = new Headers(call.headers);
      assert.equal(headers.get('x-litigation-csrf-token'), csrf);
      assert.equal(headers.get('x-litigation-work-author'), 'unattributed');
      assert.equal(call.credentials, 'include');
    }
  } finally { setWorkbenchCsrfToken(''); }
});

test('证据核实仅 GET，确认重试才在原请求附 retryConfirmed，禁止伪造安全头', async t => {
  const csrf = 'test-only-csrf-token-evidence-actions';
  setWorkbenchCsrfToken(csrf);
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ state: 'not_applied', canRetry: true });
  });
  try {
    const docs = ['one', 'two'];
    const versions = [{ docId: 'one', sha256: 'a'.repeat(64) }];
    await api.generateEvidenceList('a', docs, 'op', versions);
    const check = await api.getEvidenceListOperation('a', 'op');
    assert.equal(check.canRetry, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].init.method ?? 'GET', 'GET');
    assert.equal(calls[1].url, '/api/cases/a/export/evidence-list/operations/op');
    await api.generateEvidenceList('a', docs, 'op', versions, true);
    assert.equal(calls[0].url, calls[2].url);
    const expected = { documentIds: docs, sourceVersions: versions, operationId: 'op' };
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), expected);
    assert.deepEqual(JSON.parse(String(calls[2].init.body)), { ...expected, retryConfirmed: true });
    await req('/api/agent-approvals', { headers: new Headers({
      'x-litigation-work-author': 'fake', 'X-litigation-Csrf-token': 'fake'
    }) });
    for (const { init } of calls) {
      assert.equal(init.credentials, 'include');
      assert.equal(new Headers(init.headers).get('x-litigation-csrf-token'), csrf);
      assert.equal(new Headers(init.headers).get('x-litigation-work-author'), 'unattributed');
    }
  } finally { setWorkbenchCsrfToken(''); }
});
