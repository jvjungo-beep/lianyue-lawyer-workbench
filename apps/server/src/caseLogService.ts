import { queueChange } from './modules/teamCollab/logSync.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertCollabTextLength,
  COLLAB_MAX_LOG_CODEPOINTS,
  digestCollabContent,
  localDateString,
  UNENGAGED_CASE_NAME
} from '@litigation/shared';
import type {
  CaseLogEntry,
  CaseLogUpdateInput,
  CaseProfile,
  ConvertDeadlineToLogInput,
  ConvertDeadlineToLogResult,
  ConvertDeadlineToLogStep,
  ConvertDeadlineToLogSteps,
  DailyCaseLogBatch,
  DailyCaseLogItem,
  DeadlineRecord
} from '@litigation/shared';
import { getDb } from './db.js';
import { ensureCollabLocalSchema } from './modules/teamCollab/localStore.js';
import {
  WorkLogV2Error, ensureLogLocalSchemaV2, isLogTakenOverByV2
} from './modules/teamCollab/logLocalStoreV2.js';
import { collabMode } from './modules/teamCollab/remoteConfig.js';
import {
  currentLocalLogRevision,
  ensureLocalLogBaselineInTx,
  recordDeletedLocalLogInTx,
  recordNewLocalLogInTx,
  recordUpdatedLocalLogInTx
} from './modules/teamCollab/localLogVersions.js';
import { createModelClient, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import { getDailyCaseLogSkill } from './skillLoader.js';
import { createTeamTodo, getTeamTodoConfig } from './teamTodoService.js';
import { getDeadline, setDeadlineStatusInTx, triggerLedgerRefresh } from './workflowService.js';

type Candidate = DailyCaseLogItem['candidates'][number];
type DailyInput = { date: string; text: string; operationId: string; authorId?: string | null };
type LogAuthor = { id: string; name: string };

interface CaseRow {
  id: string;
  name: string;
  case_number: string;
  profile_json: string;
}

interface CaseIdentity extends Candidate {
  label: string;
  number: string;
  ourParties: string[];
  opponentParties: string[];
  namePairs: Array<[string, string]>;
  nameTokens: string[];
}

interface LogRow {
  id: string;
  case_id: string | null;
  case_name: string;
  log_date: string;
  content: string;
  source: CaseLogEntry['source'];
  source_deadline_id?: string | null;
  author_id: string | null;
  author_name: string | null;
  created_at: string;
  case_removed?: number;
  local_deleted_revision?: number | null;
  client_visible?: number | null;
  local_revision?: number;
}

interface BatchRow {
  id: string;
  log_date: string;
  original_text: string;
  mode: DailyCaseLogBatch['mode'];
  author_id: string | null;
  author_name: string | null;
  created_at: string;
}

interface BatchItemRow {
  id: string;
  content: string;
  candidates_json: string;
  log_id: string | null;
  case_id: string | null;
  case_name: string | null;
  log_created_at: string | null;
  local_revision?: number | null;
  case_removed?: number;
}

interface Fragment {
  content: string;
  reference: string | null;
}

export class CaseLogError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 | 426 | 503 = 400,
    readonly code?: string
  ) {
    super(message);
  }
}

const MAX_TEXT_LENGTH = 20_000;
const pendingBatches = new Map<string, { db: DatabaseSync; input: DailyInput; result: Promise<DailyCaseLogBatch> }>();

function requireDate(value: string): void {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) return;
  }
  throw new CaseLogError('日志日期必须是有效的 YYYY-MM-DD');
}

function requireText(value: string): void {
  try {
    assertCollabTextLength(value, COLLAB_MAX_LOG_CODEPOINTS, '日志正文');
  } catch (error) {
    throw new CaseLogError(error instanceof Error ? error.message : '日志正文无效');
  }
}

function requireId(value: string): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || value.includes('\0') || Buffer.from(value).toString() !== value) {
    throw new CaseLogError('日志操作标识无效');
  }
}

function resolveAuthor(db: DatabaseSync, authorId?: string | null): LogAuthor | null {
  if (authorId === undefined || authorId === null) return null;
  requireId(authorId);
  const author = db.prepare('SELECT id, name FROM lawyers WHERE id = ?').get(authorId) as LogAuthor | undefined;
  if (!author) throw new CaseLogError('署名律师不在名册中，请先在「设置 → 我的署名」中重新选择');
  return author;
}

function assertLocalLogNotTakenOverV2(db: DatabaseSync, caseId: string | null, logId?: string | null): void {
  ensureLogLocalSchemaV2(db);
  const takenOver = (logId && isLogTakenOverByV2(db, logId))
    || (() => {
      if (!caseId) return false;
      const binding = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
        .get(caseId) as { portable_id: string } | undefined;
      if (!binding?.portable_id) return false;
      return Boolean(db.prepare(
        "SELECT 1 FROM case_log_authority_v2 WHERE portable_case_id=? AND authority IN ('personal_sync','team_sync') LIMIT 1"
      ).get(binding.portable_id));
    })();
  if (takenOver) {
    throw new CaseLogError('该案件或日志已启用个人空间同步，旧本机日志入口已冻结，请使用新版协议', 426, 'CLIENT_UPGRADE_REQUIRED');
  }
}

function assertLocalLogWriteAllowed(): void {
  if (collabMode() === 'remote') {
    throw new CaseLogError('远程模式禁止旧本机日志写入口，请使用中央协作协议', 426, 'CLIENT_UPGRADE_REQUIRED');
  }
}

function writeTransaction<T>(db: DatabaseSync, write: () => T): T {
  ensureCollabLocalSchema(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function readProfile(row: CaseRow): Partial<CaseProfile> {
  try {
    const parsed = JSON.parse(row.profile_json);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Older registrations may lack structured party metadata.
  }
  return {};
}

function toCandidate(row: CaseRow): Candidate {
  return { caseId: row.id, caseName: row.name, caseNumber: row.case_number };
}

function requireRegisteredCase(db: DatabaseSync, caseId: string): Candidate {
  const row = db.prepare('SELECT id, name, case_number, profile_json FROM cases WHERE id = ?').get(caseId) as CaseRow | undefined;
  if (!row || readProfile(row).excluded) throw new CaseLogError('案件不存在或已移除，请选择仍在登记的案件', 404);
  return toCandidate(row);
}

function toLog(row: LogRow): CaseLogEntry {
  const log: CaseLogEntry = {
    id: row.id,
    caseId: row.case_id,
    caseName: row.case_name,
    date: row.log_date,
    content: row.content,
    source: row.source,
    ...(row.source_deadline_id ? { sourceDeadlineId: row.source_deadline_id } : {}),
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    createdAt: row.created_at,
    ...(row.local_deleted_revision ? { deleted: true } : {}),
    ...(row.client_visible === 0 ? { clientVisible: false } : {}),
    ...(row.local_revision !== undefined && row.local_revision !== null ? { revision: Number(row.local_revision) } : {})
  };
  if (row.case_removed) {
    return { ...log, historyRetained: true, caseRemoved: true } as CaseLogEntry & { historyRetained: true; caseRemoved: true };
  }
  return log;
}

export function getCaseLog(logId: string): CaseLogEntry | null {
  requireId(logId);
  const db = getDb();
  ensureCollabLocalSchema(db);
  const row = db.prepare(`SELECT l.*, (SELECT MAX(v.revision) FROM local_log_versions v WHERE v.log_id=l.id) AS local_revision,
    CASE WHEN l.case_id IS NOT NULL AND c.id IS NULL THEN 1 ELSE 0 END AS case_removed
    FROM case_logs l LEFT JOIN cases c ON c.id = l.case_id WHERE l.id = ? AND l.local_deleted_revision IS NULL`).get(logId) as LogRow | undefined;
  return row ? toLog(row) : null;
}

export function listCaseLogs(caseId?: string, date?: string): CaseLogEntry[] {
  if (caseId !== undefined) requireId(caseId);
  if (date !== undefined) requireDate(date);
  const db = getDb();
  ensureCollabLocalSchema(db);
  const clauses: string[] = ['l.local_deleted_revision IS NULL'];
  const parameters: string[] = [];
  if (caseId !== undefined) {
    clauses.push('case_id = ?');
    parameters.push(caseId);
  }
  if (date !== undefined) {
    clauses.push('log_date = ?');
    parameters.push(date);
  }
  const rows = db.prepare(`SELECT l.*, (SELECT MAX(v.revision) FROM local_log_versions v WHERE v.log_id=l.id) AS local_revision,
    CASE WHEN l.case_id IS NOT NULL AND c.id IS NULL THEN 1 ELSE 0 END AS case_removed
    FROM case_logs l LEFT JOIN cases c ON c.id = l.case_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY l.log_date DESC, l.created_at DESC, l.rowid DESC`).all(...parameters) as unknown as LogRow[];
  return rows.map(toLog);
}

export function listUnassignedCaseLogs(): CaseLogEntry[] {
  const db = getDb();
  ensureCollabLocalSchema(db);
  const rows = db.prepare(`SELECT l.*, (SELECT MAX(v.revision) FROM local_log_versions v WHERE v.log_id=l.id) AS local_revision
    FROM case_logs l
    WHERE l.case_id IS NULL AND l.local_deleted_revision IS NULL
    ORDER BY l.log_date DESC, l.created_at DESC, l.rowid DESC`).all() as unknown as LogRow[];
  return rows.map(toLog);
}

export function addCaseLogInTx(
  db: DatabaseSync,
  caseId: string,
  input: {
    date: string;
    content: string;
    operationId: string;
    authorId?: string | null;
    sourceDeadlineId?: string | null;
    toLogIntent?: 'default' | 'new' | null;
    clientVisible?: boolean;
  }
): CaseLogEntry {
  if (!input || typeof input !== 'object') throw new CaseLogError('请提供日志内容');
  const { date, content, operationId, authorId, sourceDeadlineId, toLogIntent, clientVisible } = input;
  ensureCollabLocalSchema(db);
  ensureLogLocalSchemaV2(db);
  requireId(caseId);
  assertLocalLogNotTakenOverV2(db, caseId);
  requireId(operationId);
  requireDate(date);
  requireText(content);
  if (sourceDeadlineId) requireId(sourceDeadlineId);
  const author = resolveAuthor(db, authorId);
  const existing = db.prepare('SELECT * FROM case_logs WHERE operation_id = ?').get(operationId) as LogRow | undefined;
  if (existing) {
    if (
      existing.case_id !== caseId ||
      existing.log_date !== date ||
      existing.content !== content ||
      existing.author_id !== (author?.id ?? null) ||
      (existing.client_visible === 0) !== (clientVisible === false)
    ) {
      throw new CaseLogError('该操作标识已用于另一条日志（含用途不一致）', 409, 'OPERATION_CONFLICT');
    }
    const existingRevision = db.prepare('SELECT MAX(revision) AS revision FROM local_log_versions WHERE log_id=?')
      .get(existing.id) as { revision: number | null } | undefined;
    return toLog({
      ...existing,
      ...(existingRevision?.revision !== null && existingRevision?.revision !== undefined
        ? { local_revision: Number(existingRevision.revision) }
        : {})
    });
  }
  const target = requireRegisteredCase(db, caseId);
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(`INSERT INTO case_logs (id, case_id, case_name, log_date, content, source, operation_id, source_deadline_id, author_id, author_name, to_log_intent, client_visible, created_at)
    VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, caseId, target.caseName, date, content, operationId, sourceDeadlineId ?? null, author?.id ?? null, author?.name ?? null, toLogIntent ?? null, clientVisible === false ? 0 : 1, createdAt);
  const createdVersion = recordNewLocalLogInTx(db, id, author?.id || 'local:default', operationId);
  queueChange(db, id, 'create');
  return {
    id,
    caseId,
    caseName: target.caseName,
    date,
    content,
    source: 'manual',
    ...(sourceDeadlineId ? { sourceDeadlineId } : {}),
    authorId: author?.id ?? null,
    authorName: author?.name ?? null,
    ...(clientVisible === false ? { clientVisible: false } : {}),
    revision: createdVersion.revision,
    createdAt
  };
}

export function addCaseLog(caseId: string, input: { date: string; content: string; operationId: string; authorId?: string | null; clientVisible?: boolean }): CaseLogEntry {
  assertLocalLogWriteAllowed();
  const db = getDb();
  return writeTransaction(db, () => addCaseLogInTx(db, caseId, input));
}

export function updateCaseLogInTx(db: DatabaseSync, caseId: string, logId: string, patch: CaseLogUpdateInput): CaseLogEntry {
  ensureCollabLocalSchema(db);
  ensureLogLocalSchemaV2(db);
  requireId(caseId);
  requireId(logId);
  assertLocalLogNotTakenOverV2(db, caseId, logId);
  requireRegisteredCase(db, caseId);
  const existing = db.prepare('SELECT * FROM case_logs WHERE id=? AND local_deleted_revision IS NULL').get(logId) as LogRow | undefined;
  if (!existing) throw new CaseLogError('未找到该工作日志', 404);
  if (existing.case_id !== caseId) {
    throw new CaseLogError('禁止跨案修改其他案件的日志', 403, 'CASE_SCOPE_VIOLATION');
  }
  const ownerKey = existing.author_id || existing.author_name || 'local:default';
  if (patch.expectedRevision === undefined || !patch.operationId) {
    throw new CaseLogError('客户端版本过旧：日志修改必须携带所见版本和固定操作号', 426, 'CLIENT_UPGRADE_REQUIRED');
  }
  ensureLocalLogBaselineInTx(db, logId, ownerKey);
  const currentRevision = currentLocalLogRevision(db, logId);
  if (patch.expectedRevision !== undefined && patch.expectedRevision !== currentRevision) {
    throw new CaseLogError('该日志已被修改，请对照最新版后再保存', 409, 'REVISION_CONFLICT');
  }
  const nextDate = patch.date !== undefined ? patch.date : existing.log_date;
  const nextContent = patch.content !== undefined ? patch.content : existing.content;
  requireDate(nextDate);
  requireText(nextContent);
  // 用途改变只允许通过带 expectedRevision 的独立条件更新；未传时保持原可见范围，绝不自动扩大。
  const nextClientVisible = patch.clientVisible === false ? 0 : patch.clientVisible === true ? 1 : (existing.client_visible ?? null);
  const operationId = patch.operationId;
  requireId(operationId);
  db.prepare('UPDATE case_logs SET log_date=?,content=?,client_visible=? WHERE id=? AND case_id=? AND local_deleted_revision IS NULL')
    .run(nextDate, nextContent, nextClientVisible, logId, caseId);
  const updated = db.prepare('SELECT * FROM case_logs WHERE id=?').get(logId) as unknown as LogRow;
  recordUpdatedLocalLogInTx(db, logId, ownerKey, operationId, currentRevision);
  queueChange(db, logId, 'update');
  return toLog(updated);
}

export function updateCaseLog(caseId: string, logId: string, patch: CaseLogUpdateInput): CaseLogEntry {
  assertLocalLogWriteAllowed();
  if (!patch || typeof patch !== 'object' || (patch.date === undefined && patch.content === undefined && patch.clientVisible === undefined)) {
    throw new CaseLogError('请提供需要更新的日期、正文或对客用途');
  }
  const db = getDb();
  return writeTransaction(db, () => updateCaseLogInTx(db, caseId, logId, patch));
}

export function deleteCaseLogInTx(
  db: DatabaseSync,
  caseId: string,
  logId: string,
  input: { expectedRevision?: number; operationId?: string; confirmationId?: string; reason?: string; agentApprovalId?: string } = {}
): { id: string; caseId: string; deleted: true } {
  ensureCollabLocalSchema(db);
  ensureLogLocalSchemaV2(db);
  requireId(caseId);
  requireId(logId);
  assertLocalLogNotTakenOverV2(db, caseId, logId);
  const existing = db.prepare('SELECT * FROM case_logs WHERE id=? AND local_deleted_revision IS NULL').get(logId) as LogRow | undefined;
  if (!existing) throw new CaseLogError('未找到该工作日志', 404);
  if (existing.case_id !== caseId) {
    throw new CaseLogError('禁止跨案删除其他案件的日志', 403, 'CASE_SCOPE_VIOLATION');
  }
  const ownerKey = existing.author_id || existing.author_name || 'local:default';
  if (input.expectedRevision === undefined || !input.operationId) {
    throw new CaseLogError('客户端版本过旧：日志删除必须携带所见版本和固定操作号', 426, 'CLIENT_UPGRADE_REQUIRED');
  }
  const operationId = input.operationId;
  requireId(operationId);
  const currentRevision = currentLocalLogRevision(db, logId);
  if (currentRevision !== input.expectedRevision) {
    throw new CaseLogError('该日志已被修改，请对照最新版后再确认删除', 409, 'REVISION_CONFLICT');
  }
  if (input.agentApprovalId) {
    const approval = db.prepare('SELECT status,tool,args_json FROM agent_approvals WHERE id=?')
      .get(input.agentApprovalId) as { status: string; tool: string; args_json: string } | undefined;
    const args = approval ? JSON.parse(approval.args_json) as Record<string, unknown> : {};
    const batchTarget = Array.isArray(args.logTargets)
      ? (args.logTargets as Array<Record<string, unknown>>).find(target => target.logId === logId) : undefined;
    const approvedTarget = approval?.tool === 'delete_case_log'
      ? args.caseId === caseId && args.logId === logId && args.operationId === operationId && args.expectedRevision === input.expectedRevision
      : approval?.tool === 'delete_case_todos_logs' && args.caseId === caseId
        && batchTarget?.operationId === operationId && batchTarget.expectedRevision === input.expectedRevision;
    if (approval?.status !== 'approved' || !approvedTarget) {
      throw new CaseLogError('日志删除审批无效、未批准或与当前对象版本不一致', 403, 'CONFIRMATION_INVALID');
    }
  } else if (input.confirmationId) {
    const confirmation = db.prepare('SELECT * FROM collab_confirmations WHERE confirmation_id=? AND owner_key=?')
      .get(input.confirmationId, ownerKey) as { operation_id: string; target_json: string; expires_at: string; consumed_at: string | null } | undefined;
    if (!confirmation || confirmation.operation_id !== operationId || confirmation.consumed_at || Date.parse(confirmation.expires_at) <= Date.now()) {
      throw new CaseLogError('删除确认无效、已使用或已过期', 403, 'CONFIRMATION_INVALID');
    }
    const target = JSON.parse(confirmation.target_json) as { caseId: string; logId: string; expectedRevision: number };
    if (target.caseId !== caseId || target.logId !== logId || target.expectedRevision !== input.expectedRevision) {
      throw new CaseLogError('删除确认与本次对象或版本不一致', 409, 'CONFIRMATION_STALE');
    }
    db.prepare('UPDATE collab_confirmations SET consumed_at=? WHERE confirmation_id=?')
      .run(new Date().toISOString(), input.confirmationId);
  } else {
    throw new CaseLogError('日志删除必须具有有效一次性确认或已批准审批单', 403, 'CONFIRMATION_REQUIRED');
  }
  recordDeletedLocalLogInTx(db, logId, ownerKey, operationId, input.expectedRevision);
  queueChange(db, logId, 'withdraw');
  return { id: logId, caseId, deleted: true };
}

export function deleteCaseLog(
  caseId: string,
  logId: string,
  input: { expectedRevision?: number; operationId?: string; confirmationId?: string; reason?: string; agentApprovalId?: string } = {}
): { id: string; caseId: string; deleted: true } {
  assertLocalLogWriteAllowed();
  const db = getDb();
  return writeTransaction(db, () => deleteCaseLogInTx(db, caseId, logId, input));
}

export function formatDeadlineAsLogContent(deadline: Pick<DeadlineRecord, 'title' | 'eventType' | 'place' | 'result' | 'notes'>): string {
  const title = deadline.title.trim();
  const type = deadline.eventType.trim();
  const header = type && type !== '其他' && !title.includes(type) ? `${title}（${type}）` : title;
  const parts = [header];
  if (deadline.place?.trim()) parts.push(`地点：${deadline.place.trim()}`);
  const detail = (deadline.result || deadline.notes || '').trim();
  if (detail) parts.push(detail);
  return parts.join('；');
}

interface LocalToLogJournalRow {
  request_json: string;
  request_fingerprint: string;
}

interface LocalStepRow {
  state: string;
  receipt_json: string | null;
  error: string | null;
}

function readLocalStep(db: DatabaseSync, batchId: string, step: 'log' | 'deadline'): LocalStepRow | undefined {
  return db.prepare('SELECT state,receipt_json,error FROM collab_cross_system_receipts WHERE batch_operation_id=? AND step_key=?')
    .get(batchId, step) as LocalStepRow | undefined;
}

function writeLocalStep(
  db: DatabaseSync,
  batchId: string,
  step: 'log' | 'deadline',
  operationId: string,
  state: ConvertDeadlineToLogStep['state'],
  request: unknown,
  receipt?: unknown,
  error?: string
): void {
  db.prepare(`INSERT INTO collab_cross_system_receipts
    (batch_operation_id,step_key,operation_id,state,request_json,receipt_json,error,updated_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(batch_operation_id,step_key) DO UPDATE SET state=excluded.state,
      receipt_json=excluded.receipt_json,error=excluded.error,updated_at=excluded.updated_at`)
    .run(batchId, step, operationId, state, JSON.stringify(request),
      receipt === undefined ? null : JSON.stringify(receipt), error || null, new Date().toISOString());
}

/** 查找同主体、同来源、同待办的默认转换日志（历史 to_log_intent 为空视为默认）。 */
function findExistingDefaultConversion(
  db: DatabaseSync,
  caseId: string,
  deadlineId: string,
  authorId: string | null
): LogRow | undefined {
  const sql = `SELECT * FROM case_logs
    WHERE case_id=? AND source_deadline_id=?
      AND (to_log_intent IS NULL OR to_log_intent='default')
      AND ${authorId ? 'author_id=?' : 'author_id IS NULL'}
    ORDER BY (local_deleted_revision IS NOT NULL), created_at ASC LIMIT 1`;
  return (authorId
    ? db.prepare(sql).get(caseId, deadlineId, authorId)
    : db.prepare(sql).get(caseId, deadlineId)) as LogRow | undefined;
}

function findExistingJournal(db: DatabaseSync, batchId: string): LocalToLogJournalRow | undefined {
  return db.prepare('SELECT request_json,request_fingerprint FROM collab_cross_system_operations WHERE batch_operation_id=?')
    .get(batchId) as LocalToLogJournalRow | undefined;
}

function buildSteps(
  batchId: string,
  logStep: ConvertDeadlineToLogStep,
  deadlineStep: ConvertDeadlineToLogStep
): ConvertDeadlineToLogSteps {
  return {
    log: { ...logStep, operationId: logStep.operationId || `${batchId}:log` },
    deadline: { ...deadlineStep, operationId: deadlineStep.operationId || `${batchId}:deadline` }
  };
}

/**
 * 待办转日志（本机或跨系统）：
 * - 一次意图一个操作号：原号回放先查已有回执，再判断当前待办版本，避免把自己的成功误判为冲突；
 * - 默认转换按 主体 + 来源 + 待办 协调并发，同作者同待办只记一次；明确「另记一条」才新增；
 * - 本机日志与办结同事务提交，任一步失败整体回滚；共享总控绝不写入，只提示人工核对。
 */
export function convertDeadlineToLogInTx(
  db: DatabaseSync,
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput = {},
  sharedDeadline?: DeadlineRecord
): ConvertDeadlineToLogResult {
  requireId(caseId);
  requireId(deadlineId);
  requireRegisteredCase(db, caseId);
  ensureCollabLocalSchema(db);

  const target = sharedDeadline ?? getDeadline(deadlineId);
  if (!target) throw new CaseLogError('待办事项不存在或已删除', 404);
  if (target.caseId !== caseId) {
    throw new CaseLogError('禁止跨案操作其他案件的待办事项', 403, 'CASE_SCOPE_VIOLATION');
  }
  const operationId = input.operationId?.trim();
  if (!operationId) {
    throw new CaseLogError('转日志必须先登记操作号（一次意图一个操作号）', 400, 'TO_LOG_OPERATION_REQUIRED');
  }
  const intent = input.intent === 'new' ? 'new' : 'default';

  const date = input.date || localDateString();
  const content = (input.content ?? formatDeadlineAsLogContent(target)).trim();
  const completeRequested = input.completeDeadline !== false;
  const author = resolveAuthor(db, input.authorId ?? null);
  const authorId = author?.id ?? null;
  const expectedUpdatedAt = input.expectedUpdatedAt?.trim();
  if (!expectedUpdatedAt) {
    throw new CaseLogError('转日志必须携带所见待办版本（expectedUpdatedAt）', 409, 'TO_LOG_VERSION_REQUIRED');
  }

  const requestSnapshot = {
    caseId,
    deadlineId,
    date,
    content,
    authorId,
    completeDeadline: completeRequested,
    expectedUpdatedAt,
    intent,
    shared: Boolean(sharedDeadline)
  };
  const fingerprint = digestCollabContent(requestSnapshot);

  // 原号回放：同一操作号只认同一请求，已有回执直接返回，不再重做。
  const priorJournal = findExistingJournal(db, operationId);
  if (priorJournal) {
    if (priorJournal.request_fingerprint !== fingerprint) {
      throw new CaseLogError('该操作号已用于另一次转日志请求', 409, 'TO_LOG_OPERATION_CONFLICT');
    }
    const logStep = readLocalStep(db, operationId, 'log');
    const deadlineStep = readLocalStep(db, operationId, 'deadline');
    if (logStep?.state === 'committed' && logStep.receipt_json) {
      const log = JSON.parse(logStep.receipt_json) as CaseLogEntry;
      const deadline = deadlineStep?.receipt_json
        ? JSON.parse(deadlineStep.receipt_json) as DeadlineRecord
        : target;
      const completed = Boolean(deadlineStep?.receipt_json && deadline.status === 'done');
      const warning = deadlineStep?.error || undefined;
      return {
        log,
        deadline,
        completed,
        ...(warning ? { completionWarning: warning } : {}),
        operationId,
        state: warning && !completed ? 'partial' : 'committed',
        steps: buildSteps(
          operationId,
          { operationId: `${operationId}:log`, state: 'committed', referenceId: log.id },
          {
            operationId: `${operationId}:deadline`,
            state: (deadlineStep?.state as ConvertDeadlineToLogStep['state']) || 'skipped',
            referenceId: deadline.id,
            ...(warning ? { message: warning } : {})
          }
        )
      };
    }
  }

  // 默认转换协调：同作者同来源同待办已在默认转换中记过，则复用原日志；
  // 只有明确「另记一条」（intent=new）才允许新增独立日志。
  let log = intent === 'default'
    ? (() => {
        const existing = findExistingDefaultConversion(db, caseId, deadlineId, authorId);
        if (!existing) return undefined;
        if (existing.local_deleted_revision) {
          throw new CaseLogError('该待办原默认日志已删除，请先在历史中核对或恢复；如确需另记请选择「另记一条」', 409, 'TO_LOG_DELETED_EXISTS');
        }
        if (existing.log_date !== date || existing.content !== content) {
          throw new CaseLogError('该待办已有一条默认转换日志（内容或日期不同），如确需另记请选择「另记一条」', 409, 'TO_LOG_DEFAULT_EXISTS');
        }
        return toLog(existing);
      })()
    : undefined;

  if (!log) {
    // 乐观锁：原号回放与同一次默认转换的幂等复用之后，任何新写入前统一校验所见版本
    //（仅记日志、原待办已非 pending 等路径也不得忽略过期版本）。
    if (expectedUpdatedAt !== target.updatedAt) {
      throw new CaseLogError('待办事项已在其他窗口更新，请重新核对后再记日志', 409, 'TO_LOG_VERSION_CHANGED');
    }
    log = addCaseLogInTx(db, caseId, {
      date,
      content,
      operationId,
      authorId,
      sourceDeadlineId: deadlineId,
      toLogIntent: intent
    });
  }

  // 日志回执先写，随后执行选定步骤：办结或跳过/人工核对。
  let updatedDeadline = target;
  let completed = false;
  let deadlineState: ConvertDeadlineToLogStep['state'] = 'skipped';
  let deadlineMessage: string | undefined;

  if (!completeRequested) {
    deadlineState = 'skipped';
    deadlineMessage = '按请求仅记日志，未变更原待办';
  } else if (sharedDeadline) {
    deadlineState = 'manual';
    deadlineMessage = '日志已保存；共享总控缺少同写条件校验、幂等回执和权威回查，原待办请人工核对，未发出覆盖写请求';
  } else if (target.status === 'pending') {
    try {
      updatedDeadline = setDeadlineStatusInTx(deadlineId, 'done', target.result, expectedUpdatedAt);
      completed = true;
      deadlineState = 'committed';
    } catch (error) {
      const typed = error as Error & { statusCode?: number };
      // 本机同库：任一步失败整体回滚（抛出后事务 ROLLBACK，日志不会留下）。
      throw new CaseLogError(typed.message || String(error), (typed.statusCode as 400 | 404 | 409) || 409);
    }
  } else if (target.status === 'done') {
    completed = true;
    deadlineState = 'committed';
  } else {
    deadlineState = 'skipped';
    deadlineMessage = '原待办已取消，未变更其状态';
  }

  const now = new Date().toISOString();
  const logStepReceipt: ConvertDeadlineToLogStep = { operationId: `${operationId}:log`, state: 'committed', referenceId: log.id };
  const deadlineStepReceipt: ConvertDeadlineToLogStep = {
    operationId: `${operationId}:deadline`,
    state: deadlineState,
    referenceId: updatedDeadline.id,
    ...(deadlineMessage ? { message: deadlineMessage } : {})
  };
  if (!priorJournal) {
    db.prepare(`INSERT INTO collab_cross_system_operations
      (batch_operation_id,owner_key,request_json,request_fingerprint,state,created_at,updated_at,
       case_id, deadline_id, author_id, intent, workspace_key)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(operationId, authorId ? `local:${authorId}` : 'local:anonymous', JSON.stringify(requestSnapshot),
        fingerprint, deadlineState === 'manual' ? 'partial' : 'committed', now, now,
        caseId, deadlineId, authorId, intent, 'local');
  }
  writeLocalStep(db, operationId, 'log', `${operationId}:log`, 'committed', requestSnapshot, log);
  writeLocalStep(
    db,
    operationId,
    'deadline',
    `${operationId}:deadline`,
    deadlineState,
    { deadlineId, expectedUpdatedAt, complete: completeRequested },
    deadlineState === 'committed' ? updatedDeadline : null,
    deadlineMessage
  );

  return {
    log,
    deadline: updatedDeadline,
    completed,
    ...(deadlineMessage && deadlineState !== 'skipped' ? { completionWarning: deadlineMessage } : {}),
    operationId,
    state: deadlineState === 'manual' ? 'partial' : 'committed',
    steps: buildSteps(operationId, logStepReceipt, deadlineStepReceipt)
  };
}

export function convertDeadlineToLog(
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput = {},
  sharedDeadline?: DeadlineRecord
): ConvertDeadlineToLogResult {
  assertLocalLogWriteAllowed();
  const db = getDb();
  const result = writeTransaction(db, () => convertDeadlineToLogInTx(db, caseId, deadlineId, input, sharedDeadline));
  if (result.completed) triggerLedgerRefresh();
  return result;
}

function toBatch(db: DatabaseSync, row: BatchRow): DailyCaseLogBatch {
    ensureCollabLocalSchema(db);
    const items = db.prepare(`SELECT i.id, i.content, i.candidates_json,
      COALESCE(l.id,r.log_id) AS log_id,
      CASE WHEN l.id IS NOT NULL THEN l.case_id ELSE r.local_case_id END AS case_id,
      CASE WHEN l.id IS NOT NULL THEN l.case_name ELSE r.case_name END AS case_name,
      COALESCE(l.created_at,r.updated_at) AS log_created_at,
      (SELECT MAX(v.revision) FROM local_log_versions v WHERE v.log_id=COALESCE(l.id,r.log_id)) AS local_revision,
      CASE WHEN l.id IS NOT NULL AND l.case_id IS NOT NULL AND c.id IS NULL THEN 1 ELSE 0 END AS case_removed
    FROM daily_case_log_items i LEFT JOIN case_logs l ON l.daily_item_id = i.id
    LEFT JOIN cases c ON c.id = l.case_id
    LEFT JOIN remote_daily_item_receipts r ON r.local_item_id=i.id AND r.state='committed'
    WHERE i.batch_id = ? ORDER BY i.position`).all(row.id) as unknown as BatchItemRow[];
  return {
    id: row.id,
    date: row.log_date,
    text: row.original_text,
    mode: row.mode,
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    createdAt: row.created_at,
    items: items.map((item): DailyCaseLogItem => {
      let candidates: Candidate[] = [];
      try {
        const parsed = JSON.parse(item.candidates_json);
        if (Array.isArray(parsed)) candidates = parsed as Candidate[];
      } catch { /* fallback empty */ }
      // 未委托事项日志的 case_id 为 NULL，判断是否已记录只能看 log_id。
      if (!item.log_id || item.case_name === null || !item.log_created_at) {
        return { id: item.id, content: item.content, status: 'pending', candidates };
      }
      return {
        id: item.id,
        content: item.content,
        status: 'logged',
        candidates,
        log: {
          id: item.log_id,
          caseId: item.case_id,
          caseName: item.case_name,
          date: row.log_date,
          content: item.content,
          source: 'daily',
          authorId: row.author_id ?? null,
          authorName: row.author_name ?? null,
          createdAt: item.log_created_at,
          ...(item.local_revision !== null && item.local_revision !== undefined ? { revision: Number(item.local_revision) } : {}),
          ...(item.case_removed ? { historyRetained: true, caseRemoved: true } : {})
        }
      };
    })
  };
}

export function listPendingDailyCaseLogs(): DailyCaseLogBatch[] {
  const db = getDb();
  ensureCollabLocalSchema(db);
  const rows = db.prepare(`SELECT b.* FROM daily_case_log_batches b
    WHERE EXISTS (
      SELECT 1 FROM daily_case_log_items i
      LEFT JOIN case_logs l ON l.daily_item_id = i.id
      LEFT JOIN remote_daily_item_receipts r ON r.local_item_id=i.id AND r.state='committed'
      WHERE i.batch_id = b.id AND l.id IS NULL AND r.log_id IS NULL
    ) ORDER BY b.log_date DESC, b.created_at DESC, b.rowid DESC`).all() as unknown as BatchRow[];
  const batches = rows.map((row) => toBatch(db, row));
  let cases: CaseIdentity[] | null = null;
  for (const batch of batches) {
    for (const item of batch.items) {
      if (item.status === 'pending' && item.candidates.length === 0) {
        cases ??= loadCaseIdentities(db);
        item.candidates = matchFragment({ content: item.content, reference: null }, cases).candidates;
      }
    }
  }
  return batches;
}

export function getDailyCaseLogBatch(batchId: string): DailyCaseLogBatch | null {
  requireId(batchId);
  const db = getDb();
  ensureCollabLocalSchema(db);
  const row = db.prepare('SELECT * FROM daily_case_log_batches WHERE id=?').get(batchId) as BatchRow | undefined;
  return row ? toBatch(db, row) : null;
}

function findExistingBatch(db: DatabaseSync, { date, text, operationId, authorId }: DailyInput): DailyCaseLogBatch | undefined {
  const row = db.prepare('SELECT * FROM daily_case_log_batches WHERE operation_id = ?').get(operationId) as BatchRow | undefined;
  if (!row) return;
  if (row.log_date !== date || row.original_text !== text || row.author_id !== (authorId ?? null)) {
    throw new CaseLogError('该操作标识已用于另一份日志', 409);
  }
  return toBatch(db, row);
}

function normalizeLabel(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}

function normalizeNumber(value: string): string {
  return normalizeLabel(value).replace(/[\[【]/g, '(').replace(/[\]】]/g, ')').replace(/\s+/g, '');
}

function partyNames(parties: CaseProfile['ourParties'] | undefined): string[] {
  if (!Array.isArray(parties)) return [];
  return parties
    .map((party) => typeof party?.name === 'string' ? normalizeLabel(party.name) : '')
    .filter((name) => name.length >= 2);
}

const CASE_SUFFIX_RE = /(?:民间借贷合同纠纷|民间借贷纠纷|股东损害公司利益责任纠纷|股权转让纠纷|债权人撤销权纠纷|建设工程施工合同纠纷|买卖合同纠纷|侵权责任纠纷|合同纠纷|责任纠纷|执行异议之诉|执行异议案|执行异议|劳动争议|离婚后财产纠纷|离婚纠纷|刑事控告|刑事辩护|刑事申诉|刑事报案|假冒注册商标罪|职务侵占罪|职务侵占|非法经营罪|非法经营|诈骗罪|诈骗|伪造印章|自诉案|控告案|仲裁案|案件|纠纷|争议|仲裁|诉讼|报案|控告|辩护|申诉|专项|项目|一审|二审|再审|执行|另项|案)+$/u;
const ORG_SUFFIX_RE = /(?:有限责任公司|股份有限公司|有限公司|实业|集团|公司)$/u;
const GENERIC_CASE_TOKENS = new Set([
  '合同', '纠纷', '争议', '案件', '项目', '专项', '一审', '二审', '再审', '执行', '仲裁', '诉讼',
  '刑事', '民事', '行政', '控告', '报案', '辩护', '申诉', '公司', '实业', '被告', '原告',
  '当事人', '材料', '立案', '判决书', '已完结', '涉嫌'
]);

function cleanEntitySegment(raw: string): string {
  let value = raw.trim().replace(/^[\s(（【:：,，、]+|[\s)）】:：,，、]+$/g, '');
  value = value.replace(/^(?:关于|办理|处理|针对|跟进|涉及|涉嫌)+/u, '');
  value = value.replace(/\s*涉嫌.*$/u, '').replace(CASE_SUFFIX_RE, '').trim();
  return value;
}

function addEntityToken(tokens: Set<string>, raw: string): void {
  const cleaned = cleanEntitySegment(raw);
  if (cleaned.length < 2 || GENERIC_CASE_TOKENS.has(cleaned)) return;
  tokens.add(cleaned);
  const shortOrg = cleaned.replace(ORG_SUFFIX_RE, '').trim();
  if (shortOrg.length >= 2 && shortOrg !== cleaned && !GENERIC_CASE_TOKENS.has(shortOrg)) {
    tokens.add(shortOrg);
  }
}

function extractCaseNameEntities(label: string): { namePairs: Array<[string, string]>; nameTokens: string[] } {
  const namePairs: Array<[string, string]> = [];
  const tokens = new Set<string>();
  const segments = [
    label.replace(/[（(][^()（）]*[）)]/g, ' ').trim(),
    ...Array.from(label.matchAll(/[（(]([^()（）]+)[）)]/g), (m) => m[1].trim())
  ].filter(Boolean);

  for (const segment of segments) {
    const pairMatch = segment.match(/^(.{2,30}?)\s*(?:vs\.?|诉|与|控告|举报|对)\s*(.{2,40})$/u);
    if (pairMatch) {
      const left = cleanEntitySegment(pairMatch[1]);
      const right = cleanEntitySegment(pairMatch[2]);
      if (left.length >= 2 && right.length >= 2 && left !== right) {
        namePairs.push([left, right]);
      }
      addEntityToken(tokens, pairMatch[1]);
      addEntityToken(tokens, pairMatch[2]);
      continue;
    }
    const vsOnly = segment.match(/^vs\.?\s*(.{2,30})$/u);
    if (vsOnly) {
      addEntityToken(tokens, vsOnly[1]);
      continue;
    }
    // 单方主体案名（如“贾永鹏伪造印章刑事控告”、“云帆设备买卖争议”）
    const head = segment.split(/\s+(?:劳动|民间|刑事|民事|行政)/u)[0] ?? segment;
    const stripped = head.replace(/(?:伪造印章|假冒注册商标|职务侵占|非法经营|诈骗|走私|设备买卖|货款追偿|火灾损害赔偿).*$/u, '');
    addEntityToken(tokens, stripped || head);
  }

  return { namePairs, nameTokens: [...tokens] };
}

function loadCaseIdentities(db: DatabaseSync): CaseIdentity[] {
  const rows = db.prepare('SELECT id, name, case_number, profile_json FROM cases ORDER BY name, id').all() as unknown as CaseRow[];
  const identities: CaseIdentity[] = [];
  for (const row of rows) {
    const profile = readProfile(row);
    if (profile.excluded) continue;
    const label = normalizeLabel(row.name);
    const { namePairs, nameTokens } = extractCaseNameEntities(label);
    identities.push({
      ...toCandidate(row),
      label,
      number: normalizeNumber(row.case_number),
      ourParties: partyNames(profile.ourParties),
      opponentParties: partyNames(profile.opponentParties),
      namePairs,
      nameTokens
    });
  }
  return identities;
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsIdentifier(text: string, identifier: string): boolean {
  if (!text.includes(identifier)) return false;
  const left = /^[a-z0-9]/.test(identifier) ? '(?<![a-z0-9])' : '';
  const right = /[a-z0-9]$/.test(identifier) ? '(?![a-z0-9])' : '';
  return new RegExp(`${left}${escapePattern(identifier)}${right}`, 'u').test(text);
}

function matchingPartyPairs(text: string, matter: CaseIdentity, exact: boolean): string[] {
  const matches: string[] = [];
  for (const ours of matter.ourParties) {
    if (!text.includes(ours)) continue;
    for (const theirs of matter.opponentParties) {
      if (ours === theirs || !text.includes(theirs)) continue;
      const a = escapePattern(ours);
      const b = escapePattern(theirs);
      const link = '\\s*(?:与|和|诉|起诉|对|及|、|/|vs\\.?)\\s*';
      const pair = `(?:${a}${link}${b}|${b}${link}${a})`;
      const pattern = exact ? `^${pair}$` : `(?:^|[^\\p{L}\\p{N}]|关于|办理|处理|针对|跟进|涉及|联系|为|就)${pair}(?=$|[^\\p{L}\\p{N}]|(?:的|一审|二审|再审|执行|仲裁)?案|争议|纠纷)`;
      if (new RegExp(pattern, 'u').test(text)) matches.push(JSON.stringify([ours, theirs].sort()));
    }
  }
  return matches;
}

function scoreCandidate(labelText: string, matter: CaseIdentity, isDirect: boolean, hasExplicitPair: boolean): number {
  if (isDirect) return 100;
  if (hasExplicitPair) return 90;
  for (const [left, right] of matter.namePairs) {
    if (containsIdentifier(labelText, left) && containsIdentifier(labelText, right)) {
      return 80;
    }
  }
  let hits = 0;
  for (const token of new Set([...matter.ourParties, ...matter.opponentParties, ...matter.nameTokens])) {
    if (token.length >= 2 && containsIdentifier(labelText, token)) {
      hits += 1;
    }
  }
  return hits > 0 ? 40 + Math.min(hits, 5) : 0;
}

function matchFragment(fragment: Fragment, cases: CaseIdentity[]): { candidates: Candidate[]; target?: Candidate } {
  const labelText = normalizeLabel(fragment.content);
  const numberText = normalizeNumber(fragment.content);
  const refLabel = normalizeLabel(fragment.reference ?? '');
  const refNumber = normalizeNumber(fragment.reference ?? '');
  const docketNumbers = numberText.match(/\(\d{4}\)[\p{Script=Han}a-z0-9-]{0,25}?\d+号/gu) ?? [];
  const directMatches = cases.filter((matter) => (
    (matter.number.length >= 3 && containsIdentifier(numberText, matter.number)) ||
    (matter.label.length >= 2 && containsIdentifier(labelText, matter.label))
  ));
  const directSet = new Set(directMatches);
  const pairMatches = new Map<CaseIdentity, string[]>();
  for (const matter of cases) {
    const pairs = matchingPartyPairs(labelText, matter, false);
    if (pairs.length) pairMatches.set(matter, pairs);
  }
  const scored = new Map<CaseIdentity, number>();
  for (const matter of cases) {
    const score = scoreCandidate(labelText, matter, directSet.has(matter), pairMatches.has(matter));
    if (score > 0) scored.set(matter, score);
  }
  const orderedMatters = [...scored.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].caseName.localeCompare(b[0].caseName, 'zh-CN'))
    .map(([matter]) => matter);
  const candidates = orderedMatters.map(({ caseId, caseName, caseNumber }) => ({ caseId, caseName, caseNumber }));
  const matches = [...new Set([...directMatches, ...pairMatches.keys()])];
  const strictCandidates = matches.map(({ caseId, caseName, caseNumber }) => ({ caseId, caseName, caseNumber }));
  if (!refLabel) return { candidates };

  const precise = directMatches.filter((matter) => (
    (matter.number.length >= 3 && refNumber === matter.number) ||
    (matter.label.length >= 2 && refLabel === matter.label)
  ));
  if (precise.length === 1 && directMatches.length === 1) {
    const [matter] = precise;
    // A docket or full name can disambiguate the same pair of parties in several
    // cases. A different pair in the same fragment is competing evidence.
    const targetPairs = new Set(pairMatches.get(matter));
    const matchingPairs = [...pairMatches.values()].every((pairs) => pairs.every((pair) => targetPairs.has(pair)));
    if (matchingPairs && docketNumbers.every((number) => number === matter.number)) {
      return { candidates, target: strictCandidates[0] };
    }
  }
  if (matches.length === 1 && docketNumbers.every((number) => number === matches[0].number) && matchingPartyPairs(refLabel, matches[0], true).length) {
    return { candidates, target: strictCandidates[0] };
  }
  return { candidates };
}

function parseModelFragments(raw: string, text: string): Fragment[] | null {
  if (raw.length > MAX_TEXT_LENGTH * 8) return null;
  const output = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')) as { items?: unknown } | null;
  if (!output || !Array.isArray(output.items) || !output.items.length || output.items.length > 200) return null;
  const fragments: Fragment[] = [];
  let cursor = 0;
  for (const item of output.items) {
    if (!item || typeof item.content !== 'string' || !item.content.trim() || Buffer.from(item.content).toString() !== item.content) return null;
    const start = text.indexOf(item.content, cursor);
    // The model may omit whitespace between excerpts. Restore it from the source.
    if (start < 0 || text.slice(cursor, start).trim()) return null;
    if (item.reference !== null && (typeof item.reference !== 'string' || !item.reference.trim() || !item.content.includes(item.reference))) {
      return null;
    }
    const end = start + item.content.length;
    fragments.push({ content: text.slice(cursor, end), reference: item.reference });
    cursor = end;
  }
  const tail = text.slice(cursor);
  if (tail.trim()) return null;
  fragments[fragments.length - 1].content += tail;
  return fragments;
}

async function splitWithModel(text: string): Promise<Fragment[] | null> {
  try {
    const model = resolveChatModel();
    if (!model.apiKey.trim() && !model.isLocal) return null;
    const skill = getDailyCaseLogSkill();
    if (!skill?.enabled || !skill.body) return null;
    const completion = await createModelClient(model).chat.completions.create({
      ...getModelRequestDefaults(model),
      messages: [
        { role: 'system', content: skill.body },
        { role: 'user', content: text }
      ],
      response_format: { type: 'json_object' },
      temperature: 0
    }, { timeout: 25_000, maxRetries: 0 });
    const choice = completion.choices?.[0];
    if (choice?.finish_reason !== 'stop' || choice.message?.refusal || !choice.message?.content) return null;
    return parseModelFragments(choice.message.content, text);
  } catch {
    return null;
  }
}

function insertDailyLog(db: DatabaseSync, itemId: string, target: Candidate | null, date: string, content: string, createdAt: string, author: LogAuthor | null): void {
  ensureCollabLocalSchema(db);
  const id = randomUUID();
  db.prepare(`INSERT INTO case_logs (id, case_id, case_name, log_date, content, source, daily_item_id, author_id, author_name, created_at)
    VALUES (?, ?, ?, ?, ?, 'daily', ?, ?, ?, ?)`).run(id, target?.caseId ?? null, target?.caseName ?? UNENGAGED_CASE_NAME, date, content, itemId, author?.id ?? null, author?.name ?? null, createdAt);
  recordNewLocalLogInTx(db, id, author?.id || 'local:default', `daily-item:${itemId}`);
  if (target) queueChange(db, id, 'create');
}

async function createDailyBatch(db: DatabaseSync, input: DailyInput): Promise<DailyCaseLogBatch> {
  const split = await splitWithModel(input.text);
  if (getDb() !== db) throw new CaseLogError('台账存储已切换，请重试', 409);
  const fragments = split ?? [{ content: input.text, reference: null }];
  return writeTransaction(db, () => {
    const existing = findExistingBatch(db, input);
    if (existing) return existing;
    const cases = loadCaseIdentities(db);
    const author = resolveAuthor(db, input.authorId);
    const batch: BatchRow = {
      id: randomUUID(),
      log_date: input.date,
      original_text: input.text,
      mode: split ? 'model' : 'manual',
      author_id: author?.id ?? null,
      author_name: author?.name ?? null,
      created_at: new Date().toISOString()
    };
    db.prepare(`INSERT INTO daily_case_log_batches (id, operation_id, log_date, original_text, mode, author_id, author_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(batch.id, input.operationId, batch.log_date, batch.original_text, batch.mode, batch.author_id, batch.author_name, batch.created_at);
    const insertItem = db.prepare(`INSERT INTO daily_case_log_items (id, batch_id, position, content, candidates_json)
      VALUES (?, ?, ?, ?, ?)`);
    for (const [position, fragment] of fragments.entries()) {
      const itemId = randomUUID();
      const { candidates, target } = matchFragment(fragment, cases);
      insertItem.run(itemId, batch.id, position, fragment.content, JSON.stringify(candidates));
      if (target && collabMode() !== 'remote') insertDailyLog(db, itemId, target, batch.log_date, fragment.content, batch.created_at, author);
    }
    return toBatch(db, batch);
  });
}

export async function recordDailyCaseLog(input: DailyInput): Promise<DailyCaseLogBatch> {
  if (!input || typeof input !== 'object') throw new CaseLogError('请提供日志内容');
  const { date, text, operationId, authorId } = input;
  requireDate(date);
  requireText(text);
  requireId(operationId);
  const db = getDb();
  resolveAuthor(db, authorId);
  const validated = { date, text, operationId, authorId: authorId ?? null };
  const existing = findExistingBatch(db, validated);
  if (existing) return existing;
  const pending = pendingBatches.get(operationId);
  if (pending?.db === db) {
    if (pending.input.date !== date || pending.input.text !== text || pending.input.authorId !== (authorId ?? null)) {
      throw new CaseLogError('该操作标识已用于另一份日志', 409);
    }
    return pending.result;
  }
  const result = createDailyBatch(db, validated);
  pendingBatches.set(operationId, { db, input: validated, result });
  try {
    return await result;
  } finally {
    if (pendingBatches.get(operationId)?.result === result) pendingBatches.delete(operationId);
  }
}

export async function assignDailyCaseLog(input: { batchId: string; itemId: string; caseId?: string; unengaged?: boolean }): Promise<DailyCaseLogBatch> {
  if (!input || typeof input !== 'object') throw new CaseLogError('请选择需要归入案件的日志');
  const { batchId, itemId, caseId, unengaged } = input;
  requireId(batchId);
  requireId(itemId);
  if (unengaged === true) {
    if (caseId !== undefined) throw new CaseLogError('未委托事项不归入案件，不能再指定案件');
    return assignUnengagedDailyCaseLog(batchId, itemId);
  }
  if (caseId === undefined) throw new CaseLogError('请选择要归入的案件，或勾选未委托');
  requireId(caseId);
  const db = getDb();
  return writeTransaction(db, () => {
    const batch = db.prepare('SELECT * FROM daily_case_log_batches WHERE id = ?').get(batchId) as BatchRow | undefined;
    const item = db.prepare('SELECT content FROM daily_case_log_items WHERE batch_id = ? AND id = ?').get(batchId, itemId) as { content: string } | undefined;
    if (!batch || !item) throw new CaseLogError('未找到该批次中的日志事项', 404);
    const existing = db.prepare('SELECT case_id FROM case_logs WHERE daily_item_id = ?').get(itemId) as { case_id: string | null } | undefined;
    if (existing) {
      if (existing.case_id === null) throw new CaseLogError('该事项已记为未委托事项并计入团队待办，不能再归入案件', 409);
      if (existing.case_id !== caseId) throw new CaseLogError('该事项已记录到另一案件', 409);
    } else {
      const target = requireRegisteredCase(db, caseId);
      insertDailyLog(db, itemId, target, batch.log_date, item.content, new Date().toISOString(), batch.author_id && batch.author_name ? { id: batch.author_id, name: batch.author_name } : null);
    }
    return toBatch(db, batch);
  });
}

const TEAM_TODO_CONTENT_MAX_LENGTH = 4000;
const pendingUnengagedAssignments = new Map<string, Promise<DailyCaseLogBatch>>();

/** 未委托事项的待办记录人与负责人都沿用团队待办的当前记录人，与工作台署名名册互不混用。 */
async function requireTeamTodoOperator(): Promise<string> {
  const config = await getTeamTodoConfig();
  if (!config.todoRoot || !config.workLogRoot) {
    throw new CaseLogError('未委托事项需要计入团队待办，请先在「团队待办 → 待办设置」中配置共享目录', 400);
  }
  if (!config.currentOperatorPersonKey) {
    throw new CaseLogError('未委托事项需要计入团队待办，请先在「团队待办 → 待办设置」中选择当前记录人', 400);
  }
  return config.currentOperatorPersonKey;
}

async function createUnengagedTeamTodo(itemId: string, content: string, operatorPersonKey: string): Promise<void> {
  try {
    await createTeamTodo({
      content: Array.from(content.trim()).slice(0, TEAM_TODO_CONTENT_MAX_LENGTH).join(''),
      recordedByPersonKey: operatorPersonKey,
      assigneePersonKey: operatorPersonKey,
      operationId: `daily-log-${itemId}`,
      source: 'workbench'
    });
  } catch (error) {
    const typed = error as Error & { statusCode?: number };
    const statusCode = typed.statusCode === 404 || typed.statusCode === 409 || typed.statusCode === 503 ? typed.statusCode : 400;
    throw new CaseLogError(`未委托事项计入团队待办失败：${typed.message || String(error)}`, statusCode);
  }
}

function assignUnengagedDailyCaseLog(batchId: string, itemId: string): Promise<DailyCaseLogBatch> {
  const pending = pendingUnengagedAssignments.get(itemId);
  if (pending) return pending;
  const result = doAssignUnengagedDailyCaseLog(batchId, itemId);
  pendingUnengagedAssignments.set(itemId, result);
  return result.finally(() => {
    if (pendingUnengagedAssignments.get(itemId) === result) pendingUnengagedAssignments.delete(itemId);
  });
}

async function doAssignUnengagedDailyCaseLog(batchId: string, itemId: string): Promise<DailyCaseLogBatch> {
  const db = getDb();
  const batch = db.prepare('SELECT * FROM daily_case_log_batches WHERE id = ?').get(batchId) as BatchRow | undefined;
  const item = db.prepare('SELECT content FROM daily_case_log_items WHERE batch_id = ? AND id = ?').get(batchId, itemId) as { content: string } | undefined;
  if (!batch || !item) throw new CaseLogError('未找到该批次中的日志事项', 404);
  const existing = db.prepare('SELECT case_id FROM case_logs WHERE daily_item_id = ?').get(itemId) as { case_id: string | null } | undefined;
  if (existing) {
    if (existing.case_id !== null) throw new CaseLogError('该事项已记录到案件，不能再记为未委托', 409);
    return toBatch(db, batch);
  }
  // 先建团队待办再写日志：待办按 operationId 幂等，若日志写入失败，重试会复用
  // 同一条待办；反过来先写日志就无法在待办失败时向用户报错重试。
  const operator = await requireTeamTodoOperator();
  await createUnengagedTeamTodo(itemId, item.content, operator);
  if (getDb() !== db) throw new CaseLogError('台账存储已切换，请重试', 409);
  return writeTransaction(db, () => {
    const raced = db.prepare('SELECT case_id FROM case_logs WHERE daily_item_id = ?').get(itemId) as { case_id: string | null } | undefined;
    if (raced) {
      if (raced.case_id !== null) throw new CaseLogError('该事项已记录到案件，不能再记为未委托', 409);
    } else {
      insertDailyLog(db, itemId, null, batch.log_date, item.content, new Date().toISOString(), batch.author_id && batch.author_name ? { id: batch.author_id, name: batch.author_name } : null);
    }
    return toBatch(db, batch);
  });
}

export function cancelDailyCaseLogItem(input: { batchId: string; itemId: string }): { ok: true; batchId: string; itemId: string; removedBatch: boolean } {
  if (!input || typeof input !== 'object') throw new CaseLogError('请选择需要撤销的待归口记录');
  const { batchId, itemId } = input;
  requireId(batchId);
  requireId(itemId);
  if (pendingUnengagedAssignments.has(itemId)) throw new CaseLogError('该事项正在记入团队待办，请等待完成后再处理', 409);
  const db = getDb();
  return writeTransaction(db, () => {
    const batch = db.prepare('SELECT id FROM daily_case_log_batches WHERE id = ?').get(batchId) as { id: string } | undefined;
    const item = db.prepare(`SELECT i.id, COALESCE(l.id,r.log_id) AS log_id FROM daily_case_log_items i
      LEFT JOIN case_logs l ON l.daily_item_id = i.id
      LEFT JOIN remote_daily_item_receipts r ON r.local_item_id=i.id AND r.state='committed'
      WHERE i.batch_id = ? AND i.id = ?`).get(batchId, itemId) as { id: string; log_id: string | null } | undefined;
    if (!batch || !item) throw new CaseLogError('未找到该批次中的待归口记录', 404);
    if (item.log_id) throw new CaseLogError('该事项已经归口，不能作为待归口记录撤销', 409);
    db.prepare('DELETE FROM daily_case_log_items WHERE id = ?').run(itemId);
    const removedBatch = db.prepare('SELECT COUNT(*) AS n FROM daily_case_log_items WHERE batch_id = ?').get(batchId)?.n === 0;
    if (removedBatch) db.prepare('DELETE FROM daily_case_log_batches WHERE id = ?').run(batchId);
    return { ok: true as const, batchId, itemId, removedBatch };
  });
}
