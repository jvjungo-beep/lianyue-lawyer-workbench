import test from 'node:test';
import assert from 'node:assert/strict';
import { resetWorkbenchSessionForTest, consumeWorkbenchBootstrapTicket } from '../workbenchSession.js';
import { privateScopeForRequest } from '../modules/system/privateScope.js';

test('私有范围由已验证会话和署名共同派生，切换署名不继承草稿', () => {
  const ticket = resetWorkbenchSessionForTest('private-scope-test-ticket-123456');
  const session = consumeWorkbenchBootstrapTicket(ticket)!;
  const base = { cookie: `litigation_workbench_session=${session.sessionId}`, 'x-litigation-csrf-token': session.csrfToken };
  const a = privateScopeForRequest({ headers: { ...base, 'x-litigation-work-author': 'lawyer-a' } })!;
  const b = privateScopeForRequest({ headers: { ...base, 'x-litigation-work-author': 'lawyer-b' } })!;
  const replay = privateScopeForRequest({ headers: { ...base, 'x-litigation-work-author': 'lawyer-a' } })!;
  assert.notEqual(a.scopeId, b.scopeId);
  assert.equal(a.scopeId, replay.scopeId);
  assert.equal(privateScopeForRequest({ headers: {} }), null);
});
