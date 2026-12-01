import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiDirClassifierFn } from '../localCaseScanner.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-incremental-'));
const storageRoot = path.join(root, 'storage');
const watchedRoot = path.join(root, 'watched');
fs.mkdirSync(storageRoot, { recursive: true });
fs.mkdirSync(path.join(watchedRoot, '既有案件'), { recursive: true });
fs.writeFileSync(path.join(watchedRoot, '既有案件', '起诉状.txt'), '既有案件材料', 'utf-8');
process.env.CASE_STORAGE_ROOT = storageRoot;

const scanner = await import('../incrementalCaseScanner.js');
const classifier: AiDirClassifierFn = async ({ snapshots }) => snapshots.map(snapshot => ({
  relPath: snapshot.relPath, decision: 'case' as const, category: 'civil' as const,
  caseName: snapshot.name, confidence: 0.9, reason: '隔离分类器识别'
}));

const waitUntilIdle = async () => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!scanner.getIncrementalScanStatus().running) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('增量检查未在预期时间内结束');
};

after(async () => {
  await scanner.stopIncrementalCaseScanner();
  fs.rmSync(root, { recursive: true, force: true });
});

test('指定目录自动检查建立基线、仅提示新增案件且可忽略', async () => {
  assert.equal(scanner.getIncrementalScanStatus().config.enabled, false);
  const configured = scanner.updateIncrementalScanConfig({ enabled: true, roots: [watchedRoot], intervalMinutes: 1, maxDepth: 2, maxDirsPerRun: 10 });
  assert.equal(configured.config.enabled, true);
  assert.equal(configured.config.roots.length, 1);
  scanner.checkIncrementalScan(classifier);
  await waitUntilIdle();
  assert.equal(scanner.listIncrementalScanCandidates().items.length, 0, '首次检查只建立既有目录基线');

  const newCase = path.join(watchedRoot, '增量新案件');
  fs.mkdirSync(newCase);
  fs.writeFileSync(path.join(newCase, '委托合同.txt'), '合成测试材料', 'utf-8');
  await new Promise(resolve => setTimeout(resolve, 30));
  scanner.checkIncrementalScan(classifier);
  await waitUntilIdle();
  const candidates = scanner.listIncrementalScanCandidates().items;
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].caseName, '增量新案件');
  assert.equal(candidates[0].sourceRootPath, watchedRoot);

  scanner.checkIncrementalScan(classifier);
  await waitUntilIdle();
  assert.equal(scanner.listIncrementalScanCandidates().items.length, 1, '未变化目录不应重复执行扫描并刷新候选');
  const ignored = scanner.ignoreIncrementalScanCandidates(candidates.map(item => item.id));
  assert.equal(ignored.pendingCount, 0);
  assert.equal(scanner.listIncrementalScanCandidates().items.length, 0);
  assert.equal(fs.existsSync(path.join(storageRoot, '.incremental-case-scan.json')), true);
});

test('关闭自动检查后不会启动新的检查', () => {
  const status = scanner.updateIncrementalScanConfig({ enabled: false });
  assert.equal(status.config.enabled, false);
  assert.equal(status.nextCheckAt, null);
  assert.throws(() => scanner.checkIncrementalScan(classifier), /开启自动检查/);
});

test('模型响应漏项时写入 lastError 且不推进本批基线，修复响应后仍能发现同一目录', async () => {
  const isolatedRoot = path.join(root, 'strict-watched');
  fs.mkdirSync(path.join(isolatedRoot, '既有案'), { recursive: true });
  fs.writeFileSync(path.join(isolatedRoot, '既有案', '材料.txt'), '虚构材料');
  scanner.updateIncrementalScanConfig({ enabled: true, roots: [isolatedRoot], intervalMinutes: 1, maxDepth: 2, maxDirsPerRun: 10 });
  scanner.checkIncrementalScan(classifier);
  await waitUntilIdle();
  const stateFile = path.join(storageRoot, '.incremental-case-scan.json');
  const before = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
  const added = path.join(isolatedRoot, '漏项新案');
  fs.mkdirSync(added);
  fs.writeFileSync(path.join(added, '起诉状.txt'), '虚构起诉状');
  await new Promise(resolve => setTimeout(resolve, 20));

  scanner.checkIncrementalScan(async () => []);
  await waitUntilIdle();
  assert.match(scanner.getIncrementalScanStatus().lastError || '', /完整唯一覆盖|relPath/);
  const failed = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
  assert.equal(failed.snapshots[added], before.snapshots[added]);
  assert.equal(scanner.listIncrementalScanCandidates().items.some(item => path.resolve(item.absPath) === path.resolve(added)), false);

  scanner.checkIncrementalScan(classifier);
  await waitUntilIdle();
  assert.equal(scanner.getIncrementalScanStatus().lastError, null);
  assert.equal(scanner.listIncrementalScanCandidates().items.some(item => fs.realpathSync(item.absPath) === fs.realpathSync(added)), true);
  scanner.updateIncrementalScanConfig({ enabled: false });
});
