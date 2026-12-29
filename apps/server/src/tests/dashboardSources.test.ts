import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-schedule-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(root, 'wechat');
const { createApp } = await import('../index.js');
const { createNewCase } = await import('../caseManager.js');
const { getDb } = await import('../db.js');
const app = await createApp();
after(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); });
const dashboard = () => app.inject({ url: '/api/dashboard', headers: { host: '127.0.0.1', cookie: 'dash_session=fixture' } });

test('没有总控绑定时不读取远端，本地与未立项仍可用', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => { throw new Error('禁止外连'); });
  const data = (await dashboard()).json();
  assert.deepEqual(data.sourceStatus.shared, { state: 'not_configured' });
  assert.equal(data.sourceStatus.local.state, 'ready');
  assert.equal(data.sourceStatus.standalone.state, 'ready');
  assert.deepEqual(data.standaloneTodos, []);
  assert.equal(upstream.mock.callCount(), 0);
});

test('上游拒绝、不可用、畸形数据与成功分别报告，不泄露上游正文', async t => {
  const { profile } = createNewCase({ caseName: '模拟共享排期' });
  getDb().prepare("INSERT INTO ledger_bindings(case_id,external_id) VALUES (?,'fixture')").run(profile.caseId);
  let status = 200;
  t.mock.method(globalThis, 'fetch', async () => status === 200 ? Response.json({ cases: [], nodes: [] })
    : new Response('敏感内部提示', { status: status || 200 }));
  for (status of [200, 401, 403, 502, 0]) {
    const response = await dashboard();
    assert.equal(response.statusCode, 200);
    assert.doesNotMatch(response.body, /敏感内部提示/);
    const data = response.json();
    const forbidden = [401, 403].includes(status);
    assert.equal(data.sourceStatus.local.state, 'ready');
    assert.equal(data.sourceStatus.shared.state, status === 200 ? 'ready' : forbidden ? 'forbidden' : 'error');
    assert.equal(data.sourceStatus.shared.code, status === 200 ? undefined : forbidden ? 'SHARED_AUTH_REQUIRED' : 'SHARED_SOURCE_UNAVAILABLE');
    assert.equal(Boolean(data.sharedWarning), status !== 200);
  }
});

test('本地覆盖读取异常不能吞成共享警告', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ cases: [], nodes: [
    { id: 777, case_id: 'fixture', event: '其他', date: '2027-01-02', status: 'pending' }
  ] }));
  getDb().exec('CREATE TEMP VIEW deadline_local_overrides AS SELECT * FROM missing_test_table');
  try {
    const response = await dashboard();
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().code, 'DASHBOARD_UNAVAILABLE');
    assert.doesNotMatch(response.body, /missing_test_table|sharedWarning/);
  } finally { getDb().exec('DROP VIEW temp.deadline_local_overrides'); }
});
