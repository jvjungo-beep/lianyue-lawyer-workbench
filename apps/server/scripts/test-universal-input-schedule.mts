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

const port = 4900 + Math.floor(Math.random() * 300);
const baseUrl = `http://127.0.0.1:${port}`;
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'universal-schedule-browser-'));
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'universal-schedule-private-'));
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

async function closeIntake(page: Page): Promise<void> {
  await page.getByTitle('关闭收件箱').click();
  await page.getByRole('dialog', { name: '收件窗口' }).waitFor({ state: 'hidden' });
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
    viewport: { width: 1440, height: 1000 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(15000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  let smsRequests = 0;
  let dailyLogPosts = 0;
  let analyzeRequests = 0;
  let stagedRestoreFinished = false;
  let smsStartedAfterRestore = false;
  let stagedRequestSeen = false;
  const smsBodies: string[] = [];
  const deletedIds: string[] = [];

  await page.route('**/api/intake/staged', async (route) => {
    stagedRequestSeen = true;
    await new Promise((resolve) => setTimeout(resolve, 350));
    await route.continue();
    stagedRestoreFinished = true;
  });
  await page.route('**/api/intake/sms', async (route) => {
    smsRequests += 1;
    smsStartedAfterRestore = stagedRestoreFinished;
    const body = route.request().postDataJSON() as { text?: string };
    smsBodies.push(String(body.text || ''));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], autoResults: [], notices: ['合成短信已保留在收件箱。'], downloaded: 0 })
    });
  });
  await page.route('**/api/intake/analyze', async (route) => {
    analyzeRequests += 1;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [] }) });
  });
  await page.route('**/api/case-logs/daily', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    dailyLogPosts += 1;
    const body = route.request().postDataJSON() as { text: string; authorId: string; date: string };
    const createdAt = new Date().toISOString();
    const log = {
      id: 'log-ui', caseId: null, caseName: '未委托事项', content: body.text, date: body.date,
      source: 'daily', authorId: body.authorId, authorName: '测试律师', createdAt
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'daily-ui-batch', date: body.date, text: body.text, mode: 'auto',
        authorId: body.authorId, authorName: '测试律师', createdAt,
        items: [{ id: 'daily-ui-item', content: body.text, reference: null, status: 'logged', candidates: [], log }]
      })
    });
  });
  page.on('request', (request) => {
    if (request.method() !== 'DELETE') return;
    const match = request.url().match(/\/api\/(?:deadlines|standalone-todos)\/([^/?]+)$/);
    if (match) deletedIds.push(decodeURIComponent(match[1]));
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '开始使用', exact: true }).click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();

  const input = page.getByRole('textbox', { name: '工作日志、法院短信或材料原文' });
  const courtSms = '【测试人民法院】您有（2026）粤0000民初1号案件文书送达，请点击查收。';
  const smsResponse = page.waitForResponse((response) => response.url().endsWith('/api/intake/sms'));
  await input.fill(courtSms);
  await page.getByRole('button', { name: '转入收件箱', exact: true }).click();
  await smsResponse;
  await page.getByRole('dialog', { name: '收件窗口' }).waitFor();
  await page.waitForTimeout(500);
  assert.equal(stagedRequestSeen, true);
  assert.equal(smsStartedAfterRestore, true, '短信必须等待暂存恢复完成后才能自动提交');
  assert.equal(smsRequests, 1, '同一次首页交接只能提交一次短信');
  assert.deepEqual(smsBodies, [courtSms]);
  assert.equal(dailyLogPosts, 0, '短信不得双写为工作日志');
  assert.equal(await page.getByRole('textbox', { name: '法院短信', exact: true }).inputValue(), '');
  await closeIntake(page);

  await input.fill('客户补充的事实说明，先作为材料保存，稍后再确认分析。');
  await page.getByRole('button', { name: '作为材料收件', exact: true }).click();
  await page.getByText('已收集 1 份材料，待统一分析').waitFor();
  await page.locator('li').filter({ hasText: /粘贴材料-.*\.txt/ }).waitFor();
  await page.waitForTimeout(250);
  assert.equal(analyzeRequests, 0, '文本交接只能进入待分析队列，不得自动解析或 OCR');
  await closeIntake(page);

  await page.evaluate(() => {
    localStorage.setItem('litigation.work-author.v1', JSON.stringify({ id: 'author-ui', name: '测试律师' }));
    window.dispatchEvent(new CustomEvent('litigation:work-author-changed'));
  });
  const logResponse = page.waitForResponse((response) => response.url().endsWith('/api/case-logs/daily') && response.request().method() === 'POST');
  await input.fill('今天整理本案代理意见。');
  await page.getByRole('button', { name: '识别并记录', exact: true }).click();
  await logResponse;
  assert.equal(dailyLogPosts, 1);
  assert.equal(smsRequests, 1, '普通日志不得触发短信接口');
  await input.waitFor({ state: 'visible' });
  assert.equal(await input.inputValue(), '');

  const caseRes = await apiPost<{ profile: { caseId: string } }>(page, '/api/cases', {
    operationId: 'universal-schedule-case', caseName: '通用入口排期合成案', causeOfAction: '测试合同纠纷',
    stage: '一审', businessCategory: 'civil'
  });
  assert.equal(caseRes.status, 200);
  const caseId = caseRes.data.profile.caseId;
  const deadlineIds: Record<string, string> = {};
  for (const [key, title, eventDate] of [
    ['complete', '右栏完成案件事项', '2099-05-10'],
    ['postpone', '右栏延期案件事项', '2099-05-11'],
    ['delete', '右栏删除案件事项', '2099-05-12']
  ] as const) {
    const res = await apiPost<{ deadline: { id: string } }>(page, `/api/cases/${caseId}/deadlines`, {
      eventType: '其他', title, eventDate, operationId: `universal-schedule-${key}`
    });
    assert.equal(res.status, 200);
    deadlineIds[key] = res.data.deadline.id;
  }
  for (const [title, eventDate, operationId] of [
    ['右栏完成未立项事项', '2099-06-10', 'standalone-complete'],
    ['右栏延期未立项事项', '2099-06-11', 'standalone-postpone'],
    ['右栏删除未立项事项', '2099-06-12', 'standalone-delete']
  ] as const) {
    const res = await apiPost(page, '/api/standalone-todos', { title, eventDate, operationId });
    assert.equal(res.status, 200);
  }

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: /未来事项/ }).click();
  await page.getByRole('button', { name: '完成案件待办：右栏完成案件事项', exact: true }).click();
  await page.getByRole('button', { name: '完成案件待办：右栏完成案件事项', exact: true }).waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: '延期案件待办：右栏延期案件事项', exact: true }).click();
  const deadlineDialog = page.getByRole('dialog', { name: '修改待办事项' });
  await deadlineDialog.locator('input[type="date"]').fill('2099-05-20');
  await deadlineDialog.getByRole('button', { name: '保存修改', exact: true }).click();
  await deadlineDialog.waitFor({ state: 'hidden' });
  await page.getByText('05/20', { exact: true }).waitFor();

  await page.getByRole('button', { name: '删除案件待办：右栏删除案件事项', exact: true }).click();
  await page.getByText('确定删除“右栏删除案件事项”这条案件待办吗？案卷文件不会被删除。').waitFor();
  assert.equal(deletedIds.includes(deadlineIds.delete), false, '第一次点击删除不得发送案件节点 DELETE');
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await page.getByRole('button', { name: '删除案件待办：右栏删除案件事项', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(deletedIds.filter((id) => id === deadlineIds.delete).length, 1);

  await page.getByRole('tab', { name: /未立项/ }).click();
  await page.getByRole('button', { name: '完成未立项待办：右栏完成未立项事项', exact: true }).click();
  await page.getByRole('button', { name: '完成未立项待办：右栏完成未立项事项', exact: true }).waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: '延期未立项待办：右栏延期未立项事项', exact: true }).click();
  await page.getByLabel('未立项待办新日期：右栏延期未立项事项', { exact: true }).fill('2099-06-20');
  await page.getByRole('button', { name: '保存日期', exact: true }).click();
  await page.getByText('06/20', { exact: true }).waitFor();

  await page.getByRole('button', { name: '删除未立项待办：右栏删除未立项事项', exact: true }).click();
  await page.getByText('确定删除“右栏删除未立项事项”这条提醒吗？不会删除收件箱原件；保留取消记录以防止重复导入。').waitFor();
  assert.equal(deletedIds.some((id) => id.startsWith('todo_')), false, '第一次点击删除不得发送未立项待办 DELETE');
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await page.getByRole('button', { name: '删除未立项待办：右栏删除未立项事项', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(deletedIds.filter((id) => id.startsWith('todo_')).length, 1);

  const pending = await page.request.get(`${baseUrl}/api/standalone-todos`, { headers: apiHeaders });
  const pendingBody = await pending.json() as { items: Array<{ title: string; eventDate: string }> };
  assert.deepEqual(pendingBody.items.map(({ title, eventDate }) => ({ title, eventDate })), [
    { title: '右栏延期未立项事项', eventDate: '2099-06-20' }
  ], '完成和删除后只能保留已延期事项');
  assert.deepEqual(pageErrors, []);

  console.log('PASS 通用输入：短信恢复后单次自动收件、文本待分析、普通日志原链路');
  console.log('PASS 右栏操作：案件节点与未立项待办完成、延期、二次确认删除及权威刷新');
}

try {
  await run();
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (server) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { server?.kill('SIGKILL'); resolve(); }, 5000);
      server.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  fs.rmSync(browserProfile, { recursive: true, force: true });
  fs.rmSync(privateRoot, { recursive: true, force: true });
  fs.rmSync(expectedRoot, { recursive: true, force: true });
}
