import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PathLike } from 'node:fs';
import type { CaseProfile } from '@litigation/shared';

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ledger-'));
const sourceRoot = path.join(testRoot, 'source');
const targetRoot = path.join(testRoot, 'target');
process.env.CASE_STORAGE_ROOT = sourceRoot;

const { runtimeConfig, WORKSPACE_ROOT } = await import('../config.js');
const { closeAllCaseWatchers, watchCaseDirectory, __setCaseWatcherFactoryForTests } = await import('../caseManager.js');
const { closeDb, getDb, listCases, saveCaseRow } = await import('../db.js');
const { createDeadline, listDeadlines } = await import('../workflowService.js');
const { getLedgerStatus, initializeLedger, isLedgerInitialized, syncLedgerFiles } = await import('../ledgerService.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(testRoot, { recursive: true, force: true });
});

function readJson(filePath: string): any {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

test('空白数据库不误报为已有业务数据', () => {
  getDb();
  const status = getLedgerStatus();
  assert.equal(status.initialized, false);
  assert.equal(status.hasExistingData, false);
});

test('现有数据初始化生成真实索引、节点台账和摘要，重复同步不新增节点', async () => {
  const rootPath = path.join(sourceRoot, 'case_ledger_fixture');
  fs.mkdirSync(rootPath, { recursive: true });
  const profile: CaseProfile = {
    caseId: 'case_ledger_fixture', caseName: '本地台账测试案', caseNumber: '（2026）测台账001号',
    court: '测试市中级人民法院', causeOfAction: '', stage: '一审', ourPosition: 'plaintiff',
    attorney: '测试律师', ourParties: [], opponentParties: [], thirdParties: [], templateKey: 'civil_first',
    autoArchiveThreshold: 0.8, updatedAt: new Date().toISOString()
  };
  saveCaseRow(profile, rootPath, true);
  const created = { rootPath, profile };
  const caseId = created.profile.caseId;
  const preservation = createDeadline({
    caseId,
    eventType: '保全到期',
    title: '银行账户查封到期',
    eventDate: '2026-12-20',
    propertySummary: '被申请人名下测试银行账户',
    preservationCourt: '测试市中级人民法院',
    operationId: 'ledger-preservation-001'
  });
  assert.deepEqual(preservation.remindBeforeDays, [30, 15, 7, 1]);

  const initialized = await initializeLedger();
  assert.equal(initialized.migrated, false);
  assert.equal(initialized.caseCount, 1);
  assert.equal(initialized.deadlineCount, 1);
  assert.equal(isLedgerInitialized(), true);
  for (const name of ['case-index.json', 'deadlines.json', '_工作台摘要.md']) {
    assert.equal(fs.existsSync(path.join(sourceRoot, name)), true, `${name} 应真实生成`);
  }

  const caseIndex = readJson(path.join(sourceRoot, 'case-index.json'));
  assert.equal(caseIndex.cases.length, 1);
  assert.equal(caseIndex.cases[0].id, caseId);
  assert.equal(caseIndex.cases[0].caseName, '本地台账测试案');
  assert.equal(caseIndex.cases[0].rootPath, created.rootPath);

  const deadlineLedger = readJson(path.join(sourceRoot, 'deadlines.json'));
  assert.equal(deadlineLedger.records.length, 1);
  assert.equal(deadlineLedger.records[0].operationId, 'ledger-preservation-001');
  assert.deepEqual(deadlineLedger.records[0].remindBeforeDays, [30, 15, 7, 1]);
  assert.match(fs.readFileSync(path.join(sourceRoot, '_工作台摘要.md'), 'utf-8'), /银行账户查封到期/);

  await initializeLedger();
  syncLedgerFiles();
  assert.equal(listDeadlines(caseId).length, 1);
  assert.equal(readJson(path.join(sourceRoot, 'deadlines.json')).records.length, 1);
});

test('换目录先备份再迁移，数据库可重开且旧台账不被后续写入', async () => {
  await initializeLedger();
  const oldSummary = fs.readFileSync(path.join(sourceRoot, '_工作台摘要.md'), 'utf-8');
  const oldDeadlines = fs.readFileSync(path.join(sourceRoot, 'deadlines.json'), 'utf-8');
  const result = await initializeLedger(targetRoot);

  assert.equal(result.migrated, true);
  assert.ok(result.backupPath);
  assert.equal(fs.existsSync(result.backupPath!), true);
  assert.equal(runtimeConfig.caseStorageRoot, targetRoot);
  assert.equal(fs.existsSync(path.join(targetRoot, '.litigation-harness.db')), true);
  assert.equal(isLedgerInitialized(targetRoot), true);
  assert.equal(listCases()[0].name, '本地台账测试案');
  assert.equal(listDeadlines().length, 1);

  const backup = new DatabaseSync(result.backupPath!);
  const backupCount = backup.prepare('SELECT COUNT(*) AS count FROM deadlines').get() as { count: number };
  assert.equal(Number(backupCount.count), 1);
  backup.close();

  const targetSettings = readJson(path.join(targetRoot, '.litigation-harness-settings.json'));
  const sourceSettings = readJson(path.join(sourceRoot, '.litigation-harness-settings.json'));
  assert.equal(targetSettings.caseStorageRoot, targetRoot);
  assert.equal(sourceSettings.caseStorageRoot, targetRoot);
  assert.equal(fs.readFileSync(path.join(sourceRoot, '_工作台摘要.md'), 'utf-8'), oldSummary);
  assert.equal(fs.readFileSync(path.join(sourceRoot, 'deadlines.json'), 'utf-8'), oldDeadlines);

  createDeadline({
    caseId: listCases()[0].id,
    eventType: '其他',
    title: '迁移后新节点',
    eventDate: '2027-02-01',
    operationId: 'ledger-after-migration-001'
  });
  syncLedgerFiles();
  assert.equal(readJson(path.join(targetRoot, 'deadlines.json')).records.length, 2);
  assert.equal(fs.readFileSync(path.join(sourceRoot, 'deadlines.json'), 'utf-8'), oldDeadlines);
  assert.equal(fs.existsSync(path.join(targetRoot, '.litigation-harness.db')), true);
  assert.ok(getDb().prepare('SELECT 1 AS ok').get());
});

test('已有数据库的目标目录、嵌套目录和代码仓库均拒绝迁移', async () => {
  const occupied = path.join(testRoot, 'occupied');
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(path.join(occupied, '.litigation-harness.db'), 'do-not-overwrite');
  await assert.rejects(() => initializeLedger(occupied), /不能覆盖/);
  assert.equal(fs.readFileSync(path.join(occupied, '.litigation-harness.db'), 'utf-8'), 'do-not-overwrite');
  await assert.rejects(() => initializeLedger(path.join(targetRoot, 'nested')), /相互嵌套/);
  await assert.rejects(() => initializeLedger(WORKSPACE_ROOT), /代码仓库/);
});

test('目标数据库在校验后竞态出现时 COPYFILE_EXCL 绝不覆盖，源运行配置保持可用', async (t) => {
  const raceRoot = path.join(testRoot, 'race-target');
  const current = runtimeConfig.caseStorageRoot;
  const originalCopy = fs.copyFileSync;
  let observedExclusiveFlag = false;
  t.mock.method(fs, 'copyFileSync', (source: PathLike, destination: PathLike, flags?: number) => {
    observedExclusiveFlag = Boolean((flags || 0) & fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(destination, 'database-created-by-racer', { flag: 'wx' });
    return originalCopy(source, destination, flags);
  });

  await assert.rejects(() => initializeLedger(raceRoot), /EEXIST|already exists/);
  assert.equal(observedExclusiveFlag, true);
  assert.equal(fs.readFileSync(path.join(raceRoot, '.litigation-harness.db'), 'utf-8'), 'database-created-by-racer');
  assert.equal(runtimeConfig.caseStorageRoot, current);
  assert.ok(getDb().prepare('SELECT 1 AS ok').get());
  await initializeLedger();
});

test('并发初始化/迁移按调用顺序互斥执行，不同时关闭或重开 SQLite', async () => {
  const firstTarget = path.join(testRoot, 'mutex-first');
  const secondTarget = path.join(testRoot, 'mutex-second');
  const [first, second] = await Promise.all([
    initializeLedger(firstTarget),
    initializeLedger(secondTarget)
  ]);
  assert.equal(first.rootPath, firstTarget);
  assert.equal(first.migrated, true);
  assert.equal(second.rootPath, secondTarget);
  assert.equal(second.migrated, true);
  assert.equal(runtimeConfig.caseStorageRoot, secondTarget);
  assert.equal(listCases().length, 1);
  for (const target of [firstTarget, secondTarget]) {
    const database = new DatabaseSync(path.join(target, '.litigation-harness.db'), { readOnly: true });
    assert.ok(database.prepare('SELECT 1 AS ok').get());
    database.close();
  }
});

test('迁移备份包含关闭目录监听期间最后写入的待办', async () => {
  const caseRow = listCases()[0];
  const target = path.join(testRoot, 'migration-final-write');
  __setCaseWatcherFactoryForTests(() => ({
    close: async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      createDeadline({ caseId: caseRow.id, title: '切换前最后一笔', eventType: '其他',
        eventDate: '2027-04-05', operationId: 'fixture-last-write-before-switch' });
    }
  }));
  try {
    watchCaseDirectory(caseRow.id, caseRow.rootPath);
    const result = await initializeLedger(target);
    assert.equal(result.migrated, true);
    assert.ok(listDeadlines(caseRow.id).some(item => item.operationId === 'fixture-last-write-before-switch'));
    assert.ok(readJson(path.join(target, 'deadlines.json')).records
      .some((item: { operationId: string }) => item.operationId === 'fixture-last-write-before-switch'));
    const backup = new DatabaseSync(result.backupPath!, { readOnly: true });
    try {
      assert.equal(backup.prepare('PRAGMA quick_check').get()?.quick_check, 'ok');
      assert.ok(backup.prepare('SELECT 1 FROM deadlines WHERE operation_id=?').get('fixture-last-write-before-switch'));
    } finally { backup.close(); }
  } finally { __setCaseWatcherFactoryForTests(); }
});

test('目标台账生成失败时继续使用原库，目标库可重新迁移', async (t) => {
  const target = path.join(testRoot, 'migration-fail-then-retry');
  const previous = runtimeConfig.caseStorageRoot;
  const index = path.join(target, 'case-index.json');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(index, '{"legacy":true}\n');
  const rename = fs.renameSync;
  const stub = t.mock.method(fs, 'renameSync', (source: PathLike, destination: PathLike) => {
    if (destination === path.join(target, 'deadlines.json')) throw new Error('仿真台账写盘失败');
    return rename(source, destination);
  });
  try {
    await assert.rejects(() => initializeLedger(target), /仿真台账写盘失败/);
    assert.equal(runtimeConfig.caseStorageRoot, previous);
    assert.equal(readJson(path.join(previous, '.litigation-harness-settings.json')).caseStorageRoot, previous);
    assert.equal(readJson(index).legacy, true);
    assert.equal(fs.existsSync(path.join(target, '.litigation-harness.db')), false);
    assert.ok(listCases().length > 0);
  } finally { stub.mock.restore(); }
  assert.equal((await initializeLedger(target)).migrated, true);
});
