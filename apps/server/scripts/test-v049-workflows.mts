import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium } from '../node_modules/playwright-core/index.mjs';

const workspace = path.resolve(process.cwd(), '../..');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'v049-gui-evidence-'));
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'v049-gui-storage-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'v049-gui-profile-'));
const port = 3200 + Math.floor(Math.random() * 300);
const baseUrl = `http://127.0.0.1:${port}`;
const serverEntry = path.join(workspace, 'apps/server/dist/index.js');
const screenshots: string[] = [];
let server: ChildProcess | null = null;
let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null;
const apiHeaders = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch { /* waiting for the isolated server */ }
    await wait(100);
  }
  throw new Error('隔离服务未能启动');
}

const scannedCase = {
  id: 'gui-candidate-001', absPath: path.join(storage, '未登记测试卷宗'), relPath: '未登记测试卷宗',
  caseName: '隔离扫描候选案', category: 'civil', isIndependentSubproject: false, confidence: 0.9,
  reason: '隔离界面测试合成数据', fileCount: 1, subdirCount: 0, sampleFiles: ['合成材料.txt'],
  inspectedContent: false, needsReview: false, alreadyRegisteredCaseId: null
};
const scanSummary = {
  rootPath: storage, modelLabel: '隔离测试分类器', scannedAt: new Date().toISOString(), durationMs: 1,
  inspectedDirCount: 1, llmRoundCount: 1, contentSampledCount: 0, truncated: false,
  counts: { total: 1, civil: 1, criminal: 0, retainer: 0, non_litigation: 0 }, cases: [scannedCase]
};
const incrementalStatus = {
  config: { enabled: true, roots: [storage], intervalMinutes: 5, maxDepth: 3, maxDirsPerRun: 100 },
  running: false, pendingCount: 1, lastStartedAt: null, lastFinishedAt: null, nextCheckAt: null, lastError: null
};

async function capture(page: import('playwright-core').Page, name: string) {
  const target = path.join(output, `${String(screenshots.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: target, fullPage: true });
  screenshots.push(target);
}

try {
  server = spawn(process.execPath, [serverEntry], {
    cwd: workspace,
    env: { ...process.env, PORT: String(port), CASE_STORAGE_ROOT: storage, KINGLEX_DATA_ROOT: path.join(storage, 'kinglex'), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await waitForServer();
  browser = await chromium.launchPersistentContext(profile, {
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
    viewport: { width: 1440, height: 1000 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(15000);

  await page.route('**/api/scan/local-cases', async route => {
    await route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: `event: done\ndata: ${JSON.stringify({ summary: scanSummary })}\n\n` });
  });
  await page.route('**/api/scan/incremental/status', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(incrementalStatus) });
  });
  await page.route('**/api/scan/incremental/candidates', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [{ ...scannedCase, sourceRootPath: storage, discoveredAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] }) });
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await wait(1000);
  await capture(page, 'initial-page');
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  if (await start.count()) await start.click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();

  // 1) 普通添加案件窗口的临时扫描候选：关闭后再次打开必须清空。
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '导入已有卷宗' }).click();
  await page.getByRole('button', { name: '一键 AI 扫描' }).click();
  await page.getByText('隔离扫描候选案', { exact: true }).waitFor();
  await capture(page, 'scan-candidate-before-close');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '导入已有卷宗' }).click();
  assert.equal(await page.getByText('隔离扫描候选案', { exact: true }).count(), 0, '关闭后重开不得残留旧扫描候选');
  await capture(page, 'scan-candidate-cleared-after-reopen');
  await page.getByRole('button', { name: '关闭', exact: true }).click();

  // 2) 首页显式显示增量候选；点击后进入增量模式，不与普通添加案件混在一起。
  await page.getByRole('button', { name: /发现 1 个新增案件/ }).waitFor();
  await capture(page, 'home-incremental-badge');
  await page.getByRole('button', { name: /发现 1 个新增案件/ }).click();
  await page.getByRole('heading', { name: '新增案件检查' }).waitFor();
  await page.getByText('隔离扫描候选案', { exact: true }).waitFor();
  await capture(page, 'incremental-candidate-review');
  await page.getByRole('button', { name: '关闭', exact: true }).click();

  // 3) 待办可修改和删除，均需经界面确认，且不写入总控源文件。
  const caseResponse = await page.request.post(`${baseUrl}/api/cases`, {
    headers: apiHeaders,
    data: JSON.stringify({ caseName: '隔离界面待办案', causeOfAction: '服务合同纠纷' })
  });
  assert.equal(caseResponse.ok(), true, await caseResponse.text());
  const created = await caseResponse.json() as { profile: { caseId: string } };
  const deadlineResponse = await page.request.post(`${baseUrl}/api/cases/${created.profile.caseId}/deadlines`, {
    headers: apiHeaders,
    data: JSON.stringify({ eventType: '开庭', title: '待编辑开庭', eventDate: '2026-12-21', eventTime: '09:30', operationId: 'gui-duplicate-a' })
  });
  assert.equal(deadlineResponse.ok(), true, await deadlineResponse.text());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '进入案件 隔离界面待办案' }).click();
  await page.getByRole('button', { name: '修改 待编辑开庭' }).click();
  await page.getByRole('heading', { name: '修改待办事项' }).waitFor();
  await page.getByLabel('待办名称').fill('律师已修改开庭');
  await page.getByRole('button', { name: '保存修改' }).click();
  await page.getByRole('button', { name: '修改 律师已修改开庭' }).waitFor();
  await capture(page, 'deadline-edited');
  const deleteRoute = '**/api/deadlines/*';
  let simulatedDeleteError: 404 | 409 | undefined = 404;
  await page.route(deleteRoute, async (route) => {
    if (route.request().method() === 'DELETE' && simulatedDeleteError) {
      await route.fulfill({ status: simulatedDeleteError, json: { error: simulatedDeleteError === 404 ? 'API route not found' : '该待办已变更' } });
    } else {
      await route.continue();
    }
  });
  await page.getByRole('button', { name: '修改 律师已修改开庭' }).click();
  const confirmDelete = async () => {
    await page.getByRole('button', { name: '删除待办', exact: true }).click();
    await page.getByRole('button', { name: '再次点击确认删除' }).click();
  };
  await confirmDelete();
  await page.getByText('当前工作台后端版本不支持删除待办。', { exact: false }).waitFor();
  simulatedDeleteError = 409;
  await confirmDelete();
  await page.getByText('此待办已变更，请刷新清单并重新核对后再操作。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '刷新待办清单', exact: true }).click();
  await page.getByRole('button', { name: '修改 律师已修改开庭' }).click();
  simulatedDeleteError = undefined;
  await page.route(`**/api/cases/${created.profile.caseId}/deadlines?*`, async (route) => {
    await route.fulfill({ status: 503, json: { error: '隔离测试模拟清单刷新失败' } });
  });
  await confirmDelete();
  await page.getByText('待办清单刷新失败', { exact: false }).waitFor();
  await page.unroute(`**/api/cases/${created.profile.caseId}/deadlines?*`);
  await page.unroute(deleteRoute);
  await page.getByText('律师已修改开庭', { exact: true }).waitFor({ state: 'detached' });
  const remaining = await page.request.get(`${baseUrl}/api/cases/${created.profile.caseId}/deadlines`, { headers: apiHeaders });
  assert.equal((await remaining.json() as { deadlines: unknown[] }).deadlines.length, 0);
  await capture(page, 'deadline-deleted');

  // 4) 文件夹候选按创建/添加时间倒序，最新目录排第一。
  fs.mkdirSync(path.join(storage, '较早添加目录'));
  await wait(40);
  fs.mkdirSync(path.join(storage, '最新添加目录'));
  const browse = await page.request.post(`${baseUrl}/api/scan/folders`, {
    headers: apiHeaders,
    data: JSON.stringify({ directory: storage })
  });
  assert.equal(browse.ok(), true, await browse.text());
  const folderNames = (await browse.json() as { folders: Array<{ name: string; addedAt: string | null }> }).folders.map(item => item.name);
  assert.equal(folderNames[0], '最新添加目录', `最新目录应排第一，实际顺序：${folderNames.join(' / ')}`);
  assert.ok(folderNames.indexOf('最新添加目录') < folderNames.indexOf('较早添加目录'));
  await capture(page, 'folder-picker-sorted');

  console.log(JSON.stringify({ ok: true, port, screenshots: screenshots.length, output, tests: ['候选关闭清空', '增量候选入口', '待办修改删除', '文件夹最新在前'] }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  if (server && !server.killed) {
    server.kill('SIGTERM');
    await Promise.race([new Promise(resolve => server?.once('exit', resolve)), wait(3000)]);
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
  }
}
