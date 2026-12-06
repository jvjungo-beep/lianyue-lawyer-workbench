import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-disabled-'));
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-disabled-private-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = privateRoot;
process.env.KINGLEX_ACCOUNT = '';
process.env.KINGLEX_PASSWORD = '';
delete process.env.KINGLEX_ENABLED;

const { createApp } = await import('../index.js');

const localHeaders = {
  'x-litigation-workbench': '1',
  origin: 'http://127.0.0.1:5173',
  host: '127.0.0.1:5173'
};

const routes: Array<{ method: 'GET' | 'POST'; url: string }> = [
  { method: 'POST', url: '/api/kinglex/filing/prepare' },
  { method: 'GET', url: '/api/kinglex/filing/latest?caseId=case_synthetic' },
  { method: 'POST', url: '/api/kinglex/filing/open-form' },
  { method: 'POST', url: '/api/kinglex/filing/approve' },
  { method: 'POST', url: '/api/kinglex/filing/confirm-final-form' },
  { method: 'POST', url: '/api/kinglex/filing/confirm-route' },
  { method: 'POST', url: '/api/kinglex/filing/begin' },
  { method: 'POST', url: '/api/kinglex/filing/execute' },
  { method: 'POST', url: '/api/kinglex/filing/reconcile-absent' },
  { method: 'POST', url: '/api/kinglex/filing/record' },
  { method: 'POST', url: '/api/kinglex/session/open' },
  { method: 'GET', url: '/api/kinglex/session/status' },
  { method: 'POST', url: '/api/kinglex/session/close' },
  { method: 'POST', url: '/api/kinglex/session/credentials' },
  { method: 'GET', url: '/api/kinglex/session/credentials-status' },
  { method: 'POST', url: '/api/kinglex/session/conflict-check' },
  { method: 'POST', url: '/api/kinglex/session/duplicate-check' }
];

test('默认关闭时全部金助理现有及未来前缀路由均 fail-closed，且无私有台账副作用', async () => {
  const app = await createApp();
  try {
    const settings = await app.inject({ method: 'GET', url: '/api/settings', headers: localHeaders });
    assert.equal(settings.statusCode, 200);
    assert.equal(settings.json().kinglexEnabled, false);

    for (const route of routes) {
      const response = await app.inject({ ...route, headers: localHeaders, payload: {} });
      assert.equal(response.statusCode, 503, `${route.method} ${route.url}: ${response.body}`);
      assert.equal(response.json().code, 'KINGLEX_DISABLED', `${route.method} ${route.url}`);
    }

    const future = await app.inject({ method: 'POST', url: '/api/kinglex/future-write', headers: localHeaders, payload: {} });
    assert.equal(future.statusCode, 503, '同前缀未来新增写接口也必须默认关闭');

    const untrusted = await app.inject({ method: 'POST', url: '/api/kinglex/filing/execute', payload: {} });
    assert.equal(untrusted.statusCode, 403, '本机来源安全守卫必须先于维护状态响应');
    assert.deepEqual(fs.readdirSync(privateRoot), [], '禁用接口不得创建凭据、Profile、锁或台账');
  } finally {
    await app.close();
  }
});

test.after(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(privateRoot, { recursive: true, force: true });
});
