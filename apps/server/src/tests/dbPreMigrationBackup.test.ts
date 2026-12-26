/**
 * P0-09 整改回归：本轮新增列/表前必须先生成可验证的变更前备份。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'db-pre-change-backup-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb } = await import('../db.js');

test('既有库缺本轮列或表时，变更前 VACUUM INTO 备份且结构升级完成', () => {
  closeDb();
  const root = path.join(sandbox, 'legacy-storage');
  fs.mkdirSync(root, { recursive: true });
  const dbPath = path.join(root, '.litigation-harness.db');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`CREATE TABLE cases (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE case_logs (
      id TEXT PRIMARY KEY, case_id TEXT, case_name TEXT NOT NULL, log_date TEXT NOT NULL,
      content TEXT NOT NULL, source TEXT NOT NULL, operation_id TEXT UNIQUE,
      daily_item_id TEXT UNIQUE, author_id TEXT, author_name TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE task_runs (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL, title TEXT NOT NULL, skill_id TEXT,
      status TEXT NOT NULL, input_summary TEXT, output_summary TEXT, error_message TEXT,
      model_label TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT
    );
    INSERT INTO cases(id,name) VALUES ('case_legacy','旧库案件');
    INSERT INTO case_logs(id,case_id,case_name,log_date,content,source,operation_id,created_at)
      VALUES ('log_legacy','case_legacy','旧库案件','2026-12-01','旧日志','manual','legacy-op','2026-12-01T00:00:00.000Z');`);
  legacy.close();

  runtimeConfig.caseStorageRoot = root;
  const db = getDb();
  const backupDir = path.join(root, '_同步记录', 'db-backups');
  const backups = fs.readdirSync(backupDir).filter((name) => name.startsWith('pre-migration-') && name.endsWith('.db'));
  assert.equal(backups.length, 1, '同一次启动升级只生成一份变更前备份，不重复备份');
  let foundLegacyBackup = false;
  for (const name of backups) {
    const backupDb = new DatabaseSync(path.join(backupDir, name));
    try {
      const caseLogCols = (backupDb.prepare('PRAGMA table_info(case_logs)').all() as Array<{ name: string }>).map((c) => c.name);
      if (caseLogCols.includes('to_log_intent') || caseLogCols.includes('client_visible')) continue;
      const backupRows = backupDb.prepare('SELECT COUNT(*) AS n FROM case_logs').get() as { n: number };
      assert.equal(Number(backupRows.n), 1, '备份应包含原有业务数据');
      foundLegacyBackup = true;
      break;
    } finally {
      backupDb.close();
    }
  }
  assert.equal(foundLegacyBackup, true, '至少一份备份保持变更前结构');
  const newCols = (db.prepare('PRAGMA table_info(case_logs)').all() as Array<{ name: string }>).map((c) => c.name);
  assert.ok(newCols.includes('to_log_intent'));
  assert.ok(newCols.includes('client_visible'));
  const taskCols = (db.prepare('PRAGMA table_info(task_runs)').all() as Array<{ name: string }>).map((c) => c.name);
  assert.ok(taskCols.includes('thread_id'));
  assert.ok(taskCols.includes('operation_id'));
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='intake_commit_operations'").get());
  closeDb();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

test('P0-07 pre-v0.99 旧库重建 case_logs 时保留新增 client_visible 列', () => {
  closeDb();
  const extraSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'db-legacy-nullable-'));
  const root = path.join(extraSandbox, 'legacy-nullable-storage');
  fs.mkdirSync(root, { recursive: true });
  const dbPath = path.join(root, '.litigation-harness.db');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`CREATE TABLE cases (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE case_logs (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL, case_name TEXT NOT NULL, log_date TEXT NOT NULL,
      content TEXT NOT NULL, source TEXT NOT NULL, operation_id TEXT UNIQUE,
      daily_item_id TEXT UNIQUE, created_at TEXT NOT NULL
    );
    INSERT INTO cases(id,name) VALUES ('case_old','旧版可空重建案');
    INSERT INTO case_logs(id,case_id,case_name,log_date,content,source,operation_id,created_at)
      VALUES ('log_old','case_old','旧版可空重建案','2026-12-01','旧版日志正文','manual','legacy-op-old','2026-12-01T00:00:00.000Z');`);
  legacy.close();
  runtimeConfig.caseStorageRoot = root;
  const db = getDb();
  const cols = (db.prepare('PRAGMA table_info(case_logs)').all() as Array<{ name: string }>).map((c) => c.name);
  assert.ok(cols.includes('client_visible'), '旧库重建后必须保留 client_visible 列');
  assert.ok(cols.includes('to_log_intent'));
  const row = db.prepare('SELECT content, client_visible FROM case_logs WHERE id=?').get('log_old') as { content: string; client_visible: number | null };
  assert.equal(row.content, '旧版日志正文');
  assert.equal(row.client_visible, null, '存量日志默认视为可对客（非 0）');
  db.prepare(`INSERT INTO case_logs(id,case_id,case_name,log_date,content,source,operation_id,created_at,client_visible)
    VALUES ('log_internal',NULL,'未委托','2026-12-02','内部记录','manual','manual-internal-op','2026-12-02T00:00:00.000Z',0)`).run();
  assert.equal((db.prepare('SELECT client_visible FROM case_logs WHERE id=?').get('log_internal') as { client_visible: number }).client_visible, 0);
  closeDb();
  fs.rmSync(extraSandbox, { recursive: true, force: true });
});

test('P0-07 坚果云隔离按真实路径覆盖软链同步根，且写入前即阻断', async () => {
  const { isInsideNutstoreSyncRoot, assertSafeLocalSqliteRoot } = await import('../nutstoreGuard.js');
  const linkSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'nutstore-link-'));
  const realRoot = path.join(linkSandbox, 'real-nutstore');
  const linkRoot = path.join(linkSandbox, 'link-nutstore');
  fs.mkdirSync(realRoot, { recursive: true });
  fs.symlinkSync(realRoot, linkRoot, 'dir');
  // 目标目录尚未创建，也必须经最近存在祖先的 realpath 解析命中同步根。
  const futureTarget = path.join(linkRoot, 'nested', 'private-db');
  const check = isInsideNutstoreSyncRoot(futureTarget, { roots: [linkRoot] });
  assert.equal(check.inside, true, '软链同步根经真实路径解析后仍须命中');
  assert.throws(
    () => assertSafeLocalSqliteRoot(futureTarget, { roots: [linkRoot] }),
    /坚果云同步目录/
  );
  assert.equal(fs.existsSync(futureTarget), false, '校验失败前不得创建目录');
  fs.rmSync(linkSandbox, { recursive: true, force: true });
});
