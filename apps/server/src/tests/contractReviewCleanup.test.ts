import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-contract-review-'));
process.env.CASE_STORAGE_ROOT = storage;
const { closeAllCaseWatchers, createNewCase } = await import('../caseManager.js');
const { closeDb, listCases } = await import('../db.js');
const { listCaseDismissals, previewCaseDismissalImpact } = await import('../caseDismissalService.js');
const { cleanupStandaloneContractReviewCases, listStandaloneContractReviewCases } = await import('../contractReviewCleanup.js');

const createdFolders: string[] = [];

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

function createCase(name: string): string {
  const created = createNewCase({ caseName: name });
  createdFolders.push(created.rootPath);
  return created.profile.caseId;
}

test('合同审查/修改案件可检查并移出，常年顾问容器与合同纠纷案件保留', async () => {
  const reviewA = createCase('某客户合同审查');
  const reviewB = createCase('某客户合同审核及修改');
  const retainer = createCase('某公司常年法律顾问（含日常合同审查）');
  const dispute = createCase('甲公司与乙公司买卖合同纠纷');

  const candidates = listStandaloneContractReviewCases();
  assert.deepEqual(new Set(candidates.map((item) => item.caseId)), new Set([reviewA, reviewB]));
  assert.equal(listCases().length, 4);

  const dryRun = await cleanupStandaloneContractReviewCases({ dryRun: true });
  assert.equal(dryRun.total, 2);
  assert.equal(dryRun.dismissed.length, 0);
  assert.equal(listCases().length, 4, 'dryRun 不得删除登记');

  const confirmations = candidates.map((item) => ({ caseId: item.caseId, impactDigest: previewCaseDismissalImpact(item.caseId).digest, confirmed: true as const }));
  const applied = await cleanupStandaloneContractReviewCases({ dryRun: false, confirmations });
  assert.equal(applied.dismissed.length, 2);
  assert.equal(applied.failed.length, 0);
  assert.equal(listCases().length, 2);
  assert.ok(listCases().some((item) => item.id === retainer));
  assert.ok(listCases().some((item) => item.id === dispute));
  assert.ok(!listCases().some((item) => item.id === reviewA || item.id === reviewB));

  const dismissals = listCaseDismissals();
  assert.equal(dismissals.length, 2);
  assert.ok(dismissals.some((item) => item.rootPath.endsWith('某客户合同审查')));
  for (const item of dismissals) {
    assert.equal(fs.existsSync(item.rootPath), true, '移出平台消除标记后不得删除案卷文件夹');
    assert.equal(path.basename(item.rootPath).includes('【'), false, '移出后应已消除类型标记');
  }
  for (const folder of createdFolders) {
    if (folder.includes('常年法律顾问') || folder.includes('买卖合同纠纷')) {
      assert.equal(fs.existsSync(folder), true, '保留案件文件夹不得变化');
    }
  }
});


test('A2 本机 UI 直连合同审查清理只需一次确认即可执行', async () => {
  const review = createCase('某客户合同审核清理测试');
  const Fastify = (await import('fastify')).default;
  const { registerCasesAndDashboardRoutes } = await import('../routes/casesAndDashboard.js');
  const { registerAllAgentExecutors } = await import('../agentApprovalExecutors.js');
  registerAllAgentExecutors();
  const app = Fastify();
  registerCasesAndDashboardRoutes(app);
  try {
    const res = await app.inject({
      method: 'POST', url: '/api/cases/contract-review/cleanup',
      headers: { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' },
      payload: { dryRun: false, confirmed: true }
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().dismissed.some((item: { caseId: string }) => item.caseId === review), true);
    assert.equal(listCases().some((item) => item.id === review), false);
  } finally {
    await app.close();
  }
});
