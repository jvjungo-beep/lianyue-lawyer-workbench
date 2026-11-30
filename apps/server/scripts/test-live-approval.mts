import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '../node_modules/playwright-core/index.mjs';

if (process.env.KINGLEX_ENABLE_LIVE_TEST !== '1') throw new Error('仅可在明确授权的真实测试批次中运行');
const baseUrl = process.argv[2]?.replace(/\/+$/, '');
const file = process.argv[3];
if (!baseUrl || !['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname) || !file) throw new Error('需要本机工作台与测试批次文件');
const fixture = JSON.parse(fs.readFileSync(file, 'utf-8')) as { caseId: string; marker: string; title: string; client: string; opponent: string; evidence: string };
assert.ok(fixture.title.startsWith('【工作台测试】'));
const external = await chromium.connectOverCDP('http://127.0.0.1:9223');
const official = external.contexts()[0]?.pages().find((item) => item.url().startsWith('https://www.kinglex.cn/'));
assert.ok(official);
official.on('dialog', (dialog) => { void dialog.dismiss().catch(() => undefined); });
const officialForm = official.locator('iframe.iframe').contentFrame();
assert.equal(await officialForm.locator('input[name="sourceDesc"]').inputValue(), `工作台自动化测试，非真实委托，仅用于验收；批次 ${fixture.marker}`);
assert.ok((await officialForm.locator('input[name="clientName"]').inputValue()).includes(fixture.client));
assert.ok((await officialForm.locator('input[name="opponentName"]').inputValue()).includes(fixture.opponent));
const expectedDate = await officialForm.locator('input[name="planCollectTime"]').inputValue();
assert.match(expectedDate, /^\d{4}-\d{2}-\d{2}$/);
await external.close();

const profile = fs.mkdtempSync('/tmp/filing-approval-gui-');
const browser = await chromium.launchPersistentContext(profile, {
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
  viewport: { width: 1440, height: 1050 }
});
const page = browser.pages()[0] || await browser.newPage();
page.setDefaultTimeout(90000);
async function capture(name: string): Promise<void> {
  await page.screenshot({ path: path.join(fixture.evidence, `${name}.png`), fullPage: true });
}
async function waitBusyDone(label: string): Promise<void> {
  await page.waitForFunction((text) => Array.from(document.querySelectorAll('button')).some((item) => item.textContent === text && !item.disabled), label);
}

try {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: `进入案件 ${fixture.title}`, exact: true }).click();
  const info = page.locator('#case-info');
  if (await info.getAttribute('open') === null) await info.locator('summary').click();
  await page.getByRole('button', { name: '金助理立案 / 继续办理', exact: true }).click();
  await page.getByLabel('律师费总额（元）', { exact: true }).waitFor();
  await page.getByLabel('客户档案核对方式', { exact: true }).selectOption('created_and_verified');
  await page.getByLabel('客户档案核对依据', { exact: true }).fill('本次专用虚构当事人已在金助理新增并核对选中，编号由页面回填');
  await page.getByLabel('预计收款日期（可留空）', { exact: true }).fill(expectedDate);
  await page.getByLabel('一次性收款条件', { exact: true }).fill('');
  await page.getByLabel('已核对当前金助理正式表单的必填项', { exact: true }).check();
  await page.getByRole('button', { name: '保存当前完整准备单', exact: true }).click();
  await waitBusyDone('保存当前完整准备单');
  await page.getByText('全部就绪，可以批准当前完整准备单。', { exact: true }).waitFor();
  await capture('09-ready-to-approve');
  await page.getByRole('button', { name: '打开真实表单核对（不保存）', exact: true }).click();
  await waitBusyDone('打开真实表单核对（不保存）');
  await page.getByText(/本操作没有点击保存项目或申请立案/).waitFor();
  await page.getByRole('button', { name: '核对完整内容并批准', exact: true }).click();
  await page.getByText(/已批准 · 当前环节：保存项目/).waitFor();
  await capture('10-approved');
  await page.getByRole('button', { name: '开始保存项目（先写未决标记）', exact: true }).click();
  await page.getByText(/补录保存项目回执/).waitFor();
  await capture('11-save-in-flight');
  const latestResponse = await fetch(`${baseUrl}/api/kinglex/filing/latest?caseId=${fixture.caseId}`, { headers: { 'X-Litigation-Workbench': '1' } });
  const latest = await latestResponse.json();
  assert.equal(latest.inFlight, 'save_case');
  const result = { ...fixture, phase: 'save_in_flight', fingerprint: latest.fingerprint, expectedDate };
  fs.writeFileSync(path.join(fixture.evidence, 'case-ready.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ ok: true, phase: result.phase, caseId: fixture.caseId, marker: fixture.marker, evidence: fixture.evidence, note: '已批准并登记保存前未决标记；尚未点击线上保存' }, null, 2));
} catch (error) {
  await capture('approval-failure'); console.error(error); process.exitCode = 1;
} finally { await browser.close(); }
