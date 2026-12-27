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
  assert.match(xml, /130,000元/);
  assert.match(xml, /虚拟/);
});

test('虚拟预览和下载同步校验，不允许案件、外部文本、手工计息参数和跨场景字段', async (t) => {
  process.env.CASE_STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'lending-review-'));
  const { registerDraftingRoutes } = await import('../routes/drafting.js');
  const app = Fastify();
  t.after(() => app.close());
  registerDraftingRoutes(app);
  const send = (payload: object, preview = true) => app.inject({
    method: 'POST', url: '/api/drafting/lending-trial' + (preview ? '/preview' : ''), payload,
  });
  const amounts = { secondPayment: 80000, repaid: 50000 };
  const second = { ...amounts, scenario: 'round2' };
  const fourth = { ...amounts, scenario: 'round4' };
  for (const invalid of [
    { ...amounts, claimed: 150000 }, { ...fourth, variant: 'noAgent' }, { ...fourth, rateBps: 999 },
    { ...fourth, repaid: 100001 }, { ...fourth, formal: false }, { ...fourth, parties: [] },
    { ...second, variant: 'other' }, { ...second, caseId: 'test' }, { ...second, text: 'x' },
    { ...second, claimed: null }, { ...second, claimed: '0' }, { ...second, claimed: 200001 },
    { ...second, scenario: 'round3' }, { ...second, claimed: 0.1 },
  ]) {
    for (const preview of [true, false]) assert.equal((await send(invalid, preview)).statusCode, 400);
  }
  for (const [payload, message] of [
    [{ ...second, variant: 'missingClause' }, /缺少条号/],
    [{ ...second, variant: 'missingCount' }, /缺少份数/],
    [{ ...second, variant: 'unknownAgency' }, /委托代理/],
    [{ ...second, variant: 'doubleTotal' }, /300,000元.*150,000元/],
    [{ ...second, variant: 'conflict' }, /转账回单.*80,000元.*借款台账.*70,000元/],
    [{ ...second, secondPayment: 70000, claimed: 150000 }, /150,000元.*140,000元.*10,000元/],
    [{ ...second, repaid: 60000, claimed: 150000 }, /150,000元.*140,000元.*10,000元/],
    [{ ...fourth, claimed: 150000 }, /150,000元.*140,000元/],
    [{ ...fourth, claimed: 0 }, /为0元.*140,000元/],
  ] as const) {
    const res = await send(payload);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    const data = res.json();
    assert.equal(data.issues.length, 1);
    assert.match(data.issues[0].message, message);
    assert.ok(data.issues[0].slots.length);
    assert.equal(data.totalFen, null);
    assert.deepEqual(data.claims, []);
    assert.deepEqual(data.schedules, []);
    if ('claimed' in payload) assert.equal(data.claimed, payload.claimed);
    if (data.issues[0].code === 'conflict') {
      assert.equal(data.balance, null);
      assert.equal(data.claimed, null);
    }
    const blocked = await send(payload, false);
    assert.equal(blocked.statusCode, 422);
    assert.match(blocked.json().message, message);
    assert.equal(blocked.headers['content-disposition'], undefined);
  }
  const combined = (await send({ ...second, variant: 'doubleTotal', claimed: 0 })).json();
  assert.equal(combined.issues.length, 2);
  assert.equal(combined.claimed, 0);
  assert.match(combined.issues[1].message, /保证本金不得重复计入.*150,000元.*为0元/);
  const { unzipSync, strFromU8 } = await import('fflate');
  for (const payload of [fourth, { ...second, variant: 'noAgent' }]) {
    const data = (await send(payload)).json();
    const res = await send(payload, false);
    assert.equal(res.statusCode, 200);
    const xml = strFromU8(unzipSync(res.rawPayload)['word/document.xml']);
    assert.deepEqual(data.issues, []);
    assert.doesNotMatch(xml, /周丁|010-00000000|示例律师事务所/);
    for (const line of [...data.claims, data.summary]) assert.ok(xml.includes(line));
    assert.equal(data.totalFen, payload === fourth ? 14697700 : 15000000);
  }
});
