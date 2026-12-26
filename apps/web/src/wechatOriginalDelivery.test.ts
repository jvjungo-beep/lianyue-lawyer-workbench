import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from './api';

test('微信回发必须先预览，再带计划、操作号与确认执行', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    });
    if (String(input).endsWith('/delivery-preview')) {
      return Response.json({
        ok: true,
        plan: {
          planId: 'wdp_1',
          kind: 'original',
          fileId: 'file/法院 一',
          fileName: '判决书.pdf',
          fileSha256: 'abc',
          to: 'wx-jia',
          sourceConversation: { fromUserId: 'wx-jia', receivedAt: '2026-12-26T01:00:00.000Z', bindingEpoch: 1 },
          sendMethod: 'file',
          content: '[附件] 判决书.pdf',
          contentDigest: 'digest',
          createdAt: '2026-12-26T02:00:00.000Z',
          expiresAt: '2026-12-26T02:10:00.000Z',
          state: 'previewed'
        }
      });
    }
    return Response.json({ ok: true, state: 'accepted', message: '已由通道受理' });
  };
  try {
    const preview = await api.wechatDeliveryPreview('file/法院 一', 'original');
    assert.equal(preview.plan?.to, 'wx-jia');
    const result = await api.wechatDeliveryExecute('file/法院 一', 'original', {
      planId: 'wdp_1',
      operationId: 'op-1',
      confirmed: true
    });
    assert.equal(result.state, 'accepted');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    {
      url: '/api/wechat/files/file%2F%E6%B3%95%E9%99%A2%20%E4%B8%80/delivery-preview',
      method: 'POST',
      body: { kind: 'original' }
    },
    {
      url: '/api/wechat/files/file%2F%E6%B3%95%E9%99%A2%20%E4%B8%80/send',
      method: 'POST',
      body: { planId: 'wdp_1', operationId: 'op-1', confirmed: true }
    }
  ]);
});

test('重开按文件与类型对象查询回发意图，不触发发送', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method || 'GET' });
    return Response.json({ ok: true, plan: { planId: 'wdp_lookup', state: 'unknown', operationId: 'op-lookup' } });
  };
  try {
    const found = await api.wechatDeliveryFind('file/法院 一', 'summary');
    assert.equal(found.plan?.operationId, 'op-lookup');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [{
    url: '/api/wechat/files/file%2F%E6%B3%95%E9%99%A2%20%E4%B8%80/deliveries?kind=summary',
    method: 'GET'
  }]);
});

test('最近下载文件卡片只提供预览后回发，且展示来源会话与实际内容', () => {
  const source = fs.readFileSync(new URL('./components/WechatAssistantCard.tsx', import.meta.url), 'utf8');
  assert.match(source, /预览后回发原件/);
  assert.match(source, /预览后回发摘要/);
  assert.match(source, /api\.wechatDeliveryPreview\(id, kind\)/);
  assert.match(source, /api\.wechatDeliveryExecute\(preview\.fileId, preview\.kind/);
  assert.match(source, /实际将发送的内容/);
  assert.match(source, /来源会话/);
  assert.match(source, /api\.wechatDeliveryFind\(id, kind\)/);
  assert.match(source, /再次发送/);
  assert.match(source, /核对结果（不重发）/);
  assert.match(source, /法院 PDF 自动发回/);
  assert.match(source, /已提交后台识别，完成后请重新预览/);
  assert.match(source, /pendingCourtIntakes/);
  assert.match(source, /api\.wechatArchiveCourtIntake\(batchId, caseId\)/);
  assert.match(source, /收件人由服务端按已核实来源确定，不能手工改写/);
  assert.doesNotMatch(source, /api\.wechatSendOriginal/);
  assert.doesNotMatch(source, /api\.wechatSendFileSummary/);
});
