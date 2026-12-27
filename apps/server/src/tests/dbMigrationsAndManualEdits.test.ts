import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-b1-migrations-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'case-storage');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { runtimeConfig } = await import('../config.js');
const { closeDb, getCaseRow, getDb, saveCaseRow } = await import('../db.js');
const { listAppliedMigrations, runDbMigrations } = await import('../dbMigrations.js');
const { closeAllCaseWatchers, createNewCase, updateCaseProfile } = await import('../caseManager.js');
const { readPortableCaseMetadata } = await import('../casePortableMetadata.js');
const { readProfileFieldManualEdits, writeProfileFieldManualEdits } = await import('../profileManualEdits.js');
const { createApp } = await import('../index.js');

const app = await createApp();
const UI_HEADERS = {
  'Content-Type': 'application/json',
  'X-Litigation-Workbench': '1',
  'X-Litigation-Direct-User': '1'
};

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  removeTempDir(sandbox);
});

beforeEach(async () => {
  await closeAllCaseWatchers();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
});

test('A-1: getDb 自动执行 0001 迁移并创建符合契约的 case_profile_candidates 表与约束', () => {
  const db = getDb();
  const applied = listAppliedMigrations(db);
  assert.ok(applied.some((item) => item.version === '0001' && item.name === 'case_profile_candidates'));

  const cols = db.prepare('PRAGMA table_info(case_profile_candidates)').all() as Array<{ name: string }>;
  assert.deepEqual(
    cols.map((c) => c.name),
    [
      'id',
      'case_id',
      'field',
      'value',
      'doc_id',
      'page_number',
      'locator_type',
      'quote',
      'source_kind',
      'confidence',
      'status',
      'note',
      'dedupe_key',
      'created_at',
      'decided_at',
      'decided_by',
      'source'
    ]
  );

  const indexes = db.prepare('PRAGMA index_list(case_profile_candidates)').all() as Array<{
    name: string;
    unique: number;
  }>;
  assert.ok(indexes.some((idx) => idx.name === 'idx_profile_candidates_case_status'));

  const fks = db.prepare('PRAGMA foreign_key_list(case_profile_candidates)').all() as Array<{
    table: string;
    from: string;
    to: string;
    on_delete: string;
  }>;
  assert.equal(fks.length, 1);
  assert.equal(fks[0].table, 'cases');
  assert.equal(fks[0].from, 'case_id');
  assert.equal(fks[0].to, 'id');
  assert.equal(fks[0].on_delete.toUpperCase(), 'CASCADE');

  // 校验 UNIQUE(case_id, dedupe_key) 与删除案件级联清理
  const created = createNewCase({ caseName: '候选表约束测试案' });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO case_profile_candidates
      (id, case_id, field, value, doc_id, page_number, locator_type, quote, source_kind, confidence, status, note, dedupe_key, created_at, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('cand_1', created.profile.caseId, 'caseNumber', '(2026)粤03民初1号', '', 1, 'physical_page', '原文', 'pdf', 0.9, 'pending', null, 'dk_1', now, '起诉状.pdf');

  assert.throws(() => {
    db.prepare(
      `INSERT INTO case_profile_candidates
        (id, case_id, field, value, doc_id, page_number, locator_type, quote, source_kind, confidence, status, note, dedupe_key, created_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('cand_2', created.profile.caseId, 'caseNumber', '(2026)粤03民初1号', '', 1, 'physical_page', '原文', 'pdf', 0.9, 'pending', null, 'dk_1', now, '起诉状.pdf');
  }, /UNIQUE/i);

  db.prepare('DELETE FROM cases WHERE id = ?').run(created.profile.caseId);
  const remaining = db.prepare('SELECT COUNT(*) AS cnt FROM case_profile_candidates WHERE case_id = ?').get(created.profile.caseId) as { cnt: number };
  assert.equal(remaining.cnt, 0);
});

test('A-1: 存量旧库支持 dry-run 零写入、迁移前 VACUUM INTO 备份及重复执行幂等', () => {
  const legacyDir = fs.mkdtempSync(path.join(sandbox, 'legacy-db-'));
  const legacyDbPath = path.join(legacyDir, '.litigation-harness.db');
  const backupDir = path.join(legacyDir, 'backups');

  // 构造一个不含 schema_migrations 和 case_profile_candidates 的存量库
  const legacyDb = new DatabaseSync(legacyDbPath);
  try {
    legacyDb.exec('PRAGMA journal_mode = WAL;');
    legacyDb.exec(`
      CREATE TABLE cases (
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
    `);
    legacyDb.prepare(
      `INSERT INTO cases (id, name, root_path, profile_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('case_legacy_1', '旧库存量案件', legacyDir, JSON.stringify({ caseId: 'case_legacy_1', caseName: '旧库存量案件' }), '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    // 1) dry-run 必须零写入、不建表、不建备份
    const dryResult = runDbMigrations(legacyDb, { dbPath: legacyDbPath, dryRun: true, backupDir });
    assert.equal(dryResult.dryRun, true);
    assert.deepEqual(dryResult.pending, ['0001', '0002', '0004', '0005']);
    assert.deepEqual(dryResult.applied, []);
    assert.equal(dryResult.backupPath, undefined);
    assert.equal(fs.existsSync(backupDir), false);
    const tablesAfterDry = legacyDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('schema_migrations', 'case_profile_candidates')")
      .all();
    assert.equal(tablesAfterDry.length, 0);

    // 2) 正式迁移：生成可读 VACUUM INTO 备份、建表、保留旧数据
    const applyResult = runDbMigrations(legacyDb, { dbPath: legacyDbPath, backupDir });
    assert.equal(applyResult.dryRun, false);
    assert.deepEqual(applyResult.applied, ['0001', '0002', '0004', '0005']);
    assert.ok(applyResult.backupPath && fs.existsSync(applyResult.backupPath));

    const backupDb = new DatabaseSync(applyResult.backupPath);
    try {
      const backupRow = backupDb.prepare('SELECT id, name FROM cases WHERE id = ?').get('case_legacy_1') as { id: string; name: string };
      assert.equal(backupRow.name, '旧库存量案件');
      const backupCand = backupDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'case_profile_candidates'")
        .get();
      assert.equal(backupCand, undefined);
    } finally {
      backupDb.close();
    }

    const liveRow = legacyDb.prepare('SELECT id, name FROM cases WHERE id = ?').get('case_legacy_1') as { id: string; name: string };
    assert.equal(liveRow.name, '旧库存量案件');

    // 3) 重复执行幂等，且不再重复生成备份
    const secondResult = runDbMigrations(legacyDb, { dbPath: legacyDbPath, backupDir });
    assert.deepEqual(secondResult.alreadyApplied, ['0001', '0002', '0004', '0005']);
    assert.deepEqual(secondResult.pending, []);
    assert.deepEqual(secondResult.applied, []);
    assert.equal(secondResult.backupPath, undefined);
  } finally {
    legacyDb.close();
  }
});

test('A-1: 失败迁移原子回滚、拒绝重复编号及已应用 SQL 篡改', () => {
  const customMigDir = fs.mkdtempSync(path.join(sandbox, 'custom-migs-'));
  fs.writeFileSync(
    path.join(customMigDir, '0001_good_table.sql'),
    'CREATE TABLE IF NOT EXISTS demo_good (id TEXT PRIMARY KEY);\n',
    'utf-8'
  );
  fs.writeFileSync(
    path.join(customMigDir, '0002_bad_migration.sql'),
    'CREATE TABLE IF NOT EXISTS demo_halfway (id TEXT PRIMARY KEY);\nINVALID SQL STATEMENT HERE;\n',
    'utf-8'
  );

  const memDb = new DatabaseSync(':memory:');
  try {
    assert.throws(() => {
      runDbMigrations(memDb, { migrationsDir: customMigDir, backupBeforeMigrate: false });
    }, /0002_bad_migration\.sql/);

    // 0001 成功提交，0002 连同 demo_halfway 一起回滚
    const applied = listAppliedMigrations(memDb);
    assert.deepEqual(applied.map((item) => item.version), ['0001']);
    const halfway = memDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'demo_halfway'")
      .get();
    assert.equal(halfway, undefined);

    // 篡改已应用的 0001 SQL 内容必须报错
    fs.rmSync(path.join(customMigDir, '0002_bad_migration.sql'));
    fs.writeFileSync(
      path.join(customMigDir, '0001_good_table.sql'),
      'CREATE TABLE IF NOT EXISTS demo_good (id TEXT PRIMARY KEY, extra TEXT);\n',
      'utf-8'
    );
    assert.throws(() => {
      runDbMigrations(memDb, { migrationsDir: customMigDir, backupBeforeMigrate: false });
    }, /内容已被修改/);

    // 重复编号必须报错
    const dupDir = fs.mkdtempSync(path.join(sandbox, 'dup-migs-'));
    fs.writeFileSync(path.join(dupDir, '0001_alpha.sql'), 'CREATE TABLE IF NOT EXISTS t1 (id TEXT);', 'utf-8');
    fs.writeFileSync(path.join(dupDir, '0001_beta.sql'), 'CREATE TABLE IF NOT EXISTS t2 (id TEXT);', 'utf-8');
    assert.throws(() => {
      runDbMigrations(memDb, { migrationsDir: dupDir, backupBeforeMigrate: false });
    }, /重复迁移编号/);
  } finally {
    memDb.close();
  }
});

test('A-2: saveCaseRow 与 updateCaseProfile 保存时保留 fieldManualEdits，且不写入磁盘元数据与不因损坏 JSON 阻塞', () => {
  const created = createNewCase({
    caseName: '手填保护持久化测试案',
    caseNumber: '（2026）粤03民初100号',
    court: '深圳市中级人民法院'
  });
  const caseId = created.profile.caseId;

  writeProfileFieldManualEdits(caseId, {
    court: {
      value: '深圳市中级人民法院',
      source: 'manual_edit',
      decidedAt: '2026-12-18T01:00:00.000Z',
      decidedBy: 'workbench'
    }
  });

  // 经 updateCaseProfile 修改非抽取字段后，fieldManualEdits 必须仍在
  const updated = updateCaseProfile(caseId, { notes: '补充备注', stage: '二审' });
  assert.ok(updated);
  assert.equal(updated.notes, '补充备注');
  const editsAfterUpdate = readProfileFieldManualEdits(caseId);
  assert.equal(editsAfterUpdate.court?.value, '深圳市中级人民法院');
  assert.equal(editsAfterUpdate.court?.source, 'manual_edit');

  // 直接调用 saveCaseRow 更新后仍在
  saveCaseRow({ ...updated, attorney: '居君' }, created.rootPath, false);
  const editsAfterSave = readProfileFieldManualEdits(caseId);
  assert.equal(editsAfterSave.court?.value, '深圳市中级人民法院');

  // 磁盘 _案件元数据.json 不含单机私有的 fieldManualEdits
  const diskMeta = readPortableCaseMetadata(created.rootPath);
  assert.ok(diskMeta);
  assert.equal('fieldManualEdits' in (diskMeta.profile as unknown as Record<string, unknown>), false);

  // 模拟旧库 profile_json 损坏，saveCaseRow 仍可正常保存不崩溃
  const db = getDb();
  db.prepare('UPDATE cases SET profile_json = ? WHERE id = ?').run('{broken-json', caseId);
  saveCaseRow({ ...updated, notes: '损坏恢复测试' }, created.rootPath, false);
  const rawRow = db.prepare('SELECT profile_json FROM cases WHERE id = ?').get(caseId) as { profile_json: string };
  assert.equal((JSON.parse(rawRow.profile_json) as { notes?: string }).notes, '损坏恢复测试');
});

test('A-3: PATCH /api/cases/:caseId/profile 仅登记真正变化的六字段，且登记失败不阻断资料保存', async () => {
  const created = createNewCase({
    caseName: '路由手填登记测试案',
    caseNumber: '',
    court: '',
    causeOfAction: '',
    ourParties: [{ name: '初始原告', aliases: [] }],
    opponentParties: [],
    thirdParties: []
  });
  const caseId = created.profile.caseId;

  // 1) 失焦自动保存（值未变）与仅改非六字段（notes/stage/attorney）不产生登记
  const noopRes = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${caseId}/profile`,
    headers: UI_HEADERS,
    payload: {
      caseNumber: '',
      ourParties: [{ name: '初始原告', aliases: [] }],
      notes: '只改备注',
      stage: '二审',
      attorney: '居君'
    }
  });
  assert.equal(noopRes.statusCode, 200);
  assert.deepEqual(readProfileFieldManualEdits(caseId), {});

  // 2) 修改全部六个可抽字段：标量 + 当事人
  const editRes = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${caseId}/profile`,
    headers: UI_HEADERS,
    payload: {
      caseNumber: '（2026）粤0304民初888号',
      court: '深圳市福田区人民法院',
      causeOfAction: '建设工程施工合同纠纷',
      ourParties: [{ name: '甲公司', aliases: ['甲方'] }, { name: '乙公司', aliases: [] }],
      opponentParties: [{ name: '丙公司', aliases: [] }],
      thirdParties: [{ name: '丁自然人', aliases: [] }],
      confirmRemovedParties: ['初始原告']
    }
  });
  assert.equal(editRes.statusCode, 200);

  const edits = readProfileFieldManualEdits(caseId);
  assert.equal(edits.caseNumber?.value, '（2026）粤0304民初888号');
  assert.equal(edits.caseNumber?.source, 'manual_edit');
  assert.equal(edits.caseNumber?.decidedBy, 'workbench');
  assert.ok(edits.caseNumber?.decidedAt);

  assert.equal(edits.court?.value, '深圳市福田区人民法院');
  assert.equal(edits.causeOfAction?.value, '建设工程施工合同纠纷');

  assert.equal(edits.ourParties?.value, '甲公司、乙公司');
  assert.deepEqual(edits.ourParties?.values, ['甲公司', '乙公司']);
  assert.equal(edits.opponentParties?.value, '丙公司');
  assert.deepEqual(edits.opponentParties?.values, ['丙公司']);
  assert.equal(edits.thirdParties?.value, '丁自然人');
  assert.deepEqual(edits.thirdParties?.values, ['丁自然人']);

  // 3) 再次保存非六字段，既有手填记录必须保留
  const followUpRes = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${caseId}/profile`,
    headers: UI_HEADERS,
    payload: { notes: '再次修改备注' }
  });
  assert.equal(followUpRes.statusCode, 200);
  const editsAfterFollowUp = readProfileFieldManualEdits(caseId);
  assert.equal(editsAfterFollowUp.court?.value, '深圳市福田区人民法院');
  assert.deepEqual(editsAfterFollowUp.ourParties?.values, ['甲公司', '乙公司']);

  // 4) 登记失败时（用临时 SQLite 触发器拦截仅更新 fieldManualEdits 的写入）不得阻断资料保存
  const db = getDb();
  db.exec(`
    CREATE TEMP TRIGGER block_manual_edit_write
    BEFORE UPDATE OF profile_json ON cases
    WHEN OLD.updated_at = NEW.updated_at AND NEW.profile_json LIKE '%fieldManualEdits%'
    BEGIN
      SELECT RAISE(ABORT, 'simulated manual edit write failure');
    END;
  `);
  try {
    const resilientRes = await app.inject({
      method: 'PATCH',
      url: `/api/cases/${caseId}/profile`,
      headers: UI_HEADERS,
      payload: { court: '广东省高级人民法院' }
    });
    assert.equal(resilientRes.statusCode, 200);
    const body = resilientRes.json() as { profile: { court: string } };
    assert.equal(body.profile.court, '广东省高级人民法院');
    assert.equal(getCaseRow(caseId)?.profile.court, '广东省高级人民法院');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS temp.block_manual_edit_write;');
  }
});
