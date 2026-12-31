/**
 * R1-01 / R1-02 / R1-09：收件箱暂存清理必须绑定已核对的清单与版本，
 * 关联未结未立项待办或待核实归档操作的原件不得被静默删除。
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-clear-snapshot-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb } = await import('../db.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const {
  clearIntakeItems,
  discardIntakeItem,
  getIntakeStagingSnapshot,
  listStagedIntakeItems,
  openStagedIntakeOriginal,
  stageIntakeText
} = await import('../intakeEngine.js');
const {
  cancelStandaloneTodo,
  completeStandaloneTodo,
  createStandaloneTodo
} = await import('../standaloneTodoService.js');

beforeEach(async () => {
  await closeAllCaseWatchers();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
  getDb();
});

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(sandbox);
});

async function readStream(stream: fs.ReadStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function pendingTodoFor(intakeId: string, suffix = '1') {
  return createStandaloneTodo({
    title: `核对开庭 ${suffix}`,
    eventDate: '2027-03-01',
    source: 'intake',
    sourceIntakeId: intakeId,
    operationId: `intake-standalone:${intakeId}:op-${suffix}`
  });
}

test('R1-01 仅 confirmed 的旧式清空请求被拒绝，不删除任何暂存项', () => {
  stageIntakeText({ text: '第一份\n', operationId: 'op-legacy' });
  assert.throws(
    () => clearIntakeItems({} as never),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'INTAKE_SCOPE_REQUIRED'
  );
  assert.equal(listStagedIntakeItems().length, 1);
});

test('R1-01 确认后另一入口新增材料时整批 409 且零删除', async () => {
  const first = stageIntakeText({ text: '材料甲\n', operationId: 'op-a' });
  stageIntakeText({ text: '材料乙\n', operationId: 'op-b' });
  const seen = getIntakeStagingSnapshot();
  assert.equal(seen.items.length, 2);

  // 另一入口在确认前新增第 3 份：旧清单不可再执行。
  stageIntakeText({ text: '材料丙\n', operationId: 'op-c' });
  assert.throws(
    () => clearIntakeItems({
      snapshotToken: seen.token,
      items: seen.items.map((item) => ({ intakeId: item.intakeId, version: item.version }))
    }),
    (error: { statusCode?: number; code?: string }) =>
      error.statusCode === 409 && error.code === 'INTAKE_STAGING_CHANGED'
  );
  assert.equal(listStagedIntakeItems().length, 3, '集合变化必须零删除');
  const original = openStagedIntakeOriginal(first.intakeId);
  assert.ok(original);
  assert.equal(await readStream(original!.stream), '材料甲\n');
});

test('R1-01 暂存内容版本变化后旧版本的单条移除被拒绝，刷新后可按新版本移除', async () => {
  const staged = stageIntakeText({ text: '版本化材料\n', operationId: 'op-version' });
  const before = getIntakeStagingSnapshot().items.find((item) => item.intakeId === staged.intakeId);
  assert.ok(before);
  const itemDir = path.join(runtimeConfig.caseStorageRoot, '.intake_staging', staged.intakeId);
  const rawFile = fs.readdirSync(itemDir).find((name) => name !== 'bundle.json');
  assert.ok(rawFile);
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(itemDir, rawFile!), future, future);

  assert.throws(
    () => discardIntakeItem(staged.intakeId, { requireVersion: true, expectedVersion: before!.version }),
    (error: { statusCode?: number; code?: string }) =>
      error.statusCode === 409 && error.code === 'INTAKE_STAGING_CHANGED'
  );
  assert.equal(openStagedIntakeOriginal(staged.intakeId) !== undefined, true, '版本不符不得删除原件');

  const after = getIntakeStagingSnapshot().items.find((item) => item.intakeId === staged.intakeId);
  assert.ok(after && after.version !== before!.version);
  const removed = discardIntakeItem(staged.intakeId, { requireVersion: true, expectedVersion: after!.version });
  assert.equal(removed.snapshot.items.length, 0);
  assert.equal(openStagedIntakeOriginal(staged.intakeId), undefined);
});

test('R1-02 关联未结未立项待办时单条移除与清空均保留原件，办结后可清理', async () => {
  const linked = stageIntakeText({ text: '关联待办的原件\n', operationId: 'op-linked' });
  const other = stageIntakeText({ text: '无关联材料\n', operationId: 'op-other' });
  const todoOne = pendingTodoFor(linked.intakeId, '1');
  const todoTwo = pendingTodoFor(linked.intakeId, '2');

  const snapshot = getIntakeStagingSnapshot();
  const linkedGov = snapshot.items.find((item) => item.intakeId === linked.intakeId);
  assert.ok(linkedGov);
  assert.equal(linkedGov!.blocked, true);
  assert.equal(linkedGov!.linkedPendingTodoCount, 2);
  assert.match(linkedGov!.blockReason || '', /2 条未立项待办/);

  assert.throws(
    () => discardIntakeItem(linked.intakeId, { requireVersion: true, expectedVersion: linkedGov!.version }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'INTAKE_LINKED_TODO'
  );
  assert.equal(openStagedIntakeOriginal(linked.intakeId) !== undefined, true);

  const cleared = clearIntakeItems({
    snapshotToken: snapshot.token,
    items: snapshot.items.map((item) => ({ intakeId: item.intakeId, version: item.version }))
  });
  assert.deepEqual(cleared.clearedIds, [other.intakeId]);
  assert.equal(cleared.preserved.length, 1);
  assert.equal(cleared.preserved[0].intakeId, linked.intakeId);
  assert.equal(cleared.preserved[0].code, 'INTAKE_LINKED_TODO');
  assert.equal(openStagedIntakeOriginal(linked.intakeId) !== undefined, true);
  assert.equal(openStagedIntakeOriginal(other.intakeId), undefined);

  // 只完成一条仍阻塞，全部办结后才解除。
  completeStandaloneTodo(todoOne.id, todoOne.updatedAt);
  const stillBlocked = getIntakeStagingSnapshot();
  assert.equal(stillBlocked.items[0].linkedPendingTodoCount, 1);
  assert.equal(stillBlocked.items[0].blocked, true);
  completeStandaloneTodo(todoTwo.id, todoTwo.updatedAt);

  const unblocked = getIntakeStagingSnapshot();
  assert.equal(unblocked.items[0].blocked, false);
  assert.equal(unblocked.items[0].linkedPendingTodoCount, 0);
  const finalClear = clearIntakeItems({
    snapshotToken: unblocked.token,
    items: unblocked.items.map((item) => ({ intakeId: item.intakeId, version: item.version }))
  });
  assert.deepEqual(finalClear.clearedIds, [linked.intakeId]);
  assert.equal(listStagedIntakeItems().length, 0);
});

test('R1-02 已取消的待办不阻塞清理；待核实归档操作阻塞清理', () => {
  const cancelled = stageIntakeText({ text: '取消待办材料\n', operationId: 'op-cancel' });
  const todo = pendingTodoFor(cancelled.intakeId, 'cancel');
  cancelStandaloneTodo(todo.id, todo.updatedAt);
  const afterCancel = getIntakeStagingSnapshot();
  assert.equal(afterCancel.items[0].blocked, false);

  getDb().prepare(`INSERT INTO intake_commit_operations(operation_id, record_json, updated_at) VALUES (?,?,?)`).run(
    'intake-commit:test-pending',
    JSON.stringify({
      operationId: 'intake-commit:test-pending',
      intakeId: cancelled.intakeId,
      caseId: 'case_demo',
      caseName: '合成案件',
      docId: 'doc_demo',
      folderPath: '04_法院程序文件',
      fileName: '合成材料.txt',
      sha256: 'abc',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      steps: [{ stepId: 'file', kind: 'file', state: 'not_applied' }],
      reminders: []
    }),
    new Date().toISOString()
  );

  const blocked = getIntakeStagingSnapshot().items[0];
  assert.equal(blocked.pendingCommitOperationCount, 1);
  assert.equal(blocked.blocked, true);
  assert.throws(
    () => discardIntakeItem(cancelled.intakeId, { requireVersion: true, expectedVersion: blocked.version }),
    (error: { statusCode?: number; code?: string }) =>
      error.statusCode === 409 && error.code === 'INTAKE_PENDING_OPERATION'
  );
  assert.equal(openStagedIntakeOriginal(cancelled.intakeId) !== undefined, true);
});
