import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerLocalApiGuard } from '../localApiGuard.js';
import { bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';

const privateRoutes = [
  ['GET', '/workbench/drafts'], ['GET', '/workbench/drafts/a'], ['PUT', '/workbench/drafts/a'], ['POST', '/workbench/drafts/a/settle'],
  ['GET', '/tasks/overview'], ['GET', '/tasks/id/progress'], ['POST', '/tasks/id/seen'], ['POST', '/tasks/id/cancel'],
  ['GET', '/agent-approvals'], ['GET', '/agent-approvals/a'], ['POST', '/agent-approvals/a/approve'], ['POST', '/agent-approvals/a/reject'],
  ['POST', '/deadlines/d/delete-preview'], ['GET', '/deadlines/d/completions/op'], ['GET', '/cases/c/export/evidence-list/operations/op'],
  ['GET', '/cases/create-operations/op'], ['POST', '/team-collab/v2/drafts'], ['POST', '/cases/c/logs/export-v2'], ['GET', '/cases/c/logs/export-v2/timeline']
] as const;
const mixedRoutes = [
  ['DELETE', '/deadlines/d'], ['DELETE', '/documents/d'], ['DELETE', '/standalone-todos/d'], ['POST', '/cases/c/todos-logs/delete'],
  ['DELETE', '/cases/c'], ['DELETE', '/cases/c/logs/l'], ['DELETE', '/case-logs/daily/b/items/i'],
  ['POST', '/cases/c/exclude'], ['POST', '/cases/c/dismiss'], ['POST', '/case-dismissals/restore'], ['POST', '/case-dismissals/remove'],
  ['POST', '/cases/contract-review/cleanup'], ['POST', '/case-audit/bulk-dismiss'], ['POST', '/cases/identity/resolve-duplicate'],
  ['POST', '/cases/c/export/evidence-list']
] as const;

test('工作台私有路径逐一校验 Cookie 和 CSRF，混合路径仅允许代理申请通过守卫', async () => {
  const app = Fastify();
  registerLocalApiGuard(app);
  for (const [method, path] of [...privateRoutes, ...mixedRoutes]) {
    app.route({ method, url: '/api' + path, handler: async () => ({ ok: true }) });
  }
  try {
    const agent = { 'x-litigation-workbench': '1' };
    const direct = { ...agent, 'x-litigation-direct-user': '1' };
    const auth = await bootstrapTestWorkbenchSession(app);
    for (const [method, path] of privateRoutes) {
      const url = '/api' + path + '?status=pending';
      for (const headers of [{}, agent, direct, { ...direct, cookie: auth.cookie }]) {
        const denied = await app.inject({ method, url, headers });
        assert.equal(denied.statusCode, 403, url);
        assert.equal(denied.json().code, 'WORKBENCH_SESSION_REQUIRED', url);
      }
      assert.equal((await app.inject({ method, url, headers: auth })).statusCode, 200, url);
    }
    for (const [method, path] of mixedRoutes) {
      const url = '/api' + path;
      assert.equal((await app.inject({ method, url, headers: agent })).statusCode, 200, url);
      assert.equal((await app.inject({ method, url, headers: direct })).json().code, 'WORKBENCH_SESSION_REQUIRED', url);
      assert.equal((await app.inject({ method, url, headers: { ...auth, ...direct } })).statusCode, 200, url);
      assert.equal((await app.inject({ method, url, headers: { ...auth, ...direct, 'sec-fetch-site': 'cross-site' } })).statusCode, 403);
    }
  } finally { await app.close(); }
});
