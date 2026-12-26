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
  assert.ok(backups.length >= 1, '应先生成变更前备份');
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
