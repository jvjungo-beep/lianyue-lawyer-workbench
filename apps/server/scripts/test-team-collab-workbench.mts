import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from '../node_modules/playwright-core/index.mjs';

const expectedRoot = path.resolve(process.env.EXPECTED_CASE_ROOT || '');
if (!process.env.EXPECTED_CASE_ROOT || !path.isAbsolute(process.env.EXPECTED_CASE_ROOT)) throw new Error('必须显式提供空目录 EXPECTED_CASE_ROOT');
const allowed = [path.resolve(os.tmpdir()), '/tmp', '/private/tmp'];
if (!allowed.some(root => expectedRoot === root || expectedRoot.startsWith(`${root}/`))) throw new Error('隔离存储必须位于临时目录');
if (fs.existsSync(expectedRoot) && fs.readdirSync(expectedRoot).length) throw new Error('EXPECTED_CASE_ROOT 必须为空');
fs.mkdirSync(expectedRoot, { recursive: true });
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const serverEntry = path.join(workspace, 'apps/server/dist/index.js');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(serverEntry) || !fs.existsSync(chromePath)) throw new Error('缺少构建产物或隔离 Chrome');
const port = 5700 + Math.floor(Math.random() * 200);
const baseUrl = `http://127.0.0.1:${port}`;
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-e2e-browser-'));
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-e2e-private-'));
const headers = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };
let server: ChildProcess | null = null;
let browser: BrowserContext | null = null;
let serverLog = '';

async function health(): Promise<void> {
  for (let count = 0; count < 150; count += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        const body = await response.json() as { storageRoot: string };
        assert.equal(path.resolve(body.storageRoot), expectedRoot);
        assert.notEqual(new URL(baseUrl).port, '3090');
        return;
      }
    } catch { /* retry */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`隔离服务未启动：${serverLog.slice(-1500)}`);
}

async function post<T>(page: Page, url: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(`${baseUrl}${url}`, { method: 'POST', headers, data: JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status(), 200, text);
  return JSON.parse(text) as T;
}

async function openLogs(page: Page, caseName: string): Promise<void> {
  const tab = page.getByRole('tab', { name: '办案日志', exact: true });
  if (!await tab.count()) {
    const card = page.getByText(caseName).first();
    try { await card.waitFor({ timeout: 8000 }); } catch (error) {
      console.error('协作浏览器导航失败，正文：', (await page.locator('body').innerText()).slice(0, 5000));
      await page.screenshot({ path: path.join(os.tmpdir(), 'team-collab-browser-navigation-failure.png'), fullPage: true });
      throw error;
    }
    await card.click();
  }
  await page.getByRole('tab', { name: '办案日志', exact: true }).click();
  await page.locator('section[aria-label="本案办案日志"]').waitFor();
}

async function run(): Promise<void> {
  server = spawn(process.execPath, [serverEntry], {
    cwd: workspace,
    env: {
      ...process.env,
      PORT: String(port), CASE_STORAGE_ROOT: expectedRoot, COLLAB_MODE: 'local',
      TEAM_TODO_DATA_ROOT: path.join(privateRoot, 'team'), TEAM_COLLAB_DATA_ROOT: path.join(privateRoot, 'collab'),
      TEAM_COLLAB_BACKUP_ROOT: path.join(privateRoot, 'backups'), WECHAT_CHANNEL_DATA_ROOT: path.join(privateRoot, 'wechat'),
      KINGLEX_DATA_ROOT: path.join(privateRoot, 'kinglex'), KINGLEX_ENABLED: '0', LOCAL_SKILL_DIRS: path.join(privateRoot, 'skills'),
      DEEPSEEK_API_KEY: '', LAW_FIRM_QWEN_API_KEY: '', MINERU_API_KEY: '', DEEPSEEK_BASE_URL: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout?.on('data', chunk => { serverLog += String(chunk); });
  server.stderr?.on('data', chunk => { serverLog += String(chunk); });
  await health();
  browser = await chromium.launchPersistentContext(browserProfile, {
    executablePath: chromePath, headless: true, viewport: { width: 1440, height: 900 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const lawyer = await post<{ id: string; name: string }>(page, '/api/lawyers', { name: '合成验收律师', phone: '', title: '律师', isDefault: true });
  const caseName = '合成浏览器协作案件';
  const created = await post<{ profile: { caseId: string } }>(page, '/api/cases', {
    operationId: 'collab-browser-case', caseName, caseNumber: 'SYN-BROWSER-1', stage: '一审', businessCategory: 'civil'
  });
  const caseId = created.profile.caseId;
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(value => localStorage.setItem('litigation.work-author.v1', JSON.stringify(value)), lawyer);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const onboard = page.getByRole('button', { name: /^(开始使用|保留数据并继续)$/ });
  const addCase = page.getByRole('button', { name: '添加案件', exact: true });
  await onboard.or(addCase).first().waitFor({ timeout: 20_000 });
  if (await onboard.count()) await onboard.first().click();
  try { await page.getByRole('button', { name: '添加案件', exact: true }).waitFor({ timeout: 8000 }); } catch (error) {
    console.error('首页等待失败，正文：', (await page.locator('body').innerText()).slice(0, 6000));
    console.error('服务日志：', serverLog.slice(-2000));
    await page.screenshot({ path: path.join(os.tmpdir(), 'team-collab-home-wait-failure.png'), fullPage: true });
    throw error;
  }
  await openLogs(page, caseName);
  assert.deepEqual(await page.getByRole('tab').allTextContents(), ['办案', '待办事项', '办案日志', '案情资料']);

  let composer = page.getByRole('textbox', { name: '办案记录内容', exact: true });
  if (!await composer.count()) {
    await page.getByText(/记一条新日志|恢复本机草稿/).click();
    composer = page.getByRole('textbox', { name: '办案记录内容', exact: true });
  }
  const draft = '  刷新前本机草稿\n第二行  ';
  await composer.fill(draft);
  await page.getByText(/本机草稿 v1/).waitFor({ timeout: 8000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openLogs(page, caseName);
  composer = page.getByRole('textbox', { name: '办案记录内容', exact: true });
  try { await composer.waitFor({ timeout: 10_000 }); } catch (error) {
    const draftResponse = await page.request.get(`${baseUrl}/api/team-collab/drafts?ownerKey=${encodeURIComponent(lawyer.id)}&caseId=${encodeURIComponent(caseId)}`, { headers });
    console.error('刷新后草稿未展开，API：', await draftResponse.text());
    console.error('页面正文：', (await page.locator('body').innerText()).slice(0, 5000));
    throw error;
  }
  assert.equal(await composer.inputValue(), draft);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  try { await page.getByText('仅本机 · 已保存', { exact: true }).waitFor({ timeout: 10_000 }); } catch (error) {
    console.error('保存提示未出现，页面：', (await page.locator('body').innerText()).slice(0, 5000));
    console.error('日志接口：', await (await page.request.get(`${baseUrl}/api/cases/${caseId}/logs`, { headers })).text());
    console.error('服务日志：', serverLog.slice(-2500));
    throw error;
  }
  const logsResponse = await page.request.get(`${baseUrl}/api/cases/${caseId}/logs`, { headers });
  const savedLogs = await logsResponse.json() as { logs: Array<{ id: string; date: string; content: string }> };
  assert.equal(savedLogs.logs.length, 1);
  assert.equal(savedLogs.logs[0]!.content, draft);
  const logId = savedLogs.logs[0]!.id;
  const date = savedLogs.logs[0]!.date;

  await page.getByRole('button', { name: `编辑日志 ${date}`, exact: true }).click();
  await page.getByRole('textbox', { name: '修改日志正文', exact: true }).fill('第二版工作记录');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.locator('section[aria-label="本案办案日志"]').getByText('第二版工作记录', { exact: true }).waitFor();
  await page.getByRole('button', { name: `版本历史 ${date}`, exact: true }).click();
  const history = page.getByRole('dialog', { name: '日志版本历史', exact: true });
  await history.waitFor();
  await history.getByText('第 2 版', { exact: true }).waitFor();
  await history.getByText('第 1 版', { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭版本历史', exact: true }).click();

  await page.getByRole('button', { name: '导出客户版', exact: true }).click();
  await page.getByRole('region', { name: '客户版导出预览', exact: true }).waitFor();
  await page.getByRole('button', { name: '确认范围并生成客户版', exact: true }).click();
  await page.getByText(/客户版已生成|Word 已生成/).waitFor({ timeout: 30_000 });

  await page.getByRole('button', { name: `删除日志 ${date}`, exact: true }).click();
  await page.getByRole('textbox', { name: '删除原因', exact: true }).fill('浏览器合成误删验收');
  await page.getByRole('button', { name: '确认删除所见版本', exact: true }).click();
  await page.getByText(/本案暂无办案日志/).waitFor();
  await page.getByRole('button', { name: '已删除', exact: true }).click();
  const deleted = page.getByRole('dialog', { name: '已删除日志', exact: true });
  await deleted.waitFor();
  await deleted.getByRole('button', { name: '核对并恢复', exact: true }).click();
  const restoreHistory = page.getByRole('dialog', { name: '日志版本历史', exact: true });
  await restoreHistory.waitFor();
  await restoreHistory.getByText('第 2 版', { exact: true }).click();
  await restoreHistory.getByRole('button', { name: '选择此版回退', exact: true }).click();
  await restoreHistory.getByRole('textbox', { name: '回退原因', exact: true }).fill('核对误删后恢复第二版');
  await restoreHistory.getByRole('button', { name: '生成回退预览', exact: true }).click();
  await restoreHistory.getByRole('button', { name: '二次确认并恢复', exact: true }).click();
  await restoreHistory.getByText(/仅本机 · 已保存/).waitFor();
  await page.getByRole('button', { name: '关闭版本历史', exact: true }).click();
  await page.locator('section[aria-label="本案办案日志"]').getByText('第二版工作记录', { exact: true }).waitFor();

  await page.getByRole('button', { name: '一键导出本机备份', exact: true }).click();
  await page.getByRole('region', { name: '本机备份计划', exact: true }).waitFor();
  await page.getByRole('textbox', { name: '本机备份恢复凭据', exact: true }).fill('synthetic-browser-password-123');
  await page.getByRole('button', { name: '确认计划并开始备份', exact: true }).click();
  await page.getByText(/备份已验证/).first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: path.join(os.tmpdir(), 'team-collab-browser-verified.png'), fullPage: true });
  assert.deepEqual(errors, []);
  const finalLogs = await page.request.get(`${baseUrl}/api/cases/${caseId}/logs`, { headers });
  assert.equal((await finalLogs.json() as { logs: unknown[] }).logs.length, 1);
  assert.ok(logId);
  console.log('PASS 当前四页签：草稿刷新恢复、原文保存、编辑与逐版历史');
  console.log('PASS 删除二次确认、空列表已删恢复、固定计划客户版、真实加密备份已验证');
}

try { await run(); } finally {
  if (browser) await browser.close();
  if (server) {
    server.kill('SIGTERM');
    await new Promise<void>(resolve => { if (server?.exitCode !== null) resolve(); else server?.once('exit', () => resolve()); });
  }
  for (const target of [expectedRoot, browserProfile, privateRoot]) fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
