import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from './api';

test('发送微信原件使用独立 POST 接口并编码文件 ID', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method || 'GET' });
    return Response.json({ ok: true, message: '已发送', messageId: 'media-1' });
  };
  try {
    const result = await api.wechatSendOriginal('file/法院 一');
    assert.equal(result.messageId, 'media-1');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [{
    url: '/api/wechat/files/file%2F%E6%B3%95%E9%99%A2%20%E4%B8%80/send',
    method: 'POST'
  }]);
});

test('最近下载文件卡片已接发送原件按钮和真实 API', () => {
  const source = fs.readFileSync(new URL('./components/WechatAssistantCard.tsx', import.meta.url), 'utf8');
  assert.match(source, /发送原件到微信/);
  assert.match(source, /onClick=\{\(\) => void sendOriginal\(item\.id\)\}/);
  assert.match(source, /api\.wechatSendOriginal\(id\)/);
  assert.match(source, /disabled=\{busy \|\| !item\.fromUserId\}/);
  assert.match(source, /未记录来源微信，不能安全回发/);
});
