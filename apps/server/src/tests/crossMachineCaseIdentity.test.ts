import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-cross-machine-'));
process.env.CASE_STORAGE_ROOT = path.join(base, 'machine-a');
const { runtimeConfig } = await import('../config.js');
const { closeDb, getCaseRow, listCases, saveCaseRow } = await import('../db.js');
const { closeAllCaseWatchers, createNewCase, registerExistingCaseFolder } = await import('../caseManager.js');
const { getPortableId } = await import('../caseIdentity.js');
const {
  PORTABLE_METADATA_FILE,
  portableMetadataPath,
  readPortableCaseMetadata,
  writePortableCaseMetadata
} = await import('../casePortableMetadata.js');
const { exportPortableMetadata, rebuildPortableMetadata } = await import('../portableIndexService.js');

async function switchMachine(root: string): Promise<void> {
  await closeAllCaseWatchers();
  closeDb();
  fs.mkdirSync(root, { recursive: true });
  runtimeConfig.caseStorageRoot = root;
}

function copyMetadata(fromRoot: string, toRoot: string): void {
  fs.mkdirSync(toRoot, { recursive: true });
  fs.copyFileSync(portableMetadataPath(fromRoot), portableMetadataPath(toRoot));
}

function localProfile(caseId: string, caseName: string): CaseProfile {
  return {
    caseId,
    caseName,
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
  };
}

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(base, { recursive: true, force: true });
});

test('同一案卷换挂载路径后按可移植身份认回本机案件，不重复建案', async () => {
  const machineA = path.join(base, 'machine-a');
  const machineB = path.join(base, 'machine-b');
  await switchMachine(machineA);

  const created = createNewCase({ caseName: '跨机身份测试案', attorney: '居君', businessCategory: 'civil' });
  const portableId = created.profile.caseId;
  const metadata = readPortableCaseMetadata(created.rootPath);
  assert.equal(metadata?.source, 'portable');

  // 模拟机器 B：先在本机 SQLite 里以另一个随机 ID 登记了同一目录。
  const bCaseRoot = path.join(machineB, '不同挂载点', '跨机身份测试案');
  copyMetadata(created.rootPath, bCaseRoot);
  await switchMachine(machineB);
  const localId = 'case_bbbbbbbb';
  saveCaseRow(localProfile(localId, '机器 B 先前登记的名称'), bCaseRoot, true);

  const registered = registerExistingCaseFolder({
    rootPath: bCaseRoot,
    caseName: '扫描器给的新名称',
    businessCategory: 'civil'
  });
  assert.equal(registered.existed, true);
  assert.equal(registered.profile.caseId, localId);
  assert.equal(getPortableId(localId), portableId);
  assert.equal(listCases().length, 1);
  assert.equal(getCaseRow(localId)?.profile.caseName, '跨机身份测试案');
  assert.equal(getCaseRow(localId)?.profile.attorney, '居君');

  // 再模拟整个坚果云根目录换挂载点：旧目录消失，新目录带同一元数据。
  const movedRoot = path.join(machineB, '新挂载点', '跨机身份测试案');
  copyMetadata(bCaseRoot, movedRoot);
  fs.rmSync(bCaseRoot, { recursive: true, force: true });
  const moved = registerExistingCaseFolder({
    rootPath: movedRoot,
    caseName: '移动后扫描名称',
    businessCategory: 'civil'
  });
  assert.equal(moved.existed, true);
  assert.equal(moved.profile.caseId, localId);
  assert.equal(path.resolve(getCaseRow(localId)?.rootPath || ''), path.resolve(movedRoot));
  assert.equal(listCases().length, 1);
});

test('全新机器直接采用案卷内 portable caseId，不另生成随机身份', async () => {
  const machineC = path.join(base, 'machine-c');
  const source = createNewCase({ caseName: '全新机器采用身份案' });
  const portableId = source.profile.caseId;
  const targetRoot = path.join(machineC, '坚果云', '全新机器采用身份案');
  copyMetadata(source.rootPath, targetRoot);

  await switchMachine(machineC);
  const registered = registerExistingCaseFolder({
    rootPath: targetRoot,
    caseName: 'AI 名称',
    businessCategory: 'civil'
  });
  assert.equal(registered.existed, false);
  assert.equal(registered.profile.caseId, portableId);
  assert.equal(getPortableId(portableId), portableId);
  assert.equal(listCases().length, 1);
});

test('导出元数据可补写缺失文件、跳过较新文件，且 dryRun 不落盘', async () => {
  const machineD = path.join(base, 'machine-d');
  await switchMachine(machineD);
  const created = createNewCase({ caseName: '导出测试案' });
  fs.rmSync(portableMetadataPath(created.rootPath));

  const checked = exportPortableMetadata({ dryRun: true });
  assert.equal(checked.written, 1);
  assert.equal(fs.existsSync(portableMetadataPath(created.rootPath)), false);

  const applied = exportPortableMetadata({});
  assert.equal(applied.written, 1);
  assert.equal(fs.existsSync(portableMetadataPath(created.rootPath)), true);

  const future = new Date(Date.now() + 86_400_000).toISOString();
  const current = JSON.parse(fs.readFileSync(portableMetadataPath(created.rootPath), 'utf-8')) as Record<string, unknown>;
  fs.writeFileSync(portableMetadataPath(created.rootPath), JSON.stringify({
    ...current,
    caseName: '另一台电脑的更新',
    updatedAt: future
  }, null, 2), 'utf-8');

  const skipped = exportPortableMetadata({});
  assert.equal(skipped.skippedNewer, 1);
  const raw = JSON.parse(fs.readFileSync(portableMetadataPath(created.rootPath), 'utf-8')) as Record<string, unknown>;
  assert.equal(raw.caseName, '另一台电脑的更新');
});

test('导出 dryRun 不写身份绑定，执行时才补绑定', async () => {
  const machineF = path.join(base, 'machine-f');
  await switchMachine(machineF);
  const manualRoot = path.join(machineF, '手工登记案');
  fs.mkdirSync(manualRoot, { recursive: true });
  const manualId = 'case_d00d0001';
  saveCaseRow(localProfile(manualId, '手工登记案'), manualRoot, true);
  assert.equal(getPortableId(manualId), null);

  const dryRun = exportPortableMetadata({ dryRun: true, caseIds: [manualId] });
  assert.equal(dryRun.written, 1);
  assert.equal(getPortableId(manualId), null, 'dryRun 不得写绑定表');

  const applied = exportPortableMetadata({ caseIds: [manualId] });
  assert.equal(applied.written, 1);
  assert.equal(getPortableId(manualId), manualId);
  assert.equal(fs.existsSync(portableMetadataPath(manualRoot)), true);
});

test('导出报告明确列出本机不可访问的案卷目录', async () => {
  const machineG = path.join(base, 'machine-g');
  await switchMachine(machineG);
  const missingId = 'case_d00d0002';
  saveCaseRow(localProfile(missingId, '目录缺失案'), path.join(machineG, '不存在', '目录缺失案'), true);

  const result = exportPortableMetadata({ dryRun: true, caseIds: [missingId] });
  assert.equal(result.skippedMissing, 1);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].caseId, missingId);
  assert.match(result.missing[0].message, /不存在|未挂载/);
});

test('重建索引可从案卷元数据登记缺失案件，并拒绝同一 portableId 出现在两个目录', async () => {
  const machineE = path.join(base, 'machine-e');
  await switchMachine(machineE);
  const portableId = 'case_9999aaa1';
  const firstRoot = path.join(machineE, '案件库', '元数据模板案');
  const secondRoot = path.join(machineE, '另一个目录', '重复身份案');
  fs.mkdirSync(firstRoot, { recursive: true });
  fs.mkdirSync(secondRoot, { recursive: true });
  writePortableCaseMetadata(firstRoot, localProfile(portableId, '元数据模板案'));
  writePortableCaseMetadata(secondRoot, localProfile(portableId, '重复身份案'));

  const dryRun = rebuildPortableMetadata({ dryRun: true, roots: [path.join(machineE, '案件库'), path.join(machineE, '另一个目录')] });
  assert.ok(dryRun.metadataFiles >= 2);
  assert.ok(dryRun.conflicts.length >= 1, '同一 portableId 出现在两个目录必须报告冲突');

  const applied = rebuildPortableMetadata({ roots: [path.join(machineE, '案件库')] });
  assert.equal(applied.created, 1);
  const registered = listCases().find((item) => item.name === '元数据模板案');
  assert.ok(registered);
  assert.equal(getPortableId(registered.id), portableId);
});
