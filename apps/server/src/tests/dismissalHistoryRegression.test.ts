import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-dismissal-history-')));
process.env.CASE_STORAGE_ROOT = root;

const caseManager = await import('../caseManager.js');
const { createNewCase, closeAllCaseWatchers } = caseManager;
const { dismissCase, bulkDismissCases } = await import('../caseDismissalService.js');
const { addCaseLog, listCaseLogs } = await import('../caseLogService.js');
const { closeDb, getCaseRow } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

test('单案与批量移出平台均保留日志历史并明确标识原案件已移出', async () => {
  const single = createNewCase({ caseName: '单案日志保留测试' });
  addCaseLog(single.profile.caseId, { date: '2026-12-01', content: '虚构单案日志', operationId: 'dismiss-log-single' });
  const result = await dismissCase(single.profile.caseId) as any;
  assert.equal(result.caseLogsRetained, true);
  const singleLog = listCaseLogs(single.profile.caseId)[0] as any;
  assert.equal(singleLog.content, '虚构单案日志');
  assert.equal(singleLog.historyRetained, true);
  assert.equal(singleLog.caseRemoved, true);

  const bulk = createNewCase({ caseName: '批量日志保留测试' });
  addCaseLog(bulk.profile.caseId, { date: '2026-12-01', content: '虚构批量日志', operationId: 'dismiss-log-bulk' });
  await bulkDismissCases([bulk.profile.caseId]);
  const bulkLog = listCaseLogs(bulk.profile.caseId)[0] as any;
  assert.equal(bulkLog.historyRetained, true);
  assert.equal(bulkLog.caseRemoved, true);
});

test('watcher 关闭失败只记录警告，不得掩盖已提交的移出平台结果', async () => {
  assert.equal(typeof (caseManager as any).__setCaseWatcherFactoryForTests, 'function');
  (caseManager as any).__setCaseWatcherFactoryForTests(() => ({ close: async () => { throw new Error('synthetic watcher close failure'); } }));
  try {
    const created = createNewCase({ caseName: '监听关闭失败测试案' });
    const result = await dismissCase(created.profile.caseId);
    assert.equal(result.ok, true);
    assert.equal(getCaseRow(created.profile.caseId), null);
  } finally {
    (caseManager as any).__setCaseWatcherFactoryForTests();
  }
});
