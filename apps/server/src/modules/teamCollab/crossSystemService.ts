import { randomUUID } from 'node:crypto';
import type { ConvertDeadlineToLogInput, ConvertDeadlineToLogResult, DeadlineRecord } from '@litigation/shared';
import { digestCollabContent, localDateString } from '@litigation/shared';
import { getDb } from '../../db.js';
import { formatDeadlineAsLogContent } from '../../caseLogService.js';
import { getDeadline, setDeadlineStatusInTx, triggerLedgerRefresh } from '../../workflowService.js';
import { ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';
import { createRemoteCaseLog } from './remoteTeamLogService.js';

interface JournalRequest {
  caseId: string;
  deadlineId: string;
  date: string;
  content: string;
  authorId?: string | null;
  completeDeadline: boolean;
  expectedUpdatedAt: string;
  logId: string;
  shared: boolean;
  deadlineSnapshot: DeadlineRecord;
}

function saveStep(
  batchId: string,
  step: 'log' | 'deadline',
  operationId: string,
  state: 'pending' | 'committed' | 'manual' | 'conflict' | 'skipped',
  request: unknown,
  receipt?: unknown,
  error?: string
): void {
  const db = getDb();
  db.prepare(`INSERT INTO collab_cross_system_receipts
    (batch_operation_id,step_key,operation_id,state,request_json,receipt_json,error,updated_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(batch_operation_id,step_key) DO UPDATE SET state=excluded.state,
      receipt_json=excluded.receipt_json,error=excluded.error,updated_at=excluded.updated_at`)
    .run(batchId, step, operationId, state, JSON.stringify(request),
      receipt === undefined ? null : JSON.stringify(receipt), error || null, new Date().toISOString());
}

function existingStep(batchId: string, step: string): { state: string; request_json: string; receipt_json: string | null } | undefined {
  return getDb().prepare('SELECT * FROM collab_cross_system_receipts WHERE batch_operation_id=? AND step_key=?')
    .get(batchId, step) as { state: string; request_json: string; receipt_json: string | null } | undefined;
}

function prepareJournal(
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput,
  sharedDeadline?: DeadlineRecord
): { batchId: string; request: JournalRequest } {
  const db = getDb();
  ensureCollabLocalSchema(db);
  const batchId = input.operationId || randomUUID();
  const prior = db.prepare('SELECT * FROM collab_cross_system_operations WHERE batch_operation_id=?')
    .get(batchId) as { request_json: string; request_fingerprint: string } | undefined;
  const priorRequest = prior ? JSON.parse(prior.request_json) as JournalRequest : undefined;
  const target = sharedDeadline || getDeadline(deadlineId) || priorRequest?.deadlineSnapshot;
  if (!target || target.caseId !== caseId) throw new Error('待办不存在或不属于当前案件');
  const fingerprintInput = {
    caseId, deadlineId,
    date: input.date || priorRequest?.date || localDateString(),
    content: input.content !== undefined ? input.content : priorRequest?.content ?? formatDeadlineAsLogContent(target),
    authorId: input.authorId ?? priorRequest?.authorId ?? null,
    completeDeadline: input.completeDeadline !== undefined ? input.completeDeadline : priorRequest?.completeDeadline ?? true,
    expectedUpdatedAt: input.expectedUpdatedAt || priorRequest?.expectedUpdatedAt || target.updatedAt,
    shared: priorRequest?.shared ?? Boolean(sharedDeadline)
  };
  const fingerprint = digestCollabContent(fingerprintInput);
  return writeCollabLocalTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM collab_cross_system_operations WHERE batch_operation_id=?')
      .get(batchId) as { request_json: string; request_fingerprint: string } | undefined;
    if (existing) {
      if (existing.request_fingerprint !== fingerprint) throw new Error('同一批次操作号已用于不同请求');
      return { batchId, request: JSON.parse(existing.request_json) as JournalRequest };
    }
    const request: JournalRequest = {
      ...fingerprintInput,
      logId: randomUUID(),
      deadlineSnapshot: target
    };
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO collab_cross_system_operations
      (batch_operation_id,owner_key,request_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?, 'pending',?,?)`)
      .run(batchId, 'local-cross-system', JSON.stringify(request), fingerprint, now, now);
    saveStep(batchId, 'log', `${batchId}:log`, 'pending', {
      logId: request.logId, date: request.date, content: request.content
    });
    saveStep(batchId, 'deadline', `${batchId}:deadline`, 'pending', {
      deadlineId, expectedUpdatedAt: request.expectedUpdatedAt, complete: request.completeDeadline
    });
    return { batchId, request };
  });
}

export async function convertDeadlineToRemoteLog(
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput,
  sharedDeadline?: DeadlineRecord
): Promise<ConvertDeadlineToLogResult & { batchOperationId: string }> {
  const { batchId, request } = prepareJournal(caseId, deadlineId, input, sharedDeadline);
  let logStep = existingStep(batchId, 'log');
  let log: ConvertDeadlineToLogResult['log'];
  if (logStep?.state === 'committed' && logStep.receipt_json) {
    log = JSON.parse(logStep.receipt_json);
  } else {
    log = await createRemoteCaseLog(caseId, {
      logId: request.logId,
      date: request.date,
      content: request.content,
      operationId: `${batchId}:log`,
      ...(request.authorId !== undefined ? { authorId: request.authorId } : {}),
      sourceDeadlineId: deadlineId
    });
    writeCollabLocalTransaction(getDb(), () => {
      saveStep(batchId, 'log', `${batchId}:log`, 'committed', JSON.parse(logStep?.request_json || '{}'), log);
    });
    logStep = existingStep(batchId, 'log');
  }

  let deadline = sharedDeadline || getDeadline(deadlineId) || request.deadlineSnapshot;
  let completed = false;
  let warning: string | undefined;
  const deadlineStep = existingStep(batchId, 'deadline');
  if (!request.completeDeadline) {
    warning = '日志已同步；按请求保留原待办';
    writeCollabLocalTransaction(getDb(), () => saveStep(batchId, 'deadline', `${batchId}:deadline`, 'skipped', request, null));
  } else if (request.shared) {
    warning = '日志已同步；共享总控缺少条件写、幂等回执和权威回查，原待办请人工核对，未发出写请求';
    writeCollabLocalTransaction(getDb(), () => saveStep(batchId, 'deadline', `${batchId}:deadline`, 'manual', request, null, warning));
  } else if (deadlineStep?.state === 'committed' && deadlineStep.receipt_json) {
    deadline = JSON.parse(deadlineStep.receipt_json);
    completed = deadline.status === 'done';
  } else {
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      deadline = setDeadlineStatusInTx(deadlineId, 'done', request.content, request.expectedUpdatedAt);
      saveStep(batchId, 'deadline', `${batchId}:deadline`, 'committed', request, deadline);
      db.exec('COMMIT');
      completed = deadline.status === 'done';
      triggerLedgerRefresh();
    } catch (error) {
      db.exec('ROLLBACK');
      warning = `日志已同步，原待办未办结：${error instanceof Error ? error.message : String(error)}`;
      writeCollabLocalTransaction(getDb(), () => saveStep(batchId, 'deadline', `${batchId}:deadline`, 'conflict', request, null, warning));
    }
  }
  getDb().prepare('UPDATE collab_cross_system_operations SET state=?,updated_at=? WHERE batch_operation_id=?')
    .run(completed || !request.completeDeadline || request.shared ? 'committed' : 'partial', new Date().toISOString(), batchId);
  return {
    log, deadline, completed, batchOperationId: batchId,
    ...(warning ? { completionWarning: warning } : {})
  };
}
