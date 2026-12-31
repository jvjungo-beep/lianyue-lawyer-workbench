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
  for (const item of applied.dismissed) {
    const recorded = listCaseDismissals().find((entry) => entry.rootPath === item.rootPath || entry.profileSnapshot?.caseId === item.caseId);
    assert.ok(recorded, '应能在排除清单找到对应移出记录');
    assert.equal(item.rootPath, recorded.rootPath, '结果必须回传移出并去标后的真实最终目录');
    assert.ok(item.originalRootPath, '应保留移出前目录便于核对改名');
    if (item.folderRename?.renamed) assert.equal(item.rootPath, item.folderRename.newPath);
  }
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


test('A2 本机 UI 直连合同审查清理必须携带已确认候选摘要，新增候选整批 409 拒绝', async () => {
  const review = createCase('某客户合同审核清理测试');
  const Fastify = (await import('fastify')).default;
  const { registerCasesAndDashboardRoutes } = await import('../routes/casesAndDashboard.js');
  const { registerAllAgentExecutors } = await import('../agentApprovalExecutors.js');
  registerAllAgentExecutors();
  const app = Fastify();
  registerCasesAndDashboardRoutes(app);
  try {
    const bare = await app.inject({
      method: 'POST', url: '/api/cases/contract-review/cleanup',
      headers: { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' },
      payload: { dryRun: false, confirmed: true }
    });
    assert.equal(bare.statusCode, 409, bare.body);
    assert.equal(bare.json().code, 'DISMISS_CONFIRMATION_REQUIRED');
    assert.equal(listCases().some((item) => item.id === review), true, '缺确认清单不得移出任何案件');

    const before = listStandaloneContractReviewCases().filter((item) => item.caseId === review);
    assert.equal(before.length, 1);
    assert.ok(before[0].impactDigest, '候选必须带影响摘要');
    const staleConfirmations = before.map((item) => ({ caseId: item.caseId, impactDigest: item.impactDigest!, confirmed: true as const }));
    const added = createCase('检查后新增的合同审查案');
    const stale = await app.inject({
      method: 'POST', url: '/api/cases/contract-review/cleanup',
      headers: { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' },
      payload: { dryRun: false, confirmed: true, confirmations: staleConfirmations }
    });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().code, 'DISMISS_IMPACT_CHANGED');
    assert.equal(listCases().some((item) => item.id === review), true, '候选集变化不得移出原案');
    assert.equal(listCases().some((item) => item.id === added), true, '新增候选不得被顺带移出');

    const fresh = listStandaloneContractReviewCases().filter((item) => item.caseId === review);
    const res = await app.inject({
      method: 'POST', url: '/api/cases/contract-review/cleanup',
      headers: { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' },
      payload: {
        dryRun: false, confirmed: true,
        confirmations: fresh.map((item) => ({ caseId: item.caseId, impactDigest: item.impactDigest!, confirmed: true }))
      }
    });
    // 仍剩新增案未在确认集合中：整批 409，不清理 review。
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, 'DISMISS_IMPACT_CHANGED');

    const all = listStandaloneContractReviewCases();
    const ok = await app.inject({
      method: 'POST', url: '/api/cases/contract-review/cleanup',
      headers: { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' },
      payload: {
        dryRun: false, confirmed: true,
        confirmations: all.map((item) => ({ caseId: item.caseId, impactDigest: item.impactDigest!, confirmed: true }))
      }
    });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.ok(ok.json().dismissed.some((item: { caseId: string }) => item.caseId === review));
    assert.equal(listCases().some((item) => item.id === review), false);
  } finally {
    await app.close();
  }
});
