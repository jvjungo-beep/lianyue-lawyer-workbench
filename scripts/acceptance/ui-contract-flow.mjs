// 模块 4 合同审查 UI 走查脚本（参数化自 v0.141 验收脚本；默认只操作隔离服务）。
//
// 前置：隔离服务 BASE_URL 上已有一个可关联的正式案件 LINK_CASE_ID，且已有一份名为
// basename(CONTRACT_FIXTURE) 的成功审查历史（可用同一夹具先 POST /api/contract-reviews 播种）。
// 可选：存在一条失败历史时会额外核验失败横幅；不存在则跳过该步。
//
// 环境变量：BASE_URL / OUT_DIR / CHROME_PATH / CONTRACT_FIXTURE（必填）/ LINK_CASE_ID（必填）/ RUN_ID
// 运行：node scripts/acceptance/ui-contract-flow.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../../apps/server/node_modules/playwright-core/index.mjs';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3190').replace(/\/+$/, '');
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(os.tmpdir(), 'lianyue-ui-contract-acceptance'));
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CONTRACT_FIXTURE = process.env.CONTRACT_FIXTURE ? path.resolve(process.env.CONTRACT_FIXTURE) : '';
const LINK_CASE_ID = (process.env.LINK_CASE_ID || '').trim();
const LEDGER_ROOT = (process.env.LEDGER_ROOT || '').trim();
const RUN_ID = (process.env.RUN_ID || new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)).trim();
if (!CONTRACT_FIXTURE || !fs.existsSync(CONTRACT_FIXTURE)) throw new Error('CONTRACT_FIXTURE 必须指向真实存在的 .docx 测试合同');
if (!/\.docx$/i.test(CONTRACT_FIXTURE)) throw new Error('CONTRACT_FIXTURE 必须以 .docx 结尾');
if (!LINK_CASE_ID) throw new Error('LINK_CASE_ID 必填：隔离服务中已存在的正式案件 id');
if (!fs.existsSync(CHROME_PATH)) throw new Error(`找不到 Chrome 可执行文件：${CHROME_PATH}（可用 CHROME_PATH 指定）`);
const FIXTURE_NAME = path.basename(CONTRACT_FIXTURE);
const TEMP_PROJECT_NAME = `浏览器走查临时项目-${RUN_ID}`;
const CLIENT_NAME = `浏览器合成客户-${RUN_ID}`;
const NEW_CASE_NAME = `合成客户常年法律顾问-${RUN_ID}`;
fs.mkdirSync(path.join(OUT_DIR, 'downloads'), { recursive: true });

const report = { startedAt: new Date().toISOString(), baseUrl: BASE_URL, outDir: OUT_DIR, fixture: FIXTURE_NAME, linkCaseId: LINK_CASE_ID, runId: RUN_ID, checks: [] };
const check = (name, detail = {}) => { report.checks.push({ name, ok: true, ...detail }); console.log('CHECK', name, JSON.stringify(detail)); };
const shot = (name) => path.join(OUT_DIR, name);
const api = (pathname) => page.request.get(`${BASE_URL}${pathname}`);

// 对全新的隔离服务：如果首次启动停在“先确定本地台账目录”，且提供了 LEDGER_ROOT，则通过 API 完成该隔离目录初始化（不碰默认库）。
if (LEDGER_ROOT) {
  const headers = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };
  const statusRes = await fetch(`${BASE_URL}/api/ledger/status`);
  if (statusRes.ok) {
    const ledgerStatus = await statusRes.json();
    if (!ledgerStatus.initialized) {
      const initRes = await fetch(`${BASE_URL}/api/ledger/initialize`, { method: 'POST', headers, body: JSON.stringify({ rootPath: LEDGER_ROOT }) });
      if (!initRes.ok) throw new Error(`初始化隔离台账目录失败（${initRes.status}）：${(await initRes.text()).slice(0, 300)}`);
      console.log('LEDGER_INITIALIZED', LEDGER_ROOT);
    }
  }
}

const browser = await chromium.launch({ headless: true, executablePath: CHROME_PATH, args: ['--no-sandbox'] });
let page;
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 }, acceptDownloads: true });
  page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror:${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console:${m.text()}`); });
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: '合同审查', exact: true }).click();
  await page.getByRole('heading', { name: '合同审查', exact: true }).waitFor({ timeout: 10000 });
  await page.getByText(FIXTURE_NAME).first().waitFor({ timeout: 10000 });
  check('合同审查独立板块可从顶栏进入并加载历史');
  await page.screenshot({ path: shot('01-contract-review.png'), fullPage: true });

  // Failed record must show explicit failure, not a clean/opinion deliverable.
  const failedRow = page.locator('tbody tr').filter({ hasText: '失败' }).first();
  if (await failedRow.count()) {
    await failedRow.click();
    await page.getByText('审查失败，未生成可交付的修订版').waitFor({ timeout: 5000 });
    check('历史失败记录显示明确失败原因，不伪报可交付');
  } else {
    check('本次隔离库无失败历史，跳过失败横幅核验', { skipped: true });
  }
  // Select latest successful record (top row).
  const firstRow = page.locator('tbody tr').first();
  await firstRow.click();
  await page.getByRole('link', { name: '下载带修订痕迹 DOCX' }).waitFor({ timeout: 10000 });

  // Download all three artifacts through real browser requests.
  const dlChecks = [];
  for (const [label, suffix] of [['下载带修订痕迹 DOCX', 'redline.docx'], ['下载清洁版 DOCX', 'clean.docx'], ['审查底稿 JSON', 'report.json']]) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      page.getByRole('link', { name: label }).click()
    ]);
    const savePath = path.join(OUT_DIR, 'downloads', suffix);
    await download.saveAs(savePath);
    const size = fs.statSync(savePath).size;
    if (size <= 0) throw new Error(`下载文件为空: ${label}`);
    dlChecks.push({ label, suggestedFilename: download.suggestedFilename(), size });
  }
  check('浏览器实际下载修订版/清洁版/审查底稿均成功', { downloads: dlChecks });

  // D-D4: link existing case, after explicit confirmation.
  await page.getByRole('button', { name: /转正（二次确认）/ }).click();
  let dialog = page.getByRole('dialog', { name: '临时项目转正确认' });
  await dialog.waitFor({ timeout: 5000 });
  check('转正弹窗可打开且默认提供关联已有案件', { dialogText: (await dialog.innerText()).slice(0, 500) });
  await page.screenshot({ path: shot('02-convert-link-modal.png'), fullPage: true });
  await dialog.locator('select').selectOption(LINK_CASE_ID);
  const confirmBtn = dialog.getByRole('button', { name: '确认转正并随案带入文件' });
  if (await confirmBtn.isDisabled()) throw new Error('选择案件后确认转正按钮仍被禁用');
  await confirmBtn.click();
  await dialog.waitFor({ state: 'hidden', timeout: 15000 });
  await page.getByRole('button', { name: /已转正 · 打开关联案件/ }).waitFor({ timeout: 15000 });
  check('关联已有案件转正：二次确认后成功，界面显示已转正');
  await page.screenshot({ path: shot('03-converted-link.png'), fullPage: true });

  // Reopen the page: converted status must persist from server/DB.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: '合同审查', exact: true }).click();
  await page.getByRole('heading', { name: '合同审查', exact: true }).waitFor({ timeout: 10000 });
  await page.locator('tbody tr').first().click();
  await page.getByText('已转正', { exact: true }).first().waitFor({ timeout: 10000 });
  check('刷新页面后转正状态仍显示');

  // Upload a second complex contract through the actual file input and run the skill.
  const fileInput = page.locator('input[type=file]');
  await fileInput.setInputFiles(CONTRACT_FIXTURE);
  await page.getByPlaceholder('例：某某采购合同审查').fill(TEMP_PROJECT_NAME);
  await page.getByPlaceholder('未委托客户也可留空').fill(CLIENT_NAME);
  await page.getByRole('button', { name: '开始审查并生成真修订版' }).click();
  await page.getByText('审查完成：已生成带真实修订痕迹的 Word 与清洁版').waitFor({ timeout: 90000 });
  await page.getByText(TEMP_PROJECT_NAME).first().waitFor({ timeout: 10000 });
  check('浏览器上传复杂合同并调用真实技能，展示风险与下载入口');
  await page.screenshot({ path: shot('04-contract-new-success.png'), fullPage: true });

  // D-D4: convert to a new retainer container only after explicit mode selection/confirmation.
  await page.getByRole('button', { name: /转正（二次确认）/ }).click();
  dialog = page.getByRole('dialog', { name: '临时项目转正确认' });
  await dialog.waitFor({ timeout: 5000 });
  await dialog.getByText('新建 / 归入常年顾问容器').click();
  const nameInput = dialog.getByPlaceholder('例：某某公司常年法律顾问');
  await nameInput.fill(NEW_CASE_NAME);
  await page.screenshot({ path: shot('05-convert-new-retainer-modal.png'), fullPage: true });
  await dialog.getByRole('button', { name: '确认转正并随案带入文件' }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 20000 });
  const openLinked = page.getByRole('button', { name: /已转正 · 打开关联案件/ });
  await openLinked.waitFor({ timeout: 20000 });
  await openLinked.click();
  await page.getByText(NEW_CASE_NAME).first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  check('新建/归入常年顾问容器：确认后成功并在 UI 可打开新案件', { newCaseName: NEW_CASE_NAME });
  await page.screenshot({ path: shot('06-new-retainer-case-workspace.png'), fullPage: true });

  // Verify server truth: new case is retainer, both conversions linked reviews, link target kept.
  const casesBody = await (await api('/api/cases')).json();
  const created = casesBody.cases.find((c) => c.name === NEW_CASE_NAME);
  if (!created || created.businessCategory !== 'retainer') throw new Error('新常年顾问容器未创建或业务分类错误');
  const reviewsBody = await (await api(`/api/contract-reviews?caseId=${encodeURIComponent(created.id)}`)).json();
  if (!reviewsBody.reviews.length) throw new Error('新常法案件未关联审查记录');
  const linkedTarget = casesBody.cases.find((c) => c.id === LINK_CASE_ID);
  const linkedTargetReviews = await (await api(`/api/contract-reviews?caseId=${encodeURIComponent(LINK_CASE_ID)}`)).json();
  if (!linkedTarget || !linkedTargetReviews.reviews.length) throw new Error('关联已有案件的审查记录未带上');
  check('服务端复核：新建常法容器分类=retainer，两条转正均关联审查记录', { caseCount: casesBody.cases.length, newCaseId: created.id, newCaseCategory: created.businessCategory, linkedReviewCount: linkedTargetReviews.reviews.length });
  report.caseId = created.id;
  report.errors = errors;
  report.ok = errors.length === 0;
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT_DIR, 'contract-ui-report.json'), JSON.stringify(report, null, 2));
  if (errors.length) throw new Error(`浏览器控制台错误: ${errors.join(' | ')}`);
  console.log('UI_CONTRACT_ACCEPTANCE_OK', JSON.stringify({ report: path.join(OUT_DIR, 'contract-ui-report.json'), newCaseId: created.id }));
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  report.finishedAt = new Date().toISOString();
  report.errors = report.errors || [];
  fs.writeFileSync(path.join(OUT_DIR, 'contract-ui-report.json'), JSON.stringify(report, null, 2));
  console.error('UI_CONTRACT_ACCEPTANCE_FAILED', report.error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
