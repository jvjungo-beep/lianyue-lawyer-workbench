import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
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
