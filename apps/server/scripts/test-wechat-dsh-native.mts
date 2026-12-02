import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

function filesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    return entry.isDirectory() ? filesRecursive(target) : entry.isFile() ? [target] : [];
  });
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-native-dsh-e2e-'));
const requests: string[] = [];
const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  requests.push(Buffer.concat(chunks).toString('utf8'));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = {
    id: 'chatcmpl-native-dsh-test',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'qwen-local-test',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'NATIVE_DSH_OK' }, finish_reason: 'stop' }]
  };
  res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const address = server.address();
const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'cases');
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(tmpRoot, 'wechat-private');
process.env.TEAM_TODO_DATA_ROOT = path.join(tmpRoot, 'team-private');
process.env.DEEPSEEK_API_KEY = 'native-dsh-test-key';
process.env.DEEPSEEK_BASE_URL = baseUrl;
process.env.DEEPSEEK_MODEL = 'qwen-local-test';
process.env.AGENT_ENGINE = 'dsh';
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { runWechatAgent } = await import('../src/wechatChannel/agentRuntime.js');
const { closeAllDshHarnesses } = await import('../src/dshBridge.js');

try {
  const result = await runWechatAgent({
    context: {
      rawText: '请回复 NATIVE_DSH_OK',
      fromUserId: 'wx-native-e2e',
      operationId: 'wechat:wx-native-e2e:1',
      confirmArchive: true
    },
    dshStartupSettleMs: 1200,
    timeoutMs: 45_000,
    idleTimeoutMs: 20_000
  });
  assert.equal(result.engineUsed, 'dsh');
  assert.match(result.finalText, /NATIVE_DSH_OK/);
  assert.ok(requests.length > 0, '真实 dsh 必须调用本地模型端点');
  console.log(JSON.stringify({ ok: true, engineUsed: result.engineUsed, finalText: result.finalText, modelRequests: requests.length }));
} catch (error) {
  console.error('MODEL_REQUEST_COUNT', requests.length);
  const lastBody = JSON.parse(requests.at(-1) || '{}');
  console.error('MODEL_CONVERSATION', (lastBody.messages || []).map((message: { role?: string; content?: unknown }) => ({
    role: message.role,
    content: typeof message.content === 'string' ? message.content.slice(-300) : message.content
  })));
  for (const target of filesRecursive(path.join(process.env.CASE_STORAGE_ROOT!, '.dsh-runtime'))) {
    if (/logs|sessions/.test(target)) {
      console.error(`DSH_TRACE ${target}\n${fs.readFileSync(target, 'utf-8').slice(-2500)}`);
    }
  }
  throw error;
} finally {
  await closeAllDshHarnesses();
  server.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
