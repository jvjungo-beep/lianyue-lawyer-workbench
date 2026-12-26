/**
 * 改进项 06：对话请求与结果关联 threadId/operationId；重试先找原任务，不重复执行。
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'command-operation-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb } = await import('../db.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createTaskRun, findTaskRunByOperationId, listTasks, finishTaskRun } = await import('../workflowService.js');

let caseId = '';

beforeEach(async () => {
  await closeAllCaseWatchers();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
  getDb();
  caseId = createNewCase({ caseName: '对话任务关联案', businessCategory: 'civil' }).profile.caseId;
});

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(sandbox);
});

test('任务记录 threadId 与 operationId，重试按原操作号找回原任务而不新建', () => {
  const task = createTaskRun({
    caseId,
    title: '核对证据',
    inputSummary: '核对证据',
    threadId: 'thread-abc',
    operationId: 'cmd:op-1'
  });
  assert.equal(task.threadId, 'thread-abc');
  assert.equal(task.operationId, 'cmd:op-1');
  assert.equal(task.status, 'running');

  const found = findTaskRunByOperationId('cmd:op-1');
  assert.equal(found?.id, task.id);
  assert.equal(findTaskRunByOperationId('cmd:unknown'), undefined);

  // 同一操作号不得再建第二个任务（唯一索引兜底并发重试）。
  assert.throws(() => createTaskRun({
    caseId, title: '重复任务', threadId: 'thread-abc', operationId: 'cmd:op-1'
  }), /UNIQUE|constraint/i);
  assert.equal(listTasks(caseId).filter((item) => item.operationId === 'cmd:op-1').length, 1);

  finishTaskRun(task.id, 'done', { outputSummary: '已完成', expectedUpdatedAt: task.updatedAt });
  const afterDone = findTaskRunByOperationId('cmd:op-1');
  assert.equal(afterDone?.status, 'done');
  assert.equal(afterDone?.threadId, 'thread-abc');
});
