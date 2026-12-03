import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-excluded-roots-'));
process.env.CASE_STORAGE_ROOT = storage;
const rootA = path.join(storage, '同步根A');
const rootB = path.join(storage, '同步根B');
const caseA = path.join(rootA, '客户甲', '案件一');
const caseB = path.join(rootB, '客户乙', '案件二');
fs.mkdirSync(caseA, { recursive: true });
fs.mkdirSync(caseB, { recursive: true });

const {
  excludeSyncRoot,
  isCaseUnderExcludedSyncRoot,
  isPathInside,
  listExcludedSyncRoots,
  restoreSyncRoot,
  syncRootExclusionMarkerPath
} = await import('../excludedSyncRoots.js');

after(() => {
  fs.rmSync(storage, { recursive: true, force: true });
});

test('排除同步根会写标记，并级联隐藏其下已登记路径', () => {
  assert.equal(isCaseUnderExcludedSyncRoot(caseA), false);
  excludeSyncRoot(rootA);
  assert.equal(fs.existsSync(syncRootExclusionMarkerPath(rootA)), true);
  assert.equal(isCaseUnderExcludedSyncRoot(caseA), true, '子目录下的案件必须命中排除根');
  assert.equal(isCaseUnderExcludedSyncRoot(caseB), false, '其他同步根不受影响');
  assert.ok(listExcludedSyncRoots().some((item) => item.path === path.resolve(rootA)));
});

test('恢复同步根会删除标记并取消级联隐藏', () => {
  restoreSyncRoot(rootA);
  assert.equal(fs.existsSync(syncRootExclusionMarkerPath(rootA)), false);
  assert.equal(isCaseUnderExcludedSyncRoot(caseA), false);
  assert.equal(listExcludedSyncRoots().some((item) => item.path === path.resolve(rootA)), false);
});

test('路径包含判断不会把同名前缀误判为子目录', () => {
  assert.equal(isPathInside('/Volumes/a/Nuts', '/Volumes/a/Nuts/case'), true);
  assert.equal(isPathInside('/Volumes/a/Nuts', '/Volumes/a/Nuts'), true);
  assert.equal(isPathInside('/Volumes/a/Nuts', '/Volumes/a/Nuts2/case'), false);
  assert.equal(isPathInside('/Volumes/a/Nuts', '/Volumes/a'), false);
});
