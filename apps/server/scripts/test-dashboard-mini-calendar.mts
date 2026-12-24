import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from '../node_modules/playwright-core/index.mjs';

const EXPECTED_CASE_ROOT = process.env.EXPECTED_CASE_ROOT?.trim() || '';
if (!EXPECTED_CASE_ROOT || !path.isAbsolute(EXPECTED_CASE_ROOT)) throw new Error('必须显式提供绝对路径 EXPECTED_CASE_ROOT');
const expectedRoot = path.resolve(EXPECTED_CASE_ROOT);
const allowedRoots = [path.resolve(os.tmpdir()), '/private/tmp', '/tmp'];
if (!allowedRoots.some((root) => expectedRoot === root || expectedRoot.startsWith(`${root}/`))) {
  throw new Error('EXPECTED_CASE_ROOT 必须位于系统临时目录，拒绝真实案卷仓');
}
if (fs.existsSync(expectedRoot) && fs.readdirSync(expectedRoot).length) throw new Error('EXPECTED_CASE_ROOT 必须是空目录');
fs.mkdirSync(expectedRoot, { recursive: true });

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const serverEntry = path.join(workspace, 'apps/server/dist/index.js');
if (!fs.existsSync(serverEntry)) throw new Error('请先构建 apps/server/dist/index.js');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(chromePath)) throw new Error(`未找到隔离测试 Chrome：${chromePath}`);

const port = 5200 + Math.floor(Math.random() * 300);
const baseUrl = `http://127.0.0.1:${port}`;
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-calendar-browser-'));
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-calendar-private-'));
const apiHeaders = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };
let server: ChildProcess | null = null;
let browser: BrowserContext | null = null;
let serverLog = '';

async function waitForHealth(): Promise<void> {
  for (let i = 0; i < 150; i += 1) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = await res.json() as { storageRoot?: string };
        assert.notEqual(new URL(baseUrl).port, '3090');
        assert.equal(path.resolve(String(body.storageRoot || '')), expectedRoot);
        return;
      }
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`隔离服务未启动：${serverLog.slice(-1200)}`);
}

async function apiPost<T>(page: Page, apiPath: string, body: unknown): Promise<{ status: number; data: T }> {
  const res = await page.request.fetch(`${baseUrl}${apiPath}`, {
    method: 'POST', headers: apiHeaders, data: JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status(), data: (text ? JSON.parse(text) : {}) as T };
}

function isoDate(anchor: Date, day: number): string {
  const year = anchor.getFullYear();
  const month = String(anchor.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}-${String(day).padStart(2, '0')}`;
}

function monthLabel(anchor: Date): string {
  return `${anchor.getFullYear()}年${anchor.getMonth() + 1}月`;
}

async function run(): Promise<void> {
  server = spawn(process.execPath, [serverEntry], {
    cwd: workspace,
    env: {
      ...process.env,
      PORT: String(port),
      CASE_STORAGE_ROOT: expectedRoot,
      KINGLEX_DATA_ROOT: privateRoot,
      WECHAT_CHANNEL_DATA_ROOT: privateRoot,
      TEAM_TODO_DATA_ROOT: path.join(privateRoot, 'team'),
      LOCAL_SKILL_DIRS: path.join(privateRoot, 'skills'),
      DEEPSEEK_API_KEY: '',
      LAW_FIRM_QWEN_API_KEY: '',
      MINERU_API_KEY: '',
      DEEPSEEK_BASE_URL: '',
      KINGLEX_ENABLED: '0'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout?.on('data', (chunk) => { serverLog += String(chunk); });
  server.stderr?.on('data', (chunk) => { serverLog += String(chunk); });
  await waitForHealth();

  browser = await chromium.launchPersistentContext(browserProfile, {
    executablePath: chromePath,
    headless: true,
    viewport: { width: 1440, height: 900 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(15000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const dashboardRes = await page.request.get(`${baseUrl}/api/dashboard`, { headers: apiHeaders });
  const dashboard = await dashboardRes.json() as { today: string };
  const [year, month] = dashboard.today.split('-').map(Number);
  const currentMonth = new Date(year, month - 1, 1);
  const nextMonth = new Date(year, month, 1);
  const hearingDate = isoDate(currentMonth, 10);
  const ordinaryDate = isoDate(currentMonth, 20);
  const documentDate = isoDate(currentMonth, 21);
  const applicationDate = isoDate(currentMonth, 22);
  const completedDate = isoDate(currentMonth, 23);
  const otherLogDate = isoDate(currentMonth, 11);
  const preservationDate = isoDate(nextMonth, 15);

  const caseRes = await apiPost<{ profile: { caseId: string } }>(page, '/api/cases', {
    operationId: 'mini-calendar-case', caseName: '迷你月历前后端合成案', causeOfAction: '测试合同纠纷',
    stage: '一审', businessCategory: 'civil'
  });
  assert.equal(caseRes.status, 200);
  const caseId = caseRes.data.profile.caseId;

  for (const entry of [
    { eventType: '开庭', title: '迷你月历开庭A', eventDate: hearingDate, eventTime: '09:30', place: '第一法庭', operationId: 'mini-hearing-a' },
    { eventType: '庭前会议', title: '迷你月历开庭B', eventDate: hearingDate, eventTime: '10:30', place: '第二法庭', operationId: 'mini-hearing-b' },
    { eventType: '其他', title: '普通提醒不打点', eventDate: ordinaryDate, operationId: 'mini-ordinary' },
    { eventType: '法院文书', title: '处理法院文书：开庭传票', eventDate: documentDate, operationId: 'mini-document' },
    { eventType: '保全', title: '提交保全申请', eventDate: applicationDate, operationId: 'mini-application' },
    { eventType: '开庭', title: '办结后不打点', eventDate: completedDate, operationId: 'mini-completed' },
    { eventType: '保全到期', title: '下月财产保全到期', eventDate: preservationDate, operationId: 'mini-preservation' }
  ]) {
    const res = await apiPost<{ deadline: { id: string; updatedAt: string } }>(page, `/api/cases/${caseId}/deadlines`, entry);
    assert.equal(res.status, 200);
    if (entry.operationId === 'mini-completed') {
      const completed = await apiPost(page, `/api/deadlines/${res.data.deadline.id}/complete`, {
        expectedUpdatedAt: res.data.deadline.updatedAt
      });
      assert.equal(completed.status, 200);
    }
  }
  for (const entry of [
    { date: hearingDate, content: '迷你月历当日工作日志：核对开庭材料', operationId: 'mini-calendar-log' },
    { date: otherLogDate, content: '其他日期日志不得混入', operationId: 'mini-calendar-other-log' }
  ]) {
    const res = await apiPost(page, `/api/cases/${caseId}/logs`, entry);
    assert.equal(res.status, 200);
  }

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^(开始使用|保留数据并继续)$/ }).click();
  const calendar = page.locator('section[aria-label="开庭与保全迷你月历"]');
  await calendar.waitFor().catch(async (error) => {
    console.error('迷你月历未出现，页面正文：', (await page.locator('body').innerText()).slice(0, 5000));
    console.error('pageErrors:', pageErrors);
    console.error('serverLog:', serverLog.slice(-3000));
    throw error;
  });
  await calendar.getByText(monthLabel(currentMonth), { exact: true }).waitFor();
  const hero = page.locator('section[aria-label="万能工作入口"]');
  const heroInput = page.getByRole('textbox', { name: '工作日志、法院短信或材料原文', exact: true });
  const calendarCard = page.locator('#key-schedule-calendar');
  const [heroBox, inputBox, calendarCardBox, scheduleBox] = await Promise.all([
    hero.boundingBox(), heroInput.boundingBox(), calendarCard.boundingBox(), page.locator('#schedule-overview').boundingBox()
  ]);
  assert.ok(heroBox && inputBox && calendarCardBox && scheduleBox);
  assert.ok(inputBox.height >= 110 && inputBox.height <= 160, `万能输入框应保持紧凑，实际高度 ${inputBox.height}`);
  assert.ok(Math.abs(heroBox.height - calendarCardBox.height) <= 180, '输入卡与月历卡应保持协调，不得出现夸张高度差');
  assert.ok(scheduleBox.width > calendarCardBox.width * 1.5, '日程与待办应使用下方全宽区域');
  assert.equal(await page.locator('#schedule-overview section[aria-label="开庭与保全迷你月历"]').count(), 0, '月历不得再塞回日程卡片');
  await page.screenshot({ path: path.join(os.tmpdir(), 'homepage-balanced-layout.png'), fullPage: true });
  const day = (date: string) => calendar.locator(`[data-schedule-date="${date}"]`);
  assert.equal(await day(hearingDate).getAttribute('data-has-critical'), 'true');
  assert.equal(await day(hearingDate).locator('[data-calendar-dot]').count(), 1, '同日两场庭审只能一个点');
  for (const date of [ordinaryDate, documentDate, applicationDate, completedDate]) {
    assert.equal(await day(date).getAttribute('data-has-critical'), 'false');
    assert.equal(await day(date).locator('[data-calendar-dot]').count(), 0);
  }

  await day(hearingDate).click();
  const agenda = page.locator(`[aria-label="${hearingDate} 当天事项与工作日志"]`);
  await agenda.waitFor();
  await agenda.getByText('迷你月历开庭A', { exact: true }).waitFor();
  await agenda.getByText('迷你月历开庭B', { exact: true }).waitFor();
  await agenda.getByText('迷你月历当日工作日志：核对开庭材料', { exact: true }).waitFor();
  assert.equal(await agenda.getByText('其他日期日志不得混入', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '返回月历', exact: true }).click();
  await calendar.waitFor();
  await calendar.getByText(monthLabel(currentMonth), { exact: true }).waitFor();

  await calendar.getByRole('button', { name: '下月', exact: true }).click();
  await calendar.getByText(monthLabel(nextMonth), { exact: true }).waitFor();
  assert.equal(await day(preservationDate).locator('[data-calendar-dot]').count(), 1);
  await day(preservationDate).click();
  const nextAgenda = page.locator(`[aria-label="${preservationDate} 当天事项与工作日志"]`);
  await nextAgenda.getByText('下月财产保全到期', { exact: true }).waitFor();
  await nextAgenda.getByText('当天暂无已登记工作日志', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回月历', exact: true }).click();
  await calendar.getByRole('button', { name: '上月', exact: true }).click();
  await calendar.getByText(monthLabel(currentMonth), { exact: true }).waitFor();

  await page.getByRole('button', { name: '查看详情 →', exact: true }).click();
  await page.getByRole('heading', { name: '日程与团队任务排期', exact: true }).waitFor();
  await page.getByRole('button', { name: '返回工作台', exact: true }).click();
  await calendar.waitFor();
  await calendar.getByText(monthLabel(currentMonth), { exact: true }).waitFor();

  await day(hearingDate).click();
  await agenda.waitFor();
  await page.getByRole('button', { name: '完成案件待办：迷你月历开庭A', exact: true }).click();
  await agenda.getByText('迷你月历开庭A', { exact: true }).waitFor({ state: 'hidden' });
  await agenda.getByText('迷你月历开庭B', { exact: true }).waitFor();
  assert.equal(await day(hearingDate).count(), 0, '当天视图保持打开，不跳回月历');
  await page.getByRole('button', { name: '返回月历', exact: true }).click();
  assert.equal(await day(hearingDate).locator('[data-calendar-dot]').count(), 1, '完成一场后另一场仍保留圆点');
  await calendar.getByText(monthLabel(currentMonth), { exact: true }).waitFor();

  await page.getByRole('tab', { name: /未来事项/ }).click();
  await page.getByRole('tab', { name: /近期/ }).click();
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    await calendar.waitFor();
    const box = await calendar.boundingBox();
    assert.ok(box && box.width >= 300 && box.width <= 520, `迷你月历在 ${viewport.width} 下保持右栏小卡片`);
    const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(noHorizontalOverflow, true, `${viewport.width} 不应横向溢出`);
  }
  assert.deepEqual(pageErrors, []);
  console.log('PASS 首页迷你月历：真实 Dashboard 节点、同日单点、严格开庭/保全筛选、跨月与办结刷新');
  console.log('PASS 当天视图：真实日期日志、返回保留月份、详情往返、原页签与桌面尺寸');
}

try {
  await run();
} finally {
  if (browser) await browser.close();
  if (server) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      if (server?.exitCode !== null) resolve();
      else server?.once('exit', () => resolve());
    });
  }
  for (const target of [expectedRoot, browserProfile, privateRoot]) {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
