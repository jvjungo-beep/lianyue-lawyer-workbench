import type { DatabaseSync } from 'node:sqlite';
import type { DailyCaseLogBatch } from '@litigation/shared';
import { UNENGAGED_CASE_NAME } from '@litigation/shared';
import { getCaseRow, getDb } from '../../db.js';
import { getDailyCaseLogBatch } from '../../caseLogService.js';
import { portableCase } from './cases.js';
import { stableOperationUuid } from './operationIds.js';
import { getCollabSyncStatus, readRemoteCollabConfig } from './remoteConfig.js';
import { RemoteCollabError, submitRemoteOperation } from './remoteClient.js';
import { ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';

function saveMapping(
  db: DatabaseSync,
  input: {
    itemId: string; batchId: string; centralBatchId: string; caseId: string | null; caseName: string;
    logId: string; todoId: string | null; operationId: string; state: 'pending' | 'committed' | 'unknown' | 'rejected';
    receipt?: unknown;
  }
): void {
  writeCollabLocalTransaction(db, () => {
    db.prepare(`INSERT INTO remote_daily_item_receipts
      (local_item_id,local_batch_id,central_batch_id,local_case_id,case_name,log_id,todo_id,state,operation_id,receipt_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(local_item_id) DO UPDATE SET state=excluded.state,receipt_json=excluded.receipt_json,updated_at=excluded.updated_at`)
      .run(input.itemId, input.batchId, input.centralBatchId, input.caseId, input.caseName,
        input.logId, input.todoId, input.state, input.operationId,
        input.receipt === undefined ? null : JSON.stringify(input.receipt), new Date().toISOString(), new Date().toISOString());
  });
}

export async function assignRemoteDailyCaseLog(input: {
  batchId: string; itemId: string; caseId?: string; unengaged?: boolean; operationId?: string;
}): Promise<DailyCaseLogBatch> {
  const db = getDb();
  ensureCollabLocalSchema(db);
  const config = readRemoteCollabConfig();
  if (!config) throw new RemoteCollabError('尚未配置中央协作身份', 503, 'REMOTE_NOT_CONFIGURED');
  const status = getCollabSyncStatus(db);
  if (status.degraded || status.epoch === undefined || status.authzVersion === undefined) {
    throw new RemoteCollabError('离线或尚未初始化快照，禁止共享每日事项', 503, 'COLLAB_DEGRADED');
  }
  const existing = db.prepare('SELECT * FROM remote_daily_item_receipts WHERE local_item_id=?').get(input.itemId) as
    { operation_id: string; state: string } | undefined;
  if (existing?.state === 'committed') {
    const completed = getDailyCaseLogBatch(input.batchId);
    if (completed) return completed;
  }
  const batch = getDailyCaseLogBatch(input.batchId);
  const item = batch?.items.find(candidate => candidate.id === input.itemId);
  if (!batch || !item) throw new RemoteCollabError('未找到该每日批次事项', 404, 'NOT_FOUND');
  if (item.status === 'logged') return batch;
  if (item.candidates.length && !input.caseId && !input.unengaged) throw new RemoteCollabError('请明确选择案件或未委托共享范围', 400, 'SHARE_SCOPE_REQUIRED');
  if (input.caseId && input.unengaged) throw new RemoteCollabError('案件与未委托不能同时选择', 400, 'SHARE_SCOPE_INVALID');
  const targetCase = input.caseId ? getCaseRow(input.caseId) : null;
  if (input.caseId && !targetCase) throw new RemoteCollabError('目标案件不存在', 404, 'NOT_FOUND');
  if (!input.caseId && !input.unengaged) throw new RemoteCollabError('必须明确选择案件或未委托', 400, 'SHARE_SCOPE_REQUIRED');
  const operationId = input.operationId || `daily-assign:${input.batchId}:${input.itemId}:${input.caseId || 'unengaged'}`;
  if (existing && existing.operation_id !== operationId) throw new RemoteCollabError('该事项已有另一个归口操作，请先回查', 409, 'OPERATION_MISMATCH');
  const centralBatchId = stableOperationUuid(`${config.memberUuid}:${input.itemId}:daily-batch`);
  const centralItemId = stableOperationUuid(`${config.memberUuid}:${input.itemId}:daily-item`);
  const logId = stableOperationUuid(`${config.memberUuid}:${input.itemId}:daily-log`);
  const todoId = input.unengaged ? stableOperationUuid(`${config.memberUuid}:${input.itemId}:daily-todo`) : null;
  const caseName = targetCase?.profile.caseName || UNENGAGED_CASE_NAME;
  const portable = input.caseId ? portableCase(input.caseId) : null;
  saveMapping(db, {
    itemId: input.itemId, batchId: input.batchId, centralBatchId, caseId: input.caseId || null,
    caseName, logId, todoId, operationId, state: 'pending'
  });
  try {
    await submitRemoteOperation(db, {
      action: 'daily.reserve', targetId: centralBatchId, method: 'POST',
      path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/daily-batches`,
      operationId: `${operationId}:reserve`, epoch: status.epoch,
      body: {
        operationId: `${operationId}:reserve`, epoch: status.epoch, authzVersion: status.authzVersion,
        batchId: centralBatchId, batchDate: batch.date, portableCaseId: portable,
        leaseOwner: config.memberUuid, leaseDurationSeconds: 300,
        items: [{
          itemId: centralItemId,
          sourceKey: stableOperationUuid(`${config.memberUuid}:${input.itemId}:daily-source`),
          portableCaseId: portable,
          content: item.content
        }]
      }
    });
    const completeReceipt = await submitRemoteOperation(db, {
      action: 'daily.complete', targetId: centralBatchId, method: 'POST',
      path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/daily-batches/${encodeURIComponent(centralBatchId)}/complete`,
      operationId: `${operationId}:complete`, epoch: status.epoch,
      body: {
        operationId: `${operationId}:complete`, epoch: status.epoch, authzVersion: status.authzVersion,
        expectedRevision: 1, attempt: 1,
        items: [{
          itemId: centralItemId, expectedRevision: 1, logId, logDate: batch.date,
          todoId, assigneeMemberUuid: input.unengaged ? config.memberUuid : null,
          reason: '律师明确选择共享片段并归口'
        }]
      }
    });
    saveMapping(db, {
      itemId: input.itemId, batchId: input.batchId, centralBatchId, caseId: input.caseId || null,
      caseName, logId, todoId, operationId, state: 'committed', receipt: completeReceipt
    });
    const completed = getDailyCaseLogBatch(input.batchId);
    if (!completed) throw new RemoteCollabError('中央已确认但本机批次回读失败，请按原操作号核实', 503, 'LOCAL_RECEIPT_READ_FAILED');
    return completed;
  } catch (error) {
    saveMapping(db, {
      itemId: input.itemId, batchId: input.batchId, centralBatchId, caseId: input.caseId || null,
      caseName, logId, todoId, operationId,
      state: error instanceof RemoteCollabError && [400, 401, 403, 409, 410, 413].includes(error.statusCode) ? 'rejected' : 'unknown'
    });
    throw error;
  }
}
