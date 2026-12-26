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
