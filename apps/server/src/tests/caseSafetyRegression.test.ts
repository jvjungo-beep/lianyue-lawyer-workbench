import test, { after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeDirLink, removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-case-safety-')));
process.env.CASE_STORAGE_ROOT = root;

const {
  createNewCase,
  registerExistingCaseFolder,
  reconcileCaseFolders,
  closeAllCaseWatchers
} = await import('../caseManager.js');
const { closeDb, getCaseRow, listCases } = await import('../db.js');
const { scanLocalCasesWithAi } = await import('../localCaseScanner.js');

afterEach(() => mock.restoreAll());
after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

test('检查案卷目录只读：IO 异常与目录缺失都只报告状态，零删除', async () => {
  const ioCase = createNewCase({ caseName: '虚构IO异常案' });
  const otherwiseMissing = createNewCase({ caseName: '虚构同批缺失案' });
  fs.rmSync(otherwiseMissing.rootPath, { recursive: true, force: true });
  const originalStat = fs.statSync;
  mock.method(fs, 'statSync', (target: fs.PathLike, ...args: unknown[]) => {
    if (path.resolve(String(target)) === path.resolve(ioCase.rootPath)) {
      throw Object.assign(new Error('synthetic network I/O failure'), { code: 'EIO' });
    }
    return Reflect.apply(originalStat, fs, [target, ...args]);
  });

  const result = await reconcileCaseFolders();
  assert.deepEqual(result.removed, []);
  assert.equal(result.items.find((item) => item.caseId === ioCase.profile.caseId)?.status, 'no_permission');
  assert.ok(getCaseRow(ioCase.profile.caseId), 'IO 异常不得删除案件');
  assert.ok(getCaseRow(otherwiseMissing.profile.caseId), '目录缺失也不得删除案件');
});

test('检查案卷目录遇到网络根整体缺失时报告上级失联，不能当成单案目录缺失', async () => {
  const networkRoot = path.join(root, '虚构网络共享根');
  const caseDir = path.join(networkRoot, '案件甲');
  fs.mkdirSync(caseDir, { recursive: true });
  const registered = registerExistingCaseFolder({ rootPath: caseDir, caseName: '网络根案件甲', businessCategory: 'civil' });
  fs.mkdirSync(path.join(networkRoot, '案件乙'), { recursive: true });
  const second = registerExistingCaseFolder({ rootPath: path.join(networkRoot, '案件乙'), caseName: '网络根案件乙', businessCategory: 'civil' });
  fs.rmSync(networkRoot, { recursive: true, force: true });

  const result = await reconcileCaseFolders();
  assert.deepEqual(result.removed, []);
  for (const item of result.items) {
    if (item.caseId === registered.profile.caseId || item.caseId === second.profile.caseId) {
      assert.equal(item.status, 'parent_unavailable');
    }
  }
  assert.ok(getCaseRow(registered.profile.caseId));
  assert.ok(getCaseRow(second.profile.caseId));
});

test('空白建案 operationId 跨数据库重开持久幂等，同键不同内容 409，并发只产生一个目录', async () => {
  const input = {
    caseName: '虚构幂等空白案',
    caseNumber: '（2026）虚构001号',
    court: '虚构法院',
    operationId: 'blank-case-operation-1'
  };
  const first = createNewCase(input);
  closeDb();
  const retry = createNewCase({ ...input });
  assert.equal(retry.profile.caseId, first.profile.caseId);
  assert.equal(retry.rootPath, first.rootPath);
  assert.throws(() => createNewCase({ ...input, notes: '同键不同请求' }), (error: Error & { statusCode?: number }) => {
    assert.equal(error.statusCode, 409);
    return true;
  });

  const concurrentInput = { caseName: '虚构并发空白案', operationId: 'blank-case-operation-concurrent' };
  const concurrent = await Promise.all(Array.from({ length: 12 }, async () => createNewCase(concurrentInput)));
  assert.equal(new Set(concurrent.map(item => item.profile.caseId)).size, 1);
  assert.equal(new Set(concurrent.map(item => item.rootPath)).size, 1);
  const dirs = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.includes('虚构并发空白案'));
  assert.equal(dirs.length, 1);
  assert.equal(listCases().filter(item => item.name === '虚构并发空白案').length, 1);
});

test('登记按 realpath 与 resolve 双向查重，扫描也识别任一路径形式的既有案件', async () => {
  const target = path.join(root, '真实目标案件');
  const alias = path.join(root, '案件软链入口');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, '起诉状.txt'), '虚构起诉状');
  makeDirLink(target, alias);

  const first = registerExistingCaseFolder({ rootPath: target, caseName: '双向查重案件', businessCategory: 'civil' });
  const viaAlias = registerExistingCaseFolder({ rootPath: alias, caseName: '不应重复', businessCategory: 'civil' });
  assert.equal(viaAlias.existed, true);
  assert.equal(viaAlias.profile.caseId, first.profile.caseId);

  const secondTarget = path.join(root, '另一真实目标案件');
  const secondAlias = path.join(root, '另一案件软链入口');
  fs.mkdirSync(secondTarget);
  fs.writeFileSync(path.join(secondTarget, '仲裁申请书.txt'), '虚构仲裁材料');
  makeDirLink(secondTarget, secondAlias);
  const viaAliasFirst = registerExistingCaseFolder({ rootPath: secondAlias, caseName: '反向查重案件', businessCategory: 'civil' });
  const viaReal = registerExistingCaseFolder({ rootPath: secondTarget, caseName: '也不应重复', businessCategory: 'civil' });
  assert.equal(viaReal.existed, true);
  assert.equal(viaReal.profile.caseId, viaAliasFirst.profile.caseId);

  const scanned = await scanLocalCasesWithAi({
    rootPath: secondTarget,
    modelLabelOverride: '纯本地虚构分类器',
    classifierOverride: async ({ snapshots }) => snapshots.map(snapshot => ({
      relPath: snapshot.relPath,
      decision: snapshot.relPath === '.' ? 'case' as const : 'ignore' as const,
      category: 'civil' as const,
      caseName: '反向查重案件',
      confidence: 1,
      reason: '虚构测试'
    }))
  });
  assert.equal(scanned.cases.length, 1);
  assert.equal(scanned.cases[0].alreadyRegisteredCaseId, viaAliasFirst.profile.caseId);
});
