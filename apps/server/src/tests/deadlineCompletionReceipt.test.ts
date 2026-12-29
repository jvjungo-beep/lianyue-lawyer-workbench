import { bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-deadline-receipt-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, ensureWorkbenchUxSchema, getDb } = await import('../db.js');
const { createDeadline, completeDeadlineWithNext, getDeadline } = await import('../workflowService.js');
const { completeDeadlineWithReceipt, getDeadlineCompletionReceipt } = await import('../modules/caseManagement/deadlineCompletion.js');
getDb();
ensureWorkbenchUxSchema();
const { createApp } = await import('../index.js');
const app = await createApp();
const session = await bootstrapTestWorkbenchSession(app);
const headers = { ...session, host: '127.0.0.1', cookie: session.cookie + '; dash_session=fixture', 'x-litigation-work-author': 'alpha' };
const other = { ...headers, 'x-litigation-work-author': 'beta' };
const complete = (id: string, payload: object, auth = headers) =>
  app.inject({ method: 'POST', url: '/api/deadlines/' + id + '/complete', headers: auth, payload });
after(async () => { await app.close(); await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

test('办结与下一节点同事务同号回放，非法下一节点零办结', async () => {
  const caseId = createNewCase({ caseName: '办结回执隔离案' }).profile.caseId;
  const item = createDeadline({ caseId, eventType: '其他', title: '当前事项', eventDate: '2026-12-29' });
  assert.throws(() => completeDeadlineWithNext(item.id, '', { eventType: '其他', title: '只有标题', eventDate: '2026-02-30' }, item.updatedAt), (error: any) => error.code === 'INVALID_NEXT_DEADLINE');
  assert.equal(getDeadline(item.id)?.status, 'pending');
  const input = { expectedUpdatedAt: item.updatedAt, result: '已交原件', next: { eventType: '其他', title: '联系书记员', eventDate: '2027-01-05' }, operationId: 'op-complete-1' };
  const first = completeDeadlineWithReceipt(item.id, input);
  assert.equal(first.state, 'committed');
  const replay = completeDeadlineWithReceipt(item.id, input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.next?.id, first.next?.id);
  assert.equal(getDeadlineCompletionReceipt(item.id, 'op-complete-1')?.state, 'committed');
  assert.throws(() => completeDeadlineWithReceipt(item.id, { ...input, result: '不同载荷' }), (error: any) => error.code === 'OPERATION_CONFLICT');
});

test('HTTP 下一节点错误逐字段返回，派生失败整笔回滚，重放按规范化请求和主体核对', async () => {
  const make = (name: string) => createDeadline({ caseId: createNewCase({ caseName: name }).profile.caseId,
    title: '原节点', eventType: '其他', eventDate: '2026-12-20' });
  const node = make('本地办结');
  const foreign = make('异案办结');
  const next = { title: '跟进', eventType: '其他', eventDate: '2028-02-29' };
  const body = { expectedUpdatedAt: node.updatedAt, operationId: 'local-http', result: '核实', next };
  for (const [field, value] of Object.entries({ eventDate: '2028-02-30', eventTime: '25:00', title: '  ',
    operationId: 'injected', relatedDeadlineId: foreign.id, remindBeforeDays: [366], eventType: ['其他'] })) {
    const response = await complete(node.id, { ...body, next: { ...next, [field]: value } });
    assert.equal(response.statusCode, 400, field);
    assert.equal(response.json().code, 'INVALID_NEXT_DEADLINE');
    assert.equal(response.json().field, field);
    assert.equal(getDeadline(node.id)?.updatedAt, node.updatedAt);
  }
  assert.equal((await complete(node.id, { ...body, next: null })).statusCode, 400);
  const db = getDb();
  db.exec("CREATE TEMP TRIGGER reject_child BEFORE INSERT ON deadlines BEGIN SELECT RAISE(ABORT, 'fail child'); END");
  try { assert.ok((await complete(node.id, body)).statusCode >= 400); }
  finally { db.exec('DROP TRIGGER reject_child'); }
  assert.equal(getDeadline(node.id)?.status, 'pending');
  assert.equal(db.prepare("SELECT 1 FROM ux_deadline_completions WHERE operation_id='local-http'").get(), undefined);
  const result = (await complete(node.id, body)).json();
  assert.equal(result.state, 'committed');
  const replay = await complete(node.id, { ...body, next: { eventDate: next.eventDate, eventType: '其他', title: ' 跟进 ' } });
  assert.equal(replay.json().replayed, true);
  assert.equal(replay.json().next.id, result.next.id);
  assert.equal((await complete(node.id, { ...body, result: '改写' })).json().code, 'OPERATION_CONFLICT');
  assert.ok([403, 404, 409].includes((await complete(node.id, body, other)).statusCode));
  const url = '/api/deadlines/' + node.id + '/completions/local-http';
  assert.equal((await app.inject({ url })).statusCode, 403);
  assert.equal((await app.inject({ url, headers: other })).statusCode, 404);
  assert.equal((await app.inject({ url, headers })).json().completed.result, '核实');
});

test('共享双窗在写前持久化 running，仅一次 PUT，未核实子项 partial，失联 unknown 禁止换号重发', async t => {
  const { profile, rootPath } = createNewCase({ caseName: '共享并发' });
  const db = getDb();
  db.prepare("INSERT INTO ledger_bindings(case_id,external_id) VALUES (?,'shared-fixture')").run(profile.caseId);
  const nodes = [901, 902, 903].map(id => ({ id, case_id: 'shared-fixture', event: '其他', date: '2027-02-13',
    status: 'pending', updated_at: 'shared-v1', result: '' }));
  const writes: number[] = [];
  let release!: () => void;
  const unblock = new Promise<void>(resolve => { release = resolve; });
  let witness!: () => void;
  const called = new Promise<void>(resolve => { witness = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ cases: [{ path: rootPath, case_id: 'shared-fixture', exists: true }], nodes });
    assert.equal(init.method, 'PUT');
    const { id, result } = JSON.parse(String(init.body));
    writes.push(id);
    if (id === 901) { witness(); await unblock; }
    if (id === 902) throw new Error('模拟失联');
    Object.assign(nodes.find(node => node.id === id)!, { status: 'done', updated_at: 'shared-v2', result });
    return Response.json({ ok: true });
  });
  const next = { title: '共享后续', eventType: '其他', eventDate: '2027-03-01' };
  const body = { operationId: 'shared-first', expectedUpdatedAt: 'shared-v1', result: '已核实', next };
  const url = '/api/deadlines/shared-901/completions/shared-first';
  assert.equal((await complete('shared-901', { ...body, next: { ...next, operationId: 'bad' } })).statusCode, 400);
  const first = Promise.resolve(complete('shared-901', body));
  await Promise.race([called, first.then(() => assert.fail('写前预检意外退出'))]);
  try {
    assert.equal((await app.inject({ url, headers })).json().state, 'running');
    const second = await complete('shared-901', { ...body, operationId: 'shared-second' });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().operationId, body.operationId);
    assert.deepEqual(writes, [901]);
  } finally { release(); }
  assert.equal((await first).json().state, 'partial');
  assert.equal((await complete('shared-901', body)).json().replayed, true);
  assert.equal((await app.inject({ url, headers })).json().state, 'partial');
  assert.equal((await app.inject({ url, headers: other })).statusCode, 404);
  assert.equal((await app.inject({ url })).statusCode, 403);
  const lost = { ...body, operationId: 'shared-lost' };
  assert.equal((await complete('shared-902', lost)).json().state, 'unknown');
  assert.equal((await complete('shared-902', { ...lost, operationId: 'changed' })).statusCode, 409);
  assert.equal((await app.inject({ url: '/api/deadlines/shared-902/completions/shared-lost', headers })).json().state, 'unknown');
  const legacy = { expectedUpdatedAt: 'shared-v1', result: '旧客户端' };
  assert.equal((await complete('shared-903', legacy)).json().state, 'committed');
  assert.equal((await complete('shared-903', legacy)).statusCode, 409);
  assert.deepEqual(writes, [901, 902, 903]);
});
