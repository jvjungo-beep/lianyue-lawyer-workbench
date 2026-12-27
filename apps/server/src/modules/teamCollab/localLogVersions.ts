import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CaseLogVersion } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { ensureCollabLocalSchema } from './localStore.js';
import { assertLogNotTakenOverByV2 } from './logAuthorityV2.js';

export class LocalLogVersionError extends Error {
  constructor(message: string, readonly statusCode = 409, readonly code = 'LOCAL_LOG_VERSION_ERROR') {
    super(message);
    this.name = 'LocalLogVersionError';
  }
}

interface LocalLogRow {
  id: string;
  case_id: string | null;
  case_name: string;
  log_date: string;
  content: string;
  author_id: string | null;
  author_name: string | null;
  source_deadline_id?: string | null;
  daily_item_id?: string | null;
  created_at: string;
  local_deleted_revision?: number | null;
}

interface VersionRow {
  log_id: string;
  revision: number;
  owner_key: string;
  case_id: string | null;
  operation_id: string;
  log_date: string;
  content: string;
  deleted: number;
  actor_key: string;
  source_revision: number | null;
  reason: string | null;
  created_at: string;
  digest: string;
  daily_item_id?: string | null;
  source_deadline_id?: string | null;
}

function requireRow(db: DatabaseSync, logId: string): LocalLogRow {
  const row = db.prepare('SELECT * FROM case_logs WHERE id=?').get(logId) as LocalLogRow | undefined;
  if (!row) throw new LocalLogVersionError('未找到该工作日志', 404, 'NOT_FOUND');
  return row;
}

function versionFromRow(row: VersionRow): CaseLogVersion {
  return {
    logId: row.log_id,
    revision: Number(row.revision),
    date: row.log_date,
    content: row.content,
    deleted: Boolean(row.deleted),
    caseId: row.case_id,
    caseName: '',
    authorId: null,
    authorName: null,
    actorMemberUuid: row.actor_key,
    operationId: row.operation_id,
    ...(row.source_revision !== null ? { sourceRevision: Number(row.source_revision) } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    createdAt: row.created_at,
    digest: row.digest
  };
}

function versionDigest(input: {
  logId: string; revision: number; date: string; content: string; deleted: boolean;
  caseId: string | null; actorKey: string; sourceRevision?: number | null;
}): string {
  return digestCollabContent({
    protocol: 1,
    logId: input.logId,
    revision: input.revision,
    date: input.date,
    content: input.content,
    deleted: input.deleted,
    caseId: input.caseId,
    actorKey: input.actorKey,
    sourceRevision: input.sourceRevision ?? null
  });
}

function appendVersion(
  db: DatabaseSync,
  row: LocalLogRow,
  input: {
    ownerKey: string;
    operationId: string;
    revision: number;
    deleted: boolean;
    sourceRevision?: number | null;
    reason?: string;
    createdAt?: string;
    content?: string;
    date?: string;
  }
): CaseLogVersion {
  const date = input.date ?? row.log_date;
  const content = input.content ?? row.content;
  const createdAt = input.createdAt || new Date().toISOString();
  const digest = versionDigest({
    logId: row.id, revision: input.revision, date, content, deleted: input.deleted,
    caseId: row.case_id, actorKey: input.ownerKey, sourceRevision: input.sourceRevision
  });
  const existingOperation = db.prepare('SELECT * FROM local_log_versions WHERE operation_id=?')
    .get(input.operationId) as VersionRow | undefined;
  if (existingOperation) {
    if (existingOperation.log_id !== row.id || existingOperation.digest !== digest) {
      throw new LocalLogVersionError('同一操作号已用于不同日志版本', 409, 'IDEMPOTENCY_MISMATCH');
    }
    return versionFromRow(existingOperation);
  }
  db.prepare(`INSERT INTO local_log_versions
    (log_id,revision,owner_key,case_id,operation_id,log_date,content,deleted,actor_key,source_revision,reason,created_at,digest)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(row.id, input.revision, input.ownerKey, row.case_id, input.operationId, date, content,
      input.deleted ? 1 : 0, input.ownerKey, input.sourceRevision ?? null, input.reason ?? null, createdAt, digest);
  const now = new Date().toISOString();
  const receipt = {
    operationId: input.operationId,
    logId: row.id,
    revision: input.revision,
    state: 'committed',
    scope: 'private',
    committedAt: now
  };
  db.prepare('INSERT INTO local_log_receipts(operation_id,log_id,revision,receipt_json,created_at) VALUES (?,?,?,?,?)')
    .run(input.operationId, row.id, input.revision, JSON.stringify(receipt), now);
  return {
    logId: row.id,
    revision: input.revision,
    date,
    content,
    deleted: input.deleted,
    caseId: row.case_id,
    caseName: row.case_name,
    authorId: row.author_id,
    authorName: row.author_name,
    actorMemberUuid: input.ownerKey,
    operationId: input.operationId,
    ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
    createdAt,
    digest
  };
}

export function currentLocalLogRevision(db: DatabaseSync, logId: string): number {
  ensureCollabLocalSchema(db);
  const row = db.prepare('SELECT MAX(revision) AS revision FROM local_log_versions WHERE log_id=?').get(logId) as { revision: number | null };
  return Number(row.revision || 0);
}

export function ensureLocalLogBaselineInTx(db: DatabaseSync, logId: string, ownerKey: string): CaseLogVersion {
  ensureCollabLocalSchema(db);
  const existing = db.prepare('SELECT * FROM local_log_versions WHERE log_id=? ORDER BY revision LIMIT 1')
    .get(logId) as VersionRow | undefined;
  if (existing) return versionFromRow(existing);
  const row = requireRow(db, logId);
  return appendVersion(db, row, {
    ownerKey,
    operationId: `baseline-v1:${logId}`,
    revision: 1,
    deleted: false,
    reason: '既有日志当前行基线；此前历史不存在，不做推造',
    createdAt: row.created_at
  });
}

export function recordNewLocalLogInTx(db: DatabaseSync, logId: string, ownerKey: string, operationId: string): CaseLogVersion {
  ensureCollabLocalSchema(db);
  const row = requireRow(db, logId);
  return appendVersion(db, row, { ownerKey, operationId, revision: 1, deleted: false, createdAt: row.created_at });
}

export function recordUpdatedLocalLogInTx(
  db: DatabaseSync,
  logId: string,
  ownerKey: string,
  operationId: string,
  expectedRevision?: number
): CaseLogVersion {
  ensureCollabLocalSchema(db);
  const baseline = ensureLocalLogBaselineInTx(db, logId, ownerKey);
  const currentRevision = currentLocalLogRevision(db, logId);
  if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
    throw new LocalLogVersionError('该日志已被修改，请对照最新版后再保存', 409, 'REVISION_CONFLICT');
  }
  const row = requireRow(db, logId);
  return appendVersion(db, row, {
    ownerKey, operationId, revision: currentRevision + 1, deleted: false,
    sourceRevision: baseline.revision === currentRevision ? null : undefined
  });
}

export function recordDeletedLocalLogInTx(
  db: DatabaseSync,
  logId: string,
  ownerKey: string,
  operationId: string,
  expectedRevision?: number
): CaseLogVersion {
  ensureCollabLocalSchema(db);
  ensureLocalLogBaselineInTx(db, logId, ownerKey);
  const currentRevision = currentLocalLogRevision(db, logId);
  if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
    throw new LocalLogVersionError('删除前日志版本已变化，请重新确认', 409, 'REVISION_CONFLICT');
  }
  const row = requireRow(db, logId);
  const version = appendVersion(db, row, {
    ownerKey, operationId, revision: currentRevision + 1, deleted: true,
    sourceRevision: currentRevision, reason: '用户二次确认删除'
  });
  db.prepare('UPDATE case_logs SET local_deleted_revision=? WHERE id=?').run(version.revision, logId);
  return version;
}

export function listLocalLogVersions(db: DatabaseSync, caseId: string | null, logId: string): CaseLogVersion[] {
  ensureCollabLocalSchema(db);
  const row = requireRow(db, logId);
  if (row.case_id !== caseId) throw new LocalLogVersionError('日志不属于当前案件', 403, 'CASE_SCOPE_VIOLATION');
  const versions = db.prepare('SELECT * FROM local_log_versions WHERE log_id=? ORDER BY revision DESC').all(logId) as unknown as VersionRow[];
  return versions.map(item => ({
    ...versionFromRow(item), caseName: row.case_name, authorId: row.author_id, authorName: row.author_name
  }));
}

export function listDeletedLocalLogs(db: DatabaseSync, caseId: string | null): CaseLogVersion[] {
  ensureCollabLocalSchema(db);
  const rows = db.prepare(`SELECT v.* FROM local_log_versions v
    JOIN case_logs l ON l.id=v.log_id
    WHERE v.deleted=1 AND l.local_deleted_revision=v.revision AND (l.case_id IS ? OR l.case_id=?)
    ORDER BY v.created_at DESC,v.log_id`).all(caseId, caseId) as unknown as VersionRow[];
  return rows.map(item => {
    const log = requireRow(db, item.log_id);
    return { ...versionFromRow(item), caseName: log.case_name, authorId: log.author_id, authorName: log.author_name };
  });
}

export function restoreLocalLogVersionInTx(
  db: DatabaseSync,
  caseId: string | null,
  logId: string,
  input: {
    ownerKey: string; operationId: string; sourceRevision: number; expectedRevision: number; reason: string
  }
): CaseLogVersion {
  ensureCollabLocalSchema(db);
  assertLogNotTakenOverByV2(db, logId, caseId);
  if (!input.reason.trim()) throw new LocalLogVersionError('回退原因不能为空', 400, 'INVALID_INPUT');
  const row = requireRow(db, logId);
  if (row.case_id !== caseId) throw new LocalLogVersionError('日志不属于当前案件', 403, 'CASE_SCOPE_VIOLATION');
  const currentRevision = currentLocalLogRevision(db, logId);
  if (currentRevision !== input.expectedRevision) {
    throw new LocalLogVersionError('回退期间日志已变化，请重新核对', 409, 'REVISION_CONFLICT');
  }
  const source = db.prepare('SELECT * FROM local_log_versions WHERE log_id=? AND revision=?')
    .get(logId, input.sourceRevision) as VersionRow | undefined;
  if (!source || source.deleted) throw new LocalLogVersionError('来源版本不存在或属于删除标记', 410, 'SOURCE_VERSION_UNAVAILABLE');
  const nextContent = source.content;
  const nextDate = source.log_date;
  if (!row.local_deleted_revision && row.content === nextContent && row.log_date === nextDate) {
    throw new LocalLogVersionError('当前内容已与来源版本一致，无需回退', 409, 'NO_CHANGE');
  }
  db.prepare('UPDATE case_logs SET log_date=?,content=?,local_deleted_revision=NULL WHERE id=?')
    .run(nextDate, nextContent, logId);
  const updated = requireRow(db, logId);
  return appendVersion(db, updated, {
    ownerKey: input.ownerKey,
    operationId: input.operationId,
    revision: currentRevision + 1,
    deleted: false,
    sourceRevision: input.sourceRevision,
    reason: input.reason,
    date: nextDate,
    content: nextContent
  });
}

export function newLocalLogOperationId(): string {
  return randomUUID();
}
