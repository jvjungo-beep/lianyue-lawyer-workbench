import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  lendingRuleDefaults, type RehearsalInput, type RehearsalRecord, type RehearsalReview,
} from '@litigation/shared';

const root = mkdtempSync(join(tmpdir(), 'm7-rehearsal-'));
const normal: RehearsalInput = { rules: { ...lendingRuleDefaults }, scenario: 'matched' };
const conflict: RehearsalInput = { ...normal, scenario: 'conflict' };

async function setup() {
  process.env.CASE_STORAGE_ROOT = root;
  const { registerDraftingRoutes } = await import('../routes/drafting.js');
  const { runtimeConfig } = await import('../config.js');
  assert.equal(runtimeConfig.caseStorageRoot, root);
  const app = Fastify();
  registerDraftingRoutes(app);
  async function send(action: string, payload: object, status = 200) {
    const response = await app.inject({ method: 'POST', url: '/api/drafting/lending-rehearsal/' + action, payload });
    assert.equal(response.statusCode, status, action + ' ' + response.body.slice(0, 140));
    if (status === 200) assert.equal(response.headers['cache-control'], 'no-store');
    if (status !== 200) assert.equal(response.headers['content-disposition'], undefined);
    return response;
  }
  return { app, send };
}

test('演练预览和空历史不写目录，严格拒绝非虚拟字段、伪造核验、路径及文件', async t => {
  const { app, send } = await setup();
  t.after(() => app.close());
  const before = readdirSync(root);
  assert.deepEqual((await send('list', {})).json(), { items: [], unavailable: 0 });
  const preview = (await send('preview', conflict)).json<RehearsalReview>();
  assert.ok(preview.issues.some(x => x.slots.includes('FCT-06')));
  assert.deepEqual(preview.preview.claims, []);
  assert.equal(preview.elements.find(e => e.rowId === 'payment-2')?.candidates.length, 2);
  for (const input of [
    { ...normal, caseId: 'case' }, { ...normal, verified: true }, { ...normal, formal: true },
    { ...normal, scenario: 'real' }, { ...normal, file: 'docx' }, { ...normal, rules: { ...normal.rules, name: 'X' } },
    { ...conflict, decision: { candidateId: 'receipt', revision: 'r1', verified: true } },
    { ...conflict, decision: { candidateId: 'receipt' } }, { ...normal, rules: { ...normal.rules, cutoff: '2026-02-29' } },
  ]) {
    await send('preview', input, 400);
    await send('save', { operationId: randomUUID(), input }, 400);
  }
  await send('save', { operationId: randomUUID(), input: normal, preview: { issues: [] } }, 400);
  await send('replay', { operationId: randomUUID(), id: randomUUID(), input: normal }, 400);
  await send('read', { id: '../outside' }, 400);
  await send('word', { id: randomUUID() }, 404);
  await send('list', { path: '/' }, 400);
  await send('save', { file: 'x'.repeat(2100) }, 413);
  assert.deepEqual(readdirSync(root), before);
});

test('未选、多值已变、未核验或来源不符均只能显式保存阻断记录', async t => {
  const { app, send } = await setup();
  t.after(() => app.close());
  for (const input of [
    conflict, { ...conflict, decision: { candidateId: 'manual', revision: 'r1' } },
    { ...conflict, scenario: 'changed', decision: { candidateId: 'receipt', revision: 'r1' } },
    ...['missing', 'unverified', 'foreign', 'noRoster', 'noMandate'].map(scenario => ({ ...normal, scenario })),
    { ...normal, rules: { ...normal.rules, claimedFen: 10_313_499 } },
  ]) {
    const id = randomUUID();
    const record = (await send('save', { operationId: id, input })).json<RehearsalRecord>();
    assert.equal(record.status, 'blocked');
    assert.equal(record.result, null);
    assert.ok(record.review.issues.length);
    assert.deepEqual(record.review.preview.claims, []);
    assert.deepEqual((await send('read', { id })).json(), record);
    await send('word', { id }, 422);
    await send('replay', { operationId: randomUUID(), id }, 422);
  }
});

test('多来源选定、原样重试、重新打开和重放均保持原始决定及第五轮文档内容', async t => {
  const { app, send } = await setup();
  t.after(() => app.close());
  const id = randomUUID();
  const input = {
    ...conflict, decision: { candidateId: 'receipt', revision: 'r1' },
    rules: { ...normal.rules, unit: 'lpr', lprReset: 15, lprFactor: 125, rounding: 'total',
      agency: 'separate', penalty: true, loss: true, evidence: 'generate' },
  };
  const save = { operationId: id, input };
  const original = (await send('save', save)).json<RehearsalRecord>();
  assert.equal(original.status, 'generated');
  assert.equal(original.review.preview.totalFen, 10_366_815);
  assert.equal(original.review.preview.claims.length, 7);
  assert.equal(original.id, id);
  assert.deepEqual(original.input, input);
  assert.deepEqual((await send('save', save)).json(), original);
  await send('save', { ...save, input: normal }, 409);
  const reopened = await setup();
  t.after(() => reopened.app.close());
  const bytes = (await reopened.send('word', { id })).rawPayload;
  const legacy = await app.inject({ method: 'POST', url: '/api/drafting/lending-rules', payload: input.rules });
  assert.equal(legacy.statusCode, 200);
  assert.deepEqual(bytes, legacy.rawPayload);
  const replay = { operationId: randomUUID(), id };
  const child = (await reopened.send('replay', replay)).json<RehearsalRecord>();
  assert.equal(child.parent, original.id);
  assert.equal(child.id, replay.operationId);
  assert.equal(child.status, 'generated');
  assert.deepEqual(child.review, original.review);
  assert.deepEqual(child.result, original.result);
  assert.deepEqual((await send('replay', replay)).json(), child);
  await send('save', { operationId: child.id, input }, 409);
  await send('replay', { ...replay, id: child.id }, 409);
  assert.deepEqual((await send('word', { id: child.id })).rawPayload, bytes);
  const list = (await send('list', {})).json();
  assert.equal(list.items.filter((x: { id: string }) => [id, child.id].includes(x.id)).length, 2);
  assert.equal(list.unavailable, 0);
  assert.deepEqual((await send('read', { id })).json(), original);
});

test('原始 JSON 中的负零与落盘后零值等价，重试复用同一版本', async t => {
  const { app } = await setup();
  t.after(() => app.close());
  for (const patch of [{ rate: 0, continuing: false }, { claimedFen: 0 }]) {
    const input = { ...normal, rules: { ...normal.rules, ...patch } };
    const payload = JSON.stringify({ operationId: randomUUID(), input }).replace(':0,', ':-0,').replace(':0}', ':-0}');
    assert.ok(payload.includes(':-0'));
    const post = () => app.inject({
      method: 'POST', url: '/api/drafting/lending-rehearsal/save',
      payload, headers: { 'content-type': 'application/json' },
    });
    const first = await post();
    assert.equal(first.statusCode, 200);
    assert.deepEqual((await post()).json(), first.json());
  }
});

test('重放拒绝旧规则、旧核对或正文漂移，原稿仍可下载，ZIP 时间不参与内容比对', async t => {
  const { app, send } = await setup();
  t.after(() => app.close());
  const { rehearsalStore, documentHashes: rehearsalFingerprint } = await import('../modules/drafting/lendingRehearsalStore.js');
  const store = rehearsalStore(root);
  const id = randomUUID();
  await send('save', { operationId: id, input: normal });
  const { record, bytes } = store.read(id);
  const files = unzipSync(bytes!);
  const repacked = Buffer.from(zipSync(files, { mtime: new Date(2020, 0, 1) }));
  assert.notEqual(rehearsalFingerprint(repacked).sha256, record.result!.sha256);
  assert.equal(rehearsalFingerprint(repacked).visibleSha256, record.result!.visibleSha256);
  const xml = strFromU8(files['word/document.xml']);
  files['word/document.xml'] = strToU8(xml.replace('103,135', '103,136'));
  const changed = Buffer.from(zipSync(files));
  assert.notEqual(rehearsalFingerprint(changed).visibleSha256, record.result!.visibleSha256);
  for (const change of ['versions', 'review', 'word']) {
    const old = structuredClone(record);
    old.id = randomUUID();
    if (change === 'versions') old.versions.rules = 'virtual-lending-older';
    if (change === 'review') old.review.elements[0].label += '（旧版）';
    const original = change === 'word' ? changed : bytes!;
    old.result = rehearsalFingerprint(original);
    store.save(old, original);
    const next = (await send('replay', { id: old.id, operationId: randomUUID() })).json<RehearsalRecord>();
    assert.equal(next.status, 'failed');
    assert.equal(next.result, null);
    assert.equal(next.review.issues[0].code, change === 'word' ? 'OUTPUT_CHANGED' : 'SNAPSHOT_CHANGED');
    await send('word', { id: next.id }, 422);
    assert.deepEqual((await send('word', { id: old.id })).rawPayload, original);
  }
});

test('两次请求之间本机目录失联时不重建、不写入，不影响只读来源预览', async t => {
  const { app, send } = await setup();
  t.after(() => app.close());
  const id = randomUUID();
  await send('save', { operationId: id, input: normal });
  const directory = join(root, '.letter-drafts', 'lending-rehearsal-v1');
  const offline = directory + '-offline';
  renameSync(directory, offline);
  try {
    await send('list', {}, 503);
    await send('read', { id }, 503);
    await send('save', { operationId: randomUUID(), input: normal }, 503);
    await send('preview', normal);
    assert.equal(existsSync(directory), false);
  } finally {
    renameSync(offline, directory);
  }
  await send('word', { id });
});
