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

test('虚拟试填只接受两项金额，隔离当前案件和正式输出', async (t) => {
  process.env.CASE_STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'lending-api-'));
  const { registerDraftingRoutes } = await import('../routes/drafting.js');
  const app = Fastify();
  t.after(() => app.close());
  registerDraftingRoutes(app);
  const send = (payload: object) => app.inject({ method: 'POST', url: '/api/drafting/lending-trial', payload });
  const valid = { secondPayment: 70000, repaid: 60000 };
  for (const extra of [{ caseId: 'x' }, { formal: true }, { repaid: 0 }, { secondPayment: 80001 }, { repaid: '1' }]) {
    assert.equal((await send({ ...valid, ...extra })).statusCode, 400);
  }
  const res = await send(valid);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(String(res.headers['content-type']), /wordprocessingml/);
  const { unzipSync, strFromU8 } = await import('fflate');
  const xml = strFromU8(unzipSync(res.rawPayload)['word/document.xml']);
  assert.match(xml, /130000/);
  assert.match(xml, /虚拟/);
});
