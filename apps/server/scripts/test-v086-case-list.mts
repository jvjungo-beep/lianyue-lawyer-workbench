import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../node_modules/playwright-core/index.mjs';

const EXPECTED_CASE_ROOT = process.env.EXPECTED_CASE_ROOT?.trim() || '';
if (!EXPECTED_CASE_ROOT || !path.isAbsolute(EXPECTED_CASE_ROOT)) {
  throw new Error('必须显式提供绝对路径 EXPECTED_CASE_ROOT');
}
const expectedRoot = path.resolve(EXPECTED_CASE_ROOT);
const allowedRoots = [path.resolve(os.tmpdir()), '/private/tmp', '/tmp'];
if (!allowedRoots.some((root) => expectedRoot === root || expectedRoot.startsWith(`${root}/`))) {
  throw new Error('EXPECTED_CASE_ROOT 必须位于系统临时目录，拒绝真实案卷仓');
}
if (fs.existsSync(expectedRoot) && fs.readdirSync(expectedRoot).length) {
  throw new Error('EXPECTED_CASE_ROOT 必须是空目录');
}
fs.mkdirSync(expectedRoot, { recursive: true });

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const serverEntry = path.join(workspace, 'apps/server/dist/index.js');
if (!fs.existsSync(serverEntry)) throw new Error('请先构建 apps/server/dist/index.js');
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v086-case-list-private-'));
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'v086-case-list-browser-'));
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'v086-case-list-evidence-'));
const apiHeaders = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' };
const activeCivil = '隔离在办民事案';
const activeCriminal = '隔离在办刑事案';
const preparing = '隔离准备立案案';
const closed = '隔离目录已结案案';
const archived = '隔离最终归档案';
let server: ChildProcess | null = null;
let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null;
let serverLog = '';
const screenshots: string[] = [];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (port === 3090) throw new Error('严禁使用正式 3090');
  return port;
}

async function capture(page: import('playwright-core').Page, name: string) {
  const target = path.join(output, `${String(screenshots.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: target, fullPage: true });
  screenshots.push(target);
}

try {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [serverEntry], {
    cwd: workspace,
    env: {
      ...process.env,
      PORT: String(port),
      CASE_STORAGE_ROOT: expectedRoot,
      KINGLEX_DATA_ROOT: privateRoot,
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout?.on('data', (chunk) => { serverLog += String(chunk); });
  server.stderr?.on('data', (chunk) => { serverLog += String(chunk); });

  let healthy = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) {
        healthy = true;
        break;
      }
    } catch { /* 等待隔离服务启动 */ }
    await wait(100);
  }
  if (!healthy) throw new Error(`隔离服务未能启动：${serverLog}`);

  const createCase = async (caseName: string, businessCategory: 'civil' | 'criminal') => {
    const response = await fetch(`${baseUrl}/api/cases`, {
      method: 'POST', headers: apiHeaders, body: JSON.stringify({ caseName, businessCategory })
    });
    const responseText = await response.text();
    assert.equal(response.ok, true, responseText);
    return JSON.parse(responseText) as { profile: { caseId: string } };
  };
  const setStatus = async (caseId: string, workStatus: 'preparing' | 'archived') => {
    const response = await fetch(`${baseUrl}/api/cases/${caseId}/status`, {
      method: 'PATCH', headers: apiHeaders, body: JSON.stringify({ workStatus })
    });
    assert.equal(response.ok, true, await response.text());
  };

  await createCase(activeCivil, 'civil');
  await createCase(activeCriminal, 'criminal');
  const preparingCase = await createCase(preparing, 'civil');
  await setStatus(preparingCase.profile.caseId, 'preparing');
  const archivedCase = await createCase(archived, 'civil');
  await setStatus(archivedCase.profile.caseId, 'archived');

  const closedPath = path.join(expectedRoot, '已结案隔离目录', '子目录', '结案演示案');
  fs.mkdirSync(closedPath, { recursive: true });
  const registered = await fetch(`${baseUrl}/api/scan/register`, {
    method: 'POST', headers: apiHeaders,
    body: JSON.stringify({ items: [{ absPath: closedPath, caseName: closed, category: 'civil' }] })
  });
  assert.equal(registered.ok, true, await registered.text());

  browser = await chromium.launchPersistentContext(browserProfile, {
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    viewport: { width: 1440, height: 1000 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(15000);
  const browserErrors: string[] = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text());
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await wait(1000);
  await capture(page, 'initial-loaded');
  const start = page.getByRole('button', { name: /^(开始使用|保留数据并继续)$/ });
  if (await start.count()) await start.click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();

  await page.getByText('当前筛选 2 个 · 分类数字随全部筛选条件实时更新', { exact: true }).waitFor();
  await page.getByText('当前显示 2 个，点击进入案件工作页', { exact: true }).waitFor();
  await page.getByRole('button', { name: '民事／行政案件 1 个', exact: true }).waitFor();
  await page.getByRole('button', { name: '刑事案件 1 个', exact: true }).waitFor();
  await page.getByRole('button', { name: `进入案件 ${activeCivil}`, exact: true }).waitFor();
  await page.getByRole('button', { name: `进入案件 ${activeCriminal}`, exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: `进入案件 ${preparing}`, exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: `进入案件 ${closed}`, exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: `进入案件 ${archived}`, exact: true }).count(), 0);

  const statusSelect = page.getByLabel('案件卡片状态筛选');
  assert.deepEqual(await statusSelect.locator('option').allTextContents(), ['在办', '准备立案', '结案待归档']);
  await statusSelect.selectOption('preparing');
  await page.getByRole('button', { name: `进入案件 ${preparing}`, exact: true }).waitFor();
  await page.getByText('当前显示 1 个，点击进入案件工作页', { exact: true }).waitFor();
  await page.getByText('当前筛选 1 个 · 分类数字随全部筛选条件实时更新', { exact: true }).waitFor();
  await page.getByRole('button', { name: '民事／行政案件 1 个', exact: true }).waitFor();
  await page.getByRole('button', { name: '刑事案件 0 个', exact: true }).waitFor();
  await statusSelect.selectOption('pending_archive');
  await page.getByRole('button', { name: `进入案件 ${closed}`, exact: true }).waitFor();
  await page.getByText('当前筛选 1 个 · 分类数字随全部筛选条件实时更新', { exact: true }).waitFor();
  await page.getByRole('button', { name: '民事／行政案件 1 个', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: `进入案件 ${archived}`, exact: true }).count(), 0);
  await statusSelect.selectOption('active');
  await page.getByLabel('搜索案件').fill(activeCivil);
  await page.getByText('当前筛选 1 个 · 分类数字随全部筛选条件实时更新', { exact: true }).waitFor();
  await page.getByRole('button', { name: '民事／行政案件 1 个', exact: true }).waitFor();
  await page.getByRole('button', { name: '刑事案件 0 个', exact: true }).waitFor();
  await page.getByLabel('搜索案件').fill('');
  await page.getByRole('button', { name: '刑事案件 1 个', exact: true }).click();
  await page.getByText('当前筛选 1 个 · 分类数字随全部筛选条件实时更新', { exact: true }).waitFor();
  await page.getByRole('button', { name: '民事／行政案件 0 个', exact: true }).waitFor();
  await page.getByRole('button', { name: '刑事案件 1 个', exact: true }).click();
  await page.getByText('当前筛选 2 个 · 分类数字随全部筛选条件实时更新', { exact: true }).waitFor();
  await capture(page, 'default-active-only');

  await page.getByRole('button', { name: `进入案件 ${activeCivil}`, exact: true }).click();
  await page.locator('.case-switcher').click();
  await page.getByText('快速切换案件', { exact: true }).waitFor();
  await page.getByRole('button', { name: new RegExp(closed) }).waitFor();
  await page.getByRole('button', { name: new RegExp(preparing) }).waitFor();
  assert.equal(await page.getByRole('button', { name: new RegExp(archived) }).count(), 0);
  await capture(page, 'quick-switch-excludes-archived');
  await page.locator('div.fixed.inset-0.z-30').click({ position: { x: 20, y: 20 } });
  await page.getByRole('button', { name: '全部案件', exact: true }).click();

  await setStatus((await createCase('隔离待刷新归档案', 'civil')).profile.caseId, 'archived');
  const secondActive = await createCase('隔离归档后消失案', 'civil');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: `进入案件 ${activeCivil}`, exact: true }).waitFor();
  await setStatus(secondActive.profile.caseId, 'archived');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('当前筛选 2 个 · 分类数字随全部筛选条件实时更新', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '进入案件 隔离归档后消失案', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '进入案件 隔离待刷新归档案', exact: true }).count(), 0);
  assert.deepEqual(browserErrors, [], `浏览器控制台不应报错：${browserErrors.join('\n')}`);
  await capture(page, 'archived-hidden-after-refresh');

  console.log(JSON.stringify({ ok: true, baseUrl, screenshots }, null, 2));
} catch (error) {
  console.error(`隔离验收失败，截图目录：${output}\n${serverLog}`);
  throw error;
} finally {
  if (browser) await browser.close();
  if (server) {
    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    await Promise.race([exited, wait(5000)]);
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
  }
  fs.rmSync(expectedRoot, { recursive: true, force: true });
  fs.rmSync(privateRoot, { recursive: true, force: true });
  fs.rmSync(browserProfile, { recursive: true, force: true });
}
