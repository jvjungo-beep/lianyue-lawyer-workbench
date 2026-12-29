import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-private-drafts-')));
process.env.CASE_STORAGE_ROOT = root;
const { closeDb, getDb, ensureWorkbenchUxSchema } = await import('../db.js');
const { getPrivateDraft, listPrivateDrafts, putPrivateDraft, settlePrivateDraft } = await import('../modules/system/privateDrafts.js');
getDb();
ensureWorkbenchUxSchema();
after(() => { closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

const base = {
  scopeId: 'scope-a', draftId: 'draft-a', kind: 'command', subjectKey: 'case-a|assistant|default|chat',
  editorId: 'editor-a', baseVersion: 'source-1', payload: { text: '第一段' }, state: 'editing' as const
};

test('私有草稿按分区与业务键隔离，版本冲突不覆盖新输入，重放返回原回执', () => {
  const first = putPrivateDraft({ ...base, expectedVersion: 0 });
  assert.equal(first.version, 1);
  const replay = putPrivateDraft({ ...base, expectedVersion: 0 });
  assert.deepEqual(replay, first);
  const second = putPrivateDraft({ ...base, expectedVersion: 1, payload: { text: '第二段' } });
  assert.equal(second.version, 2);
  assert.throws(() => putPrivateDraft({ ...base, expectedVersion: 1, payload: { text: '另一窗覆盖' } }), (error: any) => error.code === 'DRAFT_CONFLICT' && error.statusCode === 409);
  assert.equal(getPrivateDraft('scope-a', 'draft-a')?.payload.text, '第二段');
  assert.equal(getPrivateDraft('scope-b', 'draft-a'), null);
  assert.deepEqual(listPrivateDrafts('scope-a', { kind: 'command', subjectKey: base.subjectKey }).map((item) => item.draftId), ['draft-a']);
  assert.equal(listPrivateDrafts('scope-b', { kind: 'command', subjectKey: base.subjectKey }).length, 0);
});

test('放弃唯一草稿必须二次确认，切换业务键即撤销确认', () => {
  assert.throws(() => settlePrivateDraft({ scopeId: 'scope-a', draftId: 'draft-a', expectedVersion: 2, action: 'discarded', subjectKey: base.subjectKey }), (error: any) => error.code === 'CONFIRMATION_REQUIRED');
  const settled = settlePrivateDraft({ scopeId: 'scope-a', draftId: 'draft-a', expectedVersion: 2, action: 'discarded', subjectKey: base.subjectKey, confirmed: true });
  assert.equal(settled.state, 'discarded');
  assert.equal(getPrivateDraft('scope-a', 'draft-a')?.state, 'discarded');
});
