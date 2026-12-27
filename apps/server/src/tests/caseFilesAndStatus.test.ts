import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-files-status-'));
process.env.CASE_STORAGE_ROOT = root;

const {
  createNewCase,
  closeAllCaseWatchers,
  assertValidTargetFolder,
  getActiveWatcherCount,
  MAX_ACTIVE_CASE_WATCHERS,
  openFileInLocalApp,
  updateCaseProfile,
  registerExistingCaseFolder,
  reconcileCaseFolders,
  watchCaseDirectory
} = await import('../caseManager.js');
const { listCaseFileTree } = await import('../caseFiles.js');
const { updateCaseWorkStatus } = await import('../caseStatus.js');
const { getCaseRow, getDb, listCases } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

test('结案只写文件夹 JSON，列表可读且后续保存不覆盖；归档入口尚未开放', () => {
  const created = createNewCase({ caseName: '真实目录与状态测试案', attorney: '张律师' });
  const caseId = created.profile.caseId;
  const originalRoot = created.rootPath;
  const customDir = path.join(originalRoot, '07_客户补充材料', '图片与扫描件');
  fs.mkdirSync(customDir, { recursive: true });
  fs.writeFileSync(path.join(customDir, '未登记图片.txt'), '虚构图片占位材料', 'utf-8');
  assertValidTargetFolder(caseId, '07_客户补充材料/图片与扫描件');
  assert.throws(() => assertValidTargetFolder(caseId, '../outside'), /安全目录/);

  const tree = listCaseFileTree(caseId);
  const custom = tree.find((node) => node.relPath === '07_客户补充材料');
  assert.ok(custom);
  const nested = custom.children?.find((node) => node.relPath === '07_客户补充材料/图片与扫描件');
  assert.equal(nested?.children?.[0]?.name, '未登记图片.txt');
  assert.equal(nested?.children?.[0]?.docId, undefined);

  const renamed = updateCaseProfile(caseId, { caseName: '人工确认的真实案件名称' });
  assert.equal(renamed?.caseName, '人工确认的真实案件名称');
  assert.equal(getCaseRow(caseId)?.rootPath, originalRoot);
  assert.equal(listCases().find((item) => item.id === caseId)?.name, '人工确认的真实案件名称');
  const profilePath = path.join(originalRoot, '01_基础信息与代理手续', 'case_profile.json');
  const summaryPath = path.join(originalRoot, '_案件摘要.md');
  assert.match(fs.readFileSync(summaryPath, 'utf-8'), /人工确认的真实案件名称/);
  assert.match(fs.readFileSync(profilePath, 'utf-8'), /人工确认的真实案件名称/);

  const rawProfileBefore = (getDb().prepare('SELECT profile_json FROM cases WHERE id=?').get(caseId) as { profile_json: string }).profile_json;
  const summaryBefore = fs.readFileSync(summaryPath, 'utf-8');
  const pending = updateCaseWorkStatus(caseId, 'pending_archive');
  assert.equal(pending.profile.workStatus, 'pending_archive');
  assert.equal(pending.profile.workStatusManuallySet, true);
  assert.equal(pending.rootPath, originalRoot);
  assert.equal((getDb().prepare('SELECT profile_json FROM cases WHERE id=?').get(caseId) as { profile_json: string }).profile_json, rawProfileBefore, '结案不得改写 SQLite');
  assert.equal(fs.readFileSync(summaryPath, 'utf-8'), summaryBefore, '结案不得改写案件摘要');
  assert.equal(JSON.parse(fs.readFileSync(profilePath, 'utf-8')).workStatus, 'pending_archive');
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive');
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'pending_archive');
  assert.equal(fs.existsSync(path.join(path.dirname(originalRoot), '已归档')), false);
  assert.equal(fs.existsSync(path.join(customDir, '未登记图片.txt')), true);

  const updatedAfterClose = updateCaseProfile(caseId, { notes: '结案后补充资料，状态不得回退' });
  assert.equal(updatedAfterClose?.workStatus, 'pending_archive');
  assert.match(fs.readFileSync(summaryPath, 'utf-8'), /工作状态: 结案待归档/);
  assert.match(fs.readFileSync(summaryPath, 'utf-8'), /是否结案: true/);
  assert.throws(() => updateCaseWorkStatus(caseId, 'archived'), /归档功能尚未上线/);
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive');

  const restored = updateCaseWorkStatus(caseId, 'active');
  assert.equal(restored.rootPath, originalRoot);
  assert.match(fs.readFileSync(summaryPath, 'utf-8'), /工作状态: 在办/);
  assert.match(fs.readFileSync(summaryPath, 'utf-8'), /是否结案: false/);
  assert.equal(getCaseRow(caseId)?.profile.caseId, caseId);

  const preparing = updateCaseWorkStatus(caseId, 'preparing');
  assert.equal(preparing.profile.workStatus, 'preparing');
  assert.equal(preparing.rootPath, originalRoot);
  assert.match(fs.readFileSync(summaryPath, 'utf-8'), /工作状态: 准备立案/);
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'preparing');
});

test('已结案目录为存量案件提供默认状态，人工改回在办优先且始终不移动材料', async () => {
  const caseRoot = path.join(root, '存量已结案', '甲诉乙虚构纠纷');
  fs.mkdirSync(caseRoot, { recursive: true });
  const material = path.join(caseRoot, '原始材料.txt');
  fs.writeFileSync(material, '不得改变的案卷正文', 'utf-8');

  // 不传“已结案”阶段，模拟早期已登记且未人工干预的案件记录。
  const registered = registerExistingCaseFolder({
    rootPath: caseRoot,
    caseName: '存量目录默认结案案',
    businessCategory: 'civil'
  });
  const caseId = registered.profile.caseId;
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive');
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'pending_archive');

  const restored = updateCaseWorkStatus(caseId, 'active');
  assert.equal(restored.profile.workStatus, 'active');
  assert.equal(restored.profile.workStatusManuallySet, true);
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'active');
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'active');

  assert.throws(() => updateCaseWorkStatus(caseId, 'archived'), /归档功能尚未上线/);
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'active');
  assert.equal(fs.readFileSync(material, 'utf-8'), '不得改变的案卷正文');
  assert.equal(fs.existsSync(path.join(path.dirname(caseRoot), '已归档')), false);
});

test('旧归档误标只读恢复为结案待归档，坏文件回退 SQLite 且不自动改写', () => {
  const created = createNewCase({ caseName: '旧按钮误标恢复案' });
  const caseId = created.profile.caseId;
  const portablePath = path.join(created.rootPath, '_案件元数据.json');
  const legacyPath = path.join(created.rootPath, '01_基础信息与代理手续', 'case_profile.json');
  const portable = JSON.parse(fs.readFileSync(portablePath, 'utf-8')) as Record<string, unknown>;
  portable.workStatus = 'archived';
  fs.writeFileSync(portablePath, JSON.stringify(portable, null, 2), 'utf-8');
  const portableRaw = fs.readFileSync(portablePath, 'utf-8');

  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive');
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'pending_archive');
  assert.equal(fs.readFileSync(portablePath, 'utf-8'), portableRaw, '读取兼容不得自动改写文件');

  // 旧版 case_profile.json 只在可移植元数据缺失时作为兜底。
  fs.rmSync(portablePath);
  const legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf-8')) as Record<string, unknown>;
  legacy.workStatus = 'archived';
  fs.writeFileSync(legacyPath, JSON.stringify(legacy, null, 2), 'utf-8');
  const legacyRaw = fs.readFileSync(legacyPath, 'utf-8');
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive');
  assert.equal(fs.readFileSync(legacyPath, 'utf-8'), legacyRaw, '读取兼容不得自动改写旧文件');

  fs.writeFileSync(legacyPath, '{broken-json', 'utf-8');
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'active', '坏文件应回退 SQLite 原状态');
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'active');
});

test('空白建案位于已结案目录时同样默认结案待归档', () => {
  const parentDir = path.join(root, '新建案件已结案目录');
  fs.mkdirSync(parentDir, { recursive: true });
  const created = createNewCase({ caseName: '已结案目录中的新建案', parentDir });
  assert.equal(created.profile.workStatus, 'pending_archive');
  assert.equal(getCaseRow(created.profile.caseId)?.profile.workStatus, 'pending_archive');
});

test('检查案卷目录只读：已绑定、未绑定与未挂载外置盘的登记全部保留，并逐案给出状态', async () => {
  const deletedFolder = path.join(root, 'external-to-delete');
  fs.mkdirSync(deletedFolder, { recursive: true });
  const registeredDeleted = registerExistingCaseFolder({
    rootPath: deletedFolder,
    caseName: '将被保留的可移植案件',
    businessCategory: 'civil'
  });
  fs.rmSync(deletedFolder, { recursive: true, force: true });

  const { saveCaseRow } = await import('../db.js');
  const unboundId = 'case_1a2b3c4d';
  saveCaseRow(
    {
      caseId: unboundId,
      caseName: '未绑定且目录已失效的案件',
      caseNumber: '',
      court: '',
      causeOfAction: '',
      stage: '一审',
      ourPosition: 'plaintiff',
      ourParties: [],
      opponentParties: [],
      thirdParties: [],
      templateKey: 'civil_first',
      autoArchiveThreshold: 0.85,
      updatedAt: new Date().toISOString()
    },
    path.join(root, 'external-to-delete-unbound'),
    true
  );

  const missingDriveRoot = process.platform === 'win32'
    ? Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`).find((driveRoot) => !fs.existsSync(driveRoot)) || ''
    : '';
  const unmountedFake = missingDriveRoot
    ? path.join(missingDriveRoot, '__TEST_UNMOUNTED_DISK_9999__', '外置盘未挂载案件')
    : path.join('/Volumes', '__TEST_UNMOUNTED_DISK_9999__', '外置盘未挂载案件');
  saveCaseRow(
    {
      caseId: 'case_unmounted_1',
      caseName: '未挂载外置盘案件',
      caseNumber: '',
      court: '',
      causeOfAction: '',
      stage: '一审',
      ourPosition: 'plaintiff',
      ourParties: [],
      opponentParties: [],
      thirdParties: [],
      templateKey: 'civil_first',
      autoArchiveThreshold: 0.85,
      updatedAt: new Date().toISOString()
    },
    unmountedFake,
    true
  );

  const reconciled = await reconcileCaseFolders();
  assert.deepEqual(reconciled.removed, [], '核对不再删除任何登记');
  assert.ok(reconciled.preservedWithoutPath.some((r) => r.id === registeredDeleted.profile.caseId));
  assert.equal(reconciled.unmountedSkipped, 1);
  const statusOf = (id: string) => reconciled.items.find((item) => item.caseId === id)?.status;
  assert.equal(statusOf(registeredDeleted.profile.caseId), 'needs_manual_locate');
  assert.equal(statusOf(unboundId), 'needs_manual_locate');
  assert.equal(statusOf('case_unmounted_1'), 'parent_unavailable');
  assert.ok(getCaseRow(registeredDeleted.profile.caseId), '已绑定案件不得因路径暂不可用被删除');
  assert.ok(getCaseRow(unboundId), '未绑定旧案同样不得被清理');
  assert.ok(getCaseRow('case_unmounted_1'));

  await assert.rejects(
    () => openFileInLocalApp(path.join(root, 'definitely-missing-folder'), false),
    /文件夹或文件不存在/
  );
});

test('watchCaseDirectory 采用 LRU 上限回收，避免大量案件占满 FD 触发 spawn EBADF', () => {
  const dirs: string[] = [];
  for (let i = 0; i < MAX_ACTIVE_CASE_WATCHERS + 6; i++) {
    const dir = path.join(root, `lru-watch-${i}`);
    fs.mkdirSync(dir, { recursive: true });
    dirs.push(dir);
    watchCaseDirectory(`lru_case_${i}`, dir);
  }
  assert.ok(getActiveWatcherCount() <= MAX_ACTIVE_CASE_WATCHERS);
  assert.equal(getActiveWatcherCount(), MAX_ACTIVE_CASE_WATCHERS);
});

test('已结案/未收案母文件夹标记禁止人工把子文件夹改回在办', () => {
  const closedRoot = path.join(root, '【已结案】', '分组', '母文件夹已结案子案');
  const unacceptedRoot = path.join(root, '【未收案】', '分组', '母文件夹未收案子案');
  fs.mkdirSync(closedRoot, { recursive: true });
  fs.mkdirSync(unacceptedRoot, { recursive: true });
  const closed = registerExistingCaseFolder({ rootPath: closedRoot, caseName: '母文件夹已结案子案', businessCategory: 'civil' });
  const unaccepted = registerExistingCaseFolder({ rootPath: unacceptedRoot, caseName: '母文件夹未收案子案', businessCategory: 'civil' });
  assert.equal(getCaseRow(closed.profile.caseId)?.profile.stage, '已结案');
  assert.equal(getCaseRow(closed.profile.caseId)?.profile.workStatus, 'pending_archive');
  assert.equal(getCaseRow(unaccepted.profile.caseId)?.profile.workStatus, 'preparing');
  assert.throws(() => updateCaseWorkStatus(closed.profile.caseId, 'active'), /母文件夹/);
  assert.throws(() => updateCaseWorkStatus(unaccepted.profile.caseId, 'active'), /母文件夹/);
});
