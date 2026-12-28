import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
test('律师函版本独立保留名册 ID 和署名，旧稿不推断 ID，也不改写历史正文', async (t) => {
  process.env.CASE_STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'letters-roster-'));
  const { registerDraftingRoutes } = await import('../routes/drafting.js');
  const app = Fastify();
  t.after(() => app.close());
  registerDraftingRoutes(app);
  const key = { scope: '', id: randomUUID() };
  const post = (op: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/drafting/' + op, payload: { ...key, ...payload } });
  const old = { body: '手写旧稿', lawyer: '示例甲' };
  const next = { ...old, lawyerId: 'lawyer_example' };
  assert.equal((await post('save', { version: 0, data: old })).statusCode, 200);
  assert.equal((await post('save', { version: 1, data: next })).statusCode, 200);
  assert.deepEqual((await post('read', { version: 1 })).json().data, old);
  assert.deepEqual((await post('read', { version: 2 })).json().data, next);
  assert.equal((await post('save', { version: 2, data: { ...old, lawyerId: 123 } })).statusCode, 400);
});

test('temporary draft API preserves prior versions, blocks formal export and unapproved AI', async () => {
  process.env.CASE_STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'letters-api-'));
  const { registerDraftingRoutes } = await import('../routes/drafting.js');
  const app = Fastify();
  registerDraftingRoutes(app);
  const payload = { id: randomUUID(), scope: '', version: 0, data: { body: '示例正文' } };
  const post = (url: string, p: object) =>
    app.inject({ method: 'POST', url: '/api/drafting/' + url, payload: p });
  assert.equal((await post('save', payload)).statusCode, 200);
  assert.equal((await post('save', payload)).statusCode, 409);
  assert.equal((await post('export', { body: '模拟', formal: true })).statusCode, 400);
  assert.equal((await post('assist', { mode: 'rewrite', text: '模拟' })).statusCode, 400);
  assert.equal((await post('source', { scope: '', docId: 'fake' })).statusCode, 403);
  await app.close();
});

test('手改保护行覆盖合法正文，保存读回完整，超限事实或脱离正文的扩展保护行仍受限', async (t) => {
  process.env.CASE_STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'letters-limits-'));
  const { registerDraftingRoutes } = await import('../routes/drafting.js');
  const app = Fastify();
  t.after(() => app.close());
  registerDraftingRoutes(app);
  const post = (name: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/drafting/' + name, payload });
  const many = Array.from({ length: 1001 }, (_, i) => '段落' + i);
  for (const protectedLines of [many, ['甲'.repeat(30001)], ['乙'.repeat(50000)]]) {
    const data = { body: protectedLines.join('\n'), protectedLines, facts: '事'.repeat(30000) };
    const key = { scope: '', id: randomUUID() };
    assert.equal((await post('save', { ...key, version: 0, data })).statusCode, 200);
    assert.deepEqual((await post('read', { ...key, version: 1 })).json().data, data);
  }
  for (const data of [
    { body: '甲'.repeat(50001) },
    { body: '甲', facts: '事'.repeat(30001) },
    { body: '甲', protectedLines: ['甲'.repeat(30001)] },
    { body: many.join('\n'), protectedLines: [...many, many[0]] },
    { body: '无关', protectedLines: many },
  ]) {
    assert.equal((await post('save', { scope: '', id: randomUUID(), version: 0, data })).statusCode, 400);
  }
});
