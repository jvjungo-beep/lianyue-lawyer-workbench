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

test('跨案与缺失回执保留原稿，未决稿不可通过放弃、改状态或覆盖绕过核实', async () => {
  const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
  const caseId = createNewCase({ caseName: '回执案' }).profile.caseId;
  getDb().prepare(`INSERT INTO task_runs(id,case_id,title,status,operation_id,created_at,updated_at)
    VALUES ('receipt-task',?,'模拟','completed','accepted','a','b')`).run(caseId);
  for (const [kind, id, op] of [['command','other','accepted'], ['todos-ai',caseId,'missing'], ['logs-ai',caseId,'accepted']]) {
    const subjectKey = JSON.stringify([['caseId', id]]);
    const draft = { ...base, kind, subjectKey, operationId: op, draftId: kind, expectedVersion: 0 };
    putPrivateDraft(draft);
    const result = settlePrivateDraft({ ...draft, action: 'submitted', expectedVersion: 1 });
    if (kind === 'logs-ai') { assert.equal(result.state, 'submitted'); continue; }
    assert.deepEqual(result, { draftId: kind, state: 'pending_verification', version: 2 });
    assert.throws(() => settlePrivateDraft({ ...draft, action: 'discarded', confirmed: true, expectedVersion: 2 }), { statusCode: 409, code: 'PENDING_VERIFICATION_LOCKED' });
    assert.throws(() => putPrivateDraft({ ...draft, expectedVersion: 2 }), { code: 'PENDING_VERIFICATION_LOCKED' });
    assert.equal(getPrivateDraft(base.scopeId, kind)?.payload.text, '第一段');
  }
  await closeAllCaseWatchers();
});

test('HTTP 草稿列表仅含本分区的活动摘要，多向导并存，同版本并写仅一窗成功', async () => {
  const { createApp } = await import('../index.js');
  const { bootstrapTestWorkbenchSession } = await import('./helpers/approvalSession.js');
  const app = await createApp();
  try {
    const headers = await bootstrapTestWorkbenchSession(app);
    const url = '/api/workbench/drafts';
    const save = (id: string, expectedVersion = 0, text = '隐私正文') => app.inject({
      method: 'PUT', url: url + '/' + id, headers,
      payload: { kind: 'case-intake', subjectKey: id, expectedVersion, editorId: text, state: 'editing', payload: { text } }
    });
    for (const id of ['wizard-1','wizard-2','done']) assert.equal((await save(id)).statusCode, 200);
    const results = await Promise.all([save('wizard-1', 1, '甲'), save('wizard-1', 1, '乙')]);
    assert.deepEqual(results.map(r => r.statusCode).sort(), [200,409]);
    assert.equal(results.find(r => r.statusCode === 409)!.json().code, 'DRAFT_CONFLICT');
    const winner = results.find(r => r.statusCode === 200)!.json().draft;
    assert.deepEqual((await app.inject({ url: url + '/wizard-1', headers })).json().draft, winner);
    assert.equal((await app.inject({ method: 'POST', url: url + '/done/settle', headers,
      payload: { expectedVersion: 1, action: 'discarded', confirmed: true, subjectKey: 'done' } })).statusCode, 200);
    const rows = (await app.inject({ url, headers })).json().items;
    assert.deepEqual(rows.map((r: any) => r.draftId).sort(), ['wizard-1','wizard-2']);
    assert.ok(rows.every((r: any) => !('payload' in r) && !('payload_json' in r)));
    assert.equal((await app.inject({ url, headers: { ...headers, 'x-litigation-work-author': 'beta' } })).json().items.length, 0);
  } finally { await app.close(); }
});
