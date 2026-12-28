import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-archive-status-guard-')));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { getCaseRow, getDb, closeDb } = await import('../db.js');
const { updateCaseWorkStatus } = await import('../caseStatus.js');
const {
  getCaseArchiveChecklist,
  previewCaseArchive,
  confirmCaseArchive,
  getLatestCaseArchive
} = await import('../caseArchiveService.js');
const { portableMetadataPath } = await import('../casePortableMetadata.js');
const {
  deriveFolderNamingClassification,
  runAutoCaseReconcileOnce
} = await import('../modules/caseManagement/autoReconcileService.js');
const {
  applyInheritedFolderStatus,
  resolveInheritedFolderStatus
} = await import('../caseFolderMarkers.js');

const app = await createApp();
const UI_HEADERS = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1', 'Content-Type': 'application/json' };

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

function snapshotDir(dir: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(dir, absolute);
      if (entry.isDirectory()) {
        snapshot[relative] = '<directory>';
        walk(absolute);
      } else if (entry.isFile()) {
        snapshot[relative] = fs.readFileSync(absolute).toString('base64');
      }
    }
  };
  walk(dir);
  return snapshot;
}

function snapshotCaseDb(caseId: string): string {
  const db = getDb();
  return JSON.stringify({
    caseRow: db.prepare('SELECT * FROM cases WHERE id=?').get(caseId),
    archiveRows: db.prepare('SELECT * FROM case_archives WHERE case_id=? ORDER BY archive_no').all(caseId),
    operationRows: db.prepare('SELECT * FROM case_archive_operations WHERE case_id=? ORDER BY operation_id').all(caseId),
    previewRows: db.prepare('SELECT * FROM case_archive_previews WHERE case_id=? ORDER BY preview_id').all(caseId)
  });
}

function archiveReadyCase(caseName: string, options: { parentDir?: string } = {}) {
  const created = createNewCase({
    caseName,
    businessCategory: 'civil',
    ...(options.parentDir ? { parentDir: options.parentDir } : {})
  });
  const caseId = created.profile.caseId;
  updateCaseWorkStatus(caseId, 'pending_archive');
  const checklist = getCaseArchiveChecklist(caseId);
  assert.equal(checklist.ready, true, JSON.stringify(checklist.blockers));
  const preview = previewCaseArchive(caseId, { checklistDigest: checklist.checklistDigest });
  const confirmed = confirmCaseArchive(caseId, {
    previewId: preview.previewId,
    operationId: `archive-guard-op-${caseId}`,
    checklistDigest: checklist.checklistDigest,
    confirmed: true
  });
  assert.equal(confirmed.profile.workStatus, 'archived');
  assert.match(confirmed.profile.archiveNo || '', /^ARC-\d{4}-\d{4}$/);
  return { created, caseId, archiveNo: confirmed.profile.archiveNo!, archivedAt: confirmed.profile.archivedAt! };
}

function readPortable(rootPath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(portableMetadataPath(rootPath), 'utf-8')) as Record<string, unknown>;
}

test('正式归档案件经旧状态接口/直接函数/批量均拒绝且零写，正常状态切换与正式重开不受影响', async () => {
  const archived = archiveReadyCase('I6归档状态保护案');
  const { caseId, archiveNo, archivedAt } = archived;
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'archived');
  assert.equal(getCaseRow(caseId)?.profile.workStatusManuallySet, true);

  fs.writeFileSync(path.join(root, 'case-index.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'deadlines.json'), `${JSON.stringify({ revision: 7 })}\n`);
  fs.writeFileSync(path.join(root, '_工作台摘要.md'), 'fixture\n');
  const ledgerSnapshot = () => JSON.stringify(['case-index.json', 'deadlines.json', '_工作台摘要.md'].map((name) => [
    name,
    fs.readFileSync(path.join(root, name), 'utf-8')
  ]));

  const dirBefore = snapshotDir(archived.created.rootPath);
  const dbBefore = snapshotCaseDb(caseId);
  const ledgerBefore = ledgerSnapshot();

  for (const status of ['active', 'preparing', 'pending_archive'] as const) {
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/cases/${caseId}/status`,
      headers: UI_HEADERS,
      payload: JSON.stringify({ workStatus: status })
    });
    assert.equal(response.statusCode, 409, `${status}: ${response.body}`);
    const body = response.json() as { error?: string; code?: string };
    assert.equal(body.code, 'CASE_ARCHIVED_USE_REOPEN');
    assert.match(body.error || '', /正式归档/);
    assert.match(body.error || '', /重开/);

    assert.throws(() => updateCaseWorkStatus(caseId, status), (error: unknown) => {
      const typed = error as Error & { statusCode?: number; code?: string };
      assert.equal(typed.statusCode, 409);
      assert.equal(typed.code, 'CASE_ARCHIVED_USE_REOPEN');
      assert.match(typed.message, /正式归档/);
      return true;
    });

    assert.deepEqual(snapshotDir(archived.created.rootPath), dirBefore, `${status} 拒绝后案卷文件（含便携 JSON/摘要/旧 profile）零写入`);
    assert.equal(snapshotCaseDb(caseId), dbBefore, `${status} 拒绝后 SQLite 与归档记录零写入`);
    assert.equal(ledgerSnapshot(), ledgerBefore, `${status} 拒绝后台账零写入`);
  }
  const portableAfterReject = readPortable(archived.created.rootPath);
  assert.equal(portableAfterReject.workStatus, 'archived');
  assert.equal(portableAfterReject.archiveNo, archiveNo);
  assert.equal(portableAfterReject.archivedAt, archivedAt);
  assert.equal(getLatestCaseArchive(caseId)?.status, 'archived');

  const normal = createNewCase({ caseName: 'I6正常状态对照案', businessCategory: 'civil' });
  const normalId = normal.profile.caseId;
  const normalRawProfileBefore = (getDb().prepare('SELECT profile_json FROM cases WHERE id=?').get(normalId) as { profile_json: string }).profile_json;
  const bulkResponse = await app.inject({
    method: 'POST',
    url: '/api/cases/bulk-status',
    headers: UI_HEADERS,
    payload: JSON.stringify({ caseIds: [caseId, normalId], workStatus: 'pending_archive' })
  });
  assert.equal(bulkResponse.statusCode, 200, bulkResponse.body);
  const bulkBody = bulkResponse.json() as {
    ok: boolean;
    updated: Array<{ caseId: string }>;
    skipped: Array<{ caseId: string; reason: string }>;
    failed: Array<{ caseId: string; error: string }>;
  };
  assert.equal(bulkBody.ok, true);
  assert.deepEqual(bulkBody.updated.map((item) => item.caseId), [normalId]);
  assert.equal(bulkBody.failed.length, 0);
  const archivedSkipped = bulkBody.skipped.find((item) => item.caseId === caseId);
  assert.ok(archivedSkipped, '已正式归档案件应被跳过');
  assert.match(archivedSkipped?.reason || '', /正式归档/);
  assert.deepEqual(snapshotDir(archived.created.rootPath), dirBefore, '批量状态对已归档案件零写入');
  assert.equal(snapshotCaseDb(caseId), dbBefore, '批量状态不改写已归档案件 DB/归档记录');
  assert.equal(ledgerSnapshot(), ledgerBefore, '批量状态不改写台账');
  assert.equal(getCaseRow(normalId)?.profile.workStatus, 'pending_archive', '正常案件批量结案不受影响');
  assert.equal(readPortable(normal.rootPath).workStatus, 'pending_archive');
  assert.equal(
    (getDb().prepare('SELECT profile_json FROM cases WHERE id=?').get(normalId) as { profile_json: string }).profile_json,
    normalRawProfileBefore,
    '批量结案仍只写便携 JSON，不改写 SQLite 原画像'
  );

  // 对照：非归档案件的原 active/preparing/pending_archive 旧状态流程保持可用。
  const activeResponse = await app.inject({
    method: 'PATCH', url: `/api/cases/${normalId}/status`, headers: UI_HEADERS,
    payload: JSON.stringify({ workStatus: 'active' })
  });
  assert.equal(activeResponse.statusCode, 200, activeResponse.body);
  assert.equal(activeResponse.json().profile.workStatus, 'active');
  assert.equal(getCaseRow(normalId)?.profile.workStatus, 'active');
  assert.match(fs.readFileSync(path.join(normal.rootPath, '_案件摘要.md'), 'utf-8'), /工作状态: 在办/);

  const preparingResponse = await app.inject({
    method: 'PATCH', url: `/api/cases/${normalId}/status`, headers: UI_HEADERS,
    payload: JSON.stringify({ workStatus: 'preparing' })
  });
  assert.equal(preparingResponse.statusCode, 200, preparingResponse.body);
  assert.equal(preparingResponse.json().profile.workStatus, 'preparing');
  assert.equal(getCaseRow(normalId)?.profile.workStatus, 'preparing');
  assert.match(fs.readFileSync(path.join(normal.rootPath, '_案件摘要.md'), 'utf-8'), /工作状态: 准备立案/);

  const pendingResponse = await app.inject({
    method: 'PATCH', url: `/api/cases/${normalId}/status`, headers: UI_HEADERS,
    payload: JSON.stringify({ workStatus: 'pending_archive' })
  });
  assert.equal(pendingResponse.statusCode, 200, pendingResponse.body);
  assert.equal(pendingResponse.json().profile.workStatus, 'pending_archive');
  assert.equal(getCaseRow(normalId)?.profile.workStatus, 'pending_archive');
  assert.equal(readPortable(normal.rootPath).workStatus, 'pending_archive');

  // 正式归档案件经 formal-archive/reopen 仍可正常重开，新守卫不误伤。
  const reopened = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/formal-archive/reopen`,
    headers: UI_HEADERS,
    payload: JSON.stringify({
      operationId: 'i6-reopen-formal-1',
      archiveNo,
      reason: '客户补充材料需继续办理',
      confirmed: true
    })
  });
  assert.equal(reopened.statusCode, 200, reopened.body);
  const reopenedBody = reopened.json();
  assert.equal(reopenedBody.profile.workStatus, 'active');
  assert.equal(reopenedBody.profile.archiveNo, undefined);
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'active');
  assert.equal(getLatestCaseArchive(caseId)?.status, 'reopened');
  const portableReopened = readPortable(archived.created.rootPath);
  assert.equal(portableReopened.workStatus, 'active');
  assert.equal(portableReopened.archiveNo, undefined);

  const afterReopenStatus = await app.inject({
    method: 'PATCH', url: `/api/cases/${caseId}/status`, headers: UI_HEADERS,
    payload: JSON.stringify({ workStatus: 'preparing' })
  });
  assert.equal(afterReopenStatus.statusCode, 200, afterReopenStatus.body);
  assert.equal(afterReopenStatus.json().profile.workStatus, 'preparing', '正式重开后案件不再被归档锁拦截');
});

test('旧版无编号 archived 误标不视为正式归档，旧状态入口兼容恢复', async () => {
  const created = createNewCase({ caseName: 'I6旧误标归档案', businessCategory: 'civil' });
  const caseId = created.profile.caseId;
  const metaPath = portableMetadataPath(created.rootPath);
  const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
  raw.workStatus = 'archived';
  delete raw.archiveNo;
  delete raw.archivedAt;
  fs.writeFileSync(metaPath, JSON.stringify(raw, null, 2), 'utf-8');

  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive', '无归档编号/时间的旧 archived 读取时按待归档兜底');

  const response = await app.inject({
    method: 'PATCH', url: `/api/cases/${caseId}/status`, headers: UI_HEADERS,
    payload: JSON.stringify({ workStatus: 'active' })
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().profile.workStatus, 'active');
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'active');
  assert.equal(readPortable(created.rootPath).workStatus, 'active');
});

test('自动梳理不按母文件夹标记降级正式归档案件，已归档记录与元数据保持零写', async () => {
  const archivedBase = {
    caseName: 'I6自动梳理归档案',
    businessCategory: 'civil' as const,
    stage: '已结案',
    workStatus: 'archived' as const,
    workStatusManuallySet: true,
    archiveNo: 'ARC-2026-0001',
    archivedAt: '2026-12-28T00:00:00.000Z'
  };
  assert.equal(deriveFolderNamingClassification(archivedBase, '/root/【已结案】/分组/子文件夹').workStatus, undefined);
  assert.equal(deriveFolderNamingClassification(archivedBase, '/root/【未收案】/分组/子文件夹').workStatus, undefined);
  assert.equal(
    deriveFolderNamingClassification({ ...archivedBase, stage: '诉讼/仲裁', workStatus: 'archived' }, '/root/【未收案】/xxx').workStatus,
    undefined
  );
  assert.equal(
    deriveFolderNamingClassification({ ...archivedBase, workStatus: 'pending_archive', archiveNo: undefined, archivedAt: undefined }, '/root/【已结案】/xxx').workStatus,
    'pending_archive',
    '非正式归档案件仍按母文件夹标记正常分类'
  );

  const closedRoot = path.join(root, 'reconcile-【已结案】');
  fs.mkdirSync(closedRoot, { recursive: true });
  const closedArchived = archiveReadyCase('I6已结案容器归档案', { parentDir: closedRoot });
  const closedBefore = snapshotDir(closedArchived.created.rootPath);
  const closedDbBefore = snapshotCaseDb(closedArchived.caseId);

  const closedRun = await runAutoCaseReconcileOnce({ roots: [closedRoot] });
  assert.equal(closedRun.changes.some((item) => item.caseId === closedArchived.caseId), false, '正式归档案件不得被自动梳理记状态变更');
  assert.deepEqual(snapshotDir(closedArchived.created.rootPath), closedBefore, '自动梳理对已归档案卷文件零写入');
  assert.equal(snapshotCaseDb(closedArchived.caseId), closedDbBefore, '自动梳理对已归档案件 DB 与归档记录零写入');
  const closedRow = getCaseRow(closedArchived.caseId)?.profile;
  assert.equal(closedRow?.workStatus, 'archived');
  assert.equal(closedRow?.archiveNo, closedArchived.archiveNo);
  assert.equal(closedRow?.archivedAt, closedArchived.archivedAt);
  assert.equal(closedRow?.workStatusManuallySet, true);
  assert.equal(getLatestCaseArchive(closedArchived.caseId)?.status, 'archived');

  // 正式归档案件移入【未收案】容器后自动梳理只重定位，不把状态降级为准备立案。
  const movedArchived = archiveReadyCase('I6未收案容器归档案');
  const unacceptedRoot = path.join(root, 'reconcile-【未收案】');
  fs.mkdirSync(unacceptedRoot, { recursive: true });
  const movedPath = path.join(unacceptedRoot, path.basename(movedArchived.created.rootPath));
  fs.renameSync(movedArchived.created.rootPath, movedPath);
  const movedRun = await runAutoCaseReconcileOnce({ roots: [unacceptedRoot] });
  const change = movedRun.changes.find((item) => item.caseId === movedArchived.caseId);
  assert.ok(change, '应重定位到未收案容器下的新路径');
  assert.equal(change?.newPath, movedPath);
  assert.equal(change?.newWorkStatus, undefined, '重定位不得改状态');
  const movedRow = getCaseRow(movedArchived.caseId);
  assert.equal(movedRow?.rootPath, movedPath);
  assert.equal(movedRow?.profile.workStatus, 'archived');
  assert.equal(movedRow?.profile.workStatusManuallySet, true);
  assert.equal(movedRow?.profile.archiveNo, movedArchived.archiveNo);
  assert.equal(movedRow?.profile.archivedAt, movedArchived.archivedAt);
  const movedMeta = readPortable(movedPath);
  assert.equal(movedMeta.workStatus, 'archived');
  assert.equal(movedMeta.archiveNo, movedArchived.archiveNo);
  assert.equal(movedMeta.archivedAt, movedArchived.archivedAt);
  assert.equal(getLatestCaseArchive(movedArchived.caseId)?.status, 'archived');
});

test('正式归档案件位于未收案目录下调用继承标记不降级状态与阶段', async () => {
  const archived = archiveReadyCase('I6未收案目录保护案');
  const profile = structuredClone(getCaseRow(archived.caseId)!.profile);
  profile.stage = '已结案';
  const unacceptedPath = path.join(root, '【未收案】', 'I6未收案目录保护案');
  assert.deepEqual(resolveInheritedFolderStatus(profile, unacceptedPath), {});
  const applied = applyInheritedFolderStatus(profile, unacceptedPath);
  assert.deepEqual(applied, { changed: false, source: 'unaccepted' });
  assert.equal(profile.workStatus, 'archived');
  assert.equal(profile.stage, '已结案');
  assert.equal(profile.workStatusManuallySet, true);
  assert.equal(profile.archiveNo, archived.archiveNo);
  assert.equal(profile.archivedAt, archived.archivedAt);
});

test('正式归档案件位于普通目录下自动梳理不改写已结案阶段', async () => {
  const archivedProfile = {
    caseName: '普通目录归档案',
    businessCategory: 'civil' as const,
    stage: '已结案',
    workStatus: 'archived' as const,
    workStatusManuallySet: true,
    archiveNo: 'ARC-2026-0001',
    archivedAt: '2026-12-28T00:00:00.000Z'
  };
  const derived = deriveFolderNamingClassification(archivedProfile, path.join(root, '普通目录', '普通目录归档案'));
  assert.equal(derived.stage, undefined);
  assert.equal(derived.workStatus, undefined);

  const normalRoot = path.join(root, 'reconcile-普通目录');
  fs.mkdirSync(normalRoot, { recursive: true });
  const created = createNewCase({ caseName: 'I6普通目录阶段保护案', businessCategory: 'civil', parentDir: normalRoot });
  const caseId = created.profile.caseId;
  const { updateCaseProfile } = await import('../caseManager.js');
  const changed = updateCaseProfile(caseId, { stage: '已结案' });
  assert.equal(changed?.stage, '已结案');
  updateCaseWorkStatus(caseId, 'pending_archive');
  const checklist = getCaseArchiveChecklist(caseId);
  assert.equal(checklist.ready, true, JSON.stringify(checklist.blockers));
  const preview = previewCaseArchive(caseId, { checklistDigest: checklist.checklistDigest });
  const confirmed = confirmCaseArchive(caseId, {
    previewId: preview.previewId,
    operationId: `archive-stage-guard-op-${caseId}`,
    checklistDigest: checklist.checklistDigest,
    confirmed: true
  });
  assert.equal(confirmed.profile.stage, '已结案');
  assert.equal(confirmed.profile.workStatus, 'archived');

  const before = snapshotDir(created.rootPath);
  const dbBefore = snapshotCaseDb(caseId);
  const run = await runAutoCaseReconcileOnce({ roots: [normalRoot] });
  assert.equal(run.changes.some((item) => item.caseId === caseId), false, '普通目录下正式归档案件不得被自动梳理记变更');
  assert.deepEqual(snapshotDir(created.rootPath), before, '自动梳理不得改写正式归档案件阶段');
  assert.equal(snapshotCaseDb(caseId), dbBefore);
  const row = getCaseRow(caseId)?.profile;
  assert.equal(row?.stage, '已结案');
  assert.equal(row?.workStatus, 'archived');
  assert.equal(row?.archiveNo, confirmed.profile.archiveNo);
});
