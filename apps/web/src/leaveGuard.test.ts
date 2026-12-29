import test from 'node:test';
import assert from 'node:assert/strict';
import { createLeaveGuard } from './leaveGuard';

test('离开守卫只放行当前编辑实例，保存中继续输入不得随旧保存退出', async () => {
  const guard = createLeaveGuard();
  let revision = 1;
  let savedRevision = 0;
  guard.register({ editorId: 'e1', caseId: 'case-a', docId: 'doc-a', mode: 'text', dirty: true, revision,
    save: async () => { savedRevision = revision; },
    flushDraft: async () => true });
  const pending = guard.requestLeave('save');
  revision = 2;
  guard.register({ editorId: 'e1', caseId: 'case-a', docId: 'doc-a', mode: 'text', dirty: true, revision,
    save: async () => { savedRevision = revision; }, flushDraft: async () => true });
  assert.equal(await pending, false);
  assert.equal(savedRevision, 1);
  assert.equal(await guard.requestLeave('draft'), true);
  guard.unregister('e1');
  assert.equal(await guard.requestLeave('save'), true);
});
