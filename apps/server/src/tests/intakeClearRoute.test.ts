/**
 * R1-01 / R1-02 路由契约：旧式仅 confirmed 请求被拒绝；确认清单必须与当前快照一致；关联待办材料被保留。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-clear-route-'));
process.env.CASE_STORAGE_ROOT = root;
const { runtimeConfig } = await import('../config.js');
runtimeConfig.caseStorageRoot = root;
const { createApp } = await import('../index.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const { createStandaloneTodo } = await import('../standaloneTodoService.js');
const { getDb } = await import('../db.js');

const app = await createApp();
after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

const headers = {
  host: '127.0.0.1:3090',
  'x-litigation-workbench': '1',
  'x-litigation-direct-user': '1',
  'x-litigation-work-author': 'unattributed'
};

test('R1-01/02 路由：旧式清空拒绝、快照变化 409、关联待办保留原件、版本不符拒绝移除', async () => {
  const stage = async (text: string, operationId: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/intake/stage', headers, payload: { text, operationId } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().intakeId as string;
  };
  const a = await stage('材料甲', 'route-a');
  const b = await stage('材料乙', 'route-b');

  // 旧式仅 confirmed 清空必须拒绝，且不删任何材料。
  const legacy = await app.inject({ method: 'DELETE', url: '/api/intake?confirmed=true', headers, payload: {} });
  assert.equal(legacy.statusCode, 409);
  assert.equal(legacy.json().code, 'INTAKE_SCOPE_REQUIRED');
  const listed = await app.inject({ method: 'GET', url: '/api/intake/staged', headers });
  assert.equal(listed.statusCode, 200);
  const snapshot = listed.json().snapshot;
  assert.equal(snapshot.items.length, 2);

  // 确认后另一入口新增材料 → 409 INTAKE_STAGING_CHANGED，零删除。
  await stage('材料丙', 'route-c');
  const stale = await app.inject({
    method: 'DELETE',
    url: '/api/intake?confirmed=true',
    headers,
    payload: { snapshotToken: snapshot.token, items: snapshot.items.map((item: any) => ({ intakeId: item.intakeId, version: item.version })) }
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, 'INTAKE_STAGING_CHANGED');
  const afterStale = await app.inject({ method: 'GET', url: '/api/intake/staged', headers });
  assert.equal(afterStale.json().items.length, 3, '冲突后不得删除任何材料');

  // 给材料甲创建未结待办：单条移除必须 409 阻断，原件仍可读取。
  const todo = createStandaloneTodo({
    title: '关联开庭', eventDate: '2027-03-01', source: 'intake',
    sourceIntakeId: a, operationId: 'route-linked-todo'
  });
  const linkedList = await app.inject({ method: 'GET', url: '/api/intake/staged', headers });
  const current = linkedList.json().snapshot;
  assert.ok(linkedList.json().todoAddedIds.includes(a));
  const govA = current.items.find((item: any) => item.intakeId === a);
  assert.equal(govA.blocked, true);
  const blocked = await app.inject({
    method: 'DELETE',
    url: `/api/intake/${encodeURIComponent(a)}?confirmed=true`,
    headers,
    payload: { expectedVersion: govA.version }
  });
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().code, 'INTAKE_LINKED_TODO');
  assert.equal((await app.inject({ method: 'GET', url: `/api/intake/${encodeURIComponent(a)}/raw`, headers })).statusCode, 200);

  // 无关联材料版本错误 → 409 不得删除；正确版本 → 200。
  const govB = current.items.find((item: any) => item.intakeId === b);
  const wrongVersion = await app.inject({
    method: 'DELETE',
    url: `/api/intake/${encodeURIComponent(b)}?confirmed=true`,
    headers,
    payload: { expectedVersion: 'stale-version' }
  });
  assert.equal(wrongVersion.statusCode, 409);
  assert.equal(wrongVersion.json().code, 'INTAKE_STAGING_CHANGED');
  const removedB = await app.inject({
    method: 'DELETE',
    url: `/api/intake/${encodeURIComponent(b)}?confirmed=true`,
    headers,
    payload: { expectedVersion: govB.version }
  });
  assert.equal(removedB.statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/api/intake/${encodeURIComponent(b)}/raw`, headers })).statusCode, 404);

  // 清空当前快照：仅清无关联项，保留材料甲与原件。
  const finalList = await app.inject({ method: 'GET', url: '/api/intake/staged', headers });
  const finalSnapshot = finalList.json().snapshot;
  const cleared = await app.inject({
    method: 'DELETE',
    url: '/api/intake?confirmed=true',
    headers,
    payload: { snapshotToken: finalSnapshot.token, items: finalSnapshot.items.map((item: any) => ({ intakeId: item.intakeId, version: item.version })) }
  });
  assert.equal(cleared.statusCode, 200, cleared.body);
  const body = cleared.json();
  assert.equal(body.preserved.length, 1);
  assert.equal(body.preserved[0].intakeId, a);
  assert.equal((await app.inject({ method: 'GET', url: `/api/intake/${encodeURIComponent(a)}/raw`, headers })).statusCode, 200);
  assert.equal(todo.sourceIntakeId, a);
});


test('R2-02 损坏的 intake_commit_operations 记录使暂存查询与删除 fail-closed 503', async () => {
  const stage = async (text: string, operationId: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/intake/stage', headers, payload: { text, operationId } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().intakeId as string;
  };
  const id = await stage('损坏操作记录关联材料', 'route-corrupt-op');
  getDb().prepare(`INSERT INTO intake_commit_operations(operation_id, record_json, updated_at) VALUES (?,?,?)`).run(
    'intake-commit:corrupt-r2', '{BROKEN_JSON', new Date().toISOString()
  );
  try {
    const staged = await app.inject({ method: 'GET', url: '/api/intake/staged', headers });
    assert.equal(staged.statusCode, 503, staged.body);
    assert.equal(staged.json().code, 'INTAKE_DEPENDENCY_UNAVAILABLE');

    const discard = await app.inject({
      method: 'DELETE',
      url: `/api/intake/${encodeURIComponent(id)}?confirmed=true`,
      headers,
      payload: { expectedVersion: 'any-version' }
    });
    assert.equal(discard.statusCode, 503, discard.body);
    assert.equal(discard.json().code, 'INTAKE_DEPENDENCY_UNAVAILABLE');
    assert.equal((await app.inject({ method: 'GET', url: `/api/intake/${encodeURIComponent(id)}/raw`, headers })).statusCode, 200, '损坏记录下不得删除原件');

    const clear = await app.inject({
      method: 'DELETE',
      url: '/api/intake?confirmed=true',
      headers,
      payload: { snapshotToken: 'any-token', items: [{ intakeId: id, version: 'any-version' }] }
    });
    assert.equal(clear.statusCode, 503, clear.body);
    assert.equal(clear.json().code, 'INTAKE_DEPENDENCY_UNAVAILABLE');
    assert.equal((await app.inject({ method: 'GET', url: `/api/intake/${encodeURIComponent(id)}/raw`, headers })).statusCode, 200);
  } finally {
    getDb().prepare('DELETE FROM intake_commit_operations WHERE operation_id=?').run('intake-commit:corrupt-r2');
  }
  // 清理损坏记录后立即恢复正常查询。
  const recovered = await app.inject({ method: 'GET', url: '/api/intake/staged', headers });
  assert.equal(recovered.statusCode, 200, recovered.body);
});
