/**
 * v0.70 官方表单不保存 smoke：固定→半风险连续两次，虚构当事人不得乱选或新增。
 * 从交互终端运行，在当次启动的隔离浏览器内登录获准测试的金助理账号。
 * 禁止 approve/begin/record/confirm-route，不读取 Cookie，不运行 live-save/live-submit。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';

if (!process.stdin.isTTY) throw new Error('请从交互终端运行，在隔离浏览器中登录金助理');

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kg-v070-no-save-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = path.join(root, 'private-kinglex');

const { DEFAULT_FILING_APPROVER, defaultFilingDraft } = await import('@litigation/shared');
const { createNewCase, closeAllCaseWatchers } = await import('../src/caseManager.js');
const { prepareFiling, latestFiling } = await import('../src/kinglexService.js');
const { openFilingForm, openSession, getSessionStatus, closeSession } = await import('../src/kinglexBrowser.js');

const marker = `V070-NO-SAVE-${crypto.randomUUID()}`;
const created = createNewCase({
  caseName: `【工作台测试】v0.70不保存-${marker}`,
  causeOfAction: '买卖合同纠纷', stage: '一审', attorney: '居君',
  businessCategory: 'civil', ourPosition: 'plaintiff',
  ourParties: [{ name: `工作台测试委托甲${marker}`, aliases: [] }],
  opponentParties: [{ name: `工作台测试对方乙${marker}`, aliases: [] }]
});
const caseId = created.profile.caseId;

function draft() {
  const value = defaultFilingDraft('civil');
  Object.assign(value, {
    applicant: '居君', leadLawyer: '居君', team: '居君', acceptDate: '2026-12-01',
    categoryPath: ['民事案件', '合同纠纷', '买卖合同纠纷'], scopeStages: ['一审'],
    businessSupervisor: '居君', sourceOriginator: '居君', allocationReview: '待真实人员回读',
    proxyPermission: 'general', subjectAmountCents: 10000,
    feeMode: 'fixed', feeAmountCents: 10000, feeTerms: '固定收费：100元', paymentMethod: 'one_time',
    feePlans: [{ category: '委托合同款', name: '律师费', amountCents: 10000, expectedDate: '', condition: '按测试合同约定' }],
    approver: { ...DEFAULT_FILING_APPROVER }, testNote: marker,
    clients: created.profile.ourParties.map((party) => ({ ...party })),
    opponents: created.profile.opponentParties.map((party) => ({ ...party }))
  });
  value.caseFlags = {
    foreign: false, publicInterest: false, publicInterestKind: 'non_public',
    legalAid: 'disabled_verified',
    legalAidDisabledEvidence: '官方空白表单曾明确提示“请先选择案件是否为公益案件”；禁用仅记录页面状态，不代表非法援'
  };
  return value;
}

try {
  const session = await openSession();
  if (!session.loggedIn) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      await terminal.question('请在刚打开的隔离浏览器中登录获准测试的金助理账号，完成后按回车。\n');
    } finally {
      terminal.close();
    }
    const status = await getSessionStatus();
    assert.equal(status.loggedIn, true, status.message || '隔离浏览器尚未完成金助理登录');
  }
  for (const round of ['fixed', 'semi-risk'] as const) {
    const next = draft();
    if (round === 'semi-risk') {
      next.feeMode = 'risk'; next.feeAmountCents = null; next.upfrontFeeCents = 10000;
      next.riskPercent = 5; next.feeTerms = '前期100元，执行回款5%';
      next.paymentMethod = ''; next.feePlans = [];
    }
    const prepared = await prepareFiling({ caseId, draft: next });
    assert.equal(prepared.ok, true, prepared.message);
    const before = await latestFiling(caseId);
    assert.equal(before?.inFlight, null);
    assert.equal(before?.ids.project || '', '');
    assert.equal(before?.ids.workflow || '', '');

    const result = await openFilingForm(caseId);
    assert.equal(result.fingerprint, prepared.fingerprint);
    assert.match(result.message, /没有点击保存项目或申请立案/);
    assert.equal(result.observedParties?.allMatched, false, '虚构测试当事人不得被当作唯一匹配');
    assert.ok((result.observedParties?.parties || []).every((party) => !party.officialId), '无匹配不得返回伪造官方 ID');

    const after = await latestFiling(caseId);
    assert.equal(after?.fingerprint, prepared.fingerprint);
    assert.equal(after?.inFlight, null);
    assert.equal(after?.ids.project || '', '');
    assert.equal(after?.ids.workflow || '', '');
    console.log(JSON.stringify({ round, ok: true, partyMatched: false, noProjectOrWorkflow: true, message: result.message }, null, 2));
  }
  console.log(JSON.stringify({ ok: true, rounds: 2, marker, safety: '未保存项目、未申请立案、未新增客户、未执行 approve/begin/record/confirm-route' }, null, 2));
} finally {
  await closeAllCaseWatchers();
  // 专用脚本结束必须释放 CDP/persistent context，避免结果完成后进程仍常驻。
  await closeSession();
}
