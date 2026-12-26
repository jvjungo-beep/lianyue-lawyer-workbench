import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CollabOperationState,
  CollabScope,
  LocalLogDraft,
  RemotePendingOperation
} from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { createConsistentSqliteBackup } from '../../dbMigrations.js';

let schemaDatabases = new WeakSet<DatabaseSync>();

export function ensureCollabLocalSchema(db: DatabaseSync, options: { skipBackup?: boolean } = {}): void {
  if (schemaDatabases.has(db)) return;
  const mainFile = (db.prepare('PRAGMA database_list').all() as Array<{ name?: string; file?: string }>)
    .find((row) => row.name === 'main')?.file || '';
  const preTables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>)
    .map((row) => row.name);
  const preColumns = (name: string) => preTables.includes(name)
    ? (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map((row) => row.name)
    : [];
  const preCrossCols = preColumns('collab_cross_system_operations');
  const preCaseLogCols = preColumns('case_logs');
  const collabTables = [
    'local_log_drafts', 'remote_pending_operations', 'remote_sync_state', 'remote_sync_events',
    'remote_log_cache', 'remote_todo_cache', 'remote_daily_item_receipts', 'local_log_versions',
    'local_log_receipts', 'collab_jobs', 'collab_confirmations', 'collab_cross_system_operations',
    'collab_cross_system_receipts'
  ];
  const missingCollabTable = collabTables.some((name) => !preTables.includes(name));
  const missingCrossCols = preCrossCols.length > 0
    && ['case_id', 'deadline_id', 'author_id', 'intent', 'workspace_key'].some((name) => !preCrossCols.includes(name));
  const missingCaseLogDeleteCol = preCaseLogCols.length > 0 && !preCaseLogCols.includes('local_deleted_revision');
  const willMigrate = missingCollabTable || missingCrossCols || missingCaseLogDeleteCol;
  // 在任何 DDL/ALTER 之前，按真实数据库路径判定并生成可回读备份；备份失败即中止结构升级。
  if (willMigrate && !options.skipBackup && mainFile && mainFile !== ':memory:') {
    const hasExistingData = preTables.filter((name) => name !== 'schema_migrations').some((name) => {
      try {
        const quoted = `"${name.replace(/"/g, '""')}"`;
        return Boolean(db.prepare(`SELECT 1 FROM ${quoted} LIMIT 1`).get());
      } catch {
        return false;
      }
    });
    if (hasExistingData) {
      try {
        createConsistentSqliteBackup(db, mainFile);
      } catch (error) {
        throw new Error(`协作表结构升级前备份失败，已中止变更：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const ownsTransaction = !(db as unknown as { isTransaction?: boolean }).isTransaction;
  if (ownsTransaction) db.exec('BEGIN IMMEDIATE');
  try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_log_drafts (
      draft_id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      scope TEXT NOT NULL CHECK(scope IN ('private','team')),
      case_id TEXT,
      log_id TEXT,
      base_revision INTEGER,
      log_date TEXT NOT NULL,
      content TEXT NOT NULL,
      version INTEGER NOT NULL CHECK(version >= 1),
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_local_log_drafts_owner_case
      ON local_log_drafts(owner_key, scope, case_id, log_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS remote_pending_operations (
      operation_id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      action TEXT NOT NULL,
      target_id TEXT,
      request_json TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','sent','unknown','committed','rejected','conflict')),
      receipt_json TEXT,
      error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_remote_pending_owner_state
      ON remote_pending_operations(owner_key, state, updated_at DESC);

    CREATE TABLE IF NOT EXISTS remote_sync_state (
      instance_key TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      member_uuid TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      authz_version INTEGER NOT NULL,
      cursor TEXT,
      watermark INTEGER NOT NULL DEFAULT 0,
      last_synced_at TEXT,
      last_authorized_at TEXT,
      token_expires_at TEXT,
      degraded INTEGER NOT NULL DEFAULT 0,
      message TEXT
    );
    CREATE TABLE IF NOT EXISTS remote_sync_events (
      workspace_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      transaction_id TEXT NOT NULL,
      transaction_index INTEGER NOT NULL,
      transaction_count INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      digest TEXT NOT NULL,
      PRIMARY KEY(workspace_id, event_id),
      UNIQUE(workspace_id, seq)
    );
    CREATE TABLE IF NOT EXISTS remote_log_cache (
      workspace_id TEXT NOT NULL,
      member_uuid TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      authz_version INTEGER NOT NULL,
      log_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      deleted INTEGER NOT NULL,
      last_seq INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      digest TEXT NOT NULL,
      PRIMARY KEY(workspace_id, member_uuid, epoch, authz_version, log_id)
    );
    CREATE TABLE IF NOT EXISTS remote_todo_cache (
      workspace_id TEXT NOT NULL,
      member_uuid TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      authz_version INTEGER NOT NULL,
      todo_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      digest TEXT NOT NULL,
      last_seq INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, member_uuid, epoch, authz_version, todo_id)
    );

    CREATE TABLE IF NOT EXISTS remote_daily_item_receipts (
      local_item_id TEXT PRIMARY KEY,
      local_batch_id TEXT NOT NULL,
      central_batch_id TEXT NOT NULL,
      local_case_id TEXT,
      case_name TEXT NOT NULL,
      log_id TEXT NOT NULL,
      todo_id TEXT,
      state TEXT NOT NULL CHECK(state IN ('pending','committed','unknown','rejected')),
      operation_id TEXT NOT NULL UNIQUE,
      receipt_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_remote_daily_receipts_batch ON remote_daily_item_receipts(local_batch_id,state);

    CREATE TABLE IF NOT EXISTS local_log_versions (
      log_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      owner_key TEXT NOT NULL,
      case_id TEXT,
      operation_id TEXT NOT NULL UNIQUE,
      log_date TEXT NOT NULL,
      content TEXT NOT NULL,
      deleted INTEGER NOT NULL,
      actor_key TEXT NOT NULL,
      source_revision INTEGER,
      reason TEXT,
      created_at TEXT NOT NULL,
      digest TEXT NOT NULL,
      PRIMARY KEY(log_id, revision)
    );
    CREATE INDEX IF NOT EXISTS idx_local_log_versions_case
      ON local_log_versions(owner_key, case_id, log_id, revision);
    CREATE TABLE IF NOT EXISTS local_log_receipts (
      operation_id TEXT PRIMARY KEY,
      log_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      receipt_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collab_jobs (
      job_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL UNIQUE,
      owner_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      state TEXT NOT NULL,
      result_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_collab_jobs_owner ON collab_jobs(owner_key, kind, updated_at DESC);
    CREATE TABLE IF NOT EXISTS collab_confirmations (
      confirmation_id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collab_cross_system_operations (
      batch_operation_id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      request_json TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      case_id TEXT,
      deadline_id TEXT,
      author_id TEXT,
      intent TEXT,
      workspace_key TEXT
    );
    CREATE TABLE IF NOT EXISTS collab_cross_system_receipts (
      batch_operation_id TEXT NOT NULL,
      step_key TEXT NOT NULL,
      operation_id TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL,
      request_json TEXT NOT NULL,
      receipt_json TEXT,
      error TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(batch_operation_id, step_key),
      FOREIGN KEY(batch_operation_id) REFERENCES collab_cross_system_operations(batch_operation_id)
    );
  `);
  const crossOpsColumns = db.prepare('PRAGMA table_info(collab_cross_system_operations)').all() as Array<{ name: string }>;
  for (const [column, type] of [
    ['case_id', 'TEXT'], ['deadline_id', 'TEXT'], ['author_id', 'TEXT'], ['intent', 'TEXT'], ['workspace_key', 'TEXT']
  ] as const) {
    if (!crossOpsColumns.some((item) => item.name === column)) {
      db.exec(`ALTER TABLE collab_cross_system_operations ADD COLUMN ${column} ${type}`);
    }
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cross_ops_source
    ON collab_cross_system_operations(case_id, deadline_id, intent, workspace_key)`);
  // 迁移存量行：从 request_json 回填索引列；远程行保留原 owner_key 到 workspace_key，
  // 否则历史远程默认转换永远无法按 remote:<workspace>:<member> 命中。
  const rows = db.prepare('SELECT batch_operation_id, owner_key, request_json FROM collab_cross_system_operations WHERE case_id IS NULL')
    .all() as Array<{ batch_operation_id: string; owner_key: string; request_json: string }>;
  if (rows.length > 0) {
    const update = db.prepare(`UPDATE collab_cross_system_operations
      SET case_id=?, deadline_id=?, author_id=?, intent=?, workspace_key=? WHERE batch_operation_id=?`);
    for (const row of rows) {
      try {
        const req = JSON.parse(row.request_json) as {
          caseId?: string; deadlineId?: string; authorId?: string | null; intent?: string; workspaceKey?: string;
        };
        if (!req || typeof req.caseId !== 'string' || typeof req.deadlineId !== 'string') continue;
        const owner = typeof row.owner_key === 'string' ? row.owner_key : '';
        const workspaceKey = req.workspaceKey
          || (owner.startsWith('remote:')
            ? owner
            : 'local');
        update.run(
          req.caseId, req.deadlineId, req.authorId ?? null,
          req.intent === 'new' ? 'new' : 'default',
          workspaceKey,
          row.batch_operation_id
        );
      } catch { /* leave unindexed malformed legacy row */ }
    }
  }
  const caseLogTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='case_logs'").get();
  if (caseLogTable) {
    const columns = db.prepare('PRAGMA table_info(case_logs)').all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === 'local_deleted_revision')) {
      db.exec('ALTER TABLE case_logs ADD COLUMN local_deleted_revision INTEGER');
    }
  }
  if (ownsTransaction) db.exec('COMMIT');
  schemaDatabases.add(db);
  } catch (error) {
    if (ownsTransaction) {
      try { db.exec('ROLLBACK'); } catch { /* rollback failure keeps original error */ }
    }
    throw error;
  }
}

/** 仅供隔离测试关闭最后一个数据库连接后使用，避免跨临时库复用建表标记。 */
export function resetCollabLocalSchemaForTest(): void {
  schemaDatabases = new WeakSet<DatabaseSync>();
}

export function writeCollabLocalTransaction<T>(db: DatabaseSync, write: () => T): T {
  ensureCollabLocalSchema(db);
  db.exec('PRAGMA synchronous=FULL');
  const synchronous = db.prepare('PRAGMA synchronous').get() as { synchronous?: number } | undefined;
  if (Number(synchronous?.synchronous) !== 2) throw new Error('本机协作写入无法确认 SQLite synchronous=FULL');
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

interface DraftRow {
  draft_id: string;
  owner_key: string;
  scope: CollabScope;
  case_id: string | null;
  log_id: string | null;
  base_revision: number | null;
  log_date: string;
  content: string;
  version: number;
  updated_at: string;
}

function draftFromRow(row: DraftRow): LocalLogDraft {
  return {
    draftId: row.draft_id,
    ownerKey: row.owner_key,
    scope: row.scope,
    caseId: row.case_id,
    ...(row.log_id ? { logId: row.log_id } : {}),
    ...(row.base_revision !== null ? { baseRevision: Number(row.base_revision) } : {}),
    date: row.log_date,
    content: row.content,
    version: Number(row.version),
    updatedAt: row.updated_at
  };
}

export function saveLocalLogDraft(
  db: DatabaseSync,
  input: Omit<LocalLogDraft, 'version' | 'updatedAt'> & { expectedVersion?: number; now?: string }
): LocalLogDraft {
  if (!input.draftId || !input.ownerKey || !input.content.trim()) throw new Error('草稿标识、归属人和正文不能为空');
  return writeCollabLocalTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM local_log_drafts WHERE draft_id=?').get(input.draftId) as DraftRow | undefined;
    if (existing && existing.owner_key !== input.ownerKey) throw new Error('不能改写其他成员草稿');
    if (existing && input.expectedVersion !== undefined && Number(existing.version) !== input.expectedVersion) {
      throw new Error('草稿已在其他窗口更新，请先核对');
    }
    const next: LocalLogDraft = {
      ...input,
      version: existing ? Number(existing.version) + 1 : 1,
      updatedAt: input.now || new Date().toISOString()
    };
    db.prepare(`INSERT INTO local_log_drafts
      (draft_id,owner_key,scope,case_id,log_id,base_revision,log_date,content,version,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(draft_id) DO UPDATE SET log_date=excluded.log_date,content=excluded.content,
        base_revision=excluded.base_revision,version=excluded.version,updated_at=excluded.updated_at`)
      .run(next.draftId, next.ownerKey, next.scope, next.caseId, next.logId ?? null,
        next.baseRevision ?? null, next.date, next.content, next.version, next.updatedAt);
    return next;
  });
}

export function getLocalLogDraft(db: DatabaseSync, draftId: string, ownerKey: string): LocalLogDraft | null {
  ensureCollabLocalSchema(db);
  const row = db.prepare('SELECT * FROM local_log_drafts WHERE draft_id=? AND owner_key=?').get(draftId, ownerKey) as DraftRow | undefined;
  return row ? draftFromRow(row) : null;
}

export function listLocalLogDrafts(db: DatabaseSync, ownerKey: string, caseId?: string | null): LocalLogDraft[] {
  ensureCollabLocalSchema(db);
  const rows = caseId === undefined
    ? db.prepare('SELECT * FROM local_log_drafts WHERE owner_key=? ORDER BY updated_at DESC').all(ownerKey)
    : db.prepare(`SELECT * FROM local_log_drafts WHERE owner_key=? AND (case_id IS ? OR case_id=?) ORDER BY updated_at DESC`)
      .all(ownerKey, caseId, caseId);
  return (rows as unknown as DraftRow[]).map(draftFromRow);
}

/** 仅在用户明确丢弃草稿或已核实提交回执后由调用方执行。 */
export function discardLocalLogDraft(db: DatabaseSync, draftId: string, ownerKey: string, expectedVersion: number): boolean {
  return writeCollabLocalTransaction(db, () => {
    const result = db.prepare('DELETE FROM local_log_drafts WHERE draft_id=? AND owner_key=? AND version=?')
      .run(draftId, ownerKey, expectedVersion);
    return Number(result.changes) === 1;
  });
}

export function discardSubmittedLocalLogDraft(
  db: DatabaseSync,
  draftId: string,
  ownerKey: string,
  expectedVersion: number,
  operationId: string
): boolean {
  return writeCollabLocalTransaction(db, () => {
    const draft = db.prepare('SELECT * FROM local_log_drafts WHERE draft_id=? AND owner_key=?')
      .get(draftId, ownerKey) as DraftRow | undefined;
    if (!draft || Number(draft.version) !== expectedVersion) return false;
    const committedVersion = db.prepare(`SELECT v.log_date,v.content FROM local_log_receipts r
      JOIN local_log_versions v ON v.log_id=r.log_id AND v.revision=r.revision
      WHERE r.operation_id=?`).get(operationId) as { log_date: string; content: string } | undefined;
    const remote = db.prepare(`SELECT request_json,receipt_json FROM remote_pending_operations
      WHERE operation_id=? AND owner_key=? AND state='committed'`).get(operationId, ownerKey) as
      { request_json: string; receipt_json: string | null } | undefined;
    const remoteRequest = remote ? JSON.parse(remote.request_json) as { content?: string; logDate?: string; date?: string } : undefined;
    const dailyTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='daily_case_log_batches'").get();
    const daily = dailyTable
      ? db.prepare('SELECT log_date,original_text FROM daily_case_log_batches WHERE operation_id=?').get(operationId) as
        { log_date: string; original_text: string } | undefined : undefined;
    const matches = committedVersion
      ? committedVersion.log_date === draft.log_date && committedVersion.content === draft.content
      : Boolean(remote?.receipt_json && remoteRequest?.content === draft.content
        && (remoteRequest.logDate || remoteRequest.date) === draft.log_date)
        || Boolean(daily && daily.log_date === draft.log_date && daily.original_text === draft.content);
    if (!matches) throw new Error('草稿清理缺少与原文一致的已提交回执，拒绝删除');
    db.prepare('DELETE FROM local_log_drafts WHERE draft_id=? AND owner_key=? AND version=?')
      .run(draftId, ownerKey, expectedVersion);
    return true;
  });
}

interface PendingRow {
  operation_id: string;
  owner_key: string;
  workspace_id: string;
  epoch: number;
  action: string;
  target_id: string | null;
  request_json: string;
  request_fingerprint: string;
  state: RemotePendingOperation['state'];
  receipt_json: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

function pendingFromRow(row: PendingRow): RemotePendingOperation {
  return {
    operationId: row.operation_id,
    ownerKey: row.owner_key,
    workspaceId: row.workspace_id,
    epoch: Number(row.epoch),
    action: row.action,
    ...(row.target_id ? { targetId: row.target_id } : {}),
    requestJson: row.request_json,
    requestFingerprint: row.request_fingerprint,
    state: row.state,
    ...(row.receipt_json ? { receiptJson: row.receipt_json } : {}),
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function persistRemotePendingOperation(
  db: DatabaseSync,
  input: Omit<RemotePendingOperation, 'state' | 'createdAt' | 'updatedAt'> & { now?: string }
): RemotePendingOperation {
  return writeCollabLocalTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM remote_pending_operations WHERE operation_id=?')
      .get(input.operationId) as PendingRow | undefined;
    if (existing) {
      if (existing.request_fingerprint !== input.requestFingerprint || existing.owner_key !== input.ownerKey) {
        throw new Error('同一操作号已用于不同请求');
      }
      return pendingFromRow(existing);
    }
    const now = input.now || new Date().toISOString();
    const pending: RemotePendingOperation = {
      ...input, state: 'pending', createdAt: now, updatedAt: now
    };
    db.prepare(`INSERT INTO remote_pending_operations
      (operation_id,owner_key,workspace_id,epoch,action,target_id,request_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(pending.operationId, pending.ownerKey, pending.workspaceId, pending.epoch, pending.action,
        pending.targetId ?? null, pending.requestJson, pending.requestFingerprint, pending.state,
        pending.createdAt, pending.updatedAt);
    return pending;
  });
}

export function updateRemotePendingOperation(
  db: DatabaseSync,
  operationId: string,
  ownerKey: string,
  state: RemotePendingOperation['state'],
  details: { receiptJson?: string; errorCode?: string; now?: string } = {}
): RemotePendingOperation {
  return writeCollabLocalTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM remote_pending_operations WHERE operation_id=? AND owner_key=?')
      .get(operationId, ownerKey) as PendingRow | undefined;
    if (!existing) throw new Error('本机未找到该未决操作');
    const now = details.now || new Date().toISOString();
    db.prepare(`UPDATE remote_pending_operations SET state=?,receipt_json=COALESCE(?,receipt_json),
      error_code=COALESCE(?,error_code),updated_at=? WHERE operation_id=? AND owner_key=?`)
      .run(state, details.receiptJson ?? null, details.errorCode ?? null, now, operationId, ownerKey);
    return pendingFromRow(db.prepare('SELECT * FROM remote_pending_operations WHERE operation_id=?').get(operationId) as unknown as PendingRow);
  });
}

export function getRemotePendingOperation(db: DatabaseSync, operationId: string, ownerKey: string): RemotePendingOperation | null {
  ensureCollabLocalSchema(db);
  const row = db.prepare('SELECT * FROM remote_pending_operations WHERE operation_id=? AND owner_key=?')
    .get(operationId, ownerKey) as PendingRow | undefined;
  return row ? pendingFromRow(row) : null;
}

export function listRemotePendingOperations(db: DatabaseSync, ownerKey: string): RemotePendingOperation[] {
  ensureCollabLocalSchema(db);
  const rows = db.prepare(`SELECT * FROM remote_pending_operations WHERE owner_key=?
    ORDER BY CASE state WHEN 'unknown' THEN 0 WHEN 'sent' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END, updated_at DESC`).all(ownerKey);
  return (rows as unknown as PendingRow[]).map(pendingFromRow);
}

export function createCollabJob(
  db: DatabaseSync,
  input: { jobId?: string; operationId: string; ownerKey: string; kind: string; plan: unknown; now?: string }
): { jobId: string; state: string; reused: boolean } {
  return writeCollabLocalTransaction(db, () => {
    const fingerprint = digestCollabContent(input.plan);
    const existing = db.prepare('SELECT * FROM collab_jobs WHERE operation_id=?').get(input.operationId) as
      { job_id: string; owner_key: string; request_fingerprint: string; state: string } | undefined;
    if (existing) {
      if (existing.owner_key !== input.ownerKey || existing.request_fingerprint !== fingerprint) {
        throw new Error('同一任务操作号已用于不同范围或内容');
      }
      return { jobId: existing.job_id, state: existing.state, reused: true };
    }
    const jobId = input.jobId || randomUUID();
    const now = input.now || new Date().toISOString();
    db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?, 'queued',?,?)`)
      .run(jobId, input.operationId, input.ownerKey, input.kind, JSON.stringify(input.plan), fingerprint, now, now);
    return { jobId, state: 'queued', reused: false };
  });
}

export function operationStateFromLocal(row: RemotePendingOperation | null): CollabOperationState {
  if (!row) return 'unknown';
  if (row.state === 'committed') return 'committed';
  if (row.state === 'rejected') return 'rejected';
  if (row.state === 'sent') return 'processing';
  return 'unknown';
}
