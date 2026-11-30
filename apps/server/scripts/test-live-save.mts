import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '../node_modules/playwright-core/index.mjs';

if (process.env.KINGLEX_ENABLE_LIVE_TEST !== '1') throw new Error('仅可在明确授权的真实测试批次中运行');
const baseUrl = process.argv[2]?.replace(/\/+$/, '');
const file = process.argv[3];
if (!baseUrl || !['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname) || !file) throw new Error('需要本机工作台与已批准的测试批次');
const fixture = JSON.parse(fs.readFileSync(file, 'utf-8')) as { caseId: string; marker: string; title: string; client: string; opponent: string; evidence: string; fingerprint: string; phase: string };
assert.equal(fixture.phase, 'save_in_flight');
assert.ok(fixture.title.startsWith('【工作台测试】'));

async function call<T>(apiPath: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${apiPath}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json(); assert.equal(response.ok, true, JSON.stringify(result)); return result as T;
}
const latest = await call<{ status: string; inFlight: string | null; fingerprint: string; draft: { testNote: string; team: string } }>(`/api/kinglex/filing/latest?caseId=${fixture.caseId}`);
assert.equal(latest.status, 'authorized');
assert.equal(latest.inFlight, 'save_case');
assert.equal(latest.fingerprint, fixture.fingerprint);

const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const page = browser.contexts()[0]?.pages().find((item) => item.url().startsWith('https://www.kinglex.cn/'));
assert.ok(page);
const dialogMessages: string[] = [];
page.on('dialog', (dialog) => { dialogMessages.push(dialog.message()); void dialog.dismiss().catch(() => undefined); });
const form = page.locator('iframe.iframe').contentFrame();
const recovering = Boolean(process.env.KINGLEX_EXISTING_PROJECT_ID);
if (!recovering) {
assert.equal(await form.locator('input[name="sourceDesc"]').inputValue(), latest.draft.testNote);
assert.ok((await form.locator('input[name="clientName"]').inputValue()).includes(fixture.client));
assert.ok((await form.locator('input[name="opponentName"]').inputValue()).includes(fixture.opponent));
assert.equal(await form.locator('input[name="contractMoney0"]').inputValue(), '100.00');
assert.equal(await form.locator('input[name="subjectMoney"]').inputValue(), '100.00');
assert.equal(await form.locator('input[name="proxyType"]').inputValue(), '1');
assert.equal(await form.locator('#caseInsertForm input[name="triallevel"]').inputValue(), '1');
assert.equal(await form.locator('input[name="teamName"]').inputValue(), latest.draft.team);
}
const saveButton = form.locator('input[name="case_submit"]').filter({ visible: true });
if (!recovering && await saveButton.count() !== 1) throw new Error('当前没有唯一可保存的测试项目按钮，停止');
await page.screenshot({ path: path.join(fixture.evidence, '12-before-real-save.png') });

let projectId = process.env.KINGLEX_EXISTING_PROJECT_ID || '';
let actualCaseName = '';
let applicationButton = '';
try {
  const existing = await call<{ records?: Array<{ caseId: string; caseName: string }> }>('/api/kinglex/session/duplicate-check', { caseName: fixture.marker });
  const existingRecords = (existing.records || []).filter((record) => record.caseName.includes(fixture.marker));
  if (existingRecords.length === 1) {
    projectId = existingRecords[0].caseId; actualCaseName = existingRecords[0].caseName;
  }
  if (!projectId) {
    const requests: Array<{ method: string; path: string }> = [];
    const requestListener = (request: import('playwright-core').Request) => { requests.push({ method: request.method(), path: new URL(request.url()).pathname }); };
    page.on('request', requestListener);
    let clickError: unknown = null;
    try {
      // 旧 iframe 的固定高度会裁掉按钮。调用页面自身的按钮行为，不构造或重放请求。
      await saveButton.evaluate((element) => {
        if (!(element instanceof HTMLInputElement) || element.disabled) throw new Error('保存按钮不可用');
        element.click();
      });
    } catch (error) { clickError = error; }
    await page.screenshot({ path: path.join(fixture.evidence, '13-after-real-save.png') });
    for (let i = 0; i < 10 && !projectId; i++) {
      projectId = await form.locator('input[name="caseId_edit"]').inputValue().catch(() => '');
      if (projectId) break;
      await page.waitForTimeout(500);
      const found = await call<{ ok: boolean; records?: Array<{ caseId: string; caseName: string }> }>('/api/kinglex/session/duplicate-check', { caseName: fixture.marker });
      const records = (found.records || []).filter((record) => record.caseName.includes(fixture.marker));
      if (records.length === 1) { projectId = records[0].caseId; actualCaseName = records[0].caseName; }
    }
    page.off('request', requestListener);
    if (!projectId) {
      if (clickError) throw clickError;
      throw new Error(`保存后没有项目编号，禁止重复点击。实际请求：${JSON.stringify(requests)}；页面提示：${dialogMessages.join('；')}`);
    }
  }
  if (!projectId) throw new Error(`没有取得可回查的项目编号，禁止重复保存。页面提示：${dialogMessages.join('；')}`);
  const detail = await page.evaluate(async (caseId) => {
    const response = await fetch('/v3/api/caseInfo/caseInfoIndex', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId }) });
    return response.json();
  }, projectId);
  assert.equal(detail.code, 0);
  const dto = detail.data.caseInfoDto as { caseName?: string; teamName?: string; caseClientList?: Array<{ clientName?: string }>; caseOppList?: Array<{ clientName?: string }> };
  assert.ok((dto.caseClientList || []).some((party) => party.clientName === fixture.client));
  assert.ok((dto.caseOppList || []).some((party) => party.clientName === fixture.opponent));
  assert.equal(dto.teamName, latest.draft.team);
  assert.ok(JSON.stringify(detail.data).includes(fixture.marker));
  actualCaseName ||= dto.caseName || '';
  const application = form.getByText('马上申请立案', { exact: true }).filter({ visible: true });
  if (await application.count() === 1) applicationButton = await application.evaluate((element) => element.outerHTML);
  await page.screenshot({ path: path.join(fixture.evidence, '14-real-project-verified.png') });
} catch (error) {
  await page.screenshot({ path: path.join(fixture.evidence, 'save-failure.png') });
  console.error(error);
  console.error(JSON.stringify({ projectId: projectId || '尚未取得', dialogMessages, note: '禁止未经回查重复保存' }));
  await browser.close();
  process.exitCode = 1;
  throw error;
}

// 回工作台通过实际页面补录保存回执，不只是直接写数据库。
const localProfile = fs.mkdtempSync('/tmp/filing-save-gui-');
const localBrowser = await chromium.launchPersistentContext(localProfile, { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, viewport: { width: 1440, height: 1050 } });
const local = localBrowser.pages()[0] || await localBrowser.newPage();
local.setDefaultTimeout(30000);
try {
  await local.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await local.getByRole('button', { name: `进入案件 ${fixture.title}`, exact: true }).click();
  const info = local.locator('#case-info');
  if (await info.getAttribute('open') === null) await info.locator('summary').click();
  await local.getByRole('button', { name: '金助理立案 / 继续办理', exact: true }).click();
  await local.getByText(/补录保存项目回执/).waitFor();
  const fields = local.locator('input');
  await local.getByLabel('关联项目编号', { exact: true }).fill(projectId);
  // 本步骤的回执编号即项目编号。
  await local.getByLabel('项目编号', { exact: true }).fill(projectId);
  await local.getByLabel('真实回执 / 核对依据（必填）', { exact: true }).fill(`金助理页面显示保存成功，已独立回查项目 ${projectId}，测试双方与团队一致`);
  await local.getByRole('button', { name: '补录本次线上回执', exact: true }).click();
  await local.getByText(/已批准 · 当前环节：申请立案/).waitFor();
  await local.screenshot({ path: path.join(fixture.evidence, '15-save-receipt-recorded.png'), fullPage: true });
  const result = { ...fixture, phase: 'saved_pending_submit', projectId, actualCaseName, applicationButton };
  fs.writeFileSync(path.join(fixture.evidence, 'case-saved.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ ok: true, phase: result.phase, caseId: fixture.caseId, projectId, actualCaseName, applicationButton, evidence: fixture.evidence, note: '项目已真实保存、回查并在工作台登记；尚未申请立案' }, null, 2));
} finally {
  await localBrowser.close();
  await browser.close();
}
