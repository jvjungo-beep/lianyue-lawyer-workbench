import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../node_modules/playwright-core/index.mjs';

const baseUrl = process.argv[2]?.replace(/\/+$/, '');
if (!baseUrl || !['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname)) throw new Error('只允许测试本机隔离工作台');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'filing-gui-evidence-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'filing-gui-profile-'));
const browser = await chromium.launchPersistentContext(profile, {
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
  viewport: { width: 1440, height: 1050 }
});
const page = browser.pages()[0] || await browser.newPage();
page.setDefaultTimeout(15000);
const screenshots: string[] = [];
const runId = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
const caseTitle = (suffix: string) => `隔离GUI-${runId}-${suffix}`;
async function capture(name: string): Promise<void> {
  const target = path.join(output, `${String(screenshots.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: target, fullPage: true }); screenshots.push(target);
}
async function readApi<T>(apiPath: string): Promise<T> {
  const response = await page.request.get(`${baseUrl}${apiPath}`, { headers: { 'X-Litigation-Workbench': '1' } });
  assert.equal(response.ok(), true, await response.text()); return await response.json() as T;
}
async function writeApi<T>(apiPath: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(`${baseUrl}${apiPath}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' }, data: JSON.stringify(body) });
  if (!response.ok()) throw new Error(await response.text());
  return await response.json() as T;
}
async function initialize(): Promise<void> {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^(开始使用|添加案件)$/ }).waitFor();
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  if (await start.count()) await start.click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();
}
async function openNew(): Promise<void> {
  const close = page.getByRole('button', { name: '关闭', exact: true });
  if (await close.count() && await close.isVisible()) await close.click();
  await page.getByRole('button', { name: '连越专属律师工作台', exact: true }).click();
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '空白新建案件', exact: true }).click();
}
async function fillCase(category: string, suffix: string): Promise<void> {
  await page.getByRole('textbox', { name: '案件名称', exact: true }).fill(caseTitle(suffix));
  await page.getByRole('combobox', { name: '业务类别', exact: true }).selectOption(category);
  await page.getByLabel('案由', { exact: true }).fill('服务合同纠纷');
  await page.getByLabel('承办律师', { exact: true }).fill('合成测试律师');
  await page.getByLabel('委托方（多人用顿号分隔）', { exact: true }).fill('虚构委托甲');
  if (category === 'civil') await page.getByLabel('对方当事人（可多人）', { exact: true }).fill('虚构相对方乙');
  await page.getByRole('button', { name: '建立案件并初始化目录 →', exact: true }).click();
  await page.getByRole('button', { name: '上一步', exact: true }).waitFor();
}
async function continueFromCase(): Promise<void> {
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  if (await page.locator('#case-info').getAttribute('open') === null) await page.locator('#case-info').locator('summary').click();
  await page.getByRole('button', { name: '金助理立案 / 继续办理', exact: true }).click();
  await page.getByText('保存当前完整准备单', { exact: true }).waitFor();
}
async function fillCommonFiling(): Promise<void> {
  await page.getByLabel('所属团队', { exact: true }).fill('合成测试团队');
  await page.getByLabel('类别路径（/ 分隔）', { exact: true }).fill('民事/合同纠纷/服务合同纠纷');
  await page.getByLabel('代理审级范围（顿号分隔）', { exact: true }).fill('一审');
  await page.getByLabel('业务主管', { exact: true }).fill('合成主管');
  await page.getByLabel('案源开拓人', { exact: true }).fill('合成人');
  await page.getByLabel('标的额（元，可留空并说明）', { exact: true }).fill('1280.50');
  await page.getByLabel('律师费总额（元）', { exact: true }).fill('80,000.00');
  await page.getByLabel('人员分配核对说明', { exact: true }).fill('合成无另行分配');
}
async function saveDraft(): Promise<void> {
  await page.getByRole('button', { name: '保存当前完整准备单', exact: true }).click();
  await page.getByText('台账待解决项', { exact: true }).waitFor();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((button) => button.textContent === '保存当前完整准备单' && !button.disabled));
}

try {
  await initialize();
  const initialCaseCount = (await readApi<{ cases: unknown[] }>('/api/cases')).cases.length;
  await openNew(); await fillCase('non_litigation', '专项非诉');
  await capture('nonlit-step2');
  await page.getByRole('button', { name: '上一步', exact: true }).click();
  const idText = await page.getByText(/本案已建立，编号 case_/).innerText();
  const originalCaseId = idText.match(/case_[a-f0-9]{8}/)?.[0];
  assert.ok(originalCaseId);
  await page.getByRole('button', { name: '继续办理委托手续 →', exact: true }).click();
  await page.getByLabel('委托方 / 签约方', { exact: true }).fill('虚构常法委托方');
  await page.getByRole('button', { name: '跳过委托手续，进入金助理立案 →', exact: true }).click();
  await page.getByLabel('无对方当事人的原因', { exact: true }).fill('合成非对抗事项，无对方');
  await fillCommonFiling();
  await page.getByLabel('律师费总额（元）', { exact: true }).fill('1280.50');
  await saveDraft();
  let latest = await readApi<{ draft: { feeAmountCents: number; noOpponentReason: string; clients: Array<{ name: string }> } }>(`/api/kinglex/filing/latest?caseId=${originalCaseId}`);
  assert.equal(latest.draft.feeAmountCents, 128050);
  assert.equal(latest.draft.noOpponentReason, '合成非对抗事项，无对方');
  assert.equal(latest.draft.clients[0].name, '虚构常法委托方');
  await capture('nonlit-saved');
  await continueFromCase();
  assert.equal(await page.getByLabel('律师费总额（元）', { exact: true }).inputValue(), '1280.50');
  assert.equal(await page.getByLabel('无对方当事人的原因', { exact: true }).inputValue(), '合成非对抗事项，无对方');
  await page.getByLabel('无对方当事人的原因', { exact: true }).waitFor();
  const casesAfterReturn = await readApi<{ cases: unknown[] }>('/api/cases');
  assert.equal(casesAfterReturn.cases.length, initialCaseCount + 1, '返回、继续和恢复均不能重复建案');
  await capture('nonlit-restored');

  await openNew(); await fillCase('civil', '民事固定');
  await page.getByLabel('委托文书中的律师费表述', { exact: true }).fill('80,000.00元');
  await page.getByRole('button', { name: '按勾选律师生成委托手续', exact: true }).click();
  await page.getByText(/已生成 4 份文书/).waitFor();
  await capture('civil-generated');
  await page.getByLabel('委托方 / 签约方', { exact: true }).fill('虚构更正后委托方');
  await page.getByRole('button', { name: '进入金助理立案 →', exact: true }).click();
  await fillCommonFiling();
  await saveDraft();
  const civilCases = await readApi<{ cases: Array<{ id: string; name: string }> }>('/api/cases');
  const civil = civilCases.cases.find((item) => item.name === caseTitle('民事固定'));
  assert.ok(civil);
  const civilDraft = await readApi<{ draft: { feeAmountCents: number; clients: Array<{ name: string }> } }>(`/api/kinglex/filing/latest?caseId=${civil.id}`);
  assert.equal(civilDraft.draft.feeAmountCents, 8000000);
  assert.equal(civilDraft.draft.clients[0].name, '虚构更正后委托方', '文书更正须同步到准备单');
  await capture('civil-complete-draft');

  await page.getByLabel('付款方式', { exact: true }).selectOption('installments');
  await page.getByLabel('第1期金额', { exact: true }).fill('1.005');
  await saveDraft();
  await page.getByText(/第 1 期金额无法完整识别/).waitFor();
  await capture('installment-invalid');
  await page.getByLabel('第1期金额', { exact: true }).fill('50000');
  await page.getByRole('button', { name: '增加一期', exact: true }).click();
  await page.getByLabel('第2期金额', { exact: true }).fill('30000');
  await page.getByLabel('第1期约定日期', { exact: true }).fill('2026-12-01');
  await page.getByLabel('第2期付款条件', { exact: true }).fill('合成合同第二期条件');
  await saveDraft();
  const installments = await readApi<{ draft: { feePlans: Array<{ amountCents: number }> } }>(`/api/kinglex/filing/latest?caseId=${civil.id}`);
  assert.deepEqual(installments.draft.feePlans.map((plan) => plan.amountCents), [5000000, 3000000]);
  await capture('installment-valid');

  await page.getByRole('button', { name: '关闭', exact: true }).click();
  if (await page.locator('#case-info').getAttribute('open') === null) await page.locator('#case-info').locator('summary').click();
  await page.getByRole('button', { name: '金助理立案 / 继续办理', exact: true }).click();
  await page.getByLabel('律师费总额（元）', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('第1期金额', { exact: true }).inputValue(), '50000');
  assert.equal(await page.getByLabel('第2期金额', { exact: true }).inputValue(), '30000');
  await capture('installment-restored');

  // 仅用合成数据准备未决状态；恢复动作本身必须通过页面点击完成。
  const latestCivil = await readApi<{ draft: Record<string, unknown> }>(`/api/kinglex/filing/latest?caseId=${civil.id}`);
  const readyDraft = {
    ...latestCivil.draft,
    clientMatch: 'matched', clientReference: '合成档案已核对',
    conflict: { reviewer: '合成承办', evidence: '合成检索依据', checkedAt: '2026-11-30', cleared: true },
    duplicate: { outcome: 'checked_clear', evidence: '合成查重依据', existingProjectId: '' },
    groupCase: { confirmedNotGroup: true, confirmedBy: '合成承办', confirmedAt: '2026-11-30' },
    formReview: { reviewed: true, checkedAt: '2026-11-30' }
  };
  const ready = await writeApi<{ fingerprint: string; gates: unknown[] }>('/api/kinglex/filing/prepare', { caseId: civil.id, draft: readyDraft });
  assert.deepEqual(ready.gates, []);
  await writeApi('/api/kinglex/filing/approve', { caseId: civil.id, fingerprint: ready.fingerprint });
  await writeApi('/api/kinglex/filing/begin', { caseId: civil.id, step: 'save_case' });
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  if (await page.locator('#case-info').getAttribute('open') === null) await page.locator('#case-info').locator('summary').click();
  await page.getByRole('button', { name: '金助理立案 / 继续办理', exact: true }).click();
  await page.getByText(/已有“保存项目”操作待核对/).waitFor();
  await page.getByLabel('明确未执行证明', { exact: true }).fill('合成页面明确报错，独立查询无保存项目');
  await page.getByLabel(/我已独立回查，确认本次线上操作明确未执行/).check();
  await page.getByRole('button', { name: '确认未执行并重新核验', exact: true }).click();
  await page.getByRole('button', { name: '开始保存项目（先写未决标记）', exact: true }).waitFor();
  const recovered = await readApi<{ inFlight: string | null; nextStep: string }>(`/api/kinglex/filing/latest?caseId=${civil.id}`);
  assert.equal(recovered.inFlight, null); assert.equal(recovered.nextStep, 'save_case');
  await capture('absence-recovery-ui');
  console.log(JSON.stringify({ ok: true, scenarios: ['专项非诉跳过与恢复', '返回不重复建案', '民事委托手续生成', '更正当事人同步', '金额精度', '非法分期拦截', '分期恢复', '明确未执行恢复界面'], screenshots }, null, 2));
} catch (error) {
  await capture('failure');
  console.error(error);
  console.error(JSON.stringify({ screenshots }));
  process.exitCode = 1;
} finally { await browser.close(); }
