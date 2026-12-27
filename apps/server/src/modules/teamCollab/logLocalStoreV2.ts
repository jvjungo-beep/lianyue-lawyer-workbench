import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  WORK_LOG_DEFAULT_FEATURE_FLAGS, WORK_LOG_FEATURE_FLAGS,
  type WorkLogAudienceV2, type WorkLogFeatureFlag, type WorkLogFeatureFlags,
  type WorkLogOutboxRecordV2, type WorkLogProfileInfo, type WorkLogV2Draft
} from '@litigation/shared';
import { createConsistentSqliteBackup } from '../../dbMigrations.js';

let schemaDatabasesV2 = new WeakSet<DatabaseSync>();

export class WorkLogV2Error extends Error {
  constructor(
    message: string,
    readonly statusCode: number = 400,
    readonly code: string = 'WORKLOG_V2_ERROR',
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'WorkLogV2Error';
  }
}

const CIPHER_PREFIX = 'v2gcm';

export function encryptV2Field(key: Buffer, plaintext: string): string {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new WorkLogV2Error('本机密钥无效', 500, 'INVALID_LOCAL_KEY');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptV2Field(key: Buffer, encoded: string): string {
  const parts = encoded.split('.');
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) throw new WorkLogV2Error('本机密文格式损坏', 500, 'INVALID_CIPHERTEXT');
  try {
    const iv = Buffer.from(parts[1]!, 'base64url');
    const tag = Buffer.from(parts[2]!, 'base64url');
    const ciphertext = Buffer.from(parts[3]!, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('bad lengths');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new WorkLogV2Error('本机密文无法用当前分区密钥解密（密钥不匹配或数据损坏）', 500, 'KEY_MISMATCH');
  }
}

export function ensureLogLocalSchemaV2(db: DatabaseSync, options: { skipBackup?: boolean } = {}): void {
  if (schemaDatabasesV2.has(db)) return;
  const mainFile = (db.prepare('PRAGMA database_list').all() as Array<{ name?: string; file?: string }>)
    .find((row) => row.name === 'main')?.file || '';
  const preTables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>)
    .map((row) => row.name);
  const requiredTables = [
    'log_profiles_v2', 'log_case_links_v2', 'log_drafts_v2', 'log_outbox_v2', 'log_sync_v2',
    'log_projection_v2', 'log_sync_events_v2', 'log_sync_stage_v2', 'log_authority_v2',
    'case_log_authority_v2', 'workbench_v2_previews'
  ];
  const missing = requiredTables.some((name) => !preTables.includes(name));
  if (missing && !options.skipBackup && mainFile && mainFile !== ':memory:') {
    const hasExistingData = preTables.filter((name) => name !== 'schema_migrations').some((name) => {
      try {
        const quoted = `"${name.replace(/"/g, '""')}"`;
        return Boolean(db.prepare(`SELECT 1 FROM ${quoted} LIMIT 1`).get());
      } catch { return false; }
    });
    if (hasExistingData) {
      try {
        createConsistentSqliteBackup(db, mainFile);
      } catch (error) {
        throw new Error(`工作日志 V2 本机结构升级前备份失败，已中止变更：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const ownsTransaction = !(db as unknown as { isTransaction?: boolean }).isTransaction;
  if (ownsTransaction) db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS log_profiles_v2 (
        profile_id TEXT PRIMARY KEY,
        server_instance_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        member_uuid TEXT NOT NULL,
        device_id TEXT NOT NULL,
        account_ref TEXT NOT NULL DEFAULT '',
        space_kind TEXT NOT NULL CHECK(space_kind IN ('personal','team')),
        mode TEXT NOT NULL DEFAULT 'personal_sync' CHECK(mode IN ('local_only','personal_sync')),
        mapping_version INTEGER NOT NULL DEFAULT 1,
        confirmed_at TEXT,
        key_ref TEXT NOT NULL,
        feature_flags_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(server_instance_id, workspace_id, member_uuid, device_id)
      );
      CREATE TABLE IF NOT EXISTS log_case_links_v2 (
        profile_id TEXT NOT NULL,
        local_case_id TEXT NOT NULL,
        portable_case_id TEXT NOT NULL,
        mapping_version INTEGER NOT NULL DEFAULT 1,
        confirmed INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, local_case_id)
      );
      CREATE INDEX IF NOT EXISTS idx_log_case_links_v2_portable
        ON log_case_links_v2(profile_id, portable_case_id);
      CREATE TABLE IF NOT EXISTS log_drafts_v2 (
        profile_id TEXT NOT NULL,
        draft_id TEXT NOT NULL,
        case_id TEXT,
        portable_case_id TEXT,
        log_id TEXT,
        base_revision INTEGER,
        log_date TEXT NOT NULL,
        audience TEXT NOT NULL DEFAULT 'personal' CHECK(audience IN ('personal','team','channel')),
        client_visible INTEGER NOT NULL DEFAULT 0,
        operation_id TEXT,
        content_ciphertext TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version >= 1),
        updated_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, draft_id)
      );
      CREATE INDEX IF NOT EXISTS idx_log_drafts_v2_case
        ON log_drafts_v2(profile_id, case_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS log_outbox_v2 (
        profile_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        action TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        target_id TEXT,
        log_id TEXT,
        portable_case_id TEXT,
        expected_revision INTEGER,
        request_ciphertext TEXT NOT NULL,
        request_fingerprint TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued_local','sending','unknown','committed','rejected','conflict','not_found')),
        receipt_ciphertext TEXT,
        conflict_ciphertext TEXT,
        error_code TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        lease_until TEXT,
        sender_token TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, operation_id)
      );
      CREATE INDEX IF NOT EXISTS idx_log_outbox_v2_state
        ON log_outbox_v2(profile_id, state, updated_at DESC);
      CREATE TABLE IF NOT EXISTS log_sync_v2 (
        profile_id TEXT PRIMARY KEY,
        scope TEXT NOT NULL DEFAULT 'personal',
        epoch INTEGER,
        authz_version INTEGER,
        active_snapshot_id TEXT,
        applied_cursor TEXT,
        snapshot_watermark INTEGER NOT NULL DEFAULT 0,
        ack_watermark INTEGER NOT NULL DEFAULT 0,
        projection_digest TEXT,
        last_synced_at TEXT,
        last_authorized_at TEXT,
        read_until TEXT,
        credential_expires_at TEXT,
        clock_high_water INTEGER NOT NULL DEFAULT 0,
        degraded INTEGER NOT NULL DEFAULT 0,
        locked INTEGER NOT NULL DEFAULT 0,
        message TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS log_projection_v2 (
        profile_id TEXT NOT NULL,
        log_id TEXT NOT NULL,
        portable_case_id TEXT,
        log_date TEXT,
        revision INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        last_seq INTEGER NOT NULL,
        payload_ciphertext TEXT NOT NULL,
        snapshot_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, log_id)
      );
      CREATE INDEX IF NOT EXISTS idx_log_projection_v2_case
        ON log_projection_v2(profile_id, portable_case_id, log_date, log_id);
      CREATE TABLE IF NOT EXISTS log_sync_events_v2 (
        profile_id TEXT NOT NULL,
        snapshot_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        transaction_id TEXT NOT NULL,
        transaction_index INTEGER NOT NULL,
        transaction_count INTEGER NOT NULL,
        digest TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, snapshot_id, event_id),
        UNIQUE(profile_id, snapshot_id, seq)
      );
      CREATE TABLE IF NOT EXISTS log_sync_stage_v2 (
        profile_id TEXT NOT NULL,
        snapshot_id TEXT NOT NULL,
        object_id TEXT NOT NULL,
        portable_case_id TEXT,
        log_date TEXT,
        revision INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        last_seq INTEGER NOT NULL,
        ordinal INTEGER NOT NULL,
        payload_ciphertext TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, snapshot_id, object_id)
      );
      CREATE TABLE IF NOT EXISTS log_authority_v2 (
        profile_id TEXT NOT NULL,
        log_id TEXT NOT NULL,
        portable_case_id TEXT,
        authority TEXT NOT NULL CHECK(authority IN ('local_only','personal_sync','team_sync')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, log_id)
      );
      CREATE INDEX IF NOT EXISTS idx_log_authority_v2_log ON log_authority_v2(log_id);
      CREATE TABLE IF NOT EXISTS case_log_authority_v2 (
        profile_id TEXT NOT NULL,
        portable_case_id TEXT NOT NULL,
        authority TEXT NOT NULL CHECK(authority IN ('local_only','personal_sync','team_sync')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY(profile_id, portable_case_id)
      );
      CREATE TABLE IF NOT EXISTS workbench_v2_previews (
        preview_id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        profile_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_id TEXT NOT NULL,
        expected_revision INTEGER,
        payload_json TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL,
        session_hash TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_workbench_v2_previews_profile
        ON workbench_v2_previews(profile_id, action, target_id, created_at DESC);
    `);
    // P1-B：既有库增量补列，预览凭证绑定桌面启动票据换取的 HttpOnly 会话。
    const previewColumns = (db.prepare('PRAGMA table_info(workbench_v2_previews)').all() as Array<{ name: string }>).map((col) => col.name);
    if (!previewColumns.includes('session_hash')) {
      db.exec('ALTER TABLE workbench_v2_previews ADD COLUMN session_hash TEXT');
    }
    // 旧库增量补列：冲突时保存中央 409 current 加密快照，供前端三方对照。
    const outboxColumns = (db.prepare('PRAGMA table_info(log_outbox_v2)').all() as Array<{ name: string }>).map((col) => col.name);
    if (!outboxColumns.includes('conflict_ciphertext')) {
      db.exec('ALTER TABLE log_outbox_v2 ADD COLUMN conflict_ciphertext TEXT');
    }
    if (ownsTransaction) db.exec('COMMIT');
    schemaDatabasesV2.add(db);
  } catch (error) {
    if (ownsTransaction) { try { db.exec('ROLLBACK'); } catch { /* keep original */ } }
    throw error;
  }
}

export function resetLogLocalSchemaV2ForTest(): void {
  schemaDatabasesV2 = new WeakSet<DatabaseSync>();
}

export function writeLogLocalTransaction<T>(db: DatabaseSync, write: () => T): T {
  ensureLogLocalSchemaV2(db);
  db.exec('PRAGMA synchronous=FULL');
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

// ─── Profiles ────────────────────────────────────────────────────
interface ProfileRow {
  profile_id: string;
  server_instance_id: string;
  workspace_id: string;
  member_uuid: string;
  device_id: string;
  account_ref: string;
  space_kind: 'personal' | 'team';
  mode: 'local_only' | 'personal_sync';
  mapping_version: number;
  confirmed_at: string | null;
  key_ref: string;
  feature_flags_json: string;
  created_at: string;
  updated_at: string;
}

export function parseFeatureFlags(raw: string): WorkLogFeatureFlags {
  const flags = { ...WORK_LOG_DEFAULT_FEATURE_FLAGS };
  try {
    const parsed = JSON.parse(raw || '{}') as Partial<Record<WorkLogFeatureFlag, unknown>>;
    for (const flag of WORK_LOG_FEATURE_FLAGS) {
      if (typeof parsed[flag] === 'boolean') flags[flag] = parsed[flag] === true;
    }
  } catch { /* default closed */ }
  return flags;
}

function profilePublic(row: ProfileRow): WorkLogProfileInfo {
  return {
    profileId: row.profile_id,
    serverInstanceId: row.server_instance_id,
    workspaceId: row.workspace_id,
    memberUuid: row.member_uuid,
    deviceId: row.device_id,
    accountRef: row.account_ref,
    spaceKind: row.space_kind,
    mode: row.mode,
    mappingVersion: Number(row.mapping_version),
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    featureFlags: parseFeatureFlags(row.feature_flags_json)
  };
}

export function getProfileRowV2(db: DatabaseSync, profileId: string): ProfileRow | null {
  ensureLogLocalSchemaV2(db);
  return (db.prepare('SELECT * FROM log_profiles_v2 WHERE profile_id=?').get(profileId) as ProfileRow | undefined) ?? null;
}

export function getProfilePublicV2(db: DatabaseSync, profileId: string): WorkLogProfileInfo | null {
  const row = getProfileRowV2(db, profileId);
  return row ? profilePublic(row) : null;
}

export function listProfilePublicV2(db: DatabaseSync): WorkLogProfileInfo[] {
  ensureLogLocalSchemaV2(db);
  const rows = db.prepare('SELECT * FROM log_profiles_v2 ORDER BY created_at DESC').all() as unknown as ProfileRow[];
  return rows.map(profilePublic);
}

export function upsertProfileV2(db: DatabaseSync, input: {
  profileId: string;
  serverInstanceId: string;
  workspaceId: string;
  memberUuid: string;
  deviceId: string;
  accountRef: string;
  spaceKind: 'personal' | 'team';
  mode?: 'local_only' | 'personal_sync';
  keyRef: string;
  featureFlags?: WorkLogFeatureFlags;
  now?: string;
}): { profile: WorkLogProfileInfo; created: boolean } {
  return writeLogLocalTransaction(db, () => {
    const existing = db.prepare(`
      SELECT * FROM log_profiles_v2
      WHERE server_instance_id=? AND workspace_id=? AND member_uuid=? AND device_id=?
    `).get(input.serverInstanceId, input.workspaceId, input.memberUuid, input.deviceId) as ProfileRow | undefined;
    const now = input.now || new Date().toISOString();
    if (existing) {
      if (existing.key_ref !== input.keyRef) {
        throw new WorkLogV2Error('同一同步分区已绑定不同密钥，拒绝串用', 409, 'KEY_REF_CONFLICT');
      }
      if (input.featureFlags) {
        db.prepare('UPDATE log_profiles_v2 SET feature_flags_json=?, account_ref=?, updated_at=? WHERE profile_id=?')
          .run(JSON.stringify(input.featureFlags), input.accountRef, now, existing.profile_id);
      }
      return { profile: profilePublic(getProfileRowV2(db, existing.profile_id)!), created: false };
    }
    db.prepare(`
      INSERT INTO log_profiles_v2(
        profile_id, server_instance_id, workspace_id, member_uuid, device_id, account_ref,
        space_kind, mode, mapping_version, confirmed_at, key_ref, feature_flags_json, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?,?)
    `).run(
      input.profileId, input.serverInstanceId, input.workspaceId, input.memberUuid, input.deviceId,
      input.accountRef, input.spaceKind, input.mode ?? 'personal_sync', now, input.keyRef,
      JSON.stringify(input.featureFlags ?? WORK_LOG_DEFAULT_FEATURE_FLAGS), now, now
    );
    return { profile: profilePublic(getProfileRowV2(db, input.profileId)!), created: true };
  });
}

export function updateProfileFlagsV2(db: DatabaseSync, profileId: string, flags: WorkLogFeatureFlags): void {
  writeLogLocalTransaction(db, () => {
    db.prepare('UPDATE log_profiles_v2 SET feature_flags_json=?, updated_at=? WHERE profile_id=?')
      .run(JSON.stringify(flags), new Date().toISOString(), profileId);
  });
}

export function setProfileModeV2(db: DatabaseSync, profileId: string, mode: 'local_only' | 'personal_sync'): void {
  writeLogLocalTransaction(db, () => {
    db.prepare('UPDATE log_profiles_v2 SET mode=?, updated_at=? WHERE profile_id=?')
      .run(mode, new Date().toISOString(), profileId);
  });
}

// ─── Case links ──────────────────────────────────────────────────
export function upsertCaseLinkV2(db: DatabaseSync, input: {
  profileId: string; localCaseId: string; portableCaseId: string; confirmed?: boolean;
}): void {
  writeLogLocalTransaction(db, () => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO log_case_links_v2(profile_id, local_case_id, portable_case_id, mapping_version, confirmed, updated_at)
      VALUES (?,?,?,1,?,?)
      ON CONFLICT(profile_id, local_case_id) DO UPDATE SET
        portable_case_id=excluded.portable_case_id, confirmed=excluded.confirmed,
        mapping_version=log_case_links_v2.mapping_version+1, updated_at=excluded.updated_at`)
      .run(input.profileId, input.localCaseId, input.portableCaseId, input.confirmed === true ? 1 : 0, now);
  });
}

export function resolvePortableForLocalCaseV2(db: DatabaseSync, profileId: string, localCaseId: string): string | null {
  ensureLogLocalSchemaV2(db);
  const row = db.prepare('SELECT portable_case_id FROM log_case_links_v2 WHERE profile_id=? AND local_case_id=? AND confirmed=1')
    .get(profileId, localCaseId) as { portable_case_id: string } | undefined;
  return row?.portable_case_id ?? null;
}

export function resolveLocalForPortableCaseV2(db: DatabaseSync, profileId: string, portableCaseId: string): { localCaseId: string | null; ambiguous: boolean } {
  ensureLogLocalSchemaV2(db);
  const rows = db.prepare('SELECT local_case_id FROM log_case_links_v2 WHERE profile_id=? AND portable_case_id=? AND confirmed=1')
    .all(profileId, portableCaseId) as Array<{ local_case_id: string }>;
  if (rows.length === 0) return { localCaseId: null, ambiguous: false };
  if (rows.length > 1) return { localCaseId: null, ambiguous: true };
  return { localCaseId: rows[0]!.local_case_id, ambiguous: false };
}

// ─── Drafts ──────────────────────────────────────────────────────
interface DraftRow {
  profile_id: string;
  draft_id: string;
  case_id: string | null;
  portable_case_id: string | null;
  log_id: string | null;
  base_revision: number | null;
  log_date: string;
  audience: WorkLogAudienceV2;
  client_visible: number;
  operation_id: string | null;
  content_ciphertext: string;
  version: number;
  updated_at: string;
}

function draftPublic(key: Buffer, row: DraftRow): WorkLogV2Draft {
  return {
    draftId: row.draft_id,
    profileId: row.profile_id,
    caseId: row.case_id,
    portableCaseId: row.portable_case_id,
    ...(row.log_id ? { logId: row.log_id } : {}),
    ...(row.base_revision !== null ? { baseRevision: Number(row.base_revision) } : {}),
    date: row.log_date,
    content: decryptV2Field(key, row.content_ciphertext),
    audience: row.audience,
    clientVisible: row.client_visible === 1,
    ...(row.operation_id ? { operationId: row.operation_id } : {}),
    version: Number(row.version),
    updatedAt: row.updated_at
  };
}

export function saveDraftV2(db: DatabaseSync, key: Buffer, input: {
  profileId: string; draftId: string; caseId?: string | null; portableCaseId?: string | null;
  logId?: string | null; baseRevision?: number | null; date: string; content: string;
  audience?: WorkLogAudienceV2; clientVisible?: boolean; operationId?: string | null;
  expectedVersion?: number; now?: string;
}): WorkLogV2Draft {
  if (!input.draftId || !input.content.trim()) throw new WorkLogV2Error('草稿标识与正文不能为空', 400, 'DRAFT_INVALID');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new WorkLogV2Error('草稿日期无效', 400, 'DRAFT_INVALID');
  return writeLogLocalTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM log_drafts_v2 WHERE profile_id=? AND draft_id=?')
      .get(input.profileId, input.draftId) as DraftRow | undefined;
    if (existing) {
      if ((existing.case_id ?? null) !== (input.caseId ?? null)
        || (existing.portable_case_id ?? null) !== (input.portableCaseId ?? null)
        || (existing.log_id ?? null) !== (input.logId ?? null)) {
        throw new WorkLogV2Error('草稿归属的案件或日志不一致，未覆盖原稿', 409, 'DRAFT_SCOPE_CONFLICT');
      }
      if (input.expectedVersion === undefined) {
        throw new WorkLogV2Error('更新本机 V2 草稿必须携带所见版本 expectedVersion', 409, 'DRAFT_VERSION_REQUIRED');
      }
      if (Number(existing.version) !== input.expectedVersion) {
        throw new WorkLogV2Error('草稿已在其他窗口更新，请先核对', 409, 'DRAFT_VERSION_CONFLICT');
      }
    } else if (input.expectedVersion !== undefined && input.expectedVersion !== 0) {
      throw new WorkLogV2Error('草稿不存在或已被清理，请重新读取', 409, 'DRAFT_NOT_FOUND');
    }
    const now = input.now || new Date().toISOString();
    const version = existing ? Number(existing.version) + 1 : 1;
    const ciphertext = encryptV2Field(key, input.content);
    if (existing) {
      const result = db.prepare(`UPDATE log_drafts_v2 SET
        log_date=?, base_revision=?, audience=?, client_visible=?, operation_id=?,
        content_ciphertext=?, version=?, updated_at=?
        WHERE profile_id=? AND draft_id=? AND version=?`)
        .run(input.date, input.baseRevision ?? null, input.audience ?? 'personal',
          input.clientVisible === true ? 1 : 0, input.operationId ?? null, ciphertext, version, now,
          input.profileId, input.draftId, input.expectedVersion!);
      if (Number(result.changes) !== 1) throw new WorkLogV2Error('草稿已在其他窗口更新', 409, 'DRAFT_VERSION_CONFLICT');
    } else {
      db.prepare(`INSERT INTO log_drafts_v2(
        profile_id, draft_id, case_id, portable_case_id, log_id, base_revision, log_date,
        audience, client_visible, operation_id, content_ciphertext, version, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(input.profileId, input.draftId, input.caseId ?? null, input.portableCaseId ?? null,
          input.logId ?? null, input.baseRevision ?? null, input.date, input.audience ?? 'personal',
          input.clientVisible === true ? 1 : 0, input.operationId ?? null, ciphertext, version, now);
    }
    return draftPublic(key, db.prepare('SELECT * FROM log_drafts_v2 WHERE profile_id=? AND draft_id=?')
      .get(input.profileId, input.draftId) as unknown as DraftRow);
  });
}

export function getDraftV2(db: DatabaseSync, key: Buffer, profileId: string, draftId: string): WorkLogV2Draft | null {
  ensureLogLocalSchemaV2(db);
  const row = db.prepare('SELECT * FROM log_drafts_v2 WHERE profile_id=? AND draft_id=?')
    .get(profileId, draftId) as DraftRow | undefined;
  return row ? draftPublic(key, row) : null;
}

export function listDraftsV2(db: DatabaseSync, key: Buffer, profileId: string, caseId?: string | null): WorkLogV2Draft[] {
  ensureLogLocalSchemaV2(db);
  const rows = caseId === undefined
    ? db.prepare('SELECT * FROM log_drafts_v2 WHERE profile_id=? ORDER BY updated_at DESC').all(profileId)
    : db.prepare('SELECT * FROM log_drafts_v2 WHERE profile_id=? AND (case_id IS ? OR case_id=?) ORDER BY updated_at DESC')
      .all(profileId, caseId, caseId);
  return (rows as unknown as DraftRow[]).map((row) => draftPublic(key, row));
}

export function discardDraftV2(db: DatabaseSync, profileId: string, draftId: string, expectedVersion: number): boolean {
  return writeLogLocalTransaction(db, () => {
    const result = db.prepare('DELETE FROM log_drafts_v2 WHERE profile_id=? AND draft_id=? AND version=?')
      .run(profileId, draftId, expectedVersion);
    return Number(result.changes) === 1;
  });
}

/** 仅在已提交回执与草稿原文一致时允许清理草稿；新输入不删除。 */
export function discardSubmittedDraftV2(
  db: DatabaseSync, key: Buffer, profileId: string, draftId: string, expectedVersion: number, operationId: string
): boolean {
  return writeLogLocalTransaction(db, () => {
    const draft = db.prepare('SELECT * FROM log_drafts_v2 WHERE profile_id=? AND draft_id=?')
      .get(profileId, draftId) as DraftRow | undefined;
    if (!draft || Number(draft.version) !== expectedVersion) return false;
    const outbox = db.prepare("SELECT request_ciphertext,receipt_ciphertext FROM log_outbox_v2 WHERE profile_id=? AND operation_id=? AND state='committed'")
      .get(profileId, operationId) as { request_ciphertext: string; receipt_ciphertext: string | null } | undefined;
    if (!outbox?.receipt_ciphertext) throw new WorkLogV2Error('缺少已提交回执，拒绝清理草稿', 409, 'DRAFT_CLEANUP_UNVERIFIED');
    const request = JSON.parse(decryptV2Field(key, outbox.request_ciphertext)) as { content?: string; logDate?: string };
    if (request.content !== decryptV2Field(key, draft.content_ciphertext) || request.logDate !== draft.log_date) {
      throw new WorkLogV2Error('草稿内容与已提交回执不一致，拒绝清理', 409, 'DRAFT_CLEANUP_MISMATCH');
    }
    db.prepare('DELETE FROM log_drafts_v2 WHERE profile_id=? AND draft_id=? AND version=?')
      .run(profileId, draftId, expectedVersion);
    return true;
  });
}

// ─── Outbox ──────────────────────────────────────────────────────
interface OutboxRow {
  profile_id: string;
  operation_id: string;
  action: string;
  method: string;
  path: string;
  target_id: string | null;
  log_id: string | null;
  portable_case_id: string | null;
  expected_revision: number | null;
  request_ciphertext: string;
  request_fingerprint: string;
  state: WorkLogOutboxRecordV2['state'];
  receipt_ciphertext: string | null;
  conflict_ciphertext: string | null;
  error_code: string | null;
  attempt_count: number;
  next_retry_at: string | null;
  lease_until: string | null;
  sender_token: string | null;
  created_at: string;
  updated_at: string;
}

export interface OutboxInternalRow extends OutboxRow {
  request: Record<string, unknown>;
  receipt: Record<string, unknown> | null;
  conflictCurrent: Record<string, unknown> | null;
}

function outboxInternal(key: Buffer, row: OutboxRow): OutboxInternalRow {
  return {
    ...row,
    request: JSON.parse(decryptV2Field(key, row.request_ciphertext)) as Record<string, unknown>,
    receipt: row.receipt_ciphertext ? JSON.parse(decryptV2Field(key, row.receipt_ciphertext)) as Record<string, unknown> : null,
    conflictCurrent: row.conflict_ciphertext ? JSON.parse(decryptV2Field(key, row.conflict_ciphertext)) as Record<string, unknown> : null
  };
}

function outboxPublic(key: Buffer, row: OutboxRow): WorkLogOutboxRecordV2 {
  const internal = outboxInternal(key, row);
  return {
    profileId: row.profile_id,
    operationId: row.operation_id,
    action: row.action,
    ...(row.target_id ? { targetId: row.target_id } : {}),
    ...(row.log_id ? { logId: row.log_id } : {}),
    ...(row.portable_case_id ? { portableCaseId: row.portable_case_id } : {}),
    state: row.state,
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    attemptCount: Number(row.attempt_count),
    ...(row.next_retry_at ? { nextRetryAt: row.next_retry_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(internal.receipt ? { receipt: internal.receipt as any } : {}),
    ...(internal.conflictCurrent ? { conflictCurrent: internal.conflictCurrent } : {})
  };
}

export function enqueueOutboxV2(db: DatabaseSync, key: Buffer, input: {
  profileId: string;
  operationId: string;
  action: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  targetId?: string | null;
  logId?: string | null;
  portableCaseId?: string | null;
  expectedRevision?: number | null;
  request: Record<string, unknown>;
  requestFingerprint: string;
  now?: string;
}): { record: WorkLogOutboxRecordV2; created: boolean } {
  return writeLogLocalTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM log_outbox_v2 WHERE profile_id=? AND operation_id=?')
      .get(input.profileId, input.operationId) as OutboxRow | undefined;
    if (existing) {
      if (existing.request_fingerprint !== input.requestFingerprint) {
        throw new WorkLogV2Error('同一操作号已用于不同冻结请求', 409, 'IDEMPOTENCY_MISMATCH');
      }
      return { record: outboxPublic(key, existing), created: false };
    }
    const now = input.now || new Date().toISOString();
    db.prepare(`INSERT INTO log_outbox_v2(
      profile_id, operation_id, action, method, path, target_id, log_id, portable_case_id,
      expected_revision, request_ciphertext, request_fingerprint, state, attempt_count,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,'queued_local',0,?,?)`)
      .run(
        input.profileId, input.operationId, input.action, input.method, input.path,
        input.targetId ?? null, input.logId ?? null, input.portableCaseId ?? null,
        input.expectedRevision ?? null, encryptV2Field(key, JSON.stringify(input.request)),
        input.requestFingerprint, now, now
      );
    return {
      record: outboxPublic(key, db.prepare('SELECT * FROM log_outbox_v2 WHERE profile_id=? AND operation_id=?')
        .get(input.profileId, input.operationId) as unknown as OutboxRow),
      created: true
    };
  });
}

export function getOutboxRowV2(db: DatabaseSync, profileId: string, operationId: string): OutboxRow | null {
  ensureLogLocalSchemaV2(db);
  return (db.prepare('SELECT * FROM log_outbox_v2 WHERE profile_id=? AND operation_id=?')
    .get(profileId, operationId) as OutboxRow | undefined) ?? null;
}

export function getOutboxInternalV2(db: DatabaseSync, key: Buffer, profileId: string, operationId: string): OutboxInternalRow | null {
  const row = getOutboxRowV2(db, profileId, operationId);
  return row ? outboxInternal(key, row) : null;
}

export function listOutboxV2(db: DatabaseSync, key: Buffer, profileId: string): WorkLogOutboxRecordV2[] {
  ensureLogLocalSchemaV2(db);
  const rows = db.prepare(`SELECT * FROM log_outbox_v2 WHERE profile_id=?
    ORDER BY CASE state WHEN 'unknown' THEN 0 WHEN 'sending' THEN 1 WHEN 'queued_local' THEN 2 ELSE 3 END, updated_at DESC`)
    .all(profileId) as unknown as OutboxRow[];
  return rows.map((row) => outboxPublic(key, row));
}

export function listOutboxInternalV2(db: DatabaseSync, key: Buffer, profileId: string): OutboxInternalRow[] {
  ensureLogLocalSchemaV2(db);
  const rows = db.prepare('SELECT * FROM log_outbox_v2 WHERE profile_id=? ORDER BY created_at').all(profileId) as unknown as OutboxRow[];
  return rows.map((row) => outboxInternal(key, row));
}

export function updateOutboxV2(db: DatabaseSync, key: Buffer, profileId: string, operationId: string, patch: {
  state?: WorkLogOutboxRecordV2['state'];
  errorCode?: string | null;
  receipt?: Record<string, unknown> | null;
  conflictCurrent?: Record<string, unknown> | null;
  attemptCount?: number;
  nextRetryAt?: string | null;
  leaseUntil?: string | null;
  senderToken?: string | null;
  now?: string;
}): WorkLogOutboxRecordV2 {
  return writeLogLocalTransaction(db, () => {
    const row = db.prepare('SELECT * FROM log_outbox_v2 WHERE profile_id=? AND operation_id=?')
      .get(profileId, operationId) as OutboxRow | undefined;
    if (!row) throw new WorkLogV2Error('本机未找到该 V2 未决操作', 404, 'OUTBOX_NOT_FOUND');
    const now = patch.now || new Date().toISOString();
    db.prepare(`UPDATE log_outbox_v2 SET
      state=COALESCE(?,state), error_code=COALESCE(?,error_code), receipt_ciphertext=COALESCE(?,receipt_ciphertext),
      conflict_ciphertext=COALESCE(?,conflict_ciphertext),
      attempt_count=COALESCE(?,attempt_count), next_retry_at=?, lease_until=?, sender_token=?,
      updated_at=? WHERE profile_id=? AND operation_id=?`)
      .run(
        patch.state ?? null, patch.errorCode ?? null,
        patch.receipt !== undefined ? (patch.receipt ? encryptV2Field(key, JSON.stringify(patch.receipt)) : null) : null,
        patch.conflictCurrent !== undefined ? (patch.conflictCurrent ? encryptV2Field(key, JSON.stringify(patch.conflictCurrent)) : null) : null,
        patch.attemptCount ?? null, patch.nextRetryAt ?? null, patch.leaseUntil ?? null,
        patch.senderToken ?? null, now, profileId, operationId
      );
    return outboxPublic(key, db.prepare('SELECT * FROM log_outbox_v2 WHERE profile_id=? AND operation_id=?')
      .get(profileId, operationId) as unknown as OutboxRow);
  });
}

// ─── Sync state / projection / authority ────────────────────────
export interface SyncStateV2Row {
  profile_id: string;
  scope: string;
  epoch: number | null;
  authz_version: number | null;
  active_snapshot_id: string | null;
  applied_cursor: string | null;
  snapshot_watermark: number;
  ack_watermark: number;
  projection_digest: string | null;
  last_synced_at: string | null;
  last_authorized_at: string | null;
  read_until: string | null;
  credential_expires_at: string | null;
  clock_high_water: number;
  degraded: number;
  locked: number;
  message: string | null;
  updated_at: string;
}

export function getSyncStateV2(db: DatabaseSync, profileId: string): SyncStateV2Row | null {
  ensureLogLocalSchemaV2(db);
  return (db.prepare('SELECT * FROM log_sync_v2 WHERE profile_id=?').get(profileId) as SyncStateV2Row | undefined) ?? null;
}

export function upsertSyncStateV2(db: DatabaseSync, input: {
  profileId: string;
  epoch?: number | null;
  authzVersion?: number | null;
  activeSnapshotId?: string | null;
  appliedCursor?: string | null;
  snapshotWatermark?: number;
  ackWatermark?: number;
  projectionDigest?: string | null;
  lastSyncedAt?: string | null;
  lastAuthorizedAt?: string | null;
  readUntil?: string | null;
  credentialExpiresAt?: string | null;
  clockHighWater?: number;
  degraded?: boolean;
  locked?: boolean;
  message?: string | null;
}): void {
  writeLogLocalTransaction(db, () => {
    const existing = getSyncStateV2(db, input.profileId);
    const now = new Date().toISOString();
    const merged = {
      epoch: input.epoch !== undefined ? input.epoch : existing?.epoch ?? null,
      authz_version: input.authzVersion !== undefined ? input.authzVersion : existing?.authz_version ?? null,
      active_snapshot_id: input.activeSnapshotId !== undefined ? input.activeSnapshotId : existing?.active_snapshot_id ?? null,
      applied_cursor: input.appliedCursor !== undefined ? input.appliedCursor : existing?.applied_cursor ?? null,
      snapshot_watermark: input.snapshotWatermark !== undefined ? input.snapshotWatermark : existing?.snapshot_watermark ?? 0,
      ack_watermark: input.ackWatermark !== undefined ? input.ackWatermark : existing?.ack_watermark ?? 0,
      projection_digest: input.projectionDigest !== undefined ? input.projectionDigest : existing?.projection_digest ?? null,
      last_synced_at: input.lastSyncedAt !== undefined ? input.lastSyncedAt : existing?.last_synced_at ?? null,
      last_authorized_at: input.lastAuthorizedAt !== undefined ? input.lastAuthorizedAt : existing?.last_authorized_at ?? null,
      read_until: input.readUntil !== undefined ? input.readUntil : existing?.read_until ?? null,
      credential_expires_at: input.credentialExpiresAt !== undefined ? input.credentialExpiresAt : existing?.credential_expires_at ?? null,
      clock_high_water: Math.max(existing?.clock_high_water ?? 0, input.clockHighWater ?? 0),
      degraded: input.degraded !== undefined ? (input.degraded ? 1 : 0) : existing?.degraded ?? 0,
      locked: input.locked !== undefined ? (input.locked ? 1 : 0) : existing?.locked ?? 0,
      message: input.message !== undefined ? input.message : existing?.message ?? null
    };
    db.prepare(`INSERT INTO log_sync_v2(
      profile_id, epoch, authz_version, active_snapshot_id, applied_cursor, snapshot_watermark,
      ack_watermark, projection_digest, last_synced_at, last_authorized_at, read_until,
      credential_expires_at, clock_high_water, degraded, locked, message, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(profile_id) DO UPDATE SET
      epoch=excluded.epoch, authz_version=excluded.authz_version, active_snapshot_id=excluded.active_snapshot_id,
      applied_cursor=excluded.applied_cursor, snapshot_watermark=excluded.snapshot_watermark,
      ack_watermark=excluded.ack_watermark, projection_digest=excluded.projection_digest,
      last_synced_at=excluded.last_synced_at, last_authorized_at=excluded.last_authorized_at,
      read_until=excluded.read_until, credential_expires_at=excluded.credential_expires_at,
      clock_high_water=excluded.clock_high_water, degraded=excluded.degraded, locked=excluded.locked,
      message=excluded.message, updated_at=excluded.updated_at`)
      .run(
        input.profileId, merged.epoch, merged.authz_version, merged.active_snapshot_id,
        merged.applied_cursor, merged.snapshot_watermark, merged.ack_watermark, merged.projection_digest,
        merged.last_synced_at, merged.last_authorized_at, merged.read_until, merged.credential_expires_at,
        merged.clock_high_water, merged.degraded, merged.locked, merged.message, now
      );
  });
}

export function markSyncDegradedV2(db: DatabaseSync, profileId: string, message: string, lock = false): void {
  upsertSyncStateV2(db, { profileId, degraded: true, locked: lock ? true : undefined, message });
}

export function lockAndClearCursorV2(db: DatabaseSync, profileId: string, message: string): void {
  writeLogLocalTransaction(db, () => {
    // P2-2：从未同步过的分区可能尚无 log_sync_v2 行，必须 upsert 才能让首轮 401/自吊销真正进入锁定态。
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO log_sync_v2(
      profile_id, scope, degraded, locked, applied_cursor, active_snapshot_id,
      snapshot_watermark, message, updated_at
    ) VALUES (?, 'personal', 1, 1, NULL, NULL, 0, ?, ?)
    ON CONFLICT(profile_id) DO UPDATE SET
      degraded=1, locked=1, applied_cursor=NULL, active_snapshot_id=NULL,
      snapshot_watermark=0, message=excluded.message, updated_at=excluded.updated_at`)
      .run(profileId, message, now);
  });
}

export function assertAndAdvanceClockV2(db: DatabaseSync, profileId: string, nowMs: number, toleranceMs = 5 * 60_000): boolean {
  const state = getSyncStateV2(db, profileId);
  const high = state?.clock_high_water ?? 0;
  if (nowMs < high - toleranceMs) {
    upsertSyncStateV2(db, { profileId, degraded: true, locked: true, message: 'CLOCK_ROLLBACK', clockHighWater: high });
    return false;
  }
  if (nowMs > high) upsertSyncStateV2(db, { profileId, clockHighWater: nowMs });
  return true;
}

export interface ProjectionRowV2 {
  profile_id: string;
  log_id: string;
  portable_case_id: string | null;
  log_date: string | null;
  revision: number;
  deleted: number;
  last_seq: number;
  payload_ciphertext: string;
  snapshot_id: string | null;
  updated_at: string;
}

export function listProjectionRowsV2(db: DatabaseSync, profileId: string): ProjectionRowV2[] {
  ensureLogLocalSchemaV2(db);
  return db.prepare('SELECT * FROM log_projection_v2 WHERE profile_id=? ORDER BY log_date DESC, log_id DESC')
    .all(profileId) as unknown as ProjectionRowV2[];
}

export function decryptProjectionRowV2(key: Buffer, row: ProjectionRowV2): Record<string, unknown> {
  return JSON.parse(decryptV2Field(key, row.payload_ciphertext)) as Record<string, unknown>;
}

export function recordAuthorityV2(db: DatabaseSync, input: {
  profileId: string; logId: string; portableCaseId?: string | null; authority: 'local_only' | 'personal_sync' | 'team_sync';
}): void {
  writeLogLocalTransaction(db, () => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO log_authority_v2(profile_id, log_id, portable_case_id, authority, updated_at)
      VALUES (?,?,?,?,?)
      ON CONFLICT(profile_id, log_id) DO UPDATE SET portable_case_id=excluded.portable_case_id,
        authority=excluded.authority, updated_at=excluded.updated_at`)
      .run(input.profileId, input.logId, input.portableCaseId ?? null, input.authority, now);
    if (input.portableCaseId) {
      db.prepare(`INSERT INTO case_log_authority_v2(profile_id, portable_case_id, authority, updated_at)
        VALUES (?,?,?,?)
        ON CONFLICT(profile_id, portable_case_id) DO UPDATE SET authority=excluded.authority, updated_at=excluded.updated_at`)
        .run(input.profileId, input.portableCaseId, input.authority === 'local_only' ? 'local_only' : 'personal_sync', now);
    }
  });
}

export function isLogTakenOverByV2(db: DatabaseSync, logId: string): boolean {
  try {
    ensureLogLocalSchemaV2(db);
    const row = db.prepare("SELECT 1 FROM log_authority_v2 WHERE log_id=? AND authority IN ('personal_sync','team_sync') LIMIT 1")
      .get(logId);
    return Boolean(row);
  } catch {
    return false;
  }
}

export function caseHasV2Authority(db: DatabaseSync, portableCaseId: string): boolean {
  try {
    ensureLogLocalSchemaV2(db);
    const row = db.prepare("SELECT 1 FROM case_log_authority_v2 WHERE portable_case_id=? AND authority IN ('personal_sync','team_sync') LIMIT 1")
      .get(portableCaseId);
    return Boolean(row);
  } catch {
    return false;
  }
}

export function profileHasCommittedLogsV2(db: DatabaseSync, profileId: string): number {
  try {
    ensureLogLocalSchemaV2(db);
    const row = db.prepare("SELECT count(*) AS count FROM log_projection_v2 WHERE profile_id=?")
      .get(profileId) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  } catch { return 0; }
}


// ─── 工作台交互预览凭证（一次性，绑定动作与对象版本） ─────────────────────
export interface WorkbenchV2PreviewInput {
  profileId: string;
  action: string;
  targetId: string;
  expectedRevision?: number | null;
  payload?: Record<string, unknown>;
  ttlMs?: number;
  now?: Date;
}

function previewSessionHash(sessionId: string | undefined): string | null {
  return sessionId ? createHash('sha256').update(sessionId, 'utf8').digest('hex') : null;
}

export function createWorkbenchV2Preview(db: DatabaseSync, input: WorkbenchV2PreviewInput & { sessionId?: string }): {
  previewId: string; previewToken: string; expiresAt: string;
} {
  ensureLogLocalSchemaV2(db);
  const previewId = randomUUID();
  const previewToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(previewToken, 'utf8').digest('hex');
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? 5 * 60_000)).toISOString();
  const sessionHash = previewSessionHash(input.sessionId);
  writeLogLocalTransaction(db, () => {
    db.prepare(`INSERT INTO workbench_v2_previews(
      preview_id, token_hash, profile_id, action, target_id, expected_revision,
      payload_json, expires_at, created_at, session_hash
    ) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      previewId, tokenHash, input.profileId, input.action, input.targetId,
      input.expectedRevision ?? null, JSON.stringify(input.payload ?? {}), expiresAt, now.toISOString(), sessionHash
    );
  });
  return { previewId, previewToken, expiresAt };
}

export function consumeWorkbenchV2Preview(db: DatabaseSync, input: {
  profileId: string; previewToken: string; action: string; targetId: string;
  expectedRevision?: number | null; now?: Date; sessionId?: string;
}): Record<string, unknown> {
  ensureLogLocalSchemaV2(db);
  if (typeof input.previewToken !== 'string' || input.previewToken.length < 20) {
    throw new WorkLogV2Error('缺少有效的工作台预览凭证，请先打开预览并确认', 403, 'PREVIEW_INVALID');
  }
  const tokenHash = createHash('sha256').update(input.previewToken, 'utf8').digest('hex');
  const now = input.now ?? new Date();
  return writeLogLocalTransaction(db, () => {
    const row = db.prepare('SELECT * FROM workbench_v2_previews WHERE token_hash=?').get(tokenHash) as {
      preview_id: string; profile_id: string; action: string; target_id: string;
      expected_revision: number | null; payload_json: string; expires_at: string;
      consumed_at: string | null; session_hash: string | null;
    } | undefined;
    if (!row || row.profile_id !== input.profileId || row.action !== input.action
      || row.target_id !== input.targetId) {
      throw new WorkLogV2Error('预览凭证与当前对象或动作不匹配', 403, 'PREVIEW_INVALID');
    }
    // P1-B：桌面启动票据换取的会话绑定的预览凭证不可被其他会话/纯 API 代签复用。
    const suppliedSessionHash = previewSessionHash(input.sessionId);
    if (row.session_hash && row.session_hash !== suppliedSessionHash) {
      throw new WorkLogV2Error('预览凭证必须由创建它的工作台桌面会话确认', 403, 'PREVIEW_SESSION_MISMATCH');
    }
    if (!row.session_hash && input.sessionId) {
      throw new WorkLogV2Error('预览凭证未绑定工作台桌面会话，请重新预览', 403, 'PREVIEW_SESSION_MISMATCH');
    }
    if (input.expectedRevision !== undefined && input.expectedRevision !== null
      && Number(row.expected_revision) !== Number(input.expectedRevision)) {
      throw new WorkLogV2Error('所见版本已变化，请重新打开预览并确认', 409, 'PREVIEW_STALE');
    }
    if (row.consumed_at) throw new WorkLogV2Error('预览凭证已使用，请重新预览', 409, 'PREVIEW_CONSUMED');
    if (Date.parse(row.expires_at) <= now.getTime()) {
      throw new WorkLogV2Error('预览凭证已过期，请重新预览', 410, 'PREVIEW_EXPIRED');
    }
    const updated = db.prepare('UPDATE workbench_v2_previews SET consumed_at=? WHERE preview_id=? AND consumed_at IS NULL')
      .run(now.toISOString(), row.preview_id);
    if (Number(updated.changes) !== 1) throw new WorkLogV2Error('预览凭证已被使用', 409, 'PREVIEW_CONSUMED');
    try { return JSON.parse(row.payload_json) as Record<string, unknown>; }
    catch { throw new WorkLogV2Error('预览凭证内容损坏', 500, 'PREVIEW_INVALID'); }
  });
}
