import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-portable-metadata-'));
process.env.CASE_STORAGE_ROOT = storage;
const { closeAllCaseWatchers, createNewCase } = await import('../caseManager.js');
const { closeDb } = await import('../db.js');
const {
  PORTABLE_METADATA_FILE,
  mergePortableProfile,
  portableMetadataPath,
  readPortableCaseMetadata,
  writePortableCaseMetadata
} = await import('../casePortableMetadata.js');
const { resolveStoredCaseProfile } = await import('../caseSummary.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('新建案件写出可跨机元数据：含 caseId、无绝对路径、无 workingRootPath', () => {
  const created = createNewCase({ caseName: '跨机元数据测试案', businessCategory: 'civil' });
  const filePath = portableMetadataPath(created.rootPath);
  assert.equal(fs.existsSync(filePath), true);

  const raw = fs.readFileSync(filePath, 'utf-8');
  assert.equal(raw.includes(created.rootPath), false, '元数据不得包含本机绝对路径');
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  assert.equal(parsed.caseId, created.profile.caseId);
  assert.equal(parsed.metadataVersion, 1);
  assert.equal(parsed.workingRootPath, undefined);
  assert.equal(parsed.caseName, '跨机元数据测试案');
});

test('磁盘字段优先合并，但不覆盖本机 caseId，也不带回 workingRootPath', () => {
  const created = createNewCase({ caseName: '合并测试案' });
  const base: CaseProfile = { ...created.profile };
  const merged = mergePortableProfile(base, {
    caseId: 'case_deadbeef',
    caseName: '另一台电脑改过的名称',
    workStatus: 'pending_archive',
    workStatusManuallySet: true,
    businessCategory: 'criminal',
    attorney: '张律师',
    excluded: true,
    workingRootPath: '/another/machine/absolute/path'
  });
  assert.equal(merged.caseId, base.caseId);
  assert.equal(merged.caseName, '另一台电脑改过的名称');
  assert.equal(merged.workStatus, 'pending_archive');
  assert.equal(merged.workStatusManuallySet, true);
  assert.equal(merged.businessCategory, 'criminal');
  assert.equal(merged.attorney, '张律师');
  assert.equal(merged.excluded, true);
  assert.equal(merged.workingRootPath, undefined);
});

test('写入时清除 workingRootPath，读取优先根目录元数据并回退旧 profile', () => {
  const created = createNewCase({ caseName: '写入清洗测试案' });
  writePortableCaseMetadata(created.rootPath, {
    ...created.profile,
    workingRootPath: '/tmp/should-not-sync',
    caseName: '清洗后的名称'
  });
  const parsed = JSON.parse(fs.readFileSync(portableMetadataPath(created.rootPath), 'utf-8')) as Record<string, unknown>;
  assert.equal(parsed.workingRootPath, undefined);
  assert.equal(parsed.caseName, '清洗后的名称');

  const legacyRoot = path.join(storage, 'legacy-only-case');
  fs.mkdirSync(path.join(legacyRoot, '01_基础信息与代理手续'), { recursive: true });
  fs.writeFileSync(
    path.join(legacyRoot, '01_基础信息与代理手续', 'case_profile.json'),
    JSON.stringify({
      ...created.profile,
      caseId: 'case_1234abcd',
      caseName: '旧文件案件',
      workStatus: 'pending_archive'
    }, null, 2),
    'utf-8'
  );
  const disk = readPortableCaseMetadata(legacyRoot);
  assert.equal(disk?.source, 'legacy');
  assert.equal(disk?.profile.caseName, '旧文件案件');
  assert.equal(disk?.profile.workStatus, 'pending_archive');
});

test('根目录元数据损坏时回退旧 profile，二者都坏时安全返回 null', () => {
  const root = path.join(storage, 'corrupt-metadata-case');
  fs.mkdirSync(path.join(root, '01_基础信息与代理手续'), { recursive: true });
  fs.writeFileSync(path.join(root, PORTABLE_METADATA_FILE), '{broken-json', 'utf-8');
  fs.writeFileSync(
    path.join(root, '01_基础信息与代理手续', 'case_profile.json'),
    JSON.stringify({ caseId: 'case_5678abcd', caseName: '旧兜底', workStatus: 'active' }),
    'utf-8'
  );
  const fallback = readPortableCaseMetadata(root);
  assert.equal(fallback?.source, 'legacy');
  assert.equal(fallback?.profile.caseName, '旧兜底');

  fs.writeFileSync(path.join(root, '01_基础信息与代理手续', 'case_profile.json'), '{also-broken', 'utf-8');
  assert.equal(readPortableCaseMetadata(root), null);
});

test('移入已结案目录的案件自动归为已结案阶段与结案待归档序列，未结案不受影响', () => {
  const created = createNewCase({ caseName: '结案归类规则测试案' });
  const base: CaseProfile = { ...created.profile, stage: '诉讼/仲裁', workStatus: 'active' };
  const closed = resolveStoredCaseProfile(base, path.join(storage, '【已结案】', '归类测试案'));
  assert.equal(closed.stage, '已结案');
  assert.equal(closed.workStatus, 'pending_archive');

  const nestedClosed = resolveStoredCaseProfile(base, path.join(storage, '【已结案】', '某项目', '测试案'));
  assert.equal(nestedClosed.stage, '已结案');
  assert.equal(nestedClosed.workStatus, 'pending_archive');

  const notClosed = resolveStoredCaseProfile(base, path.join(storage, '【未结案】', '【民事】', '归类测试案'));
  assert.equal(notClosed.stage, '诉讼/仲裁');
  assert.equal(notClosed.workStatus, 'active');

  const falsePositive = resolveStoredCaseProfile(base, path.join(storage, '合成保存后冻结案'));
  assert.equal(falsePositive.stage, '诉讼/仲裁');
});

test('母文件夹已结案/未收案标记压过人工状态并传给所有子文件夹', () => {
  const created = createNewCase({ caseName: '母文件夹标记继承测试案' });
  const manualActive: CaseProfile = {
    ...created.profile,
    stage: '诉讼/仲裁',
    workStatus: 'active',
    workStatusManuallySet: true
  };
  const nestedUnaccepted = resolveStoredCaseProfile(
    manualActive,
    path.join(storage, '【未收案】', '分组', '子文件夹', '测试案')
  );
  assert.equal(nestedUnaccepted.workStatus, 'preparing');
  assert.equal(nestedUnaccepted.workStatusManuallySet, false);
  assert.equal(nestedUnaccepted.stage, '诉讼/仲裁');

  const staleClosedStage: CaseProfile = {
    ...manualActive,
    stage: '已结案',
    workStatus: 'pending_archive',
    workStatusManuallySet: true
  };
  const unaccepted = resolveStoredCaseProfile(
    staleClosedStage,
    path.join(storage, '【未收案】', '子文件夹')
  );
  assert.equal(unaccepted.workStatus, 'preparing');
  assert.equal(unaccepted.stage, '诉讼/仲裁');
  assert.equal(unaccepted.workStatusManuallySet, false);

  const nestedClosed = resolveStoredCaseProfile(
    manualActive,
    path.join(storage, '【已结案】', '父案', '子文件夹')
  );
  assert.equal(nestedClosed.stage, '已结案');
  assert.equal(nestedClosed.workStatus, 'pending_archive');
  assert.equal(nestedClosed.workStatusManuallySet, false);

  const bothMarkers = resolveStoredCaseProfile(
    manualActive,
    path.join(storage, '【已结案】', '【未收案】', '子文件夹')
  );
  assert.equal(bothMarkers.stage, '已结案');
  assert.equal(bothMarkers.workStatus, 'pending_archive');

  const shorthandClosed = resolveStoredCaseProfile(
    manualActive,
    path.join(storage, '【常法】某项目', '【已结】某案件', '子文件夹')
  );
  assert.equal(shorthandClosed.stage, '已结案');
  assert.equal(shorthandClosed.workStatus, 'pending_archive');
  assert.equal(shorthandClosed.workStatusManuallySet, false);

  const shorthandUnaccepted = resolveStoredCaseProfile(
    manualActive,
    path.join(storage, '【未收】某分组', '子文件夹')
  );
  assert.equal(shorthandUnaccepted.workStatus, 'preparing');
});

test('案卷根目录不存在时拒绝写元数据，不创建幽灵目录', () => {
  const missing = path.join(storage, 'missing-case-root');
  assert.throws(() => writePortableCaseMetadata(missing, {
    caseId: 'case_aaaa1111',
    caseName: '不存在',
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
  }), /案卷目录不存在/);
  assert.equal(fs.existsSync(missing), false);
});
