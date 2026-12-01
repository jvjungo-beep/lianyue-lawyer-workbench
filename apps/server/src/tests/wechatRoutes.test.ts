import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-routes-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(root, 'private');

const { createApp } = await import('../index.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const { readState, writeState } = await import('../wechatChannel/store.js');
const app = await createApp();

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('GET /api/wechat/status 返回默认未启用状态与前置条件', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/wechat/status' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.enabled, false);
  assert.equal(body.bound, false);
  assert.ok(Array.isArray(body.prerequisites));
  assert.ok(body.prerequisites.length >= 2);
});

test('GET /api/wechat/status 公开最近发送人，供设置页完成团队绑定', async () => {
  const state = readState();
  const previous = state.lastFromUserId;
  state.lastFromUserId = 'synthetic-wechat-sender';
  writeState(state);
  try {
    const res = await app.inject({ method: 'GET', url: '/api/wechat/status' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().lastFromUserId, 'synthetic-wechat-sender');
  } finally {
    const restored = readState();
    restored.lastFromUserId = previous;
    writeState(restored);
  }
});

test('PATCH /api/wechat/config 为局部立即生效，配置与凭证分开落盘', async () => {
  const res = await app.inject({
    method: 'PATCH', headers: { 'x-litigation-workbench': '1' },
    url: '/api/wechat/config',
    payload: { enabled: true, resultDetail: 'full' }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().enabled, true);
  assert.equal(res.json().config.resultDetail, 'full');

  const status = await app.inject({ method: 'GET', url: '/api/wechat/status' });
  assert.equal(status.json().state, 'unbound');

  const stateFile = path.join(root, 'private', 'wechat-channel.json');
  assert.ok(fs.existsSync(stateFile));
  const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(raw.credentials, null);
  assert.equal(raw.config.enabled, true);

  await app.inject({ method: 'PATCH', headers: { 'x-litigation-workbench': '1' }, url: '/api/wechat/config', payload: { enabled: false } });
});

test('解绑与验证码端点可用，且解绑不会丢失配置', async () => {
  const unbind = await app.inject({ method: 'POST', headers: { 'x-litigation-workbench': '1' }, url: '/api/wechat/unbind' });
  assert.equal(unbind.statusCode, 200);
  assert.equal(unbind.json().bound, false);
  const verify = await app.inject({
    method: 'POST', headers: { 'x-litigation-workbench': '1' },
    url: '/api/wechat/verify-code',
    payload: { code: '1234' }
  });
  assert.equal(verify.statusCode, 200);
});

test('无待扫描二维码时 qrcode.png 返回 404，不生成空图片', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/wechat/qrcode.png' });
  assert.equal(res.statusCode, 404);
});

test('qrcode.png 用 qrcodeImgContent（liteapp 链接）生成，而不是轮询 token', async () => {
  const state = readState();
  state.pendingQrcode = {
    qrcode: 'poll-token-abc123',
    qrcodeImgContent: 'https://liteapp.weixin.qq.com/q/TEST?qrcode=poll-token-abc123&bot_type=3',
    expiresAt: Date.now() + 60_000
  };
  writeState(state);

  const res = await app.inject({ method: 'GET', url: '/api/wechat/qrcode.png' });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /image\/png/);
  assert.equal(String(res.headers['cache-control']), 'no-store, no-cache, must-revalidate');

  const expected = await QRCode.toBuffer(state.pendingQrcode.qrcodeImgContent, {
    width: 240,
    margin: 1
  });
  const wrong = await QRCode.toBuffer(state.pendingQrcode.qrcode, { width: 240, margin: 1 });
  assert.deepEqual(res.rawPayload, expected);
  assert.notDeepEqual(res.rawPayload, wrong);

  const cleaned = readState();
  cleaned.pendingQrcode = null;
  writeState(cleaned);
});

test('POST /api/wechat/test 未绑定时给出明确提示', async () => {
  const res = await app.inject({ method: 'POST', headers: { 'x-litigation-workbench': '1' }, url: '/api/wechat/test' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().ok, false);
  assert.match(res.json().message, /绑定/);
});
