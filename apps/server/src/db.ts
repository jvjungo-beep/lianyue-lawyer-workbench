import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CaseBusinessCategory,
  CaseDismissal,
  CaseDocument,
  CaseProfile,
  CaseSummary,
  ChatMessageChannel,
  ChatMessageRecord,
  ChatThreadRecord,
  DocumentPage,
  LitigationTemplateKey,
  PartyPosition
} from '@litigation/shared';
import { INBOX_FOLDER_PATH } from '@litigation/shared';
import { ensureStorageRoot, runtimeConfig } from './config.js';
import { attorneyFromProfileJson, readConfirmedAttorney } from './caseAttorney.js';
import { normalizeWorkStatus, resolveStoredCaseProfile } from './caseSummary.js';
import { createConsistentSqliteBackup, runDbMigrations } from './dbMigrations.js';
import { ensureCollabLocalSchema } from './modules/teamCollab/localStore.js';
import { ensureLogLocalSchemaV2 } from './modules/teamCollab/logLocalStoreV2.js';

let dbInstance: DatabaseSync | null = null;
let workbenchUxBackupCreatedForCurrentDb = false;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  ensureStorageRoot();
  const dbPath = path.join(runtimeConfig.caseStorageRoot, '.litigation-harness.db');
  workbenchUxBackupCreatedForCurrentDb = false;
  const dbExistedBeforeOpen = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');

  // 本轮增量结构变更前先做 VACUUM INTO 备份（仅在既有库确有缺列/缺表时触发一次）。
  let preChangeBackupCreated = false;
  if (dbExistedBeforeOpen) {
    try {
      const tableExists = (name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
      const columnNames = (name: string) => (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map((item) => item.name);
      const caseLogCols = tableExists('case_logs') ? columnNames('case_logs') : [];
      const taskCols = tableExists('task_runs') ? columnNames('task_runs') : [];
      const caseCols = tableExists('cases') ? columnNames('cases') : [];
      const missingCaseCols = caseLogCols.length > 0 && ['to_log_intent', 'client_visible'].some((col) => !caseLogCols.includes(col));
      const missingTaskCols = taskCols.length > 0 && ['thread_id', 'operation_id'].some((col) => !taskCols.includes(col));
      const missingMappingVersion = caseCols.length > 0 && !caseCols.includes('mapping_version');
      const missingOperationsTable = !tableExists('intake_commit_operations');
      if (missingCaseCols || missingTaskCols || missingMappingVersion || missingOperationsTable) {
        const backup = createConsistentSqliteBackup(db, dbPath);
        preChangeBackupCreated = true;
        workbenchUxBackupCreatedForCurrentDb = true;
        console.log(`[db] 已在本轮结构变更前创建备份：${backup}`);
      }
    } catch (error) {
      db.close();
      throw new Error(`数据库结构变更前备份失败，已中止启动与写入：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS cases (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      case_number TEXT NOT NULL DEFAULT '',
      court TEXT NOT NULL DEFAULT '',
      cause_of_action TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL DEFAULT '一审',
      our_position TEXT NOT NULL DEFAULT 'plaintiff',
      template_key TEXT NOT NULL DEFAULT 'civil_first',
      root_path TEXT NOT NULL,
      profile_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ledger_bindings (
      case_id TEXT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
      external_id TEXT NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS case_identity_bindings (
      local_case_id TEXT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
      portable_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_case_identity_portable ON case_identity_bindings(portable_id);

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      folder_path TEXT NOT NULL,
      file_name TEXT NOT NULL,
      original_file_name TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      ext TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 1,
      parse_status TEXT NOT NULL DEFAULT 'pending',
      parse_method TEXT,
      parse_error TEXT,
      doc_type TEXT,
      party_role TEXT,
      doc_date TEXT,
      summary TEXT,
      visual_notes TEXT,
      confidence REAL,
      archive_reason TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      needs_review INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_docs_case ON documents(case_id);
    CREATE INDEX IF NOT EXISTS idx_docs_sha ON documents(case_id, sha256);

    CREATE TABLE IF NOT EXISTS document_pages (
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      text TEXT NOT NULL,
      ocr_corrected INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (doc_id, page_number)
    );

    CREATE INDEX IF NOT EXISTS idx_pages_case ON document_pages(case_id);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      skill_id TEXT,
      content TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chat_case ON chat_messages(case_id, created_at);
    CREATE TABLE IF NOT EXISTS chat_session_revisions (
      case_id TEXT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS archive_history (
      id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      batch_id TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      from_folder TEXT NOT NULL,
      from_file_name TEXT NOT NULL,
      to_folder TEXT NOT NULL,
      to_file_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'applied',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deadlines (
      id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      event_date TEXT NOT NULL,
      event_time TEXT,
      place TEXT,
      owner TEXT,
      notes TEXT,
      source_doc_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      result TEXT,
      operation_id TEXT UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_deadlines_case ON deadlines(case_id, event_date);
    CREATE INDEX IF NOT EXISTS idx_deadlines_status ON deadlines(status, event_date);

    CREATE TABLE IF NOT EXISTS intake_commit_operations (
      operation_id TEXT PRIMARY KEY,
      record_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_runs (
      id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      skill_id TEXT,
      status TEXT NOT NULL,
      input_summary TEXT,
      output_summary TEXT,
      error_message TEXT,
      model_label TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_case ON task_runs(case_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_tasks_status ON task_runs(status, updated_at);

    CREATE TABLE IF NOT EXISTS skill_overrides (
      skill_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lawyers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '律师',
      is_default INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 平台排除清单：人工确认「这不是案件」后仅删除平台登记，物理文件夹保持原样；
    -- 记录在此表中用于防止后续扫描把同一目录重复收回平台。
    CREATE TABLE IF NOT EXISTS case_dismissals (
      id TEXT PRIMARY KEY,
      root_path TEXT NOT NULL UNIQUE,
      case_name TEXT NOT NULL,
      profile_snapshot_json TEXT,
      document_count INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual',
      dismissed_at TEXT NOT NULL
    );
  `);

  const pageColumns = db.prepare('PRAGMA table_info(document_pages)').all() as Array<{ name: string }>;
  const existingPageColumns = new Set(pageColumns.map((c) => c.name));
  if (!existingPageColumns.has('locator_type')) {
    db.exec("ALTER TABLE document_pages ADD COLUMN locator_type TEXT NOT NULL DEFAULT 'physical_page'");
  }
  if (!existingPageColumns.has('start_line')) db.exec('ALTER TABLE document_pages ADD COLUMN start_line INTEGER');
  if (!existingPageColumns.has('end_line')) db.exec('ALTER TABLE document_pages ADD COLUMN end_line INTEGER');

  const caseColumns = db.prepare('PRAGMA table_info(cases)').all() as Array<{ name: string }>;
  const existingCaseColumns = new Set(caseColumns.map((c) => c.name));
  if (!existingCaseColumns.has('business_category')) {
    db.exec('ALTER TABLE cases ADD COLUMN business_category TEXT');
  }
  if (!existingCaseColumns.has('mapping_version')) {
    db.exec('ALTER TABLE cases ADD COLUMN mapping_version INTEGER');
  }
  const deadlineColumns = db.prepare('PRAGMA table_info(deadlines)').all() as Array<{ name: string }>;
  const existingDeadlineColumns = new Set(deadlineColumns.map((column) => column.name));
  if (!existingDeadlineColumns.has('remind_before_days')) db.exec('ALTER TABLE deadlines ADD COLUMN remind_before_days TEXT');
  if (!existingDeadlineColumns.has('property_summary')) db.exec('ALTER TABLE deadlines ADD COLUMN property_summary TEXT');
  if (!existingDeadlineColumns.has('preservation_court')) db.exec('ALTER TABLE deadlines ADD COLUMN preservation_court TEXT');
  if (!existingDeadlineColumns.has('related_deadline_id')) db.exec('ALTER TABLE deadlines ADD COLUMN related_deadline_id TEXT');
  if (!existingDeadlineColumns.has('deleted_at')) db.exec('ALTER TABLE deadlines ADD COLUMN deleted_at TEXT');
  if (!existingDeadlineColumns.has('locally_edited')) db.exec('ALTER TABLE deadlines ADD COLUMN locally_edited INTEGER NOT NULL DEFAULT 0');
  if (!existingDeadlineColumns.has('source_snapshot_json')) db.exec('ALTER TABLE deadlines ADD COLUMN source_snapshot_json TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS standalone_todos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      event_date TEXT NOT NULL,
      event_time TEXT,
      place TEXT,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      source TEXT NOT NULL DEFAULT 'manual',
      source_intake_id TEXT,
      operation_id TEXT UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_standalone_todos_status_date ON standalone_todos(status, event_date, event_time);
    CREATE TABLE IF NOT EXISTS deadline_import_aliases (
      operation_id TEXT PRIMARY KEY,
      deadline_id TEXT NOT NULL REFERENCES deadlines(id) ON DELETE CASCADE,
      event_key TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deadline_alias_target ON deadline_import_aliases(deadline_id);
    CREATE TABLE IF NOT EXISTS deadline_local_overrides (
      deadline_id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      patch_json TEXT NOT NULL DEFAULT '{}',
      deleted_at TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  // Case registrations can be removed by directory reconciliation. Preserve the
  // log's original case ID and display name independently of that registration.
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_case_log_batches (
      id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL UNIQUE,
      log_date TEXT NOT NULL,
      original_text TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('model', 'manual')),
      author_id TEXT,
      author_name TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS daily_case_log_items (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL REFERENCES daily_case_log_batches(id),
      position INTEGER NOT NULL,
      content TEXT NOT NULL,
      candidates_json TEXT NOT NULL,
      UNIQUE (batch_id, position)
    );
    CREATE TABLE IF NOT EXISTS case_logs (
      id TEXT PRIMARY KEY,
      case_id TEXT,
      case_name TEXT NOT NULL,
      log_date TEXT NOT NULL,
      content TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('manual', 'daily')),
      operation_id TEXT UNIQUE,
      daily_item_id TEXT UNIQUE REFERENCES daily_case_log_items(id),
      author_id TEXT,
      author_name TEXT,
      created_at TEXT NOT NULL,
      CHECK ((source = 'manual' AND operation_id IS NOT NULL AND daily_item_id IS NULL)
          OR (source = 'daily' AND operation_id IS NULL AND daily_item_id IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_case_logs_case_date ON case_logs(case_id, log_date DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_case_logs_date ON case_logs(log_date DESC, created_at DESC);
  `);

  for (const [table, column] of [
    ['daily_case_log_batches', 'author_id'],
    ['daily_case_log_batches', 'author_name'],
    ['case_logs', 'author_id'],
    ['case_logs', 'author_name'],
    ['case_logs', 'to_log_intent']
  ] as const) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }

  {
    const columns = db.prepare('PRAGMA table_info(case_logs)').all() as Array<{ name: string }>;
    if (!columns.some((item) => item.name === 'client_visible')) {
      db.exec('ALTER TABLE case_logs ADD COLUMN client_visible INTEGER');
    }
  }

  // v0.99：未委托事项日志不归入案件，case_id 允许 NULL。存量库的 case_logs
  // 仍是 NOT NULL 定义，SQLite 不能原地放宽约束，只能整表重建；必须放在
  // 上面的补列循环之后，保证旧库缺 author 列时也能完成重建。
  const caseIdInfo = (db.prepare(`PRAGMA table_info(case_logs)`).all() as Array<{ name: string; notnull: number }>)
    .find((column) => column.name === 'case_id');
  if (caseIdInfo && caseIdInfo.notnull) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE case_logs_nullable_next (
          id TEXT PRIMARY KEY,
          case_id TEXT,
          case_name TEXT NOT NULL,
          log_date TEXT NOT NULL,
          content TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('manual', 'daily')),
          operation_id TEXT UNIQUE,
          daily_item_id TEXT UNIQUE REFERENCES daily_case_log_items(id),
          author_id TEXT,
          author_name TEXT,
          to_log_intent TEXT,
          client_visible INTEGER,
          created_at TEXT NOT NULL,
          CHECK ((source = 'manual' AND operation_id IS NOT NULL AND daily_item_id IS NULL)
              OR (source = 'daily' AND operation_id IS NULL AND daily_item_id IS NOT NULL))
        );
        INSERT INTO case_logs_nullable_next (id, case_id, case_name, log_date, content, source, operation_id, daily_item_id, author_id, author_name, to_log_intent, client_visible, created_at)
          SELECT id, case_id, case_name, log_date, content, source, operation_id, daily_item_id, author_id, author_name, to_log_intent, client_visible, created_at FROM case_logs;
        DROP TABLE case_logs;
        ALTER TABLE case_logs_nullable_next RENAME TO case_logs;
        CREATE INDEX IF NOT EXISTS idx_case_logs_case_date ON case_logs(case_id, log_date DESC, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_case_logs_date ON case_logs(log_date DESC, created_at DESC);
      `);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  {
    const columns = db.prepare('PRAGMA table_info(task_runs)').all() as Array<{ name: string }>;
    if (!columns.some((item) => item.name === 'thread_id')) db.exec('ALTER TABLE task_runs ADD COLUMN thread_id TEXT');
    if (!columns.some((item) => item.name === 'operation_id')) db.exec('ALTER TABLE task_runs ADD COLUMN operation_id TEXT');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_task_runs_operation ON task_runs(operation_id) WHERE operation_id IS NOT NULL');
  }

  {
    const columns = db.prepare('PRAGMA table_info(case_logs)').all() as Array<{ name: string }>;
    if (!columns.some((item) => item.name === 'to_log_intent')) {
      db.exec('ALTER TABLE case_logs ADD COLUMN to_log_intent TEXT');
    }
  }

  // v0.120：Agent 高危操作审批单。fingerprint 由 tool+sessionKey+args 规范化散列，
  // 同一调用的重复发起映射到同一审批单；批准前只建单不执行，批准后才执行。
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_approvals (
      id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL UNIQUE,
      tool TEXT NOT NULL,
      session_kind TEXT NOT NULL,
      session_key TEXT NOT NULL DEFAULT '',
      args_json TEXT NOT NULL,
      risk TEXT NOT NULL CHECK (risk IN ('low','medium','high','critical')),
      status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired')),
      result_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      decided_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_agent_approvals_status ON agent_approvals(status, created_at DESC);
  `);

  // v0.127：支持待办转日志溯源（source_deadline_id）与案卷内双对话通道隔离（assistant / todos_logs）
  const caseLogColumns = db.prepare('PRAGMA table_info(case_logs)').all() as Array<{ name: string }>;
  if (!caseLogColumns.some((col) => col.name === 'source_deadline_id')) {
    db.exec('ALTER TABLE case_logs ADD COLUMN source_deadline_id TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_case_logs_source_deadline ON case_logs(source_deadline_id)');

  const chatMsgColumns = db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>;
  if (!chatMsgColumns.some((col) => col.name === 'channel')) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'assistant'");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_chat_case_channel ON chat_messages(case_id, channel, created_at)');

  const chatRevColumns = db.prepare('PRAGMA table_info(chat_session_revisions)').all() as Array<{ name: string }>;
  if (!chatRevColumns.some((col) => col.name === 'todos_logs_revision')) {
    db.exec('ALTER TABLE chat_session_revisions ADD COLUMN todos_logs_revision INTEGER NOT NULL DEFAULT 0');
  }

  // v0.147（V5）：支持单案多对话线程（chat_threads + chat_messages.thread_id，向后兼容 NULL/'default'）
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_threads (
      id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'assistant',
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (id, case_id, channel),
      FOREIGN KEY(case_id) REFERENCES cases(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_chat_threads_case_channel ON chat_threads(case_id, channel, updated_at DESC);
  `);
  const chatMsgColumnsAfter = db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>;
  if (!chatMsgColumnsAfter.some((col) => col.name === 'thread_id')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN thread_id TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_chat_case_channel_thread ON chat_messages(case_id, channel, thread_id, created_at)');

  // v0.137（B1）：执行编号 SQL 增量迁移（空库自动建表，已有库有待迁移项时先 VACUUM INTO 备份）
  try {
    runDbMigrations(db, {
      dbPath,
      // 本轮内联结构升级前已备份过时不再重复备份，避免一次升级生成两份同源快照。
      backupBeforeMigrate: dbExistedBeforeOpen && !preChangeBackupCreated
    });
  } catch (error) {
    db.close();
    throw error;
  }

  // 文件夹类型标记与反向改名回滚日志、单案标识缓存（仅增量追加，不改旧表）
  db.exec(`
    CREATE TABLE IF NOT EXISTS folder_rename_journal (
      operation_id TEXT PRIMARY KEY,
      case_id TEXT,
      portable_case_id TEXT,
      action TEXT NOT NULL,
      old_path TEXT NOT NULL,
      new_path TEXT NOT NULL,
      backup_metadata_json TEXT,
      backup_marker_text TEXT,
      state TEXT NOT NULL,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_folder_rename_journal_state ON folder_rename_journal(state, updated_at DESC);

    CREATE TABLE IF NOT EXISTS case_folder_identity_cache (
      local_case_id TEXT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
      portable_case_id TEXT NOT NULL,
      key_version INTEGER NOT NULL DEFAULT 1,
      sync_state TEXT NOT NULL DEFAULT 'ok',
      detail_json TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  // 协作本地表结构在启动时统一初始化（含旧库升级前备份），避免首次业务调用处于事务中才升级。
  ensureCollabLocalSchema(db, { skipBackup: preChangeBackupCreated });
  ensureLogLocalSchemaV2(db, { skipBackup: preChangeBackupCreated });
  dbInstance = db;
  ensureWorkbenchUxSchema();
  return db;
}

function parseBusinessCategory(raw: unknown, profileJson?: unknown): CaseBusinessCategory | undefined {
  const val = typeof raw === 'string' && raw ? raw : undefined;
  if (val === 'civil' || val === 'criminal' || val === 'retainer' || val === 'non_litigation' || val === 'bankruptcy') {
    return val;
  }
  if (typeof profileJson === 'string' && profileJson) {
    try {
      const parsed = JSON.parse(profileJson) as { businessCategory?: unknown };
      if (
        parsed.businessCategory === 'civil' ||
        parsed.businessCategory === 'criminal' ||
        parsed.businessCategory === 'retainer' ||
        parsed.businessCategory === 'non_litigation' ||
        parsed.businessCategory === 'bankruptcy'
      ) {
        return parsed.businessCategory;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

function normalizeProfileObject(caseId: string, parsed: Partial<CaseProfile> | null | undefined): CaseProfile {
  const value = parsed && typeof parsed === 'object' ? parsed : {};
  return {
    caseId,
    caseName: typeof value.caseName === 'string' ? value.caseName : '',
    caseNumber: typeof value.caseNumber === 'string' ? value.caseNumber : '',
    court: typeof value.court === 'string' ? value.court : '',
    causeOfAction: typeof value.causeOfAction === 'string' ? value.causeOfAction : '',
    stage: typeof value.stage === 'string' && value.stage ? value.stage : '一审',
    ourPosition: PARTY_POSITIONS.includes(value.ourPosition as PartyPosition)
      ? value.ourPosition as PartyPosition
      : 'plaintiff',
    businessCategory: value.businessCategory,
    attorney: typeof value.attorney === 'string' ? value.attorney : undefined,
    excluded: typeof value.excluded === 'boolean' ? value.excluded : undefined,
    excludedAt: typeof value.excludedAt === 'string' ? value.excludedAt : undefined,
    workStatus: value.workStatus,
    workStatusManuallySet: typeof value.workStatusManuallySet === 'boolean' ? value.workStatusManuallySet : undefined,
    closedDate: typeof value.closedDate === 'string' ? value.closedDate : undefined,
    workingRootPath: typeof value.workingRootPath === 'string' ? value.workingRootPath : undefined,
    archiveNo: typeof value.archiveNo === 'string' ? value.archiveNo : undefined,
    archivedAt: typeof value.archivedAt === 'string' ? value.archivedAt : undefined,
    ourParties: Array.isArray(value.ourParties) ? value.ourParties : [],
    opponentParties: Array.isArray(value.opponentParties) ? value.opponentParties : [],
    thirdParties: Array.isArray(value.thirdParties) ? value.thirdParties : [],
    templateKey: (value.templateKey || 'civil_first') as LitigationTemplateKey,
    autoArchiveThreshold: typeof value.autoArchiveThreshold === 'number' ? value.autoArchiveThreshold : 0.85,
    notes: typeof value.notes === 'string' ? value.notes : '',
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : ''
  };
}

function profileFromRow(r: Record<string, unknown>): CaseProfile {
  let parsed: Partial<CaseProfile> | null = null;
  if (typeof r.profile_json === 'string' && r.profile_json) {
    try { parsed = JSON.parse(r.profile_json) as Partial<CaseProfile>; } catch { parsed = null; }
  }
  const profile = normalizeProfileObject(String(r.id), parsed);
  // Columns are the last-resort mirror for rows written before profile_json
  // contained a field; disk metadata still takes precedence in the resolver.
  if (!profile.caseName && typeof r.name === 'string') profile.caseName = r.name;
  if (!profile.caseNumber && typeof r.case_number === 'string') profile.caseNumber = r.case_number;
  if (!profile.court && typeof r.court === 'string') profile.court = r.court;
  if (!profile.causeOfAction && typeof r.cause_of_action === 'string') profile.causeOfAction = r.cause_of_action;
  if (!profile.stage && typeof r.stage === 'string') profile.stage = r.stage;
  if (!profile.ourPosition && typeof r.our_position === 'string') profile.ourPosition = r.our_position as PartyPosition;
  if (!profile.businessCategory) profile.businessCategory = parseBusinessCategory(r.business_category, r.profile_json);
  if (!profile.templateKey && typeof r.template_key === 'string') profile.templateKey = r.template_key as LitigationTemplateKey;
  return profile;
}

const PARTY_POSITIONS: readonly PartyPosition[] = ['plaintiff', 'defendant', 'third_party', 'appellant', 'appellee'];

export function listCases(): CaseSummary[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM documents d WHERE d.case_id = c.id) AS file_count,
        (SELECT COUNT(*) FROM documents d WHERE d.case_id = c.id AND (d.folder_path = ? OR d.needs_review = 1)) AS inbox_count
       FROM cases c
       ORDER BY c.updated_at DESC`
    )
    .all(INBOX_FOLDER_PATH) as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const base = profileFromRow(r);
    const profile = resolveStoredCaseProfile(base, String(r.root_path));
    return {
      id: base.caseId,
      name: profile.caseName || String(r.name || ''),
      caseNumber: profile.caseNumber || '',
      court: profile.court || '',
      stage: profile.stage || '一审',
      ourPosition: profile.ourPosition,
      businessCategory: profile.businessCategory || parseBusinessCategory(r.business_category, r.profile_json),
      attorney: profile.attorney?.trim() || attorneyFromProfileJson(r.profile_json, String(r.root_path)),
      workStatus: profile.workStatus || normalizeWorkStatus(profile),
      excluded: Boolean(profile.excluded),
      templateKey: profile.templateKey,
      rootPath: String(r.root_path),
      fileCount: Number(r.file_count || 0),
      inboxCount: Number(r.inbox_count || 0),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at)
    };
  });
}

export function getCaseRow(caseId: string): { rootPath: string; profile: CaseProfile } | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM cases WHERE id = ?').get(caseId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const rootPath = String(row.root_path);
  const base = profileFromRow(row);
  const profile = resolveStoredCaseProfile(base, rootPath);
  if (!profile.attorney?.trim()) profile.attorney = readConfirmedAttorney(rootPath);
  return {
    rootPath,
    profile
  };
}

function serializeProfileJson(db: DatabaseSync, profile: CaseProfile, isNew: boolean): string {
  if (!isNew) {
    try {
      const row = db.prepare('SELECT profile_json FROM cases WHERE id = ?').get(profile.caseId) as
        | { profile_json?: string }
        | undefined;
      if (row?.profile_json) {
        const parsed = JSON.parse(row.profile_json) as { fieldManualEdits?: unknown };
        if (
          parsed?.fieldManualEdits &&
          typeof parsed.fieldManualEdits === 'object' &&
          !Array.isArray(parsed.fieldManualEdits)
        ) {
          return JSON.stringify({ ...profile, fieldManualEdits: parsed.fieldManualEdits });
        }
      }
    } catch {
      // 旧库存在损坏 JSON 时不阻塞资料保存
    }
  }
  return JSON.stringify(profile);
}

export function saveCaseRow(profile: CaseProfile, rootPath: string, isNew = false): void {
  const db = getDb();
  const now = new Date().toISOString();
  profile.updatedAt = now;
  const businessCategory = profile.businessCategory || null;
  const profileJson = serializeProfileJson(db, profile, isNew);
  if (isNew) {
    db.prepare(
      `INSERT INTO cases (id, name, case_number, court, cause_of_action, stage, our_position, business_category, template_key, root_path, profile_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      profile.caseId,
      profile.caseName,
      profile.caseNumber,
      profile.court,
      profile.causeOfAction,
      profile.stage,
      profile.ourPosition,
      businessCategory,
      profile.templateKey,
      rootPath,
      profileJson,
      now,
      now
    );
  } else {
    db.prepare(
      `UPDATE cases SET name=?, case_number=?, court=?, cause_of_action=?, stage=?, our_position=?, business_category=?, template_key=?, profile_json=?, updated_at=? WHERE id=?`
    ).run(
      profile.caseName,
      profile.caseNumber,
      profile.court,
      profile.causeOfAction,
      profile.stage,
      profile.ourPosition,
      businessCategory,
      profile.templateKey,
      profileJson,
      now,
      profile.caseId
    );
  }
}

export function updateCaseRootPath(caseId: string, rootPath: string): void {
  const db = getDb();
  db.prepare('UPDATE cases SET root_path = ?, updated_at = ? WHERE id = ?').run(rootPath, new Date().toISOString(), caseId);
}

export function deleteCaseRow(caseId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cases WHERE id = ?').run(caseId);
}

interface CaseDismissalRow {
  id: string;
  root_path: string;
  case_name: string;
  profile_snapshot_json: string | null;
  document_count: number;
  source: string;
  dismissed_at: string;
}

function mapDismissalRow(row: CaseDismissalRow): CaseDismissal {
  let snapshot: CaseProfile | null = null;
  if (row.profile_snapshot_json) {
    try { snapshot = JSON.parse(row.profile_snapshot_json) as CaseProfile; } catch { snapshot = null; }
  }
  return {
    id: row.id,
    rootPath: row.root_path,
    caseName: row.case_name,
    profileSnapshot: snapshot,
    documentCount: row.document_count || 0,
    dismissedAt: row.dismissed_at,
    source: row.source === 'bulk' ? 'bulk' : 'manual'
  };
}

export function listCaseDismissals(): CaseDismissal[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM case_dismissals ORDER BY dismissed_at DESC')
    .all() as unknown as CaseDismissalRow[];
  return rows.map(mapDismissalRow);
}

export function getCaseDismissalPaths(): Set<string> {
  const db = getDb();
  const rows = db.prepare('SELECT root_path FROM case_dismissals').all() as Array<{ root_path: string }>;
  return new Set(rows.map((r) => r.root_path));
}

export function upsertCaseDismissal(input: {
  rootPath: string;
  caseName: string;
  profileSnapshot: CaseProfile | null;
  documentCount: number;
  source?: 'manual' | 'bulk';
}): CaseDismissal {
  const db = getDb();
  const normalized = path.resolve(input.rootPath);
  const existing = db.prepare('SELECT * FROM case_dismissals WHERE root_path = ?').get(normalized) as CaseDismissalRow | undefined;
  if (existing) return mapDismissalRow(existing);
  const id = `dismiss_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO case_dismissals (id, root_path, case_name, profile_snapshot_json, document_count, source, dismissed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    normalized,
    input.caseName,
    input.profileSnapshot ? JSON.stringify(input.profileSnapshot) : null,
    Math.max(0, Math.trunc(input.documentCount)),
    input.source === 'bulk' ? 'bulk' : 'manual',
    now
  );
  return mapDismissalRow(db.prepare('SELECT * FROM case_dismissals WHERE id = ?').get(id) as unknown as CaseDismissalRow);
}

export function deleteCaseDismissal(id: string): CaseDismissal | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM case_dismissals WHERE id = ?').get(id) as CaseDismissalRow | undefined;
  if (!row) return null;
  db.prepare('DELETE FROM case_dismissals WHERE id = ?').run(id);
  return mapDismissalRow(row);
}

function mapDocRow(r: Record<string, unknown>): CaseDocument {
  return {
    id: String(r.id),
    caseId: String(r.case_id),
    folderPath: String(r.folder_path),
    fileName: String(r.file_name),
    originalFileName: String(r.original_file_name),
    relPath: String(r.rel_path),
    ext: String(r.ext),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    sha256: String(r.sha256),
    pageCount: Number(r.page_count || 1),
    parseStatus: String(r.parse_status) as CaseDocument['parseStatus'],
    parseMethod: (r.parse_method ? String(r.parse_method) : undefined) as CaseDocument['parseMethod'],
    parseError: r.parse_error ? String(r.parse_error) : undefined,
    docType: r.doc_type ? String(r.doc_type) : undefined,
    partyRole: (r.party_role ? String(r.party_role) : undefined) as CaseDocument['partyRole'],
    docDate: r.doc_date ? String(r.doc_date) : undefined,
    summary: r.summary ? String(r.summary) : undefined,
    visualNotes: r.visual_notes ? String(r.visual_notes) : undefined,
    confidence: r.confidence !== null && r.confidence !== undefined ? Number(r.confidence) : undefined,
    archiveReason: r.archive_reason ? String(r.archive_reason) : undefined,
    isArchived: Boolean(r.is_archived),
    needsReview: Boolean(r.needs_review),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  };
}

export function listDocuments(caseId: string): CaseDocument[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM documents WHERE case_id = ? ORDER BY folder_path ASC, file_name ASC')
    .all(caseId) as Array<Record<string, unknown>>;
  return rows.map(mapDocRow);
}

export function getDocument(docId: string): CaseDocument | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapDocRow(row) : null;
}

export function listDocumentsWithSha(caseId: string, sha256: string): CaseDocument[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM documents WHERE case_id = ? AND sha256 = ? ORDER BY updated_at DESC, id')
    .all(caseId, sha256) as Array<Record<string, unknown>>;
  return rows.map(mapDocRow);
}

export function getDocumentAtPath(caseId: string, relPath: string, sha256: string): CaseDocument | null {
  const row = getDb().prepare(
    'SELECT * FROM documents WHERE case_id = ? AND rel_path = ? ORDER BY (sha256 = ?) DESC, updated_at DESC, id LIMIT 1'
  ).get(caseId, relPath, sha256) as Record<string, unknown> | undefined;
  return row ? mapDocRow(row) : null;
}

export function upsertDocument(doc: CaseDocument): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO documents (
      id, case_id, folder_path, file_name, original_file_name, rel_path, ext, mime_type,
      size_bytes, sha256, page_count, parse_status, parse_method, parse_error, doc_type,
      party_role, doc_date, summary, visual_notes, confidence, archive_reason,
      is_archived, needs_review, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(id) DO UPDATE SET
      folder_path=excluded.folder_path,
      file_name=excluded.file_name,
      rel_path=excluded.rel_path,
      size_bytes=excluded.size_bytes,
      sha256=excluded.sha256,
      page_count=excluded.page_count,
      parse_status=excluded.parse_status,
      parse_method=excluded.parse_method,
      parse_error=excluded.parse_error,
      doc_type=excluded.doc_type,
      party_role=excluded.party_role,
      doc_date=excluded.doc_date,
      summary=excluded.summary,
      visual_notes=excluded.visual_notes,
      confidence=excluded.confidence,
      archive_reason=excluded.archive_reason,
      is_archived=excluded.is_archived,
      needs_review=excluded.needs_review,
      updated_at=excluded.updated_at`
  ).run(
    doc.id,
    doc.caseId,
    doc.folderPath,
    doc.fileName,
    doc.originalFileName,
    doc.relPath,
    doc.ext,
    doc.mimeType,
    doc.sizeBytes,
    doc.sha256,
    doc.pageCount,
    doc.parseStatus,
    doc.parseMethod ?? null,
    doc.parseError ?? null,
    doc.docType ?? null,
    doc.partyRole ?? null,
    doc.docDate ?? null,
    doc.summary ?? null,
    doc.visualNotes ?? null,
    doc.confidence ?? null,
    doc.archiveReason ?? null,
    doc.isArchived ? 1 : 0,
    doc.needsReview ? 1 : 0,
    doc.createdAt,
    doc.updatedAt
  );
  db.prepare('UPDATE cases SET updated_at = ? WHERE id = ?').run(doc.updatedAt, doc.caseId);
}

export function deleteDocumentRow(docId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM documents WHERE id = ?').run(docId);
}

export function withDocumentTransaction<T>(write: () => T): T {
  const db = getDb();
  const savepoint = `document_${crypto.randomUUID().replaceAll('-', '')}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    const result = write();
    db.exec(`RELEASE ${savepoint}`);
    return result;
  } catch (error) {
    db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    throw error;
  }
}

export function saveDocumentPages(caseId: string, docId: string, pages: DocumentPage[]): void {
  withDocumentTransaction(() => {
    const db = getDb();
    db.prepare('DELETE FROM document_pages WHERE doc_id = ?').run(docId);
    const stmt = db.prepare(
      'INSERT INTO document_pages (doc_id, case_id, page_number, text, ocr_corrected, locator_type, start_line, end_line) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const p of pages) {
      stmt.run(
        docId,
        caseId,
        p.pageNumber,
        p.text,
        p.ocrCorrected ? 1 : 0,
        p.locatorType || 'physical_page',
        p.startLine ?? null,
        p.endLine ?? null
      );
    }
  });
}

export function getDocumentPages(docId: string): DocumentPage[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT page_number, text, ocr_corrected, locator_type, start_line, end_line FROM document_pages WHERE doc_id = ? ORDER BY page_number ASC')
    .all(docId) as Array<{
    page_number: number;
    text: string;
    ocr_corrected: number;
    locator_type: string;
    start_line: number | null;
    end_line: number | null;
  }>;
  return rows.map((r) => ({
    pageNumber: r.page_number,
    text: r.text,
    ocrCorrected: Boolean(r.ocr_corrected),
    locatorType: r.locator_type as DocumentPage['locatorType'],
    startLine: r.start_line ?? undefined,
    endLine: r.end_line ?? undefined
  }));
}

export function updateSinglePageText(docId: string, pageNumber: number, text: string): void {
  const db = getDb();
  db.prepare(
    'UPDATE document_pages SET text = ?, ocr_corrected = 1 WHERE doc_id = ? AND page_number = ?'
  ).run(text, docId, pageNumber);
}

export interface EvidenceSearchHit {
  docId: string;
  fileName: string;
  folderPath: string;
  pageNumber: number;
  snippet: string;
}

export function searchEvidence(caseId: string, query: string, limit = 12): EvidenceSearchHit[] {
  const db = getDb();
  const terms = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  if (terms.length === 0) return [];

  const clauses = terms.map(() => '(p.text LIKE ? OR d.file_name LIKE ? OR COALESCE(d.summary, \'\') LIKE ?)');
  const params: Array<string | number> = [caseId];
  for (const term of terms) {
    const like = `%${term}%`;
    params.push(like, like, like);
  }
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT p.doc_id, d.file_name, d.folder_path, p.page_number, p.text
       FROM document_pages p
       JOIN documents d ON d.id = p.doc_id
       WHERE p.case_id = ? AND (${clauses.join(' AND ')})
       ORDER BY d.folder_path ASC, p.page_number ASC
       LIMIT ?`
    )
    .all(...params) as Array<{
    doc_id: string;
    file_name: string;
    folder_path: string;
    page_number: number;
    text: string;
  }>;

  // Fallback to OR matching if AND returned nothing and multiple terms were provided
  let finalRows = rows;
  if (finalRows.length === 0 && terms.length > 1) {
    const orClauses = terms.map(() => 'p.text LIKE ?');
    const orParams: Array<string | number> = [caseId, ...terms.map((t) => `%${t}%`), limit];
    finalRows = db
      .prepare(
        `SELECT p.doc_id, d.file_name, d.folder_path, p.page_number, p.text
         FROM document_pages p
         JOIN documents d ON d.id = p.doc_id
         WHERE p.case_id = ? AND (${orClauses.join(' OR ')})
         ORDER BY d.folder_path ASC, p.page_number ASC
         LIMIT ?`
      )
      .all(...orParams) as typeof rows;
  }

  return finalRows.map((r) => {
    const firstTerm = terms[0];
    const idx = r.text.toLowerCase().indexOf(firstTerm.toLowerCase());
    const start = Math.max(0, idx >= 0 ? idx - 80 : 0);
    const snippet = r.text.slice(start, start + 260).replace(/\s+/g, ' ');
    return {
      docId: r.doc_id,
      fileName: r.file_name,
      folderPath: r.folder_path,
      pageNumber: r.page_number,
      snippet
    };
  });
}

export interface GlobalEvidenceHit {
  caseId: string;
  docId: string;
  fileName: string;
  folderPath: string;
  pageNumber: number;
  snippet: string;
  score: number;
}

/**
 * 跨案件全文检索：不限定 caseId，供微信助理「问什么直接答什么」使用。
 * OR 匹配任一检索词，多取一些行后在内存里按命中词权重排序，由调用方截 Top N。
 */
export function searchEvidenceGlobal(terms: string[], limit = 200): GlobalEvidenceHit[] {
  const db = getDb();
  const clean = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2))].slice(0, 8);
  if (!clean.length) return [];

  const clauses = clean.map(
    () => "(p.text LIKE ? OR d.file_name LIKE ? OR COALESCE(d.summary, '') LIKE ?)"
  );
  const params: Array<string | number> = [];
  for (const term of clean) {
    const like = `%${term}%`;
    params.push(like, like, like);
  }
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT p.doc_id, p.case_id, p.page_number, p.text, d.file_name, d.folder_path
       FROM document_pages p
       JOIN documents d ON d.id = p.doc_id
       WHERE ${clauses.join(' OR ')}
       LIMIT ?`
    )
    .all(...params) as Array<{
    doc_id: string;
    case_id: string;
    page_number: number;
    text: string;
    file_name: string;
    folder_path: string;
  }>;

  return rows
    .map((r) => {
      const haystack = `${r.file_name} ${r.text}`;
      let score = 0;
      for (const term of clean) if (haystack.includes(term)) score += term.length;
      const first = clean.find((t) => r.text.includes(t)) || clean[0];
      const idx = r.text.indexOf(first);
      const start = Math.max(0, idx >= 0 ? idx - 100 : 0);
      return {
        caseId: r.case_id,
        docId: r.doc_id,
        fileName: r.file_name,
        folderPath: r.folder_path,
        pageNumber: r.page_number,
        snippet: r.text.slice(start, start + 320).replace(/\s+/g, ' '),
        score
      };
    })
    .sort((a, b) => b.score - a.score);
}

export interface GlobalDocumentHit {
  caseId: string;
  docId: string;
  fileName: string;
  folderPath: string;
  parseStatus: string;
  hasParsedPages: boolean;
  score: number;
}

/**
 * 跨案件按文件名/原始文件名/摘要检索文档，不要求已有解析页。
 * 扫描件、尚未 OCR 的文件也能作为「文件线索」返回。
 */
export function searchDocumentsGlobal(terms: string[], limit = 40): GlobalDocumentHit[] {
  const db = getDb();
  const clean = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2))].slice(0, 8);
  if (!clean.length) return [];

  const clauses = clean.map(
    () => "(d.file_name LIKE ? OR d.original_file_name LIKE ? OR COALESCE(d.summary, '') LIKE ?)"
  );
  const params: Array<string | number> = [];
  for (const term of clean) {
    const like = `%${term}%`;
    params.push(like, like, like);
  }
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT d.id, d.case_id, d.file_name, d.folder_path, d.parse_status,
              EXISTS(SELECT 1 FROM document_pages p WHERE p.doc_id = d.id) AS has_pages
       FROM documents d
       WHERE ${clauses.join(' OR ')}
       LIMIT ?`
    )
    .all(...params) as Array<{
    id: string;
    case_id: string;
    file_name: string;
    folder_path: string;
    parse_status: string;
    has_pages: number;
  }>;

  return rows
    .map((r) => {
      let score = 0;
      for (const term of clean) if (r.file_name.includes(term)) score += term.length;
      return {
        caseId: r.case_id,
        docId: r.id,
        fileName: r.file_name,
        folderPath: r.folder_path,
        parseStatus: r.parse_status,
        hasParsedPages: Boolean(r.has_pages),
        score
      };
    })
    .sort((a, b) => b.score - a.score);
}

function normalizeChatThreadKey(threadId?: string | null): string {
  const trimmed = (threadId || '').trim();
  return !trimmed || trimmed === 'default' ? 'default' : trimmed;
}

function autoThreadTitleFromText(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '新对话';
  return cleaned.length > 22 ? `${cleaned.slice(0, 22)}…` : cleaned;
}

export function listChatThreads(caseId: string, channel: ChatMessageChannel = 'assistant'): ChatThreadRecord[] {
  const db = getDb();
  const normalizedChannel: ChatMessageChannel = channel === 'todos_logs' ? 'todos_logs' : 'assistant';
  const rows = db.prepare(
    `SELECT id, case_id, channel, title, created_at, updated_at
     FROM chat_threads
     WHERE case_id = ? AND channel = ?
     ORDER BY updated_at DESC, rowid DESC`
  ).all(caseId, normalizedChannel) as Array<Record<string, unknown>>;

  const statsRows = db.prepare(
    `SELECT COALESCE(NULLIF(thread_id, ''), 'default') AS thread_key,
            COUNT(*) AS cnt,
            MIN(created_at) AS first_at,
            MAX(created_at) AS last_at
     FROM chat_messages
     WHERE case_id = ? AND COALESCE(channel, 'assistant') = ?
     GROUP BY thread_key`
  ).all(caseId, normalizedChannel) as Array<Record<string, unknown>>;
  const stats = new Map<string, { cnt: number; firstAt: string | null; lastAt: string | null }>();
  for (const row of statsRows) {
    stats.set(String(row.thread_key), {
      cnt: Number(row.cnt || 0),
      firstAt: row.first_at ? String(row.first_at) : null,
      lastAt: row.last_at ? String(row.last_at) : null
    });
  }

  const byId = new Map<string, ChatThreadRecord>();
  for (const r of rows) {
    const id = String(r.id);
    const stat = stats.get(id);
    byId.set(id, {
      id,
      caseId: String(r.case_id),
      channel: String(r.channel) as ChatMessageChannel,
      title: String(r.title),
      messageCount: stat?.cnt ?? 0,
      lastMessageAt: stat?.lastAt ?? null,
      createdAt: String(r.created_at),
      updatedAt: stat?.lastAt && stat.lastAt > String(r.updated_at) ? stat.lastAt : String(r.updated_at)
    });
  }

  const legacyStat = stats.get('default');
  if (legacyStat && legacyStat.cnt > 0 && !byId.has('default')) {
    const firstUser = db.prepare(
      `SELECT content FROM chat_messages
       WHERE case_id = ? AND COALESCE(channel, 'assistant') = ?
         AND COALESCE(NULLIF(thread_id, ''), 'default') = 'default' AND role = 'user'
       ORDER BY created_at ASC, rowid ASC LIMIT 1`
    ).get(caseId, normalizedChannel) as { content?: string } | undefined;
    const nowFallback = legacyStat.lastAt || legacyStat.firstAt || new Date().toISOString();
    byId.set('default', {
      id: 'default',
      caseId,
      channel: normalizedChannel,
      title: firstUser?.content ? autoThreadTitleFromText(firstUser.content) : '历史对话',
      messageCount: legacyStat.cnt,
      lastMessageAt: legacyStat.lastAt,
      createdAt: legacyStat.firstAt || nowFallback,
      updatedAt: nowFallback
    });
  }

  return Array.from(byId.values()).sort((a, b) =>
    (b.lastMessageAt || b.updatedAt).localeCompare(a.lastMessageAt || a.updatedAt)
  );
}

export function canUseChatThread(
  caseId: string,
  channel: ChatMessageChannel,
  threadId: string
): boolean {
  if (!getCaseRow(caseId)) return false;
  const key = normalizeChatThreadKey(threadId);
  if (key === 'default') return true;
  return listChatThreads(caseId, channel).some((thread) => thread.id === key);
}

export function createChatThread(
  caseId: string,
  channel: ChatMessageChannel = 'assistant',
  title = '新对话'
): ChatThreadRecord {
  const db = getDb();
  const normalizedChannel: ChatMessageChannel = channel === 'todos_logs' ? 'todos_logs' : 'assistant';
  const now = new Date().toISOString();
  const id = `thr_${crypto.randomUUID().slice(0, 10)}`;
  const cleanTitle = (title || '').trim().slice(0, 60) || '新对话';
  db.prepare(
    `INSERT INTO chat_threads (id, case_id, channel, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, caseId, normalizedChannel, cleanTitle, now, now);
  return {
    id,
    caseId,
    channel: normalizedChannel,
    title: cleanTitle,
    messageCount: 0,
    lastMessageAt: null,
    createdAt: now,
    updatedAt: now
  };
}

export function renameChatThread(
  caseId: string,
  channel: ChatMessageChannel,
  threadId: string,
  title: string
): ChatThreadRecord | null {
  const db = getDb();
  const normalizedChannel: ChatMessageChannel = channel === 'todos_logs' ? 'todos_logs' : 'assistant';
  const key = normalizeChatThreadKey(threadId);
  const cleanTitle = (title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!cleanTitle) return null;
  const now = new Date().toISOString();
  const existing = db.prepare(
    'SELECT id FROM chat_threads WHERE id = ? AND case_id = ? AND channel = ?'
  ).get(key, caseId, normalizedChannel) as { id?: string } | undefined;
  if (!existing) {
    if (key !== 'default') return null;
    const hasLegacy = db.prepare(
      `SELECT 1 FROM chat_messages
       WHERE case_id = ? AND COALESCE(channel, 'assistant') = ?
         AND COALESCE(NULLIF(thread_id, ''), 'default') = 'default' LIMIT 1`
    ).get(caseId, normalizedChannel);
    if (!hasLegacy) return null;
    db.prepare(
      `INSERT INTO chat_threads (id, case_id, channel, title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('default', caseId, normalizedChannel, cleanTitle, now, now);
  } else {
    db.prepare(
      'UPDATE chat_threads SET title = ?, updated_at = ? WHERE id = ? AND case_id = ? AND channel = ?'
    ).run(cleanTitle, now, key, caseId, normalizedChannel);
  }
  return listChatThreads(caseId, normalizedChannel).find((t) => t.id === key) || null;
}

export function deleteChatThread(
  caseId: string,
  channel: ChatMessageChannel,
  threadId: string
): boolean {
  const normalizedChannel: ChatMessageChannel = channel === 'todos_logs' ? 'todos_logs' : 'assistant';
  const key = normalizeChatThreadKey(threadId);
  return withDocumentTransaction(() => {
    const db = getDb();
    const deletedMessages = db.prepare(
      `DELETE FROM chat_messages
       WHERE case_id = ? AND COALESCE(channel, 'assistant') = ?
         AND COALESCE(NULLIF(thread_id, ''), 'default') = ?`
    ).run(caseId, normalizedChannel, key);
    const deletedThread = db.prepare(
      'DELETE FROM chat_threads WHERE id = ? AND case_id = ? AND channel = ?'
    ).run(key, caseId, normalizedChannel);
    if (deletedMessages.changes === 0 && deletedThread.changes === 0) return false;
    if (normalizedChannel === 'todos_logs') {
      db.prepare(`INSERT INTO chat_session_revisions (case_id, revision, todos_logs_revision) VALUES (?, 0, 1)
        ON CONFLICT(case_id) DO UPDATE SET todos_logs_revision = todos_logs_revision + 1`).run(caseId);
    } else {
      db.prepare(`INSERT INTO chat_session_revisions (case_id, revision, todos_logs_revision) VALUES (?, 1, 0)
        ON CONFLICT(case_id) DO UPDATE SET revision = revision + 1`).run(caseId);
    }
    return true;
  });
}

export function listChatMessages(
  caseId: string,
  channel: ChatMessageChannel = 'assistant',
  threadId?: string
): ChatMessageRecord[] {
  const db = getDb();
  const normalizedChannel: ChatMessageChannel = channel === 'todos_logs' ? 'todos_logs' : 'assistant';
  const rows = (
    threadId === undefined
      ? db.prepare(
          "SELECT * FROM chat_messages WHERE case_id = ? AND COALESCE(channel, 'assistant') = ? ORDER BY created_at ASC, rowid ASC"
        ).all(caseId, normalizedChannel)
      : db.prepare(
          `SELECT * FROM chat_messages
           WHERE case_id = ? AND COALESCE(channel, 'assistant') = ?
             AND COALESCE(NULLIF(thread_id, ''), 'default') = ?
           ORDER BY created_at ASC, rowid ASC`
        ).all(caseId, normalizedChannel, normalizeChatThreadKey(threadId))
  ) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    let metadata: ChatMessageRecord['metadata'];
    if (r.metadata_json) {
      try { metadata = JSON.parse(String(r.metadata_json)) as ChatMessageRecord['metadata']; } catch { metadata = undefined; }
    }
    const rawThread = r.thread_id ? String(r.thread_id) : undefined;
    return {
      id: String(r.id),
      caseId: String(r.case_id),
      channel: (r.channel ? String(r.channel) : 'assistant') as ChatMessageChannel,
      ...(rawThread ? { threadId: rawThread } : {}),
      role: String(r.role) as ChatMessageRecord['role'],
      skillId: r.skill_id ? String(r.skill_id) : undefined,
      content: String(r.content),
      metadata,
      createdAt: String(r.created_at)
    };
  });
}

export function insertChatMessage(msg: ChatMessageRecord): void {
  const db = getDb();
  const channel: ChatMessageChannel = msg.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
  const threadKey = normalizeChatThreadKey(msg.threadId);
  const storedThreadId = threadKey === 'default' ? null : threadKey;
  db.prepare(
    `INSERT INTO chat_messages (id, case_id, channel, thread_id, role, skill_id, content, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    msg.id,
    msg.caseId,
    channel,
    storedThreadId,
    msg.role,
    msg.skillId ?? null,
    msg.content,
    msg.metadata ? JSON.stringify(msg.metadata) : null,
    msg.createdAt
  );
  const threadRow = db.prepare(
    'SELECT title FROM chat_threads WHERE id = ? AND case_id = ? AND channel = ?'
  ).get(threadKey, msg.caseId, channel) as { title?: string } | undefined;
  if (threadRow) {
    const nextTitle = msg.role === 'user' && (!threadRow.title || threadRow.title === '新对话')
      ? autoThreadTitleFromText(msg.content)
      : threadRow.title || '新对话';
    db.prepare(
      'UPDATE chat_threads SET title = ?, updated_at = ? WHERE id = ? AND case_id = ? AND channel = ?'
    ).run(nextTitle, msg.createdAt, threadKey, msg.caseId, channel);
  }
}

export function updateChatMessageMetadata(msgId: string, metadata: ChatMessageRecord['metadata']): void {
  const db = getDb();
  db.prepare('UPDATE chat_messages SET metadata_json = ? WHERE id = ?').run(
    metadata ? JSON.stringify(metadata) : null,
    msgId
  );
}

export function clearChatMessages(
  caseId: string,
  channel: ChatMessageChannel = 'assistant',
  threadId?: string
): void {
  const normalizedChannel: ChatMessageChannel = channel === 'todos_logs' ? 'todos_logs' : 'assistant';
  withDocumentTransaction(() => {
    const db = getDb();
    if (threadId !== undefined) {
      db.prepare(
        `DELETE FROM chat_messages
         WHERE case_id = ? AND COALESCE(channel, 'assistant') = ?
           AND COALESCE(NULLIF(thread_id, ''), 'default') = ?`
      ).run(caseId, normalizedChannel, normalizeChatThreadKey(threadId));
    } else {
      db.prepare("DELETE FROM chat_messages WHERE case_id = ? AND COALESCE(channel, 'assistant') = ?").run(caseId, normalizedChannel);
    }
    if (normalizedChannel === 'todos_logs') {
      db.prepare(`INSERT INTO chat_session_revisions (case_id, revision, todos_logs_revision) VALUES (?, 0, 1)
        ON CONFLICT(case_id) DO UPDATE SET todos_logs_revision = todos_logs_revision + 1`).run(caseId);
    } else {
      db.prepare(`INSERT INTO chat_session_revisions (case_id, revision, todos_logs_revision) VALUES (?, 1, 0)
        ON CONFLICT(case_id) DO UPDATE SET revision = revision + 1`).run(caseId);
    }
  });
}

export function getChatSessionRevision(caseId: string, channel: ChatMessageChannel = 'assistant'): number {
  const row = getDb().prepare('SELECT revision, todos_logs_revision FROM chat_session_revisions WHERE case_id = ?').get(caseId) as
    | { revision?: number; todos_logs_revision?: number }
    | undefined;
  if (!row) return 0;
  return channel === 'todos_logs' ? Number(row.todos_logs_revision || 0) : Number(row.revision || 0);
}

export function recordArchiveAction(entry: {
  id: string;
  caseId: string;
  batchId: string;
  docId: string;
  fromFolder: string;
  fromFileName: string;
  toFolder: string;
  toFileName: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO archive_history (id, case_id, batch_id, doc_id, from_folder, from_file_name, to_folder, to_file_name, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?)`
  ).run(
    entry.id,
    entry.caseId,
    entry.batchId,
    entry.docId,
    entry.fromFolder,
    entry.fromFileName,
    entry.toFolder,
    entry.toFileName,
    new Date().toISOString()
  );
}

export function getArchiveBatchHistory(batchId: string) {
  const db = getDb();
  return db
    .prepare('SELECT * FROM archive_history WHERE batch_id = ? AND status = ?')
    .all(batchId, 'applied') as Array<{
    id: string;
    case_id: string;
    batch_id: string;
    doc_id: string;
    from_folder: string;
    from_file_name: string;
    to_folder: string;
    to_file_name: string;
  }>;
}

export function markArchiveBatchReverted(batchId: string): void {
  const db = getDb();
  db.prepare("UPDATE archive_history SET status = 'reverted' WHERE batch_id = ?").run(batchId);
}

export function getSkillOverrides(): Record<string, boolean> {
  const db = getDb();
  const rows = db.prepare('SELECT skill_id, enabled FROM skill_overrides').all() as Array<{
    skill_id: string;
    enabled: number;
  }>;
  const map: Record<string, boolean> = {};
  for (const r of rows) map[r.skill_id] = Boolean(r.enabled);
  return map;
}

export function setSkillOverride(skillId: string, enabled: boolean): void {
  const db = getDb();
  db.prepare(
    'INSERT INTO skill_overrides (skill_id, enabled) VALUES (?, ?) ON CONFLICT(skill_id) DO UPDATE SET enabled=excluded.enabled'
  ).run(skillId, enabled ? 1 : 0);
}


export function closeDb(): void {
  if (!dbInstance) return;
  dbInstance.close();
  dbInstance = null;
}

export function ensureWorkbenchUxSchema(): void {
  const db = getDb();
  const required = [
    'ux_task_context', 'ux_task_reads', 'ux_task_approvals', 'ux_private_drafts',
    'ux_approval_targets', 'ux_evidence_operations', 'ux_deadline_completions'
  ];
  const existing = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'ux_%'").all() as Array<{ name: string }>).map((row) => row.name));
  if (required.every((name) => existing.has(name))) return;
  const dbPath = path.join(runtimeConfig.caseStorageRoot, '.litigation-harness.db');
  let hasExistingBusinessData = false;
  const userTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('cases','documents','case_logs','deadlines','standalone_todos','chat_messages','task_runs','agent_approvals','intake_commit_operations')").all() as Array<{ name: string }>;
  for (const table of userTables) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table.name.replace(/"/g, '""')}"`).get() as { count?: number };
    if (Number(row.count || 0) > 0) { hasExistingBusinessData = true; break; }
  }
  if (!workbenchUxBackupCreatedForCurrentDb && hasExistingBusinessData && fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
    const backupPath = createConsistentSqliteBackup(db, dbPath);
    // 备份必须可独立打开并读到结构；校验失败即停，不建立任何侧表。
    let backupReadable = false;
    try {
      const verifyDb = new DatabaseSync(backupPath, { readOnly: true });
      try {
        const row = verifyDb.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table'").get() as { count?: number };
        backupReadable = Number(row?.count || 0) > 0;
      } finally {
        verifyDb.close();
      }
    } catch { backupReadable = false; }
    if (!backupReadable) {
      throw new Error('UX 侧表升级前备份文件不可读，已中止且未建立任何侧表');
    }
    workbenchUxBackupCreatedForCurrentDb = true;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ux_task_context (
        task_id TEXT PRIMARY KEY, scope_id TEXT, case_id TEXT NOT NULL, channel TEXT NOT NULL,
        thread_id TEXT NOT NULL DEFAULT 'default', origin_tab TEXT, request_hash TEXT NOT NULL,
        user_message_id TEXT, assistant_message_id TEXT, phase TEXT NOT NULL,
        progress_text TEXT, progress_at TEXT, revision INTEGER NOT NULL DEFAULT 1,
        terminal_code TEXT, artifact_ids_json TEXT
      );
      CREATE TABLE IF NOT EXISTS ux_task_reads (
        scope_id TEXT NOT NULL, task_id TEXT NOT NULL, seen_revision INTEGER NOT NULL,
        seen_at TEXT NOT NULL, PRIMARY KEY(scope_id, task_id)
      );
      CREATE TABLE IF NOT EXISTS ux_task_approvals (
        task_id TEXT NOT NULL, approval_id TEXT NOT NULL, PRIMARY KEY(task_id, approval_id)
      );
      CREATE TABLE IF NOT EXISTS ux_private_drafts (
        scope_id TEXT NOT NULL, draft_id TEXT NOT NULL, kind TEXT NOT NULL,
        subject_key TEXT NOT NULL, editor_id TEXT NOT NULL, version INTEGER NOT NULL,
        base_version TEXT, payload_json TEXT NOT NULL, state TEXT NOT NULL,
        operation_id TEXT, updated_at TEXT NOT NULL, request_hash TEXT NOT NULL,
        PRIMARY KEY(scope_id, draft_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ux_private_drafts_active
        ON ux_private_drafts(scope_id, kind, subject_key) WHERE state IN ('editing','pending_verification');
      CREATE INDEX IF NOT EXISTS idx_ux_private_drafts_subject ON ux_private_drafts(scope_id, kind, subject_key);
      CREATE TABLE IF NOT EXISTS ux_approval_targets (
        approval_id TEXT PRIMARY KEY, scope_id TEXT, snapshot_json TEXT NOT NULL,
        target_digest TEXT NOT NULL, execution_state TEXT NOT NULL DEFAULT 'unclaimed',
        claim_id TEXT, claimed_at TEXT, completed_at TEXT, error_code TEXT
      );
      CREATE TABLE IF NOT EXISTS ux_evidence_operations (
        operation_id TEXT PRIMARY KEY, scope_id TEXT, case_id TEXT NOT NULL,
        request_hash TEXT NOT NULL, source_snapshot_json TEXT NOT NULL,
        state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, document_id TEXT,
        rel_path TEXT, sha256 TEXT, size_bytes INTEGER, receipt_json TEXT,
        updated_at TEXT NOT NULL, error_code TEXT
      );
      CREATE TABLE IF NOT EXISTS ux_deadline_completions (
        operation_id TEXT PRIMARY KEY, scope_id TEXT, deadline_id TEXT NOT NULL,
        case_id TEXT NOT NULL, expected_version TEXT NOT NULL, request_hash TEXT NOT NULL,
        state TEXT NOT NULL, next_id TEXT, receipt_json TEXT, updated_at TEXT NOT NULL
      );
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
