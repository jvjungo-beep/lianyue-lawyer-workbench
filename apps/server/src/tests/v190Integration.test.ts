import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-v190-integration-')));
const storage = path.join(root, 'storage');
fs.mkdirSync(storage, { recursive: true });
process.env.CASE_STORAGE_ROOT = storage;
process.env.KINGLEX_DATA_ROOT = path.join(root, 'private');

const { runtimeConfig } = await import('../config.js');
const { getCaseRow, getDb, closeDb, listCases } = await import('../db.js');
const {
  createNewCase,
  closeAllCaseWatchers,
  registerExistingCaseFolder,
  updateCaseProfile,
  relocateCaseFolder
} = await import('../caseManager.js');
const { verifyCaseDirectory } = await import('../caseDirectoryGuard.js');
const { directoryIdentity, portableMetadataPath, readPortableCaseMetadata } = await import('../casePortableMetadata.js');
const { runAutoCaseReconcileOnce, stopAutoCaseReconcile } = await import('../modules/caseManagement/autoReconcileService.js');
const { previewCaseArchive, confirmCaseArchive, reopenCaseArchive, getCaseArchiveChecklist } = await import('../caseArchiveService.js');
const { syncRetainerProfile, RetainerProfileSyncError } = await import('../retainerProfileSync.js');
const { resetWorkbenchSessionForTest } = await import('../workbenchSession.js');
const { registerLocalApiGuard } = await import('../localApiGuard.js');
const { listAppliedMigrations } = await import('../dbMigrations.js');

after(async () => {
  await stopAutoCaseReconcile();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

test('I2 自动梳理：同卷改名保留实体、跨卷复制新实体同步目录登记并通过目录守卫', async () => {
  const syncRoot = fs.mkdtempSync(path.join(root, 'reconcile-'));
  const renamed = createNewCase({ caseName: '同卷改名同步案', parentDir: syncRoot });
  const renamedId = renamed.profile.caseId;
  const renamedBefore = verifyCaseDirectory(renamedId);
  const renamedNew = path.join(syncRoot, `改名-${path.basename(renamed.rootPath)}`);
  fs.renameSync(renamed.rootPath, renamedNew);
  const renamedRun = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(renamedRun.changes.some((item) => item.caseId === renamedId && item.newPath === renamedNew));
  assert.equal(getCaseRow(renamedId)?.rootPath, renamedNew);
  const renamedChecked = verifyCaseDirectory(renamedId);
  assert.equal(renamedChecked.rootReal, renamedNew);
  assert.equal(renamedChecked.directoryToken === renamedBefore.directoryToken, false, '路径/token 变化后旧快照必须失效');
  const regRow = getDb().prepare('SELECT directory_id FROM case_directory_registration WHERE case_id=?').get(renamedId) as { directory_id: string };
  assert.equal(regRow.directory_id, directoryIdentity(renamedNew), '同卷改名目录实体不变，登记保持一致');

  const copied = createNewCase({ caseName: '跨卷复制同步案', parentDir: syncRoot });
  const copiedId = copied.profile.caseId;
  const oldIdentity = directoryIdentity(copied.rootPath);
  const copiedNew = path.join(syncRoot, '新卷位置', path.basename(copied.rootPath));
  fs.mkdirSync(path.dirname(copiedNew), { recursive: true });
  fs.cpSync(copied.rootPath, copiedNew, { recursive: true });
  fs.rmSync(copied.rootPath, { recursive: true, force: true });
  const copiedIdentity = directoryIdentity(copiedNew);
  assert.notEqual(copiedIdentity, oldIdentity, '复制到新实体后 inode/birthtime 改变');
  const copiedRun = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(copiedRun.changes.some((item) => item.caseId === copiedId && item.newPath === copiedNew));
  assert.equal(getCaseRow(copiedId)?.rootPath, copiedNew);
  const copiedChecked = verifyCaseDirectory(copiedId);
  assert.equal(copiedChecked.rootReal, copiedNew);
  const copiedReg = getDb().prepare('SELECT directory_id FROM case_directory_registration WHERE case_id=?').get(copiedId) as { directory_id: string };
  assert.equal(copiedReg.directory_id, copiedIdentity, '跨卷复制经核实后同步新目录登记');

  // 外置卷/目录失联时保留登记待核对，恢复后继续可用。
  const lost = createNewCase({ caseName: '失联恢复测试案', parentDir: syncRoot });
  const lostId = lost.profile.caseId;
  const outside = fs.mkdtempSync(path.join(root, '外置卷-'));
  const held = path.join(outside, path.basename(lost.rootPath));
  fs.renameSync(lost.rootPath, held);
  const lostRun = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.equal(lostRun.changes.some((item) => item.caseId === lostId), false);
  assert.ok(lostRun.pendingReview.some((item) => item.caseId === lostId));
  assert.equal(getCaseRow(lostId)?.rootPath, lost.rootPath);
  fs.renameSync(held, lost.rootPath);
  assert.equal(verifyCaseDirectory(lostId).rootReal, lost.rootPath);
});

test('I2 登记/重定位同步目录登记；同案旧机坏号可受控校正，有效异案身份仍拒绝', async () => {
  const base = fs.mkdtempSync(path.join(root, 'register-'));
  const created = createNewCase({ caseName: '登记同步案', parentDir: base });
  const caseId = created.profile.caseId;
  const target = path.join(base, '换挂载路径', path.basename(created.rootPath));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(created.rootPath, target, { recursive: true });
  fs.rmSync(created.rootPath, { recursive: true, force: true });
  const registered = registerExistingCaseFolder({
    rootPath: target, caseName: '扫描名称', businessCategory: 'civil'
  });
  assert.equal(registered.existed, true);
  assert.equal(registered.profile.caseId, caseId);
  const registeredTarget = path.join(base, '再次搬移');
  fs.renameSync(target, registeredTarget);
  const moved = await relocateCaseFolder(caseId, {
    newPath: registeredTarget, expectedKeyVersion: 1, acknowledgeManual: true
  });
  assert.equal(moved.ok, true);
  assert.equal(verifyCaseDirectory(caseId).rootReal, path.resolve(registeredTarget));

  // 同案旧机坏写 caseId：目录标识已核回本机身份，允许读取旧元数据并按目录标记校正。
  const repairRoot = path.join(base, '【未收案】', '分组');
  fs.mkdirSync(repairRoot, { recursive: true });
  const repair = createNewCase({ caseName: '同案旧号校正案', parentDir: repairRoot });
  const repairId = repair.profile.caseId;
  const repairPath = repair.rootPath;
  const metaPath = portableMetadataPath(repairPath);
  const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
  raw.caseId = 'case_oldold00';
  raw.caseName = '旧机旧号名称';
  raw.workStatus = 'pending_archive';
  raw.workStatusManuallySet = true;
  raw.stage = '已结案';
  fs.writeFileSync(metaPath, JSON.stringify(raw, null, 2), 'utf-8');
  assert.equal(getCaseRow(repairId)?.profile.caseName, '旧机旧号名称', '同案坏号仍读取磁盘旧元数据供受控校正');
  const repairRun = await runAutoCaseReconcileOnce({ roots: [base] });
  assert.ok(repairRun.changes.some((item) => item.caseId === repairId));
  assert.equal(getCaseRow(repairId)?.profile.workStatus, 'preparing');
  assert.equal(getCaseRow(repairId)?.profile.stage, '诉讼/仲裁');
  const repaired = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
  assert.equal(repaired.caseId, repairId);
  assert.equal(repaired.workStatus, 'preparing');

  // 有效异案可移植身份仍按换主/异案保护拒绝磁盘元数据，自动梳理转人工核对且不覆盖磁盘。
  const foreignId = 'case_deadbeef';
  raw.caseId = foreignId;
  raw.caseName = '异案旧档污染名称';
  fs.writeFileSync(metaPath, JSON.stringify(raw, null, 2), 'utf-8');
  assert.notEqual(getCaseRow(repairId)?.profile.caseName, '异案旧档污染名称', '另一有效案件身份必须拒绝');
  const foreignRun = await runAutoCaseReconcileOnce({ roots: [base] });
  const pending = foreignRun.pendingReview.find((item) => item.caseId === repairId);
  assert.ok(pending);
  assert.match(pending?.reason || '', /元数据身份属于另一案件/);
  assert.equal((JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>).caseId, foreignId, '待核对不自动覆盖异案旧档');
});

test('I2 正式归档与便携元数据/目录守卫兼容：归档号读回、母文件夹不降级、换主拒绝后可重试重开', async () => {
  const closedRoot = path.join(root, '归档分组', '【已结案】');
  fs.mkdirSync(closedRoot, { recursive: true });
  const created = createNewCase({
    caseName: '正式归档兼容案', caseNumber: '（2099）测民初990号', attorney: '归档律师',
    businessCategory: 'civil', parentDir: closedRoot
  });
  const caseId = created.profile.caseId;
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive');
  const checklist = getCaseArchiveChecklist(caseId);
  assert.equal(checklist.ready, true, JSON.stringify(checklist.blockers));
  const preview = previewCaseArchive(caseId, { checklistDigest: checklist.checklistDigest });
  const confirmed = confirmCaseArchive(caseId, {
    previewId: preview.previewId, operationId: 'v190-archive-closed-1',
    checklistDigest: checklist.checklistDigest, confirmed: true
  });
  assert.equal(confirmed.profile.workStatus, 'archived');
  assert.match(confirmed.profile.archiveNo || '', /^ARC-\d{4}-\d{4}$/);
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'archived', '已结案母文件夹标记不得把正式归档降级为待归档');
  const portable = JSON.parse(fs.readFileSync(portableMetadataPath(created.rootPath), 'utf-8')) as Record<string, unknown>;
  assert.equal(portable.workStatus, 'archived');
  assert.equal(portable.archiveNo, confirmed.profile.archiveNo);
  assert.equal(portable.archivedAt, confirmed.profile.archivedAt);
  assert.equal(readPortableCaseMetadata(created.rootPath)?.profile.archiveNo, confirmed.profile.archiveNo);
  const reopened = reopenCaseArchive(caseId, {
    operationId: 'v190-reopen-closed-1', archiveNo: confirmed.archiveNo!,
    reason: '补充材料继续办理', confirmed: true
  });
  assert.equal(reopened.profile.workStatus, 'pending_archive', '已结案母文件夹下重开回到结案待归档');
  assert.equal(reopened.profile.archiveNo, undefined);
  const portableAfter = JSON.parse(fs.readFileSync(portableMetadataPath(created.rootPath), 'utf-8')) as Record<string, unknown>;
  assert.equal(portableAfter.workStatus, 'pending_archive');
  assert.equal(portableAfter.archiveNo, undefined);

  // 归档确认前目录换主：拒绝且不写异案，恢复原目录后同一预览可重试。
  const a = createNewCase({ caseName: '归档换主甲', attorney: '甲律师' });
  const b = createNewCase({ caseName: '归档换主乙', attorney: '乙律师' });
  const aId = a.profile.caseId;
  const bMetaBefore = fs.readFileSync(portableMetadataPath(b.rootPath), 'utf-8');
  getDb().prepare("UPDATE cases SET stage='已结案' WHERE id=?").run(aId);
  updateCaseProfile(aId, { workStatus: 'pending_archive', workStatusManuallySet: true });
  const readyA = getCaseArchiveChecklist(aId);
  assert.equal(readyA.ready, true, JSON.stringify(readyA.blockers));
  const previewA = previewCaseArchive(aId, { checklistDigest: readyA.checklistDigest });
  fs.renameSync(a.rootPath, a.rootPath + '-原');
  fs.renameSync(b.rootPath, a.rootPath);
  try {
    assert.throws(() => confirmCaseArchive(aId, {
      previewId: previewA.previewId, operationId: 'v190-archive-swap', checklistDigest: readyA.checklistDigest, confirmed: true
    }), (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 409);
      return true;
    });
    assert.equal(fs.readFileSync(portableMetadataPath(a.rootPath), 'utf-8'), bMetaBefore, '异案目录双档不得被归档写入');
    assert.equal((getCaseRow(aId)?.profile.workStatus), 'pending_archive');
    const previewRow = getDb().prepare('SELECT consumed_at FROM case_archive_previews WHERE preview_id=?').get(previewA.previewId) as { consumed_at: string | null };
    assert.equal(previewRow.consumed_at, null, '失败事务回滚后预览仍未被消费');
  } finally {
    fs.renameSync(a.rootPath, b.rootPath);
    fs.renameSync(a.rootPath + '-原', a.rootPath);
  }
  const retried = confirmCaseArchive(aId, {
    previewId: previewA.previewId, operationId: 'v190-archive-swap', checklistDigest: readyA.checklistDigest, confirmed: true
  });
  assert.equal(retried.profile.workStatus, 'archived');
});

test('I2 档案同步走目录守卫与条件保存，换主不绕过保护', async () => {
  const a = createNewCase({ caseName: '同步换主甲', court: '原法院甲', attorney: '甲律师' });
  const b = createNewCase({ caseName: '同步换主乙', court: '原法院乙', attorney: '乙律师' });
  const aId = a.profile.caseId;
  const bMeta = fs.readFileSync(portableMetadataPath(b.rootPath), 'utf-8');
  fs.renameSync(a.rootPath, a.rootPath + '-原');
  fs.renameSync(b.rootPath, a.rootPath);
  try {
    await assert.rejects(() => syncRetainerProfile(aId, {
      operationId: 'v190-sync-swap', expectedUpdatedAt: a.profile.updatedAt, authorized: true,
      fields: ['court'], patch: { court: '换主后非法写入' }
    }), (error: unknown) => {
      assert.ok(error instanceof RetainerProfileSyncError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    assert.equal(fs.readFileSync(portableMetadataPath(a.rootPath), 'utf-8'), bMeta);
    assert.equal(getCaseRow(aId)?.profile.court, '原法院甲');
  } finally {
    fs.renameSync(a.rootPath, b.rootPath);
    fs.renameSync(a.rootPath + '-原', a.rootPath);
  }
  const synced = await syncRetainerProfile(aId, {
    operationId: 'v190-sync-ok', expectedUpdatedAt: a.profile.updatedAt, authorized: true,
    fields: ['court', 'attorney'], patch: { court: '新法院', attorney: '新律师' }
  });
  assert.equal(synced.status, 'applied');
  const updated = getCaseRow(aId)!;
  assert.equal(updated.profile.court, '新法院');
  assert.equal(updated.profile.attorney, '新律师');
  assert.equal(updated.profile.caseName, '同步换主甲', '未选字段保持');
  const portable = JSON.parse(fs.readFileSync(portableMetadataPath(a.rootPath), 'utf-8')) as Record<string, unknown>;
  assert.equal(portable.court, '新法院');
  assert.equal(portable.attorney, '新律师');
});

test('I2(d) 工作台会话/CSRF 正常流程与 B 旧请求头兼容，不放宽安全守卫', async () => {
  const app = Fastify();
  registerLocalApiGuard(app);
  app.route({ method: ['GET', 'POST'], url: '/api/write', handler: async () => ({ ok: true }) });
  app.get('/api/team-collab/v2/profiles', async () => ({ ok: true }));
  app.post('/api/cases/case_1/logs/export-v2', async () => ({ ok: true }));
  await app.ready();
  try {
    const ticket = resetWorkbenchSessionForTest();
    assert.equal((await app.inject({ method: 'GET', url: '/api/workbench/session' })).statusCode, 404);
    const badBootstrap = await app.inject({ method: 'POST', url: '/api/workbench/session/bootstrap', payload: { ticket: 'wrong-ticket-0123456789abcdef' } });
    assert.equal(badBootstrap.statusCode, 401);
    const boot = await app.inject({
      method: 'POST', url: '/api/workbench/session/bootstrap',
      headers: { origin: 'http://127.0.0.1:3090', host: '127.0.0.1:3090' },
      payload: { ticket }
    });
    assert.equal(boot.statusCode, 200);
    const csrf = boot.json().csrfToken as string;
    const setCookie = String(boot.headers['set-cookie']);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookie = setCookie.split(';')[0];
    const reuse = await app.inject({ method: 'POST', url: '/api/workbench/session/bootstrap', payload: { ticket } });
    assert.equal(reuse.statusCode, 401, '一次性启动票据不可重用');

    const noSession = await app.inject({ method: 'GET', url: '/api/team-collab/v2/profiles' });
    assert.equal(noSession.statusCode, 403);
    assert.equal(noSession.json().code, 'WORKBENCH_SESSION_REQUIRED');
    const cookieOnly = await app.inject({ method: 'GET', url: '/api/team-collab/v2/profiles', headers: { cookie } });
    assert.equal(cookieOnly.statusCode, 403);
    const wrongCsrf = await app.inject({
      method: 'GET', url: '/api/team-collab/v2/profiles',
      headers: { cookie, 'x-litigation-csrf-token': 'wrong-csrf-token-01234567890123456789' }
    });
    assert.equal(wrongCsrf.statusCode, 403);
    const csrfRefresh = await app.inject({ method: 'GET', url: '/api/workbench/session/csrf', headers: { cookie } });
    assert.equal(csrfRefresh.statusCode, 200);
    assert.equal(csrfRefresh.json().csrfToken, csrf);
    const okV2 = await app.inject({
      method: 'GET', url: '/api/team-collab/v2/profiles',
      headers: { cookie, 'x-litigation-csrf-token': csrf }
    });
    assert.equal(okV2.statusCode, 200);
    const exportV2 = await app.inject({
      method: 'POST', url: '/api/cases/case_1/logs/export-v2',
      headers: { cookie, 'x-litigation-csrf-token': csrf }, payload: {}
    });
    assert.equal(exportV2.statusCode, 200);

    // B 侧普通编辑/预览/归档等非 V2 写请求继续按既有工作台头正常通过，缺失头仍拒绝。
    const missingWorkbench = await app.inject({ method: 'POST', url: '/api/write', payload: {} });
    assert.equal(missingWorkbench.statusCode, 403);
    const legacyWrite = await app.inject({
      method: 'POST', url: '/api/write', headers: { 'x-litigation-workbench': '1' }, payload: {}
    });
    assert.equal(legacyWrite.statusCode, 200);
    const crossSite = await app.inject({
      method: 'POST', url: '/api/write',
      headers: { 'x-litigation-workbench': '1', origin: 'https://evil.invalid', host: '127.0.0.1:3090' }, payload: {}
    });
    assert.equal(crossSite.statusCode, 403);
  } finally {
    await app.close();
  }
});

test('I2(e) 新库/旧库升级、B 0005、目录登记与远端 V2/collab 本地表共存及备份恢复', async () => {
  await closeAllCaseWatchers();
  closeDb();
  const previousRoot = runtimeConfig.caseStorageRoot;
  try {
    // 新库：全部迁移与本地 V2/collab 表并存。
    const freshRoot = fs.mkdtempSync(path.join(root, 'fresh-db-'));
    runtimeConfig.caseStorageRoot = freshRoot;
    const fresh = getDb();
    const freshMigrations = listAppliedMigrations(fresh).map((item) => item.version);
    assert.deepEqual(freshMigrations, ['0001', '0002', '0004', '0005']);
    const requiredTables = [
      'case_directory_registration', 'retainer_download_evidence',
      'local_log_drafts', 'collab_cross_system_operations',
      'log_profiles_v2', 'log_case_links_v2', 'log_outbox_v2'
    ];
    for (const table of requiredTables) {
      assert.ok(fresh.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), `新库缺少 ${table}`);
    }
    closeDb();

    // 旧库：已应用 0001/0002/0004 且带业务数据，缺 0005、目录登记与远端本地表。
    const legacyRoot = fs.mkdtempSync(path.join(root, 'legacy-db-'));
    const legacyDbPath = path.join(legacyRoot, '.litigation-harness.db');
    const legacy = new DatabaseSync(legacyDbPath);
    legacy.exec(`
      CREATE TABLE cases (id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL DEFAULT '', profile_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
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
    `);
    legacy.prepare(`INSERT INTO cases(id,name,root_path,profile_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?)`).run('case_legacy_v190', '旧库案件', legacyRoot, '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    legacy.prepare(`INSERT INTO case_logs(id,case_id,case_name,log_date,content,source,operation_id,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('log_legacy_v190', 'case_legacy_v190', '旧库案件', '2026-12-01', '旧日志正文', 'manual', 'legacy-op-v190', '2026-12-01T00:00:00.000Z');
    const partialMigrations = fs.mkdtempSync(path.join(root, 'partial-migrations-'));
    for (const name of ['0001_case_profile_candidates.sql', '0002_template_governance.sql', '0004_contract_review.sql']) {
      fs.copyFileSync(path.join(import.meta.dirname, '../../migrations', name), path.join(partialMigrations, name));
    }
    const { runDbMigrations } = await import('../dbMigrations.js');
    const partial = runDbMigrations(legacy, { migrationsDir: partialMigrations, backupBeforeMigrate: false });
    assert.deepEqual(partial.applied, ['0001', '0002', '0004']);
    assert.equal((legacy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='retainer_download_evidence'").get()), undefined);
    legacy.close();

    runtimeConfig.caseStorageRoot = legacyRoot;
    const upgraded = getDb();
    const upgradedMigrations = listAppliedMigrations(upgraded).map((item) => item.version);
    assert.deepEqual(upgradedMigrations, ['0001', '0002', '0004', '0005']);
    for (const table of requiredTables) {
      assert.ok(upgraded.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), `升级后缺少 ${table}`);
    }
    const legacyCase = upgraded.prepare('SELECT name FROM cases WHERE id=?').get('case_legacy_v190') as { name: string };
    assert.equal(legacyCase.name, '旧库案件');
    const legacyLog = upgraded.prepare('SELECT content FROM case_logs WHERE id=?').get('log_legacy_v190') as { content: string };
    assert.equal(legacyLog.content, '旧日志正文');
    const backupDir = path.join(legacyRoot, '_同步记录', 'db-backups');
    const backups = fs.readdirSync(backupDir).filter((name) => name.endsWith('.db'));
    assert.ok(backups.length >= 1, '旧库升级前必须先有 VACUUM INTO 备份');
    closeDb();

    // 备份恢复：把任一份升级前备份复制成新库并重启，应能再次完整升级且保留原数据。
    const restoreRoot = fs.mkdtempSync(path.join(root, 'restore-db-'));
    fs.copyFileSync(path.join(backupDir, backups[0]), path.join(restoreRoot, '.litigation-harness.db'));
    runtimeConfig.caseStorageRoot = restoreRoot;
    const restored = getDb();
    assert.ok(listAppliedMigrations(restored).some((item) => item.version === '0005'));
    assert.ok(restored.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='retainer_download_evidence'").get());
    assert.ok(restored.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='log_profiles_v2'").get());
    const restoredCase = restored.prepare('SELECT name FROM cases WHERE id=?').get('case_legacy_v190') as { name: string };
    assert.equal(restoredCase.name, '旧库案件');
    const restoredLog = restored.prepare('SELECT content FROM case_logs WHERE id=?').get('log_legacy_v190') as { content: string };
    assert.equal(restoredLog.content, '旧日志正文');
    closeDb();
  } finally {
    runtimeConfig.caseStorageRoot = previousRoot;
    getDb();
  }
});
