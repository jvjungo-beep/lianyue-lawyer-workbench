import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from '../node_modules/playwright-core/index.mjs';

if (process.env.KINGLEX_ENABLE_LIVE_TEST !== '1') throw new Error('仅可在明确授权的真实测试批次中运行');
const baseUrl = process.argv[2]?.replace(/\/+$/, '');
const sourceFile = process.argv[3];
const mode = process.argv[4] || 'prepare';
if (!baseUrl || !['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname) || !sourceFile) throw new Error('需要本机工作台与测试批次文件');
const fixture = JSON.parse(fs.readFileSync(sourceFile, 'utf-8')) as {
  caseId: string; marker: string; title: string; client: string; opponent: string; evidence: string;
  projectId: string; actualCaseName: string; phase: string;
  routeSummary?: string; finalFormEvidence?: string; testCredential?: string;
};
assert.ok(fixture.title.startsWith('【工作台测试】') && fixture.projectId);
const credential = fixture.testCredential || `TEST-${fixture.marker.slice(-7)}`;
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const official = browser.contexts()[0]?.pages().find((item) => item.url() === `https://www.kinglex.cn/ui/project/caseHome?ids=${fixture.projectId}`);
assert.ok(official, '必须停留在本测试项目的申请页面');
const dialogs: string[] = [];
official.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss().catch(() => undefined); });

async function call<T>(apiPath: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${apiPath}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json(); assert.equal(response.ok, true, JSON.stringify(result)); return result as T;
}
async function openLocalWizard(): Promise<{ browser: Browser; page: Page }> {
  const localBrowser = await chromium.launchPersistentContext(fs.mkdtempSync('/tmp/filing-submit-gui-'), {
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, viewport: { width: 1440, height: 1050 }
  });
  const page = localBrowser.pages()[0] || await localBrowser.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: `进入案件 ${fixture.title}`, exact: true }).click();
  const info = page.locator('#case-info');
  if (await info.getAttribute('open') === null) await info.locator('summary').click();
  await page.getByRole('button', { name: '金助理立案 / 继续办理', exact: true }).click();
  await page.getByText(/已批准 · 当前环节：/).waitFor();
  return { browser: localBrowser, page };
}
async function findWorkflow(): Promise<{ workId: string; workName: string; status: number } | null> {
  const matches = await official.evaluate(async ({ marker, actualCaseName }) => {
    const response = await fetch('/v3/api/workflow/engine/getMyStartWorkflowList', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sortStatus: 1, startName: null, workName: null, workType: [2001], current: 1, size: 50 })
    });
    const result = await response.json();
    return (result.data?.records || []).filter((record: Record<string, unknown>) =>
      JSON.stringify(record).includes(marker) && String(record.workName || '').includes(actualCaseName)
    ).map((record: Record<string, unknown>) => ({ workId: String(record.workId || record.id || ''), workName: String(record.workName || ''), status: Number(record.status) }));
  }, { marker: fixture.marker, actualCaseName: fixture.actualCaseName });
  if (matches.length === 0) return null;
  assert.equal(matches.length, 1, '同一测试批次只能有一条立案流程');
  assert.ok(matches[0].workId);
  return matches[0];
}

try {
  if (mode === 'prepare') {
    assert.equal(fixture.phase, 'saved_pending_submit');
    const latest = await call<{ status: string; nextStep: string; inFlight: string | null }>(`/api/kinglex/filing/latest?caseId=${fixture.caseId}`);
    assert.equal(latest.status, 'authorized'); assert.equal(latest.nextStep, 'submit_case'); assert.equal(latest.inFlight, null);
    const flow = await official.locator('input[placeholder="选择相关流程"]').inputValue();
    assert.equal(flow, '立案申请流程');
    const approvalRow = official.getByText('审批人', { exact: true }).filter({ visible: true }).locator('xpath=ancestor::div[contains(@class,"k-apply-cell")][1]');
    const approvers = (await approvalRow.locator('.approval-tags').innerText()).split(/\s+/).filter(Boolean);
    assert.ok(approvers.length > 0, '审批人不能为空');
    assert.ok(await official.getByText('01民事委托代理合同.docx', { exact: true }).filter({ visible: true }).count());
    const sensitive = await official.getByText('不属于上述项目', { exact: true }).filter({ visible: true }).evaluate((element) => {
      const label = element.closest('label');
      const custom = element.closest('.s-checkbox');
      return { checked: label?.querySelector('input')?.checked || custom?.classList.contains('is-active'), cls: `${label?.className || ''} ${custom?.className || ''}` };
    });
    assert.ok(sensitive.checked || sensitive.cls.includes('is-checked'), '敏感类型必须确认不属于上述项目');
    const opinion = `工作台自动化测试，非真实委托，仅用于验收；批次 ${fixture.marker}`;
    await official.locator('input[placeholder="暂无意见"]').filter({ visible: true }).fill(opinion);
    if (await official.locator('.el-dialog:visible').count() === 0) await official.getByText('需补充证件号码', { exact: true }).filter({ visible: true }).click();
    const other = official.locator('li.el-select-dropdown__item').filter({ hasText: /^其他$/ }).filter({ visible: true });
    if (await other.count() === 1) await other.click();
    else {
      const currentType = await official.locator('.el-dialog:visible input[readonly]').evaluateAll((items) => items.map((item) => (item as HTMLInputElement).value));
      if (!currentType.includes('其他')) {
        const opened = await official.evaluate(() => {
          const input = Array.from(document.querySelectorAll('input[readonly]')).find((item) => (item as HTMLInputElement).value === '居民身份证') as HTMLInputElement | undefined;
          if (!input) return false; input.click(); return true;
        });
        assert.ok(opened);
        await other.waitFor({ state: 'visible', timeout: 10000 });
        if (await other.count() !== 1) throw new Error('其他证件类型不唯一');
        await other.click();
      }
    }
    const number = official.locator('.el-dialog:visible input[type="text"]:not([readonly])').filter({ visible: true });
    if (await number.count() !== 1) throw new Error('测试证件号码输入框不唯一');
    await number.fill(credential);
    assert.equal(await number.inputValue(), credential);
    const routeSummary = `审批流程：${flow}；审批人：${approvers.join('、')}；合同：01民事委托代理合同.docx；敏感类型：不属于上述项目`;
    const finalFormEvidence = `已在金助理申请立案页核对测试双方、案由、100元收费、应收款、团队人员、暂无利益冲突、合成合同及真实审批链；证件类型“其他”，编号为明确测试值 ${credential}`;
    await official.screenshot({ path: path.join(fixture.evidence, '30-application-ready.png') });
    const ready = { ...fixture, phase: 'ready_to_submit', routeSummary, finalFormEvidence, testCredential: credential };
    fs.writeFileSync(path.join(fixture.evidence, 'case-application-ready.json'), JSON.stringify(ready, null, 2), { mode: 0o600 });

    const local = await openLocalWizard();
    try {
      await local.page.getByLabel('最终表单核验依据', { exact: true }).fill(finalFormEvidence);
      await local.page.getByLabel('实际审批链摘要', { exact: true }).fill(routeSummary);
      await local.page.getByRole('button', { name: '开始申请立案（先核验表单和审批链）', exact: true }).click();
      await local.page.getByText(/补录申请立案回执/).waitFor();
      await local.page.screenshot({ path: path.join(fixture.evidence, '31-submit-in-flight.png'), fullPage: true });
    } finally { await local.browser.close(); }
    const inFlight = await call<{ inFlight: string; fingerprint: string }>(`/api/kinglex/filing/latest?caseId=${fixture.caseId}`);
    assert.equal(inFlight.inFlight, 'submit_case');
    const result = { ...ready, phase: 'submit_in_flight', fingerprint: inFlight.fingerprint };
    fs.writeFileSync(path.join(fixture.evidence, 'case-submit-inflight.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ ok: true, phase: result.phase, projectId: fixture.projectId, routeSummary, evidence: fixture.evidence, note: '已登记申请前未决状态；尚未提交正式申请' }, null, 2));
  } else if (mode === 'submit') {
    assert.equal(fixture.phase, 'submit_in_flight');
    const latest = await call<{ status: string; inFlight: string; ids: { project?: string }; fingerprint: string }>(`/api/kinglex/filing/latest?caseId=${fixture.caseId}`);
    assert.equal(latest.status, 'authorized'); assert.equal(latest.inFlight, 'submit_case'); assert.equal(latest.ids.project, fixture.projectId);
    assert.equal(await findWorkflow(), null, '提交前不得已有同批次流程');
    if (await official.locator('.el-dialog:visible').count()) {
      const number = official.locator('.el-dialog:visible input[type="text"]:not([readonly])').filter({ visible: true });
      assert.equal(await number.inputValue(), credential, '必须保留明确测试证件编号');
      const submit = official.locator('.el-dialog:visible').getByText('提交申请', { exact: true }).filter({ visible: true });
      if (await submit.count() !== 1) throw new Error('补充证件中的申请按钮不唯一');
      await submit.click();
      await official.waitForTimeout(1200);
    }
    let workflow = await findWorkflow();
    if (!workflow && await official.locator('.el-dialog:visible').count()) {
      throw new Error(`补充证件后仍有校验弹层，不重复提交：${dialogs.join('；')}`);
    }
    if (!workflow) {
      const finalSubmit = official.getByText('提交申请', { exact: true }).filter({ visible: true });
      if (await finalSubmit.count() !== 1) throw new Error('补充证件已保存，但正式申请按钮不唯一；先人工回查');
      await finalSubmit.click();
      await official.waitForTimeout(1200);
      workflow = await findWorkflow();
    }
    assert.ok(workflow, '两次界面状态核对后仍无流程，禁止继续重复提交');
    assert.equal(workflow.status, 1, '新申请应处于审批中');
    await official.screenshot({ path: path.join(fixture.evidence, '32-workflow-submitted.png') });

    const local = await openLocalWizard();
    try {
      await local.page.getByLabel('流程编号', { exact: true }).fill(workflow.workId);
      await local.page.getByLabel('关联项目编号', { exact: true }).fill(fixture.projectId);
      await local.page.getByLabel('真实回执 / 核对依据（必填）', { exact: true }).fill(`金助理“我发起的”流程 ${workflow.workId}，${workflow.workName}，状态审批中`);
      await local.page.getByRole('button', { name: '补录本次线上回执', exact: true }).click();
      await local.page.getByText(/当前环节：独立回查/).waitFor();
      await local.page.screenshot({ path: path.join(fixture.evidence, '33-submit-receipt-recorded.png'), fullPage: true });
      const independentlyVerified = await findWorkflow();
      assert.equal(independentlyVerified?.workId, workflow.workId);
      assert.equal(independentlyVerified?.status, 1);
      await local.page.getByLabel('流程编号', { exact: true }).fill(workflow.workId);
      await local.page.getByLabel('关联项目编号', { exact: true }).fill(fixture.projectId);
      await local.page.getByLabel('真实回执 / 核对依据（必填）', { exact: true }).fill(`独立再次查询“我发起的”流程 ${workflow.workId}，仍为审批中，关联项目 ${fixture.projectId}`);
      await local.page.getByRole('button', { name: '登记独立回查', exact: true }).click();
      await local.page.getByText(/已完成独立回查/).waitFor();
      await local.page.screenshot({ path: path.join(fixture.evidence, '34-verified.png'), fullPage: true });
    } finally { await local.browser.close(); }
    const final = await call<{ status: string; nextStep: string | null; ids: { project?: string; workflow?: string } }>(`/api/kinglex/filing/latest?caseId=${fixture.caseId}`);
    assert.equal(final.status, 'verified'); assert.equal(final.nextStep, null);
    assert.equal(final.ids.project, fixture.projectId); assert.equal(final.ids.workflow, workflow.workId);
    const result = { ...fixture, phase: 'verified', workflowId: workflow.workId, workflowName: workflow.workName, workflowStatus: 'pending' };
    fs.writeFileSync(path.join(fixture.evidence, 'case-verified.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ ok: true, phase: result.phase, projectId: fixture.projectId, workflowId: workflow.workId, workflowStatus: 'pending', localStatus: final.status, evidence: fixture.evidence, note: '真实测试申请已提交、独立回查并完成本地台账；等待真实审批人处理' }, null, 2));
  } else throw new Error('mode 只能是 prepare 或 submit');
} catch (error) {
  await official.screenshot({ path: path.join(fixture.evidence, `submit-${mode}-failure.png`) });
  console.error(error); process.exitCode = 1;
} finally { await browser.close(); }
