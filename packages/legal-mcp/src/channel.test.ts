import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

process.env.LITIGATION_API_BASE = 'http://127.0.0.1:65535';
process.env.LITIGATION_WECHAT_AGENT_TOKEN = 'channel-test-token';

const { channelServer } = await import('./channel.js');
const client = new Client({ name: 'wechat-channel-mcp-test', version: '1.0.0' });
const originalFetch = globalThis.fetch;
const requests: Array<{ url: string; init?: RequestInit }> = [];

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

before(async () => {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.endsWith('/api/wechat/agent/tools/search_cases')) {
      return json({ ok: true, cases: [{ id: 'case-1', name: '测试案件' }] });
    }
    if (url.endsWith('/api/wechat/agent/tools/get_team_todo_overview')) {
      return json({ ok: true, members: [], activeItems: [], historyItems: [] });
    }
    return json({ ok: false, error: '工具上下文已失效' }, 403);
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), channelServer.connect(serverTransport)]);
});

after(async () => {
  await client.close();
  await channelServer.close();
  globalThis.fetch = originalFetch;
});

test('channel MCP 通过固定 token 调用同一工具端点并携带工作台标识', async () => {
  const result = await client.callTool({ name: 'search_cases', arguments: { query: '测试' } });
  assert.notEqual((result as { isError?: boolean }).isError, true);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/api\/wechat\/agent\/tools\/search_cases$/);
  assert.equal((requests[0].init?.headers as Record<string, string>)['X-Litigation-Workbench'], '1');
  const body = JSON.parse(String(requests[0].init?.body));
  assert.deepEqual(body, { token: 'channel-test-token', args: { query: '测试' } });
});

test('团队待办查询真实 overview 端点，失败响应进入 MCP 错误回执', async () => {
  const overview = await client.callTool({ name: 'get_team_todo_overview', arguments: {} });
  assert.notEqual((overview as { isError?: boolean }).isError, true);
  assert.match(requests.at(-1)?.url || '', /get_team_todo_overview$/);

  const failed = await client.callTool({ name: 'download_file', arguments: { url: 'https://example.com/a.pdf' } });
  assert.equal((failed as { isError?: boolean }).isError, true);
});
