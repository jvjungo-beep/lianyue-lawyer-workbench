import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertSafeLocalSqliteRoot } from './nutstoreGuard.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export interface MigrationFile {
  version: string;
  name: string;
  fileName: string;
  filePath: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigrationRecord {
  version: string;
  name: string;
  checksum: string;
  appliedAt: string;
}

export interface RunDbMigrationsOptions {
  /** 数据库文件路径；留空或 ':memory:' 时跳过磁盘备份。 */
  dbPath?: string;
  /** 显式指定迁移 SQL 目录（主要用于测试或 CLI 覆盖）。 */
  migrationsDir?: string;
  /** dry-run 模式：只读检查，绝不建表、不写记录、不落盘备份。 */
  dryRun?: boolean;
  /**
   * 存在待执行迁移前是否先用 VACUUM INTO 备份主库。
   * 默认为 true（但仅在 dbPath 指向非空本地库文件时触发）。
   */
  backupBeforeMigrate?: boolean;
  /** 显式指定备份目录；默认 <dbDir>/_同步记录/db-backups。 */
  backupDir?: string;
}

export interface RunDbMigrationsResult {
  dryRun: boolean;
  migrationsDir: string;
  alreadyApplied: string[];
  pending: string[];
  applied: string[];
  backupPath?: string;
}

function normalizeSqlForChecksum(sql: string): string {
  return sql.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

function computeChecksum(sql: string): string {
  return crypto.createHash('sha256').update(normalizeSqlForChecksum(sql), 'utf-8').digest('hex');
}

export function resolveMigrationsDir(customDir?: string): string {
  if (customDir) return path.resolve(customDir);
  const candidates = [
    path.resolve(MODULE_DIR, '../migrations'),
    path.resolve(MODULE_DIR, './migrations')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }
  return candidates[0];
}

export function listMigrationFiles(customDir?: string): MigrationFile[] {
  const dir = resolveMigrationsDir(customDir);
  if (!fs.existsSync(dir)) return [];

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: MigrationFile[] = [];
  const seenVersions = new Map<string, string>();

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) continue;
    const match = MIGRATION_FILE_PATTERN.exec(entry.name);
    if (!match) {
      throw new Error(`迁移文件名不符合 NNNN_<snake_case>.sql 规范：${entry.name}`);
    }
    const [, version, name] = match;
    if (seenVersions.has(version)) {
      throw new Error(`检测到重复迁移编号 ${version}：${seenVersions.get(version)} 与 ${entry.name}`);
    }
    seenVersions.set(version, entry.name);
    const filePath = path.join(dir, entry.name);
    const sql = normalizeSqlForChecksum(fs.readFileSync(filePath, 'utf-8'));
    files.push({
      version,
      name,
      fileName: entry.name,
      filePath,
      sql,
      checksum: computeChecksum(sql)
    });
  }

  return files.sort((a, b) => a.version.localeCompare(b.version));
}

function hasMigrationTable(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get() as { name?: string } | undefined;
  return Boolean(row?.name);
}

export function listAppliedMigrations(db: DatabaseSync): AppliedMigrationRecord[] {
  if (!hasMigrationTable(db)) return [];
  const rows = db
    .prepare('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: string; name: string; checksum: string; applied_at: string }>;
  return rows.map((row) => ({
    version: String(row.version),
    name: String(row.name),
    checksum: String(row.checksum),
    appliedAt: String(row.applied_at)
  }));
}

function createPreMigrationBackup(db: DatabaseSync, dbPath: string, customBackupDir?: string): string {
  const backupDir = customBackupDir
    ? path.resolve(customBackupDir)
    : path.join(path.dirname(path.resolve(dbPath)), '_同步记录', 'db-backups');
  // 备份文件含全部业务数据，必须与主库同级隔离在非同步本机目录。
  assertSafeLocalSqliteRoot(backupDir);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `pre-migration-${stamp}-${crypto.randomUUID().slice(0, 8)}.db`);
  if (fs.existsSync(backupPath)) {
    throw new Error(`拒绝覆盖已有迁移备份文件：${backupPath}`);
  }
  // 先刷平 WAL，再通过 VACUUM INTO 生成一致性独立备份文件
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.prepare('VACUUM INTO ?').run(backupPath);
  try { fs.chmodSync(backupPath, 0o600); } catch { /* 某些文件系统不支持 chmod */ }
  return backupPath;
}

export function createConsistentSqliteBackup(db: DatabaseSync, dbPath: string, customBackupDir?: string): string {
  const backup = createPreMigrationBackup(db, dbPath, customBackupDir);
  // 旧库常规升级与后续 UX 侧表共用同一份快照，必须在第一处 DDL 之前验证它。
  if (process.platform !== 'win32' && (fs.statSync(backup).mode & 0o077)) throw new Error('数据库备份权限不安全');
  const readOnly = new DatabaseSync(backup, { readOnly: true });
  try {
    const checks = readOnly.prepare('PRAGMA quick_check').all();
    if (checks.length !== 1 || checks[0]?.quick_check !== 'ok'
      || readOnly.prepare('PRAGMA schema_version').get() == null
      || readOnly.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get()?.n !== db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get()?.n) {
      throw new Error('数据库备份完整性检查未通过，已中止迁移');
    }
  } finally { readOnly.close(); }
  return backup;
}

// getDb 只在空库或本轮已有前置备份时传入 backupBeforeMigrate=false。
// 连接级标记只供紧随其后的 UX 初始化消费一次，不能跳过后续单独缺表或缺索引升级。
const preparedConnections = new WeakSet<DatabaseSync>();
export function takeMigrationPreparation(db: DatabaseSync): boolean {
  return preparedConnections.delete(db);
}

/**
 * 执行编号 SQL 增量迁移。
 *
 * - 支持 dry-run（只读检查、零写入）；
 * - 重复执行幂等，并校验已应用迁移的 SHA-256 防篡改；
 * - 真正执行前若目标为本地已有数据库，自动 WAL checkpoint + VACUUM INTO 备份且绝不覆盖已有备份；
 * - 单条迁移在独立 BEGIN IMMEDIATE 事务中原子执行，失败即 ROLLBACK，不留半迁移状态。
 */
export function runDbMigrations(db: DatabaseSync, options: RunDbMigrationsOptions = {}): RunDbMigrationsResult {
  const migrationsDir = resolveMigrationsDir(options.migrationsDir);
  const dryRun = options.dryRun === true;
  const files = listMigrationFiles(migrationsDir);
  const appliedRecords = listAppliedMigrations(db);
  const appliedMap = new Map(appliedRecords.map((item) => [item.version, item]));

  const alreadyApplied: string[] = [];
  const pendingFiles: MigrationFile[] = [];

  for (const file of files) {
    const existing = appliedMap.get(file.version);
    if (existing) {
      if (existing.checksum !== file.checksum) {
        throw new Error(
          `迁移 ${file.fileName} 内容已被修改（已记录摘要 ${existing.checksum.slice(0, 12)}，当前 ${file.checksum.slice(0, 12)}），请改用新编号追加增量迁移`
        );
      }
      alreadyApplied.push(file.version);
    } else {
      pendingFiles.push(file);
    }
  }

  const pending = pendingFiles.map((item) => item.version);
  if (!dryRun && options.dbPath && options.backupBeforeMigrate === false) preparedConnections.add(db);
  if (dryRun || pendingFiles.length === 0) {
    return {
      dryRun,
      migrationsDir,
      alreadyApplied,
      pending,
      applied: []
    };
  }

  let backupPath: string | undefined;
  const shouldBackup = options.backupBeforeMigrate !== false;
  if (shouldBackup && options.dbPath && options.dbPath !== ':memory:') {
    const resolvedDbPath = path.resolve(options.dbPath);
    if (fs.existsSync(resolvedDbPath) && fs.statSync(resolvedDbPath).size > 0) {
      backupPath = createConsistentSqliteBackup(db, resolvedDbPath, options.backupDir);
      preparedConnections.add(db);
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied: string[] = [];
  const insertStmt = db.prepare(
    'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)'
  );

  for (const file of pendingFiles) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(file.sql);
      insertStmt.run(file.version, file.name, file.checksum, new Date().toISOString());
      db.exec('COMMIT');
      applied.push(file.version);
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* transaction may already be rolled back by SQLite */
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`执行数据库迁移 ${file.fileName} 失败（已回滚）：${message}`);
    }
  }

  return {
    dryRun: false,
    migrationsDir,
    alreadyApplied,
    pending,
    applied,
    backupPath
  };
}
