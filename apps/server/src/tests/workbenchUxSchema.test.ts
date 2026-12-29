import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ux-schema-')));
process.env.CASE_STORAGE_ROOT = root;
const { closeDb, getDb, ensureWorkbenchUxSchema } = await import('../db.js');

const { runtimeConfig } = await import('../config.js');
const { DatabaseSync } = await import('node:sqlite');
after(() => {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

test('UX 本机侧表在空库幂等初始化，重复启动不破坏历史记录', () => {
  getDb();
  ensureWorkbenchUxSchema();
  const expected = [
    'ux_task_context', 'ux_task_reads', 'ux_task_approvals', 'ux_private_drafts',
    'ux_approval_targets', 'ux_evidence_operations', 'ux_deadline_completions'
  ];
  const tables = getDb().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'ux_%'").all() as Array<{ name: string }>;
  for (const table of expected) assert.ok(tables.some((item) => item.name === table), table);
  getDb().prepare(`INSERT INTO ux_task_reads(scope_id,task_id,seen_revision,seen_at) VALUES ('scope-a','task-a',2,'2026-12-29T00:00:00.000Z')`).run();
  ensureWorkbenchUxSchema();
  const saved = getDb().prepare("SELECT seen_revision AS revision FROM ux_task_reads WHERE scope_id='scope-a' AND task_id='task-a'").get() as { revision: number } | undefined;
  assert.equal(saved?.revision, 2);
});

function legacyDb(name: string) {
  closeDb();
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  runtimeConfig.caseStorageRoot = dir;
  const file = path.join(dir, '.litigation-harness.db');
  const legacy = new DatabaseSync(file);
  legacy.exec("CREATE TABLE cases(id TEXT PRIMARY KEY,name TEXT NOT NULL); INSERT INTO cases VALUES('legacy','存量案')");
  legacy.close();
  return { file, backups: path.join(dir, '_同步记录', 'db-backups') };
}
test('仿旧库升级前只生成一个私有可读备份，缺索引补齐，二次启动不重复备份', () => {
  const { backups } = legacyDb('legacy');
  const db = getDb();
  assert.equal(db.prepare("SELECT name FROM cases WHERE id='legacy'").get()?.name, '存量案');
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'ux_*'").all().length, 7);
  const files = fs.readdirSync(backups).filter(f => f.endsWith('.db'));
  assert.equal(files.length, 1);
  const file = path.join(backups, files[0]);
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  const copy = new DatabaseSync(file, { readOnly: true });
  assert.equal(copy.prepare('PRAGMA quick_check').get()?.quick_check, 'ok');
  assert.equal(copy.prepare('SELECT name FROM cases').get()?.name, '存量案');
  assert.equal(copy.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'ux_*'").all().length, 0);
  copy.close();
  db.exec("INSERT INTO ux_task_reads VALUES ('scope','task',7,'today')");
  closeDb();
  assert.equal(getDb().prepare('SELECT seen_revision FROM ux_task_reads').get()?.seen_revision, 7);
  assert.equal(fs.readdirSync(backups).filter(f => f.endsWith('.db')).length, 1);
  getDb().exec('DROP INDEX idx_ux_private_drafts_active');
  ensureWorkbenchUxSchema();
  assert.ok(getDb().prepare("SELECT name FROM sqlite_master WHERE name='idx_ux_private_drafts_active'").get());
  assert.equal(fs.readdirSync(backups).filter(f => f.endsWith('.db')).length, 2);
});
test('备份目的地不可用时旧库无任何半迁移', () => {
  const { file, backups } = legacyDb('backup-failure');
  fs.mkdirSync(path.dirname(backups), { recursive: true });
  fs.writeFileSync(backups, '阻断目录');
  assert.throws(() => getDb(), /备份/);
  const db = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name), ['cases']);
  assert.equal(db.prepare('SELECT name FROM cases').get()?.name, '存量案');
  db.close();
});
test('模拟坚果云目录通过守卫在建库前阻断', async () => {
  const { assertSafeLocalSqliteRoot } = await import('../nutstoreGuard.js');
  const target = path.join(root, 'fake-sync', 'private');
  assert.throws(() => assertSafeLocalSqliteRoot(target, { roots: [path.dirname(target)] }), /坚果云/);
  assert.equal(fs.existsSync(target), false);
});

test('仅缺侧表索引时，备份失败也不能补索引或改写旧状态', () => {
  closeDb();
  runtimeConfig.caseStorageRoot = path.join(root, 'index-only');
  fs.mkdirSync(runtimeConfig.caseStorageRoot);
  const db = getDb();
  db.exec("INSERT INTO ux_task_reads VALUES ('scope','original',9,'day'); DROP INDEX idx_ux_private_drafts_subject");
  const oldVersion = db.prepare('PRAGMA schema_version').get()?.schema_version;
  const backupDir = path.join(runtimeConfig.caseStorageRoot, '_同步记录', 'db-backups');
  fs.mkdirSync(path.dirname(backupDir), { recursive: true });
  fs.writeFileSync(backupDir, '占用备份目录');
  assert.throws(ensureWorkbenchUxSchema, /备份/);
  const old = new DatabaseSync(path.join(runtimeConfig.caseStorageRoot, '.litigation-harness.db'), { readOnly: true });
  try {
    assert.equal(old.prepare('PRAGMA schema_version').get()?.schema_version, oldVersion);
    assert.equal(old.prepare('SELECT seen_revision FROM ux_task_reads').get()?.seen_revision, 9);
    assert.equal(old.prepare("SELECT 1 FROM sqlite_master WHERE name='idx_ux_private_drafts_subject'").get(), undefined);
  } finally { old.close(); }
});

test('已存在但没有业务行的旧库仍须备份，空白首建不重复生成备份', () => {
  closeDb();
  const dir = path.join(root, 'empty-legacy');
  runtimeConfig.caseStorageRoot = dir;
  fs.mkdirSync(dir);
  const db = getDb();
  const backups = path.join(dir, '_同步记录', 'db-backups');
  assert.equal(fs.existsSync(backups), false);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'ux_*'").all();
  for (const table of tables) db.exec('DROP TABLE "' + table.name + '"');
  closeDb();
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name GLOB 'ux_*'").get()?.n, 7);
  assert.equal(fs.readdirSync(backups).filter(f => f.endsWith('.db')).length, 1);
});

test('备份完整性检查失败时保留旧结构，拒绝继续启动', t => {
  const { file } = legacyDb('unreadable-backup');
  const prepare = DatabaseSync.prototype.prepare;
  const stub = t.mock.method(DatabaseSync.prototype, 'prepare', function (this: InstanceType<typeof DatabaseSync>, sql: string) {
    if (sql === 'PRAGMA quick_check') return { all: () => [{ quick_check: '损坏' }] };
    return prepare.call(this, sql);
  });
  assert.throws(() => getDb(), /备份/);
  stub.mock.restore();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name), ['cases']);
    assert.equal(db.prepare('SELECT name FROM cases').get()?.name, '存量案');
  } finally { db.close(); }
});
