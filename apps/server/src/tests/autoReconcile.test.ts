import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-auto-reconcile-storage-'));
const syncRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-auto-reconcile-sync-'));
process.env.CASE_STORAGE_ROOT = storage;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { getCaseRow, listCases, closeDb } = await import('../db.js');
const { portableMetadataPath } = await import('../casePortableMetadata.js');
const {
  deriveFolderNamingClassification,
  getAutoReconcileStatus,
  runAutoCaseReconcileOnce,
  stopAutoCaseReconcile
} = await import('../modules/caseManagement/autoReconcileService.js');

after(async () => {
  await stopAutoCaseReconcile();
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
  fs.rmSync(syncRoot, { recursive: true, force: true });
});

test('默认自动梳理间隔为 60 分钟，避免频繁遍历已登记案卷', () => {
  assert.equal(getAutoReconcileStatus().intervalMs, 60 * 60 * 1000);
});

test('文件夹标识别名映射分类与案件状态，合同审查仍强制归常年顾问', () => {
  const base = {
    caseName: '测试案',
    businessCategory: 'civil' as const,
    stage: '诉讼/仲裁',
    workStatus: 'active' as const,
    workStatusManuallySet: false
  };
  assert.equal(deriveFolderNamingClassification(base, '/root/【常法】某顾问项目').category, 'retainer');
  assert.equal(deriveFolderNamingClassification(base, '/root/【非诉】某专项').category, 'non_litigation');
  assert.equal(deriveFolderNamingClassification(base, '/root/【行政】某停车费项目').category, 'civil');
  assert.equal(deriveFolderNamingClassification(base, '/root/【破产】某清算案').category, 'bankruptcy');
  assert.equal(
    deriveFolderNamingClassification({ ...base, caseName: '某合同审查项目' }, '/root/【专项】某合同审查项目').category,
    'retainer'
  );

  const unaccepted = deriveFolderNamingClassification(base, '/root/【未收案】/【民事】某案');
  assert.equal(unaccepted.workStatus, 'preparing');
  assert.equal(unaccepted.stage, undefined);

  const closed = deriveFolderNamingClassification(base, '/root/【已结案】/【刑事】某案');
  assert.equal(closed.stage, '已结案');
  assert.equal(closed.workStatus, 'pending_archive');

  const falsePositive = deriveFolderNamingClassification(base, '/root/合成保存后冻结案');
  assert.equal(falsePositive.stage, undefined);
  assert.equal(falsePositive.workStatus, undefined);

  const manualBase = { ...base, workStatusManuallySet: true };
  const forcedUnaccepted = deriveFolderNamingClassification(manualBase, '/root/【未收案】/分组/子文件夹/某案');
  assert.equal(forcedUnaccepted.workStatus, 'preparing');
  const forcedClosed = deriveFolderNamingClassification(manualBase, '/root/【已结案】/分组/子文件夹/某案');
  assert.equal(forcedClosed.stage, '已结案');
  assert.equal(forcedClosed.workStatus, 'pending_archive');
  const shorthandClosed = deriveFolderNamingClassification(manualBase, '/root/【常法】某项目/【已结】某案/子文件夹');
  assert.equal(shorthandClosed.stage, '已结案');
  assert.equal(shorthandClosed.workStatus, 'pending_archive');
});

test('已登记案卷被移动并改标识后自动重定位，同步分类与结案阶段及元数据', async () => {
  const created = createNewCase({ caseName: '自动梳理移动测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const oldBase = path.basename(created.rootPath);
  const renamedBase = oldBase.replace(/^【[^】]+】/, '【刑事】');
  const closedRoot = path.join(syncRoot, '【已结案】');
  fs.mkdirSync(closedRoot, { recursive: true });
  const newPath = path.join(closedRoot, renamedBase);
  fs.renameSync(created.rootPath, newPath);

  const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  const change = result.changes.find((item) => item.caseId === caseId);
  assert.ok(change, '应返回自动重定位变更');
  assert.equal(change?.oldPath, created.rootPath);
  assert.equal(change?.newPath, newPath);
  assert.equal(change?.newCategory, 'criminal');
  assert.equal(change?.newStage, '已结案');
  assert.equal(change?.newWorkStatus, 'pending_archive');

  const row = getCaseRow(caseId);
  assert.equal(row?.rootPath, newPath);
  assert.equal(row?.profile.businessCategory, 'criminal');
  assert.equal(row?.profile.stage, '已结案');
  assert.equal(row?.profile.workStatus, 'pending_archive');
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'pending_archive');

  const meta = JSON.parse(fs.readFileSync(portableMetadataPath(newPath), 'utf-8')) as Record<string, unknown>;
  assert.equal(meta.businessCategory, 'criminal');
  assert.equal(meta.stage, '已结案');
  assert.equal(meta.workStatus, 'pending_archive');
});

test('原地改名为【常法】别名标签后自动归类为常年顾问', async () => {
  const created = createNewCase({ caseName: '自动梳理改名测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const oldBase = path.basename(created.rootPath);
  const renamedBase = oldBase.replace(/^【[^】]+】/, '【常法】');
  const newPath = path.join(syncRoot, renamedBase);
  fs.renameSync(created.rootPath, newPath);

  const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(result.changes.some((item) => item.caseId === caseId && item.newCategory === 'retainer'));
  const row = getCaseRow(caseId);
  assert.equal(row?.rootPath, newPath);
  assert.equal(row?.profile.businessCategory, 'retainer');
});

test('仅移入【已结案】容器而分类不变时，也持久化已结案阶段与元数据', async () => {
  const created = createNewCase({ caseName: '自动梳理结案容器测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const closedRoot = path.join(syncRoot, '【已结案】');
  fs.mkdirSync(closedRoot, { recursive: true });
  const newPath = path.join(closedRoot, path.basename(created.rootPath));
  fs.renameSync(created.rootPath, newPath);

  const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(result.changes.some((item) => item.caseId === caseId && item.newPath === newPath));
  const row = getCaseRow(caseId);
  assert.equal(row?.rootPath, newPath);
  assert.equal(row?.profile.businessCategory, 'civil');
  assert.equal(row?.profile.stage, '已结案');
  assert.equal(row?.profile.workStatus, 'pending_archive');
  const meta = JSON.parse(fs.readFileSync(portableMetadataPath(newPath), 'utf-8')) as Record<string, unknown>;
  assert.equal(meta.stage, '已结案');
  assert.equal(meta.workStatus, 'pending_archive');
});

test('未收案母文件夹下的子文件夹同步旧元数据并清除人工在办/待归档状态', async () => {
  const created = createNewCase({ caseName: '未收案子文件夹元数据同步测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const unacceptedRoot = path.join(syncRoot, '【未收案】', '民事分组');
  fs.mkdirSync(unacceptedRoot, { recursive: true });
  const newPath = path.join(unacceptedRoot, path.basename(created.rootPath));
  fs.renameSync(created.rootPath, newPath);
  // 模拟旧电脑或旧登记留下的陈旧元数据：人工待归档、stage 已结案、旧 caseId。
  const metaPath = portableMetadataPath(newPath);
  const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
  raw.caseId = 'case_oldold00';
  raw.workStatus = 'pending_archive';
  raw.workStatusManuallySet = true;
  raw.stage = '已结案';
  fs.writeFileSync(metaPath, JSON.stringify(raw, null, 2), 'utf-8');

  const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(result.changes.some((item) => item.caseId === caseId), '应记录元数据校正变更');
  const row = getCaseRow(caseId);
  assert.equal(row?.profile.workStatus, 'preparing');
  assert.equal(row?.profile.workStatusManuallySet, false);
  assert.equal(row?.profile.stage, '诉讼/仲裁');
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'preparing');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
  assert.equal(meta.caseId, caseId);
  assert.equal(meta.workStatus, 'preparing');
  assert.equal(meta.workStatusManuallySet, false);
  assert.equal(meta.stage, '诉讼/仲裁');
});

test('已结案母文件夹下的子文件夹强制结案待归档并校正旧人工在办元数据', async () => {
  const created = createNewCase({ caseName: '已结案子文件夹人工在办校正测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const closedRoot = path.join(syncRoot, '【已结案】', '旧案分组');
  fs.mkdirSync(closedRoot, { recursive: true });
  const newPath = path.join(closedRoot, path.basename(created.rootPath));
  fs.renameSync(created.rootPath, newPath);
  const metaPath = portableMetadataPath(newPath);
  const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
  raw.workStatus = 'active';
  raw.workStatusManuallySet = true;
  fs.writeFileSync(metaPath, JSON.stringify(raw, null, 2), 'utf-8');

  const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(result.changes.some((item) => item.caseId === caseId));
  const row = getCaseRow(caseId);
  assert.equal(row?.profile.stage, '已结案');
  assert.equal(row?.profile.workStatus, 'pending_archive');
  assert.equal(row?.profile.workStatusManuallySet, false);
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
  assert.equal(meta.stage, '已结案');
  assert.equal(meta.workStatus, 'pending_archive');
  assert.equal(meta.workStatusManuallySet, false);
});

test('移出未收案母文件夹后自动恢复为在办', async () => {
  const created = createNewCase({ caseName: '移出未收案恢复在办测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const originalName = path.basename(created.rootPath);
  const unacceptedRoot = path.join(syncRoot, '【未收案】');
  fs.mkdirSync(unacceptedRoot, { recursive: true });
  const movedIn = path.join(unacceptedRoot, originalName);
  fs.renameSync(created.rootPath, movedIn);
  await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'preparing');

  const movedOut = path.join(syncRoot, originalName);
  fs.renameSync(movedIn, movedOut);
  const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(result.changes.some((item) => item.caseId === caseId));
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'active');
});

test('移动后找不到唯一位置时不修改登记并进入待人工核对', async () => {
  const created = createNewCase({ caseName: '自动梳理失配测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-auto-reconcile-outside-'));
  try {
    fs.renameSync(created.rootPath, path.join(outside, path.basename(created.rootPath)));
    const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
    assert.ok(result.pendingReview.some((item) => item.caseId === caseId));
    assert.equal(getCaseRow(caseId)?.rootPath, created.rootPath);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('N02 重复标识多候选不按材料数择优，自动和手动两遍零改根', async () => {
  const created = createNewCase({ caseName: '重复标识歧义测试案', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const originalMarker = fs.readFileSync(path.join(created.rootPath, '_案件标识.md'));
  const originalMeta = fs.readFileSync(path.join(created.rootPath, '_案件元数据.json'));
  fs.rmSync(created.rootPath, { recursive: true, force: true });
  const candidates = Array.from({ length: 2 }, (_, index) => {
    const dir = path.join(syncRoot, `歧义候选-${index}-${Date.now()}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '_案件标识.md'), originalMarker);
    fs.writeFileSync(path.join(dir, '_案件元数据.json'), originalMeta);
    const fileCount = index === 0 ? 3 : 9;
    for (let i = 0; i < fileCount; i += 1) fs.writeFileSync(path.join(dir, `材料-${i}.txt`), `合成材料 ${i}`);
    return dir;
  });
  const before = getCaseRow(caseId);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
    assert.equal(result.changes.some((item) => item.caseId === caseId && item.newPath), false);
    const pending = result.pendingReview.find((item) => item.caseId === caseId);
    assert.ok(pending);
    assert.match(pending?.reason || '', /重复标识|多个候选|无法自动/);
    assert.ok((pending?.candidates || []).length >= 2);
    assert.equal(getCaseRow(caseId)?.rootPath, created.rootPath);
    assert.equal(getCaseRow(caseId)?.profile.businessCategory, before?.profile.businessCategory);
  }
  for (const dir of candidates) assert.ok(fs.existsSync(dir), '候选目录不得被自动搬移或清理');
});

test('N02 同名目录标识属于乙时不得自动认作甲，仅待核对', async () => {
  const caseA = createNewCase({ caseName: '失联甲案 N02', businessCategory: 'civil', parentDir: syncRoot });
  const caseB = createNewCase({ caseName: '同名目录乙案 N02', businessCategory: 'criminal', parentDir: syncRoot });
  const caseAId = caseA.profile.caseId;
  const oldBase = path.basename(caseA.rootPath);
  fs.rmSync(caseA.rootPath, { recursive: true, force: true });
  // 甲原目录失联；另一个不同位置的同名目录携带乙案标识，绝不能自动把甲改根到这里。
  const foreignParent = path.join(syncRoot, `其他分组-${Date.now()}`);
  fs.mkdirSync(foreignParent, { recursive: true });
  const foreignSameName = path.join(foreignParent, oldBase);
  fs.mkdirSync(foreignSameName, { recursive: true });
  fs.copyFileSync(path.join(caseB.rootPath, '_案件标识.md'), path.join(foreignSameName, '_案件标识.md'));
  fs.copyFileSync(path.join(caseB.rootPath, '_案件元数据.json'), path.join(foreignSameName, '_案件元数据.json'));
  const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.equal(result.changes.some((item) => item.caseId === caseAId && item.newPath), false);
  assert.ok(result.pendingReview.some((item) => item.caseId === caseAId));
  assert.equal(getCaseRow(caseAId)?.rootPath, caseA.rootPath);
  assert.equal(getCaseRow(caseAId)?.profile.businessCategory, 'civil');
  // 已登记路径被另一案标识占用（无权限/占位/身份冲突）同样只待核对，不覆盖另一案元数据。
  const caseC = createNewCase({ caseName: '占位身份冲突丙案 N02', businessCategory: 'civil', parentDir: syncRoot });
  fs.rmSync(caseC.rootPath, { recursive: true, force: true });
  fs.mkdirSync(caseC.rootPath, { recursive: true });
  fs.copyFileSync(path.join(caseB.rootPath, '_案件标识.md'), path.join(caseC.rootPath, '_案件标识.md'));
  fs.copyFileSync(path.join(caseB.rootPath, '_案件元数据.json'), path.join(caseC.rootPath, '_案件元数据.json'));
  const beforeMeta = fs.readFileSync(path.join(caseC.rootPath, '_案件元数据.json'), 'utf-8');
  const second = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.ok(second.pendingReview.some((item) => item.caseId === caseC.profile.caseId && /身份|标识/.test(item.reason)));
  assert.equal(fs.readFileSync(path.join(caseC.rootPath, '_案件元数据.json'), 'utf-8'), beforeMeta);
});

test('N02 无权限与占位异常只列待核对，不修改登记', async () => {
  const restrictedParent = path.join(syncRoot, `无权限父目录-${Date.now()}`);
  fs.mkdirSync(restrictedParent, { recursive: true });
  const restricted = createNewCase({ caseName: '无权限拦截测试案 N02', businessCategory: 'civil', parentDir: restrictedParent });
  fs.chmodSync(restrictedParent, 0o000);
  try {
    const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
    const pending = result.pendingReview.find((item) => item.caseId === restricted.profile.caseId);
    assert.ok(pending);
    assert.match(pending?.reason || '', /无权限/);
    assert.equal(result.changes.some((item) => item.caseId === restricted.profile.caseId), false);
    assert.equal(getCaseRow(restricted.profile.caseId)?.rootPath, restricted.rootPath);
  } finally {
    fs.chmodSync(restrictedParent, 0o755);
  }
  const placeholder = createNewCase({ caseName: '占位文件测试案 N02', businessCategory: 'civil', parentDir: syncRoot });
  fs.rmSync(placeholder.rootPath, { recursive: true, force: true });
  fs.writeFileSync(placeholder.rootPath, '占位');
  try {
    const result = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
    const pending = result.pendingReview.find((item) => item.caseId === placeholder.profile.caseId);
    assert.ok(pending);
    assert.match(pending?.reason || '', /占位|非目录/);
    assert.equal(getCaseRow(placeholder.profile.caseId)?.rootPath, placeholder.rootPath);
  } finally {
    fs.rmSync(placeholder.rootPath, { force: true });
  }
});

test('N02 扫描未完成时零改根；完整扫描后仅按映射版本更新一次且旧 ID 引用保留', async () => {
  const created = createNewCase({ caseName: '扫描完成后重定位 N02', businessCategory: 'civil', parentDir: syncRoot });
  const caseId = created.profile.caseId;
  const newPath = path.join(syncRoot, `新位置-${path.basename(created.rootPath)}`);
  fs.renameSync(created.rootPath, newPath);
  const missingRoot = path.join(syncRoot, `不存在扫描根-${Date.now()}`);
  const incomplete = await runAutoCaseReconcileOnce({ roots: [syncRoot, missingRoot] });
  assert.equal(incomplete.changes.some((item) => item.caseId === caseId && item.newPath), false, '扫描未完成时不得自动改根');
  const pending = incomplete.pendingReview.find((item) => item.caseId === caseId);
  assert.ok(pending);
  assert.match(pending?.reason || '', /扫描未完成/);
  assert.equal(getCaseRow(caseId)?.rootPath, created.rootPath);

  const first = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  const change = first.changes.find((item) => item.caseId === caseId && item.newPath === newPath);
  assert.ok(change);
  assert.equal(getCaseRow(caseId)?.rootPath, newPath);
  assert.equal((getCaseRow(caseId)?.profile as unknown as { caseId: string }).caseId, caseId);
  const mappingAfterFirst = (await import('../db.js')).getDb()
    .prepare('SELECT COALESCE(mapping_version, 1) AS v FROM cases WHERE id=?').get(caseId) as { v: number };
  assert.equal(Number(mappingAfterFirst.v), 2, '自动重定位成功时映射版本递增一次');
  const second = await runAutoCaseReconcileOnce({ roots: [syncRoot] });
  assert.equal(second.changes.some((item) => item.caseId === caseId), false, '同一案件 ID 不重复更新');
  const mappingAfterSecond = (await import('../db.js')).getDb()
    .prepare('SELECT COALESCE(mapping_version, 1) AS v FROM cases WHERE id=?').get(caseId) as { v: number };
  assert.equal(Number(mappingAfterSecond.v), 2);
  assert.equal(listCases().find((item) => item.id === caseId)?.rootPath, newPath, '旧引用仍使用同一案件 ID 可查');
});
