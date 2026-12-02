import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../node_modules/playwright-core/index.mjs';
import type { Locator, Page } from 'playwright-core';

const EXPECTED_CASE_ROOT = process.env.EXPECTED_CASE_ROOT?.trim() || '';
if (!EXPECTED_CASE_ROOT || !path.isAbsolute(EXPECTED_CASE_ROOT)) {
  throw new Error('必须显式提供绝对路径 EXPECTED_CASE_ROOT');
}
let expectedRoot = path.resolve(EXPECTED_CASE_ROOT);
const allowedRoots = [path.resolve(os.tmpdir()), '/private/tmp', '/tmp'];
if (!allowedRoots.some((root) => expectedRoot === root || expectedRoot.startsWith(`${root}/`))) {
  throw new Error('EXPECTED_CASE_ROOT 必须位于系统临时目录，拒绝真实案卷仓');
}
if (fs.existsSync(expectedRoot) && fs.readdirSync(expectedRoot).length) {
  throw new Error('EXPECTED_CASE_ROOT 必须是空目录');
}
fs.mkdirSync(expectedRoot, { recursive: true });
expectedRoot = fs.realpathSync(expectedRoot);

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const serverEntry = path.join(workspace, 'apps/server/dist/index.js');
if (!fs.existsSync(serverEntry)) throw new Error('请先构建 apps/server/dist/index.js');
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v090-folder-private-'));
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'v090-folder-browser-'));
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'v090-folder-evidence-'));
const apiHeaders = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' };
const createRequests: Array<{ directory: string; name: string }> = [];
const browserErrors: string[] = [];
const screenshots: string[] = [];
let server: ChildProcess | null = null;
let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null;
let serverLog = '';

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

async function capture(page: Page, name: string) {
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
      TEAM_TODO_DATA_ROOT: path.join(privateRoot, 'team-todos'),
      WECHAT_CHANNEL_DATA_ROOT: path.join(privateRoot, 'wechat'),
      KINGLEX_DATA_ROOT: path.join(privateRoot, 'kinglex'),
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

  browser = await chromium.launchPersistentContext(browserProfile, {
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    viewport: { width: 1440, height: 1000 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => browserErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // 非法名和重名是故意触发的 400；其他控制台错误仍然失败。
    if (message.text().includes('Failed to load resource') && message.text().includes('400')) return;
    browserErrors.push(message.text());
  });
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().endsWith('/api/scan/folders/create')) return;
    const body = JSON.parse(request.postData() || '{}') as { directory?: string; name?: string };
    createRequests.push({ directory: body.directory || '', name: body.name || '' });
  });

  const openCreateForm = async (dialog: Locator) => {
    if (await dialog.getByLabel('新文件夹名称').count() === 0) {
      await dialog.getByRole('button', { name: '新建子文件夹', exact: true }).click();
    }
  };

  const attemptCreate = async (dialog: Locator, parent: string, name: string, expectedError: string, expectExists = false) => {
    await openCreateForm(dialog);
    const before = createRequests.length;
    await dialog.getByLabel('新文件夹名称').fill(name);
    await dialog.getByRole('button', { name: '创建', exact: true }).click();
    await dialog.getByText(expectedError, { exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: /^(选定此文件夹|选定为保存位置)$/ }).isDisabled(), true);
    assert.equal(createRequests.length, before + 1);
    assert.deepEqual(createRequests.at(-1), { directory: parent, name });
    assert.equal(fs.existsSync(path.join(parent, name)), expectExists);
    assert.equal(await dialog.isVisible(), true);
  };

  const createChild = async (
    dialog: Locator,
    parent: string,
    name: string,
    mode: 'single' | 'multi',
    doubleClick = false
  ) => {
    await openCreateForm(dialog);
    const before = createRequests.length;
    await dialog.getByLabel('新文件夹名称').fill(name);
    const createButton = dialog.getByRole('button', { name: '创建', exact: true });
    if (doubleClick) await createButton.dblclick();
    else await createButton.click();
    const folderPath = path.join(parent, name);
    await dialog.getByTitle(folderPath, { exact: true }).waitFor();
    assert.equal(fs.statSync(folderPath).isDirectory(), true);
    assert.equal(createRequests.length, before + 1, '双击创建也只能产生一次请求');
    assert.deepEqual(createRequests.at(-1), { directory: parent, name });
    return folderPath;
  };

  // 本地台账：取消不写盘；非法名可纠正；创建后进入新目录但仍需且仅需一次选定。
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '选择目录', exact: true }).click();
  let picker = page.getByRole('dialog', { name: '选择或新建本地台账目录', exact: true });
  await picker.waitFor();
  assert.equal(await picker.getByRole('button', { name: '选用当前目录', exact: true }).count(), 0);
  assert.equal(await picker.getByRole('button', { name: '加入当前目录', exact: true }).count(), 0);
  await openCreateForm(picker);
  await picker.getByLabel('新文件夹名称').fill('取消后不创建');
  const beforeCancel = createRequests.length;
  await picker.getByRole('button', { name: '取消', exact: true }).first().click();
  assert.equal(createRequests.length, beforeCancel);
  assert.equal(fs.existsSync(path.join(expectedRoot, '取消后不创建')), false);
  await attemptCreate(picker, expectedRoot, '.隐藏目录', '文件夹名称不能以点开头');
  const ledgerRoot = await createChild(picker, expectedRoot, '隔离台账根', 'single', true);
  assert.equal(await page.getByLabel('本地台账目录', { exact: true }).inputValue(), expectedRoot);
  await capture(page, 'ledger-single-after-create');
  await picker.getByRole('button', { name: '选定此文件夹', exact: true }).click();
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await page.getByLabel('本地台账目录', { exact: true }).inputValue(), ledgerRoot);
  // 新旧台账禁止嵌套；选择器验收后回到当前空根目录初始化，不触发生产数据。
  await page.getByRole('button', { name: '使用推荐目录', exact: true }).click();
  assert.equal(await page.getByLabel('本地台账目录', { exact: true }).inputValue(), expectedRoot);
  await page.getByRole('button', { name: '开始使用', exact: true }).click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();

  // 团队待办两个入口从隔离目录开始，不回写真实坚果云配置。
  const teamConfig = await fetch(`${baseUrl}/api/team-todos/config`, {
    method: 'PATCH', headers: apiHeaders,
    body: JSON.stringify({ workLogRoot: expectedRoot, todoRoot: expectedRoot, currentOperatorPersonKey: null })
  });
  assert.equal(teamConfig.ok, true, await teamConfig.text());
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '团队待办 目录、记录人与微信绑定', exact: true }).click();
  await page.getByRole('button', { name: '选择工作日志目录', exact: true }).click();
  picker = page.getByRole('dialog', { name: '选择工作日志目录', exact: true });
  const workLogRoot = await createChild(picker, expectedRoot, '工作日志根', 'single');
  await picker.getByRole('button', { name: '选定此文件夹', exact: true }).click();
  await page.getByText(workLogRoot, { exact: true }).waitFor();

  await page.getByRole('button', { name: '选择待办目录', exact: true }).click();
  picker = page.getByRole('dialog', { name: '选择团队待办目录', exact: true });
  await attemptCreate(picker, expectedRoot, '工作日志根', '文件夹「工作日志根」已存在', true);
  const todoRoot = await createChild(picker, expectedRoot, '团队待办根', 'single');
  await picker.getByRole('button', { name: '选定此文件夹', exact: true }).click();
  await page.getByText(todoRoot, { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭', exact: true }).last().click();

  // 扫描根目录单选：一次确认当前目录，不回读旧 extraRoots。
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '导入已有卷宗', exact: true }).click();
  let scanDialog = page.getByRole('dialog', { name: 'AI 一键扫描本地案件', exact: true });
  await scanDialog.getByRole('button', { name: '选择文件夹', exact: true }).click();
  picker = page.getByRole('dialog', { name: '选择文件夹', exact: true });
  const scanRoot = await createChild(picker, expectedRoot, '隔离扫描根', 'single');
  await picker.getByRole('button', { name: '选定此文件夹', exact: true }).click();
  assert.equal(await scanDialog.getByPlaceholder('输入或选择本地案件总文件夹路径').inputValue(), scanRoot);

  // 多选：创建即加入清单，进入子目录和返回上级均保留，最终一次提交两项。
  await scanDialog.getByRole('button', { name: '添加文件夹', exact: true }).click();
  picker = page.getByRole('dialog', { name: '勾选多个文件夹', exact: true });
  const extraFirst = await createChild(picker, scanRoot, '追加甲', 'multi');
  await picker.getByText('已勾选 1 个文件夹', { exact: true }).waitFor();
  await picker.getByTitle(`进入 ${extraFirst}`, { exact: true }).click();
  const extraSecond = await createChild(picker, extraFirst, '追加乙', 'multi');
  await picker.getByText('已勾选 2 个文件夹', { exact: true }).waitFor();
  await picker.getByRole('button', { name: '上一级', exact: true }).click();
  await picker.getByText('已勾选 2 个文件夹', { exact: true }).waitFor();
  await capture(page, 'scan-multi-cross-directory');
  await picker.getByRole('button', { name: '确定（已勾选 2 个）', exact: true }).click();
  await scanDialog.getByText(extraFirst, { exact: true }).waitFor();
  await scanDialog.getByText(extraSecond, { exact: true }).waitFor();
  await scanDialog.getByRole('button', { name: '添加文件夹', exact: true }).click();
  picker = page.getByRole('dialog', { name: '勾选多个文件夹', exact: true });
  await picker.getByText('已勾选 2 个文件夹', { exact: true }).waitFor();
  await picker.getByRole('button', { name: '取消', exact: true }).first().click();
  await scanDialog.getByRole('button', { name: '关闭', exact: true }).click();

  // 监控目录同样保留多选与新建能力。
  await page.getByRole('button', { name: '新增检查', exact: true }).click();
  scanDialog = page.getByRole('dialog', { name: 'AI 一键扫描本地案件', exact: true });
  await scanDialog.getByRole('button', { name: '添加监控目录', exact: true }).click();
  picker = page.getByRole('dialog', { name: '勾选多个文件夹', exact: true });
  const monitorRoot = await createChild(picker, expectedRoot, '监控目录', 'multi');
  await picker.getByRole('button', { name: '确定（已勾选 1 个）', exact: true }).click();
  await scanDialog.getByText(monitorRoot, { exact: true }).waitFor();
  await scanDialog.getByRole('button', { name: '关闭', exact: true }).click();

  // 建案向导：案件父目录与委托手续保存目录都只有一次选定，不生成文书。
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '空白新建案件', exact: true }).click();
  await page.getByRole('button', { name: '选择文件夹…', exact: true }).click();
  picker = page.getByRole('dialog', { name: '选择案件文件夹位置', exact: true });
  const caseParent = await createChild(picker, expectedRoot, '新案父目录', 'single');
  await picker.getByRole('button', { name: '选定为保存位置', exact: true }).click();
  await page.getByText(caseParent, { exact: true }).waitFor();
  await page.getByLabel('案件名称', { exact: true }).fill('隔离目录选择器测试案');
  await page.getByLabel('案由', { exact: true }).fill('测试纠纷');
  await page.getByLabel('当前阶段', { exact: true }).fill('一审');
  await page.getByRole('button', { name: '建立案件并初始化目录 →', exact: true }).click();
  await page.getByRole('button', { name: '选择其他文件夹…', exact: true }).waitFor();
  const defaultSaveTarget = await page.getByTestId('save-target-dir').innerText();
  await page.getByRole('button', { name: '选择其他文件夹…', exact: true }).click();
  picker = page.getByRole('dialog', { name: '选择委托手续保存文件夹', exact: true });
  const saveTarget = await createChild(picker, defaultSaveTarget, '文书保存子目录', 'single');
  await picker.getByRole('button', { name: '选定为保存位置', exact: true }).click();
  assert.equal(await page.getByTestId('save-target-dir').innerText(), saveTarget);
  await page.getByRole('button', { name: '关闭立案向导', exact: true }).click();

  assert.deepEqual(browserErrors, [], `浏览器控制台不应有非预期错误：${browserErrors.join('\n')}`);
  console.log(JSON.stringify({ ok: true, baseUrl, createRequestCount: createRequests.length, screenshots }, null, 2));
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
