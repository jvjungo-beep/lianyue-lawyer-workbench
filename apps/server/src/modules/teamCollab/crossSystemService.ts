import { randomUUID } from 'node:crypto';
import type { ConvertDeadlineToLogInput, ConvertDeadlineToLogResult, DeadlineRecord } from '@litigation/shared';
import { digestCollabContent, localDateString } from '@litigation/shared';
import { getDb } from '../../db.js';
import { CaseLogError, formatDeadlineAsLogContent } from '../../caseLogService.js';
import { getDeadline, setDeadlineStatusInTx, triggerLedgerRefresh } from '../../workflowService.js';
import { ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';
import { readRemoteCollabConfig } from './remoteConfig.js';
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
  intent?: 'default' | 'new';
  sourceBatchId?: string;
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

function remoteWorkspaceOwnerKey(): string {
  const config = readRemoteCollabConfig();
  return config ? `remote:${config.workspaceId}:${config.memberUuid}` : 'remote:unconfigured';
}

function prepareJournal(
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput,
  sharedDeadline?: DeadlineRecord
): { batchId: string; request: JournalRequest } {
  const db = getDb();
  ensureCollabLocalSchema(db);
  const batchId = input.operationId?.trim();
  if (!batchId) throw new CaseLogError('转日志必须先登记操作号（一次意图一个操作号）', 400, 'TO_LOG_OPERATION_REQUIRED');
  const prior = db.prepare('SELECT * FROM collab_cross_system_operations WHERE batch_operation_id=?')
    .get(batchId) as { request_json: string; request_fingerprint: string } | undefined;
  const priorRequest = prior ? JSON.parse(prior.request_json) as JournalRequest : undefined;
  const target = sharedDeadline || getDeadline(deadlineId) || priorRequest?.deadlineSnapshot;
  if (!target || target.caseId !== caseId) throw new CaseLogError('待办不存在或不属于当前案件', 404);
  const expectedUpdatedAt = input.expectedUpdatedAt?.trim() || priorRequest?.expectedUpdatedAt;
  if (!expectedUpdatedAt) {
    throw new CaseLogError('转日志必须携带所见待办版本（expectedUpdatedAt）', 409, 'TO_LOG_VERSION_REQUIRED');
  }
  const fingerprintInput = {
    caseId, deadlineId,
    date: input.date || priorRequest?.date || localDateString(),
    content: input.content !== undefined ? input.content : priorRequest?.content ?? formatDeadlineAsLogContent(target),
    authorId: input.authorId ?? priorRequest?.authorId ?? null,
    completeDeadline: input.completeDeadline !== undefined ? input.completeDeadline : priorRequest?.completeDeadline ?? true,
    expectedUpdatedAt,
    shared: priorRequest?.shared ?? Boolean(sharedDeadline),
    intent: input.intent === 'new' ? 'new' : priorRequest?.intent || 'default'
  };
  const fingerprint = digestCollabContent(fingerprintInput);
  return writeCollabLocalTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM collab_cross_system_operations WHERE batch_operation_id=?')
      .get(batchId) as { request_json: string; request_fingerprint: string } | undefined;
    if (existing) {
      if (existing.request_fingerprint !== fingerprint) {
        throw new CaseLogError('同一批次操作号已用于不同请求', 409, 'TO_LOG_OPERATION_CONFLICT');
      }
      return { batchId, request: JSON.parse(existing.request_json) as JournalRequest };
    }
    const request: JournalRequest = {
      ...fingerprintInput,
      logId: randomUUID(),
      deadlineSnapshot: target
    };
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO collab_cross_system_operations
      (batch_operation_id,owner_key,request_json,request_fingerprint,state,created_at,updated_at,
       case_id,deadline_id,author_id,intent,workspace_key)
      VALUES (?,?,?,?, 'pending',?,?,?,?,?,?,?)`)
      .run(batchId, remoteWorkspaceOwnerKey(),
        JSON.stringify(request), fingerprint, now, now,
        caseId, deadlineId, fingerprintInput.authorId, fingerprintInput.intent, remoteWorkspaceOwnerKey());
    saveStep(batchId, 'log', `${batchId}:log`, 'pending', {
      logId: request.logId, date: request.date, content: request.content
    });
    saveStep(batchId, 'deadline', `${batchId}:deadline`, 'pending', {
      deadlineId, expectedUpdatedAt: request.expectedUpdatedAt, complete: request.completeDeadline
    });
    return { batchId, request };
  });
}

/** 查找同主体、同来源、同待办的默认转换记录（仅 intent=default）。 */
function findDefaultJournal(
  caseId: string,
  deadlineId: string,
  authorId: string | null
): { batchId: string; request: JournalRequest; deadlineStep: { state: string } | undefined } | null {
  const db = getDb();
  // 索引精确查询：按案件、待办、主体、意图与工作区隔离，不再使用 LIKE/最近 N 条猜测。
  const row = db.prepare(`SELECT batch_operation_id, request_json FROM collab_cross_system_operations
    WHERE case_id=? AND deadline_id=? AND COALESCE(author_id,'')=? AND intent='default' AND workspace_key=?
    ORDER BY created_at ASC LIMIT 1`)
    .get(caseId, deadlineId, authorId ?? '', remoteWorkspaceOwnerKey()) as
    { batch_operation_id: string; request_json: string } | undefined;
  if (!row) return null;
  let request: JournalRequest;
  try {
    request = JSON.parse(row.request_json) as JournalRequest;
  } catch {
    return null;
  }
  return {
    batchId: row.batch_operation_id,
    request,
    deadlineStep: existingStep(row.batch_operation_id, 'deadline')
  };
}

export async function convertDeadlineToRemoteLog(
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput,
  sharedDeadline?: DeadlineRecord
): Promise<ConvertDeadlineToLogResult & { batchOperationId: string }> {
  const target = sharedDeadline || getDeadline(deadlineId);
  if (!target) throw new CaseLogError('待办不存在或不属于当前案件', 404);
  if (target.caseId !== caseId) throw new CaseLogError('禁止跨案操作其他案件的待办事项', 403, 'CASE_SCOPE_VIOLATION');
  const operationId = input.operationId?.trim();
  if (!operationId) throw new CaseLogError('转日志必须先登记操作号（一次意图一个操作号）', 400, 'TO_LOG_OPERATION_REQUIRED');
  if (!input.expectedUpdatedAt?.trim()) {
    throw new CaseLogError('转日志必须携带所见待办版本（expectedUpdatedAt）', 409, 'TO_LOG_VERSION_REQUIRED');
  }
  const intent = input.intent === 'new' ? 'new' : 'default';
  const targetDate = input.date || localDateString();
  const targetContent = (input.content ?? formatDeadlineAsLogContent(target)).trim();
  const authorId = input.authorId ?? null;
  const priorSame = existingStep(operationId, 'log')
    ? getDb().prepare('SELECT request_json FROM collab_cross_system_operations WHERE batch_operation_id=?')
        .get(operationId) as { request_json: string } | undefined
    : undefined;
  let reuseLogId: string | undefined;

  // 默认转换协调：同主体、同来源、同待办已有默认记录时复用，不重复写中央日志。
  // 仅当此前办结步骤冲突且本次明确携带了新的所见版本，才允许只补办结步骤。
  let reuseLog: { batchId: string; logId: string } | undefined;
  if (intent === 'default') {
    const existingDefault = findDefaultJournal(caseId, deadlineId, authorId);
    if (existingDefault && existingDefault.batchId !== operationId) {
      if (existingDefault.request.date !== targetDate || existingDefault.request.content !== targetContent) {
        throw new CaseLogError('该待办已有一条默认转换日志（内容或日期不同），如确需另记请选择「另记一条」', 409, 'TO_LOG_DEFAULT_EXISTS');
      }
      const conflictRetry = existingDefault.deadlineStep?.state === 'conflict'
        && input.expectedUpdatedAt.trim() !== existingDefault.request.expectedUpdatedAt
        && input.completeDeadline !== false;
      // 上次仅记日志未选择办结，本次明确补办结：复用原日志，只执行办结步骤，不重记日志。
      const completionRetry = existingDefault.request.completeDeadline === false
        && input.completeDeadline !== false;
      if (!conflictRetry && !completionRetry) {
        // 同一次默认转换：复用原操作，返回其已有回执。
        return executeRemoteJournal(existingDefault.batchId, existingDefault.request);
      }
      reuseLogId = existingDefault.request.logId;
      reuseLog = { batchId: existingDefault.batchId, logId: existingDefault.request.logId };
    }
  }

  const { batchId, request } = prepareJournal(caseId, deadlineId, { ...input, intent }, sharedDeadline);
  const priorRequest = priorSame ? JSON.parse(priorSame.request_json) as JournalRequest : undefined;
  const priorReuse = priorRequest?.logId && priorRequest?.sourceBatchId
    ? { batchId: priorRequest.sourceBatchId, logId: priorRequest.logId }
    : undefined;
  return executeRemoteJournal(batchId, request, { reuseLog: reuseLog || priorReuse });
}

async function executeRemoteJournal(
  batchId: string,
  request: JournalRequest,
  options: { reuseLog?: { batchId: string; logId: string } } = {}
): Promise<ConvertDeadlineToLogResult & { batchOperationId: string }> {
  const deadlineId = request.deadlineId;
  let logStep = existingStep(batchId, 'log');
  let log: ConvertDeadlineToLogResult['log'];
  if (logStep?.state === 'committed' && logStep.receipt_json) {
    log = JSON.parse(logStep.receipt_json);
  } else {
    // 复用默认记录已有的中央日志（例如只补办结步骤时），不重复创建；按原批次精确读取回执。
    const reusedStep = options.reuseLog ? findCommittedLogByLogId(options.reuseLog.batchId, options.reuseLog.logId) : undefined;
    log = reusedStep || await createRemoteCaseLog(request.caseId, {
      logId: request.logId,
      date: request.date,
      content: request.content,
      operationId: `${batchId}:log`,
      ...(request.authorId !== undefined ? { authorId: request.authorId } : {}),
      sourceDeadlineId: deadlineId,
      intent: request.intent
    });
    writeCollabLocalTransaction(getDb(), () => {
      saveStep(batchId, 'log', `${batchId}:log`, 'committed', JSON.parse(logStep?.request_json || '{}'), log);
    });
    logStep = existingStep(batchId, 'log');
  }

  let deadline = request.deadlineSnapshot;
  try {
    deadline = getDeadline(deadlineId) || request.deadlineSnapshot;
  } catch {
    deadline = request.deadlineSnapshot;
  }
  let completed = false;
  let warning: string | undefined;
  let deadlineState: 'committed' | 'skipped' | 'manual' | 'conflict' = 'skipped';
  const deadlineStep = existingStep(batchId, 'deadline');
  if (!request.completeDeadline) {
    warning = '日志已同步；按请求保留原待办';
    deadlineState = 'skipped';
    writeCollabLocalTransaction(getDb(), () => saveStep(batchId, 'deadline', `${batchId}:deadline`, 'skipped', request, null));
  } else if (request.shared) {
    warning = '日志已同步；共享总控缺少条件写、幂等回执和权威回查，原待办请人工核对，未发出写请求';
    deadlineState = 'manual';
    writeCollabLocalTransaction(getDb(), () => saveStep(batchId, 'deadline', `${batchId}:deadline`, 'manual', request, null, warning));
  } else if (deadlineStep?.state === 'committed' && deadlineStep.receipt_json) {
    deadline = JSON.parse(deadlineStep.receipt_json);
    completed = deadline.status === 'done';
    deadlineState = 'committed';
  } else if (deadline.status !== 'pending') {
    // 已办结/已取消：不覆盖状态；已办结视为完成，取消则明确提示。
    completed = deadline.status === 'done';
    deadlineState = completed ? 'committed' : 'skipped';
    if (!completed) warning = '日志已同步；原待办已取消，未变更其状态';
  } else {
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      deadline = setDeadlineStatusInTx(deadlineId, 'done', request.content, request.expectedUpdatedAt);
      saveStep(batchId, 'deadline', `${batchId}:deadline`, 'committed', request, deadline);
      db.exec('COMMIT');
      completed = deadline.status === 'done';
      deadlineState = 'committed';
      triggerLedgerRefresh();
    } catch (error) {
      db.exec('ROLLBACK');
      warning = `日志已同步，原待办未办结：${error instanceof Error ? error.message : String(error)}`;
      deadlineState = 'conflict';
      writeCollabLocalTransaction(getDb(), () => saveStep(batchId, 'deadline', `${batchId}:deadline`, 'conflict', request, null, warning));
    }
  }
  getDb().prepare('UPDATE collab_cross_system_operations SET state=?,updated_at=? WHERE batch_operation_id=?')
    .run(deadlineState === 'manual' || deadlineState === 'conflict' ? 'partial' : 'committed', new Date().toISOString(), batchId);
  const deadlineStepResolved: ConvertDeadlineToLogResult['steps'] = {
    log: { operationId: `${batchId}:log`, state: 'committed', referenceId: log.id },
    deadline: {
      operationId: `${batchId}:deadline`,
      state: deadlineState,
      referenceId: deadline.id,
      ...(warning ? { message: warning } : {})
    }
  };
  return {
    log, deadline, completed, batchOperationId: batchId,
    operationId: batchId,
    state: deadlineState === 'manual' || deadlineState === 'conflict' ? 'partial' : 'committed',
    steps: deadlineStepResolved,
    ...(warning ? { completionWarning: warning } : {})
  };
}

/** 在本地跨系统回执里按批次与 logId 精确找到已提交的中央日志，供只补办结步骤时复用。 */
function findCommittedLogByLogId(batchId: string, logId: string): ConvertDeadlineToLogResult['log'] | undefined {
  const row = getDb().prepare(`SELECT receipt_json FROM collab_cross_system_receipts
    WHERE batch_operation_id=? AND step_key='log' AND state='committed' AND receipt_json IS NOT NULL`)
    .get(batchId) as { receipt_json: string } | undefined;
  if (!row) return undefined;
  try {
    const log = JSON.parse(row.receipt_json) as ConvertDeadlineToLogResult['log'];
    return log && log.id === logId ? log : undefined;
  } catch {
    return undefined;
  }
}
