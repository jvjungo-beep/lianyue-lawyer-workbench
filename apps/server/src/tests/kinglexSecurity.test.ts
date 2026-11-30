import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-security-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-security-private-'));
process.env.KINGLEX_ACCOUNT = '';
process.env.KINGLEX_PASSWORD = '';
const { createApp } = await import('../index.js');
const { assertTrustedKinglexUrl, sessionIdentity, installPageDialogGuard, takePageDialogMessage } = await import('../kinglexBrowser.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');

test('金助理敏感接口要求工作台标识和本机来源，捕获接口默认关闭', async () => {
  const app = await createApp();
  try {
    const missing = await app.inject({ method: 'POST', url: '/api/kinglex/filing/prepare', payload: {} });
    assert.equal(missing.statusCode, 403);
    const foreign = await app.inject({ method: 'POST', url: '/api/kinglex/session/open', headers: { 'x-litigation-workbench': '1', origin: 'https://untrusted.invalid' } });
    assert.equal(foreign.statusCode, 403);
    const capture = await app.inject({ method: 'POST', url: '/api/kinglex/session/capture-start', headers: { 'x-litigation-workbench': '1' } });
    assert.equal(capture.statusCode, 404);
    const local = await app.inject({ method: 'POST', url: '/api/kinglex/filing/prepare', headers: { 'x-litigation-workbench': '1', origin: 'http://127.0.0.1:5173' }, payload: { caseId: 'case_12345678' } });
    assert.notEqual(local.statusCode, 403, '通过来源校验的请求才能进入业务参数验证');
  } finally { await app.close(); }
});

test('凭据与资料填写仅允许固定 HTTPS 官方来源', () => {
  assert.doesNotThrow(() => assertTrustedKinglexUrl('https://www.kinglex.cn/ui/login'));
  for (const url of [
    'http://www.kinglex.cn/ui/login', 'https://www.kinglex.cn.evil.invalid/ui/login',
    'https://evil.invalid/?next=kinglex.cn/ui/login', 'https://user:pass@www.kinglex.cn/ui/login'
  ]) assert.throws(() => assertTrustedKinglexUrl(url), /停止自动登录/);
});

test('登录机构从真实响应的嵌套字段读取，并核对固定律师事务所', () => {
  assert.deepEqual(sessionIdentity({ user: { empName: '合成用户', company: { companyName: '广东连越（深圳）律师事务所' } } }), { empName: '合成用户', companyName: '广东连越（深圳）律师事务所' });
  assert.equal(sessionIdentity({ user: { empName: '合成用户', company: { companyName: '合成其他机构' } } }).companyName, '合成其他机构');
});

test('多个 CDP 客户端重复关闭同一提示时，工作台不会崩溃', async () => {
  const { EventEmitter } = await import('node:events');
  const events = new EventEmitter();
  const page = events as unknown as import('playwright-core').Page;
  installPageDialogGuard(page); installPageDialogGuard(page);
  events.emit('dialog', {
    message: () => '合成校验提示',
    dismiss: async () => { throw new Error('Protocol error (Page.handleJavaScriptDialog): No dialog is showing'); }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(takePageDialogMessage(), '合成校验提示');
});

test.after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(process.env.KINGLEX_DATA_ROOT!, { recursive: true, force: true });
});
