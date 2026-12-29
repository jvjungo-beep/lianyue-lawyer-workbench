import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-case-create-lookup-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(root, 'wechat-private-mock');
const { createApp } = await import('../index.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const { resetWorkbenchSessionForTest } = await import('../workbenchSession.js');
const app = await createApp();
const ticket = resetWorkbenchSessionForTest('case-create-lookup-ticket-123456');
const boot = await app.inject({ method: 'POST', url: '/api/workbench/session/bootstrap', payload: { ticket } });
const sessionHeaders = { cookie: String(boot.headers['set-cookie']).split(';')[0], 'x-litigation-csrf-token': boot.json().csrfToken, 'x-litigation-workbench': '1' };
after(async () => { await app.close(); await closeAllCaseWatchers(); fs.rmSync(root, { recursive: true, force: true }); });

test('建案回查只读原操作号，无会话不可见，同号异参拒绝', async () => {
  const unknown = await app.inject({ method: 'GET', url: '/api/cases/create-operations/op-missing', headers: sessionHeaders });
  assert.equal(unknown.statusCode, 200);
  assert.equal(unknown.json().state, 'unknown');
  const created = await app.inject({ method: 'POST', url: '/api/cases', headers: sessionHeaders, payload: { operationId: 'op-create-one', caseName: '虚构建案回查案' } });
  assert.equal(created.statusCode, 200);
  const caseId = created.json().profile.caseId;
  const denied = await app.inject({ method: 'GET', url: '/api/cases/create-operations/op-create-one' });
  assert.equal(denied.statusCode, 403);
  const found = await app.inject({ method: 'GET', url: '/api/cases/create-operations/op-create-one', headers: sessionHeaders });
  assert.equal(found.statusCode, 200);
  assert.deepEqual(found.json(), { state: 'committed', caseId, requestHash: found.json().requestHash });
  const crossScope = await app.inject({ method: 'GET', url: '/api/cases/create-operations/op-create-one', headers: { ...sessionHeaders, 'x-litigation-work-author': 'lawyer-beta' } });
  assert.equal(crossScope.statusCode, 200);
  assert.equal(crossScope.json().state, 'unknown');
  const conflict = await app.inject({ method: 'POST', url: '/api/cases', headers: sessionHeaders, payload: { operationId: 'op-create-one', caseName: '另一个名称' } });
  assert.equal(conflict.statusCode, 409);
});

test('重放不能抢占其他署名的归属，原号同参只创建一次，移出后不可静默重建', async () => {
  const payload = { operationId: 'op-owner', caseName: '建案归属核验', notes: '本机' };
  const alpha = { ...sessionHeaders, 'x-litigation-work-author': 'alpha' };
  const beta = { ...sessionHeaders, 'x-litigation-work-author': 'beta' };
  const post = (headers: Record<string, string>, changes = {}) => app.inject({ method: 'POST', url: '/api/cases', headers, payload: { ...payload, ...changes } });
  const lookup = (headers: Record<string, string>) => app.inject({ url: '/api/cases/create-operations/op-owner', headers });
  const original = (await post(alpha)).json();
  const before = fs.readdirSync(root).filter(name => name.includes(payload.caseName));
  assert.equal((await post(alpha)).json().profile.caseId, original.profile.caseId);
  assert.equal((await post(alpha, { notes: '其他内容' })).json().code, 'OPERATION_CONFLICT');
  for (const headers of [beta, { 'x-litigation-workbench': '1' }]) {
    const replay = await post(headers);
    assert.ok([403, 409].includes(replay.statusCode));
    assert.doesNotMatch(replay.body, new RegExp(original.profile.caseId + '|requestHash'));
  }
  assert.deepEqual((await lookup(beta)).json(), { state: 'unknown' });
  const { getDb } = await import('../db.js');
  getDb().prepare('DELETE FROM cases WHERE id=?').run(original.profile.caseId);
  assert.equal((await lookup(alpha)).json().code, 'CASE_REMOVED');
  assert.equal((await lookup(beta)).json().state, 'unknown');
  assert.equal((await post(alpha)).json().code, 'CASE_REMOVED');
  assert.deepEqual(fs.readdirSync(root).filter(name => name.includes(payload.caseName)), before);
});

test('旧建案缺归属记录时只接受本分区创建前冻结且哈希一致的请求', async () => {
  const { privateScopeForRequest } = await import('../modules/system/privateScope.js');
  const { putPrivateDraft } = await import('../modules/system/privateDrafts.js');
  const { createNewCase } = await import('../caseManager.js');
  const operationId = 'op-frozen';
  const body = { caseName: '已冻结建案' };
  const scopeId = privateScopeForRequest({ headers: sessionHeaders })!.scopeId;
  putPrivateDraft({ scopeId, draftId: 'wizard-frozen', kind: 'case-intake', subjectKey: 'new-frozen',
    editorId: 'window-a', expectedVersion: 0, payload: { createAttempt: { key: JSON.stringify(body), operationId } }, state: 'editing' });
  const created = createNewCase({ ...body, operationId });
  const lookup = await app.inject({ url: '/api/cases/create-operations/' + operationId, headers: sessionHeaders });
  assert.equal(lookup.json().caseId, created.profile.caseId);
});
