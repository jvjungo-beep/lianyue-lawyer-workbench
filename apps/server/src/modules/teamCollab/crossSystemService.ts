import { randomUUID } from 'node:crypto';
import type { ConvertDeadlineToLogInput, ConvertDeadlineToLogResult, DeadlineRecord } from '@litigation/shared';
import { digestCollabContent, localDateString } from '@litigation/shared';
import { getCaseRow, getDb } from '../../db.js';
import { queryRemoteOperation } from './remoteClient.js';
import { CaseLogError, formatDeadlineAsLogContent } from '../../caseLogService.js';
import { getDeadline, setDeadlineStatusInTx, triggerLedgerRefresh } from '../../workflowService.js';
import { ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';
import { getCollabSyncStatus, readRemoteCollabConfig } from './remoteConfig.js';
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
  reusedLogId?: string;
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
  sharedDeadline?: DeadlineRecord,
  reuseLog?: { batchId: string; logId: string }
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
      const prior = JSON.parse(existing.request_json) as JournalRequest;
      // 补办结重试时补记来源批次与复用日志，后续再次重试才不会再创建第二条中央日志。
      if (reuseLog && !prior.sourceBatchId && reuseLog.batchId !== batchId) {
        const next: JournalRequest = {
          ...prior,
          sourceBatchId: reuseLog.batchId,
          reusedLogId: reuseLog.logId,
          logId: prior.logId || reuseLog.logId
        };
        db.prepare('UPDATE collab_cross_system_operations SET request_json=?,updated_at=? WHERE batch_operation_id=?')
          .run(JSON.stringify(next), new Date().toISOString(), batchId);
        return { batchId, request: next };
      }
      return { batchId, request: prior };
    }
    // 新操作才校验所见版本；同号回放已在上面直接返回原记录，不因待办后来变化误判。
    if (target.updatedAt !== expectedUpdatedAt) {
      throw new CaseLogError('待办事项已在其他窗口更新，请重新核对后再记日志', 409, 'TO_LOG_VERSION_CHANGED');
    }
    const request: JournalRequest = {
      ...fingerprintInput,
      logId: reuseLog?.logId || randomUUID(),
      ...(reuseLog && reuseLog.batchId !== batchId
        ? { sourceBatchId: reuseLog.batchId, reusedLogId: reuseLog.logId }
        : {}),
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
  // 远程模式下 workspace_key 已包含工作区与成员身份（remote:<workspace>:<member>），
  // 不再用本地律师 author_id 二次过滤，避免与中央 sourceReference 的口径不一致。
  void authorId;
  const row = db.prepare(`SELECT batch_operation_id, request_json FROM collab_cross_system_operations
    WHERE case_id=? AND deadline_id=? AND intent='default' AND workspace_key=?
    ORDER BY created_at DESC LIMIT 1`)
    .get(caseId, deadlineId, remoteWorkspaceOwnerKey()) as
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
  const db = getDb();
  const config = readRemoteCollabConfig();
  if (!config) throw new CaseLogError('尚未配置中央协作身份，不能执行远程转日志', 503, 'REMOTE_NOT_CONFIGURED');
  const collabStatus = getCollabSyncStatus(db);
  if (collabStatus.degraded) {
    throw new CaseLogError('中央协作处于离线或降级状态，禁止远程转日志', 503, 'COLLAB_DEGRADED');
  }
  const intent = input.intent === 'new' ? 'new' : 'default';
  const targetDate = input.date || localDateString();
  const targetContent = (input.content ?? formatDeadlineAsLogContent(target)).trim();
  const authorId = input.authorId ?? null;
  const priorRow = db.prepare('SELECT request_json FROM collab_cross_system_operations WHERE batch_operation_id=?')
    .get(operationId) as { request_json: string } | undefined;
  let priorRequest: JournalRequest | undefined;
  try { priorRequest = priorRow ? JSON.parse(priorRow.request_json) as JournalRequest : undefined; } catch { priorRequest = undefined; }

  // 默认转换协调：同主体、同来源、同待办已有默认记录时复用，不重复写中央日志。
  // 仅当此前办结步骤冲突且本次明确携带了新的所见版本，才允许只补办结步骤。
  let reuseLog: { batchId: string; logId: string } | undefined;
  if (intent === 'default') {
    const existingDefault = findDefaultJournal(caseId, deadlineId, authorId);
    if (existingDefault && existingDefault.batchId !== operationId) {
      if (existingDefault.request.date !== targetDate || existingDefault.request.content !== targetContent) {
        throw new CaseLogError('该待办已有一条默认转换日志（内容或日期不同），如确需另记请选择「另记一条」', 409, 'TO_LOG_DEFAULT_EXISTS');
      }
      const cached = db.prepare(`SELECT deleted FROM remote_log_cache
        WHERE workspace_id=? AND member_uuid=? AND log_id=? ORDER BY last_seq DESC LIMIT 1`)
        .get(config.workspaceId, config.memberUuid, existingDefault.request.logId) as { deleted?: number } | undefined;
      if (cached?.deleted === 1) {
        throw new CaseLogError('该待办原默认日志已在中央删除，请先核对历史或恢复；如确需另记请选择「另记一条」', 409, 'TO_LOG_DELETED_EXISTS');
      }
      const conflictRetry = existingDefault.deadlineStep?.state === 'conflict'
        && input.expectedUpdatedAt.trim() !== existingDefault.request.expectedUpdatedAt
        && input.completeDeadline !== false;
      // 上次仅记日志或办结冲突未成，本次明确补办结：复用原日志，只执行办结步骤，不重记日志。
      const completionRetry = existingDefault.request.completeDeadline === false
        && input.completeDeadline !== false;
      if (!conflictRetry && !completionRetry) {
        // 同一次默认转换：复用原操作，返回其已有回执。
        return executeRemoteJournal(existingDefault.batchId, existingDefault.request);
      }
      reuseLog = { batchId: existingDefault.batchId, logId: existingDefault.request.logId };
    }
  }

  const priorReuse = priorRequest?.sourceBatchId && priorRequest.reusedLogId
    ? { batchId: priorRequest.sourceBatchId, logId: priorRequest.reusedLogId }
    : undefined;
  const { batchId, request } = prepareJournal(
    caseId, deadlineId, { ...input, intent }, sharedDeadline, reuseLog || priorReuse
  );
  const effectiveReuse = reuseLog
    || (request.sourceBatchId && request.reusedLogId
      ? { batchId: request.sourceBatchId, logId: request.reusedLogId }
      : priorReuse);
  return executeRemoteJournal(batchId, request, { reuseLog: effectiveReuse });
}

async function executeRemoteJournal(
  batchId: string,
  request: JournalRequest,
  options: { reuseLog?: { batchId: string; logId: string } } = {}
): Promise<ConvertDeadlineToLogResult & { batchOperationId: string }> {
  const deadlineId = request.deadlineId;
  const reuseLog = options.reuseLog
    || (request.sourceBatchId && request.reusedLogId
      ? { batchId: request.sourceBatchId, logId: request.reusedLogId }
      : undefined);
  if (reuseLog) {
    const deleted = getDb().prepare(`SELECT deleted FROM remote_log_cache
      WHERE log_id=? AND deleted=1 LIMIT 1`).get(reuseLog.logId) as { deleted?: number } | undefined;
    if (deleted?.deleted === 1) {
      throw new CaseLogError('该待办原默认日志已在中央删除，请先核对历史或恢复；如确需另记请选择「另记一条」', 409, 'TO_LOG_DELETED_EXISTS');
    }
  }
  let logStep = existingStep(batchId, 'log');
  let log: ConvertDeadlineToLogResult['log'];
  if (logStep?.state === 'committed' && logStep.receipt_json) {
    log = JSON.parse(logStep.receipt_json);
  } else {
    // 复用默认记录已有的中央日志（例如只补办结步骤时），不重复创建；按原批次精确读取回执。
    const reusedStep = reuseLog ? findCommittedLogByLogId(reuseLog.batchId, reuseLog.logId) : undefined;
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
    // 已办结/已取消：不覆盖状态；已办结视为完成，取消则明确提示，并把本步回执写回。
    completed = deadline.status === 'done';
    deadlineState = completed ? 'committed' : 'skipped';
    if (!completed) warning = '日志已同步；原待办已取消，未变更其状态';
    writeCollabLocalTransaction(getDb(), () => saveStep(
      batchId, 'deadline', `${batchId}:deadline`, deadlineState, request,
      completed ? deadline : null, warning
    ));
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

/**
 * 远程转日志断回包后的权威回查：只有本地 log 步骤尚未提交时调用中央操作查询，
 * 查到 committed 就把日志回执写回本地；权威 not_found 才允许调用方解除未决重新提交。
 */
export async function reconcileRemoteJournalLog(batchId: string): Promise<{
  state: 'committed' | 'rejected' | 'not_found' | 'unknown';
  receipt?: unknown;
}> {
  const db = getDb();
  const step = existingStep(batchId, 'log');
  if (step?.state === 'committed' && step.receipt_json) {
    try { return { state: 'committed', receipt: JSON.parse(step.receipt_json) }; }
    catch { return { state: 'committed' }; }
  }
  const parent = db.prepare('SELECT request_json FROM collab_cross_system_operations WHERE batch_operation_id=?')
    .get(batchId) as { request_json: string } | undefined;
  if (!parent) return { state: 'unknown' };
  let request: JournalRequest;
  try { request = JSON.parse(parent.request_json) as JournalRequest; }
  catch { return { state: 'unknown' }; }
  let record;
  try {
    record = await queryRemoteOperation(db, `${batchId}:log`);
  } catch {
    return { state: 'unknown' };
  }
  if (record.state === 'committed' && record.receipt) {
    const row = getCaseRow(request.caseId);
    const log = {
      id: request.logId,
      caseId: request.caseId,
      caseName: row?.profile.caseName || '',
      date: request.date,
      content: request.content,
      source: 'manual' as const,
      sourceDeadlineId: request.deadlineId,
      authorId: request.authorId ?? null,
      authorName: null,
      createdAt: record.receipt.committedAt,
      revision: record.receipt.revision || 1,
      lastSeq: record.receipt.lastSeq,
      teamReadOnly: true
    };
    writeCollabLocalTransaction(db, () => {
      saveStep(batchId, 'log', `${batchId}:log`, 'committed', { logId: request.logId, date: request.date, content: request.content }, log);
      db.prepare("UPDATE collab_cross_system_operations SET state='partial',updated_at=? WHERE batch_operation_id=? AND state='pending'")
        .run(new Date().toISOString(), batchId);
    });
    return { state: 'committed', receipt: log };
  }
  if (record.state === 'rejected') return { state: 'rejected' };
  if (record.state === 'not_found') return { state: 'not_found' };
  return { state: 'unknown' };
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
