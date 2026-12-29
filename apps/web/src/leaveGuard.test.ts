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

test('放弃需结清原稿，失败、新输入或另一实例接管均留在原处；格式编辑无草稿选项', async () => {
  const guard = createLeaveGuard();
  const target = { editorId: 'a', caseId: 'a', docId: 'file', mode: 'office', dirty: true, revision: 1, save: async () => {} };
  guard.register({ ...target, discard: async () => { throw new Error('409'); } });
  assert.equal(await guard.requestLeave('draft'), false);
  await assert.rejects(guard.requestLeave('discard'), /409/);
  assert.equal(guard.hasDirtyEditor(), true);
  guard.register({ ...target, discard: async () => guard.register({ ...target, revision: 2 }) });
  assert.equal(await guard.requestLeave('discard'), false);
  guard.register({ ...target, editorId: 'b' });
  guard.unregister('a');
  assert.equal(guard.hasDirtyEditor(), true);
});
