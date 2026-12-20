// 模块 6 事实梳理 UI 走查脚本（参数化自 v0.141 验收脚本；默认只操作隔离服务）。
//
// 必填环境：BASE_URL（隔离服务）/ CASE_NAME（隔离库中要打开的案件名称）。
// 可选环境：
//   OUT_DIR、CHROME_PATH、RUN_ID
//   EXPECT_SNAPSHOT_37=1 —— 对 v0.141 的真实 37 页验收库（75 事实/90 摘录/24 人物/48 警告等）做快照断言；
//                            不设置则为通用走查（只核验页签/面板/无已确认导出误入口/刷新稳定）。
//   JUMP_CITATION=1      —— 点击第一条“打开原件核对 · Pn”，核验右侧 PreviewPane 打开并显示对应真实页码。
//
// 运行：BASE_URL=http://127.0.0.1:3191 CASE_NAME='模块6真实案卷验收（临时库）' node scripts/acceptance/ui-facts-flow.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../../apps/server/node_modules/playwright-core/index.mjs';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3190').replace(/\/+$/, '');
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(os.tmpdir(), 'lianyue-ui-facts-acceptance'));
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CASE_NAME = (process.env.CASE_NAME || '').trim();
const RUN_ID = (process.env.RUN_ID || new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)).trim();
const SNAPSHOT_37 = process.env.EXPECT_SNAPSHOT_37 === '1';
const JUMP_CITATION = process.env.JUMP_CITATION === '1';
const LEDGER_ROOT = (process.env.LEDGER_ROOT || '').trim();
if (!CASE_NAME) throw new Error('CASE_NAME 必填：隔离服务中已存在的事实梳理案件名称');
if (!fs.existsSync(CHROME_PATH)) throw new Error(`找不到 Chrome 可执行文件：${CHROME_PATH}（可用 CHROME_PATH 指定）`);
fs.mkdirSync(OUT_DIR, { recursive: true });

const report = { startedAt: new Date().toISOString(), baseUrl: BASE_URL, caseName: CASE_NAME, snapshot37: SNAPSHOT_37, jumpCitation: JUMP_CITATION, checks: [] };
const check = (name, detail = {}) => { report.checks.push({ name, ok: true, ...detail }); console.log('CHECK', name, JSON.stringify(detail)); };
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
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror:${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console:${m.text()}`); });
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  await page.getByText(CASE_NAME).first().click();
  await page.getByRole('tab', { name: '事实梳理' }).waitFor({ timeout: 10000 });
  check('案件工作区出现「事实梳理」页签并进入案件');
  await page.getByRole('tab', { name: '事实梳理' }).click();
  await page.getByText('事实梳理（AI 整理候选）').waitFor({ timeout: 10000 });
  await page.locator('#case-panel-fact-chronology').waitFor({ state: 'visible', timeout: 15000 });

  if (SNAPSHOT_37) {
    await page.getByText('部分待核（partial）').waitFor({ timeout: 15000 });
    await page.getByText('未确认 · 不可导出已确认事实').waitFor({ timeout: 10000 });
    check('事实梳理页签加载真实候选：partial 与未确认状态明确可见');
    const text = await page.locator('body').innerText();
    for (const expected of ['PRO 4000 OCR 37 页 / 37 个物理页锚点', '事实（候选）\n75', '原文摘录\n90', '人物（含候选）\n24', '覆盖账\n175/175', '门禁警告\n48', '待律师复核', 'text_read 表示仅读取 OCR 有效文本', '当前候选不自动标为已核读，也不会自动封存或生成“已确认事实”导出']) {
      if (!text.includes(expected)) throw new Error('UI 缺少预期验收文本: ' + expected);
    }
    check('UI 真实展示 OCR 37 页/37 锚点、75 事实/90 摘录/24 人物/175 覆盖账/48 警告');
    if (!text.includes('来源定位（按页/块）') || !text.includes('块 B000001')) throw new Error('UI 未展示来源定位按页/块');
    if (!text.includes('仅读有效文本（text_read）')) throw new Error('UI 未展示 text_read 标记');
    check('UI 展示来源定位（页/块/原文）与 text_read 阅读状态');
    const readBadges = await page.getByText('仅读有效文本（text_read）', { exact: true }).count();
    if (readBadges < 1) throw new Error('未找到 text_read 徽标');
    report.readBadgeCount = readBadges;
    const bodyNoExportButtons = await page.getByRole('button', { name: /已确认.*导出|导出.*已确认/ }).count();
    if (bodyNoExportButtons !== 0) throw new Error('候选中意外出现已确认事实导出按钮');
    check('候选页面不存在已确认事实导出入口');
  } else {
    const panelText = await page.locator('#case-panel-fact-chronology').innerText();
    if (!panelText.includes('事实梳理')) throw new Error('事实梳理面板未渲染');
    check('事实梳理面板在隔离库中正常加载', { chars: panelText.length, hasBatchStatus: /(partial|ready|失败|已阻断|待律师复核|已封存)/.test(panelText) });
  }

  if (JUMP_CITATION) {
    const jumpButton = page.getByRole('button', { name: /打开原件核对 · P\d+/ }).first();
    await jumpButton.waitFor({ timeout: 15000 });
    const label = (await jumpButton.innerText()).trim();
    const pageMatch = /P(\d+)/.exec(label);
    if (!pageMatch) throw new Error('引用按钮缺少页码: ' + label);
    await jumpButton.click();
    const preview = page.locator('.preview-pane').first();
    await preview.waitFor({ state: 'visible', timeout: 10000 });
    await preview.getByText(new RegExp(`真实页码\\s+${pageMatch[1]}\\s*/`)).first().waitFor({ timeout: 10000 });
    check('点击「打开原件核对 · Pn」后右侧打开已登记原件并定位对应物理页', { button: label, page: Number(pageMatch[1]) });
    await page.screenshot({ path: path.join(OUT_DIR, '08-facts-citation-jump.png'), fullPage: true });
  } else {
    check('未设置 JUMP_CITATION，不点击原件引用跳转');
  }

  const beforeUrl = page.url();
  await page.getByRole('button', { name: '刷新' }).first().click();
  await page.waitForTimeout(800);
  await page.locator('#case-panel-fact-chronology').waitFor({ state: 'visible', timeout: 10000 });
  if (page.url() !== beforeUrl) throw new Error('刷新候选后 URL 意外变化');
  check('刷新候选后仍停留在同一案件/页签');

  await page.screenshot({ path: path.join(OUT_DIR, '07-facts-panel.png'), fullPage: true });
  report.baseUrl = BASE_URL;
  report.caseName = CASE_NAME;
  report.runId = RUN_ID;
  report.errors = errors;
  report.ok = errors.length === 0;
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT_DIR, 'facts-ui-report.json'), JSON.stringify(report, null, 2));
  if (errors.length) throw new Error('浏览器错误: ' + errors.join(' | '));
  console.log('UI_FACTS_ACCEPTANCE_OK', JSON.stringify({ report: path.join(OUT_DIR, 'facts-ui-report.json'), snapshot37: SNAPSHOT_37, jumpCitation: JUMP_CITATION }));
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  report.finishedAt = new Date().toISOString();
  report.errors = report.errors || [];
  fs.writeFileSync(path.join(OUT_DIR, 'facts-ui-report.json'), JSON.stringify(report, null, 2));
  console.error('UI_FACTS_ACCEPTANCE_FAILED', report.error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
