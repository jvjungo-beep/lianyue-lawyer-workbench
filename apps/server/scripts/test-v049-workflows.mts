import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { PDFDocument } from 'pdf-lib';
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
const firstLog = '甲乙模拟买卖合同案今天已和委托人确认补证。';
const secondLog = '丙丁模拟劳动案今天已核对仲裁材料。';
const unresolved = '今天还给一位客户回了电话。';
const dailyText = [firstLog, secondLog, unresolved].join('\n');
let modelCalls = 0;
let modelInput = '';
let skillLoaded = false;
const model = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const data = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
  modelCalls += 1;
  modelInput = data.messages.find((message) => message.role === 'user')?.content || '';
  skillLoaded = data.messages.some((message) => message.role === 'system' && message.content.includes('归属依据'));
  const items = [
    { content: `${firstLog}\n`, reference: '甲乙模拟买卖合同案' },
    { content: `${secondLog}\n`, reference: '丙丁模拟劳动案' },
    { content: unresolved, reference: null }
  ];
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] }));
});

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
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  const modelAddress = model.address();
  assert.ok(modelAddress && typeof modelAddress === 'object');
  const modelBase = `http://127.0.0.1:${modelAddress.port}`;
  fs.writeFileSync(path.join(storage, '.litigation-harness-settings.json'), JSON.stringify({
    chatProvider: 'openai-compatible', chatBaseUrl: `${modelBase}/v1`, chatModel: 'isolated-test', chatApiKey: '',
    allowCloudModels: true, mineruApiKey: 'isolated-test', mineruBaseUrl: modelBase, mineruMcpUrl: `${modelBase}/ocr`
  }), { mode: 0o600 });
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

  // 5) 单案先显示四项详情，日志可展开、保存并刷新回读。
  const firstCaseRes = await page.request.post(`${baseUrl}/api/cases`, {
    headers: apiHeaders,
    data: { caseName: '甲乙模拟买卖合同案', court: '模拟仲裁委员会', ourParties: [{ name: '测试委托甲', aliases: ['测试甲'] }], opponentParties: [{ name: '测试对方乙', aliases: [] }] }
  });
  assert.equal(firstCaseRes.ok(), true, await firstCaseRes.text());
  const firstCase = await firstCaseRes.json() as { profile: { caseId: string }; rootPath: string };
  const secondCaseRes = await page.request.post(`${baseUrl}/api/cases`, { headers: apiHeaders, data: { caseName: '丙丁模拟劳动案' } });
  assert.equal(secondCaseRes.ok(), true, await secondCaseRes.text());
  const secondCase = await secondCaseRes.json() as { profile: { caseId: string } };
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const pdfBytes = await pdf.save();
  const selectedFolder = '选择此目录';
  const otherFolder = '选择此目录-旁支';
  for (const folder of [selectedFolder, otherFolder]) fs.mkdirSync(path.join(firstCase.rootPath, folder));
  for (const rel of [`${selectedFolder}/本次识别.pdf`, `${selectedFolder}/本次不识别.pdf`, `${otherFolder}/范围外.pdf`]) {
    fs.writeFileSync(path.join(firstCase.rootPath, rel), pdfBytes);
  }
  const profileUrl = `${baseUrl}/api/cases/${firstCase.profile.caseId}/profile`;
  const invalidDate = await page.request.patch(profileUrl, { headers: apiHeaders, data: { closedDate: '2026-02-30' } });
  assert.equal(invalidDate.status(), 400);
  await page.goto(baseUrl);
  const ocrRequests: string[] = [];
  page.on('request', (request) => { if (request.url().includes('/ocr/status')) ocrRequests.push(request.url()); });
  await page.getByRole('button', { name: '进入案件 甲乙模拟买卖合同案' }).click();
  const details = page.locator('#case-info');
  assert.ok(await details.evaluate((node) => (node as HTMLDetailsElement).open));
  for (const label of ['测试委托甲', '测试对方乙', '模拟仲裁委员会', '结案时间', '未填写']) await details.getByText(label, { exact: true }).first().waitFor();
  await details.getByText('编辑案件资料与状态').click();
  await page.getByLabel('结案时间', { exact: true }).fill('2026-11-29');
  await page.getByRole('button', { name: '保存并同步摘要' }).click();
  await details.getByText('2026-11-29', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'PDF转MD', exact: true }).count(), 0);
  assert.equal(ocrRequests.length, 0);
  const caseLogs = page.locator('#case-logs');
  assert.equal(await caseLogs.evaluate((node) => (node as HTMLDetailsElement).open), false);
  await page.getByRole('button', { name: '办案日志', exact: true }).click();
  await caseLogs.getByLabel('办案记录内容').fill('在单案记录了证据整理。');
  await caseLogs.getByRole('button', { name: '保存办案日志' }).click();
  await caseLogs.getByText('在单案记录了证据整理。', { exact: true }).waitFor();
  await capture(page, 'v050-case-detail-and-logs');

  // 6) 选目录后才出现 OCR 入口，选择框仅出现目录内文件，运行请求带明确选择。
  await page.getByRole('button', { name: selectedFolder, exact: true }).click();
  await page.getByRole('button', { name: 'PDF转MD', exact: true }).click();
  const ocr = page.getByRole('dialog', { name: /PDF 转 Markdown/ });
  const chosen = `${selectedFolder}/本次识别.pdf`;
  await ocr.getByRole('checkbox', { name: chosen, exact: true }).waitFor();
  assert.equal(await ocr.getByText('范围外.pdf', { exact: false }).count(), 0);
  assert.equal(await ocr.getByRole('button', { name: '转换选中 PDF（0 份）' }).isDisabled(), true);
  let runRequest: unknown;
  await page.route('**/api/cases/*/ocr/run', async (route) => {
    runRequest = route.request().postDataJSON();
    const response = await page.request.get(`${baseUrl}/api/cases/${firstCase.profile.caseId}/ocr/status?folderRelPath=${encodeURIComponent(selectedFolder)}`, { headers: apiHeaders });
    const summary = await response.json();
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `event: done\ndata: ${JSON.stringify({ summary, run: null, message: '隔离测试已收到 OCR 选择' })}\n\n` });
  });
  await ocr.getByRole('checkbox', { name: chosen, exact: true }).check();
  await capture(page, 'v050-ocr-selection');
  await ocr.getByRole('button', { name: '转换选中 PDF（1 份）' }).click();
  await ocr.getByText('隔离测试已收到 OCR 选择').waitFor();
  assert.deepEqual(runRequest, { folderRelPath: selectedFolder, selectedPaths: [chosen], retryFailed: false });
  assert.ok(ocrRequests.every((url) => new URL(url).searchParams.get('folderRelPath') === selectedFolder));

  // 7) 首页通过实际后端加载独立 skill，模拟模型拆出两案，歧义记录刷新后可选案。
  await page.goto(baseUrl);
  const daily = page.getByRole('region', { name: '记录日志' });
  await daily.getByLabel('今天做了什么').fill(dailyText);
  await daily.getByRole('button', { name: '识别并记录' }).click();
  await daily.getByText('已归档 2 条，1 条需选择案件').waitFor();
  assert.equal(modelCalls, 1);
  assert.equal(modelInput, dailyText);
  assert.equal(skillLoaded, true);
  await page.reload();
  await daily.getByText('这条记录归到哪个案件？').waitFor();
  await daily.getByRole('combobox').fill('丙丁模拟劳动案');
  await daily.getByRole('button', { name: '丙丁模拟劳动案' }).click();
  await daily.getByRole('button', { name: '归入此案' }).click();
  await daily.getByText('已归入所选案件。').waitFor();
  const readLog = async (caseId: string) => {
    const response = await page.request.get(`${baseUrl}/api/cases/${caseId}/logs`, { headers: apiHeaders });
    assert.equal(response.ok(), true, await response.text());
    return (await response.json() as { logs: Array<{ content: string }> }).logs.map((entry) => entry.content.trim());
  };
  assert.deepEqual(new Set(await readLog(firstCase.profile.caseId)), new Set([firstLog, '在单案记录了证据整理。']));
  assert.deepEqual(new Set(await readLog(secondCase.profile.caseId)), new Set([secondLog, unresolved]));
  await daily.getByText('今日已记录（4）').click();
  await capture(page, 'v050-daily-assignment');

  // 8) 两个月后的已登记庭期应出现在首页，点击直接定位到案内对应待办。
  const dashboardResponse = await page.request.get(`${baseUrl}/api/dashboard`);
  assert.equal(dashboardResponse.ok(), true, await dashboardResponse.text());
  const { today } = await dashboardResponse.json() as { today: string };
  const futureDate = new Date(`${today}T00:00:00Z`);
  futureDate.setUTCDate(futureDate.getUTCDate() + 60);
  const farHearing = await page.request.post(`${baseUrl}/api/cases/${firstCase.profile.caseId}/deadlines`, {
    headers: apiHeaders,
    data: { eventType: '开庭', title: '两个月后开庭', eventDate: futureDate.toISOString().slice(0, 10), eventTime: '09:30' }
  });
  assert.equal(farHearing.ok(), true, await farHearing.text());
  await page.reload({ waitUntil: 'domcontentloaded' });
  const future = page.locator('#future-deadlines');
  await future.getByRole('heading', { name: '未来事项' }).waitFor();
  const farHearingRow = future.getByRole('button', { name: /两个月后开庭/ });
  await farHearingRow.waitFor();
  assert.equal(await page.locator('#today-deadlines').getByText('两个月后开庭').count(), 0);
  await capture(page, 'future-hearing');
  await farHearingRow.click();
  await page.locator('#case-deadlines').getByText('两个月后开庭', { exact: true }).waitFor();

  console.log(JSON.stringify({ ok: true, port, screenshots: screenshots.length, output, tests: ['候选关闭清空', '增量候选入口', '待办修改删除', '文件夹最新在前', '案件详情和办案日志', '文件夹 OCR 勾选', '首页日志自动归档及歧义确认', '首页显示远期庭审并定位案内待办'] }, null, 2));
} finally {
  model.close();
  await browser?.close().catch(() => {});
  if (server && !server.killed) {
    server.kill('SIGTERM');
    await Promise.race([new Promise(resolve => server?.once('exit', resolve)), wait(3000)]);
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
  }
}
