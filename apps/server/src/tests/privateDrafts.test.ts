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

test('同业务键保留唯一主稿，显式另存的冲突副本有独立标识和来源版本', () => {
  const main = { ...base, draftId: 'main', subjectKey: JSON.stringify([['caseId','A']]), expectedVersion: 0 };
  putPrivateDraft(main);
  putPrivateDraft({ ...main, expectedVersion: 1, payload: { text: '主窗' } });
  const other = { ...main, draftId: 'other', editorId: 'win2', payload: { text: '另窗' } };
  assert.throws(() => putPrivateDraft(other), { code: 'DRAFT_CONFLICT' });
  const saveCopy = () => putPrivateDraft({ ...other, conflictOf: { draftId: 'main', version: 1 } });
  const copy = saveCopy();
  assert.equal(copy.draftId, saveCopy().draftId);
  assert.notEqual(copy.draftId, main.draftId);
  assert.notEqual(copy.draftId, other.draftId);
  assert.equal(JSON.parse(copy.subjectKey).sourceVersion, 1);
  assert.equal(getPrivateDraft(main.scopeId, main.draftId)?.payload.text, '主窗');
  assert.equal(getPrivateDraft(main.scopeId, copy.draftId)?.payload.text, '另窗');
  assert.equal(getPrivateDraft('scope-else', copy.draftId), null);
});

test('同案异署名或线程的任务不能结清 AI 草稿，回查正确版本后才能结清', async () => {
  const db = getDb();
  const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
  const caseId = createNewCase({ caseName: '独立分区' }).profile.caseId;
  await closeAllCaseWatchers();
  db.prepare("INSERT INTO task_runs(id,case_id,title,status,operation_id,created_at,updated_at) VALUES ('scoped-task',?,'测试','done','scoped-op','a','b')").run(caseId);
  db.prepare(`INSERT INTO ux_task_context(task_id,scope_id,case_id,channel,thread_id,origin_tab,request_hash,phase)
    VALUES ('scoped-task','other',?,'todos_logs','default','logs','hash','done')`).run(caseId);
  const draft = { ...base, kind: 'logs-ai', subjectKey: JSON.stringify({ caseId, channel: 'todos_logs', threadId: 'original', originTab: 'logs' }),
    operationId: 'scoped-op', draftId: 'private-card', expectedVersion: 0 };
  putPrivateDraft(draft);
  const settle = (expectedVersion: number) => settlePrivateDraft({ ...draft, action: 'submitted', expectedVersion });
  assert.equal(settle(1).state, 'pending_verification');
  db.prepare("UPDATE ux_task_context SET scope_id=? WHERE task_id='scoped-task'").run(base.scopeId);
  assert.equal(settle(2).state, 'pending_verification');
  db.exec("UPDATE ux_task_context SET thread_id='original' WHERE task_id='scoped-task'");
  assert.equal(settle(3).state, 'submitted');
});

test('证据和办结回执必须有可核验的对象，空回执和异案正文不能结清', () => {
  for (const kind of ['evidence-list', 'deadline-complete']) {
    const op = 'invalid-receipt-' + kind;
    const draft = { ...base, kind, operationId: op, draftId: op, expectedVersion: 0,
      subjectKey: JSON.stringify({ caseId: 'case-a', deadlineId: 'deadline-a' }) };
    putPrivateDraft(draft);
    if (kind === 'evidence-list') {
      getDb().prepare(`INSERT INTO ux_evidence_operations
        (operation_id,scope_id,case_id,request_hash,source_snapshot_json,state,receipt_json,updated_at)
        VALUES(?,?,'case-a','h','{}','committed','{}','now')`).run(op, draft.scopeId);
    } else {
      getDb().prepare(`INSERT INTO ux_deadline_completions
        (operation_id,scope_id,case_id,deadline_id,expected_version,request_hash,state,receipt_json,updated_at)
        VALUES(?,?,'case-a','deadline-a','1','h','committed',?,'now')`)
        .run(op, draft.scopeId, JSON.stringify({ operationId: op, state: 'committed', completed: { id: 'deadline-a', caseId: 'case-b' } }));
    }
    assert.equal(settlePrivateDraft({ ...draft, action: 'submitted', expectedVersion: 1 }).state, 'pending_verification');
    assert.deepEqual(getPrivateDraft(draft.scopeId, op)?.payload, base.payload);
  }
});

test('真实办结和证据回执均可结清对应分区的原稿', async () => {
  const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
  const { createDeadline, flushLedgerRefresh } = await import('../workflowService.js');
  const { completeDeadlineWithReceipt } = await import('../modules/caseManagement/deadlineCompletion.js');
  const { executeEvidenceOperation } = await import('../modules/caseAnalysis/evidenceOperations.js');
  const { exportEvidenceList } = await import('../docxExporter.js');
  const owner = createNewCase({ caseName: '双回执案' });
  const caseId = owner.profile.caseId;
  const item = createDeadline({ caseId, title: '提交', eventDate: '2027-01-10', eventType: '其他' });
  try {
    for (const kind of ['deadline-complete','evidence-list']) {
      const operationId = 'op-success-' + kind;
      const draft = { ...base, kind, expectedVersion: 0, operationId, draftId: operationId,
        subjectKey: JSON.stringify({ caseId, deadlineId: item.id }), state: 'pending_verification' as const };
      putPrivateDraft(draft);
      if (kind === 'deadline-complete') {
        completeDeadlineWithReceipt(item.id, { operationId, expectedUpdatedAt: item.updatedAt });
      } else {
        await executeEvidenceOperation({ caseRow: owner, scopeId: draft.scopeId, input: { operationId, entries: [{ name: '回单' }] } },
          (entries, id, verifySources) => exportEvidenceList({ ...owner, caseId, operationId: id, entries, verifySources }));
      }
      assert.equal(settlePrivateDraft({ ...draft, action: 'submitted', expectedVersion: 1 }).state, 'submitted');
    }
  } finally { await flushLedgerRefresh(); await closeAllCaseWatchers(); }
});
