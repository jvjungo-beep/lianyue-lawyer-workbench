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
