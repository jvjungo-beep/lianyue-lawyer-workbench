import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from '../node_modules/playwright-core/index.mjs';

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
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(chromePath)) throw new Error(`未找到隔离测试 Chrome：${chromePath}`);

const port = 4300 + Math.floor(Math.random() * 500);
const baseUrl = `http://127.0.0.1:${port}`;
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'todos-logs-e2e-browser-'));
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'todos-logs-e2e-private-'));
const apiHeaders = {
  'Content-Type': 'application/json',
  'X-Litigation-Workbench': '1',
  'X-Litigation-Direct-User': '1'
};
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
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`隔离服务未启动：${serverLog.slice(-1200)}`);
}

async function apiPost<T>(page: Page, apiPath: string, body: unknown, headers = apiHeaders): Promise<{ status: number; data: T }> {
  const res = await page.request.fetch(`${baseUrl}${apiPath}`, {
    method: 'POST',
    headers,
    data: JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status(), data: (text ? JSON.parse(text) : {}) as T };
}

async function run(): Promise<void> {
  server = spawn(process.execPath, [serverEntry], {
    cwd: workspace,
    env: {
      ...process.env,
      PORT: String(port),
      CASE_STORAGE_ROOT: expectedRoot,
      KINGLEX_DATA_ROOT: privateRoot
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

  // 初始化署名字典与两个隔离案件
  const lawyerRes = await apiPost<{ id: string; name: string }>(page, '/api/lawyers', {
    name: '居君',
    phone: '13800000000',
    title: '律师',
    isDefault: true
  });
  assert.equal(lawyerRes.status, 200);
  const lawyer = lawyerRes.data;

  const caseARes = await apiPost<{ profile: { caseId: string; caseName: string } }>(page, '/api/cases', {
    caseName: '隔离测试案A-建工纠纷',
    caseNumber: '（2026）粤03民初9001号',
    court: '深圳中院',
    stage: '一审',
    ourPosition: 'plaintiff',
    templateKey: 'civil_first'
  });
  assert.equal(caseARes.status, 200);
  const caseA = caseARes.data.profile;

  const caseBRes = await apiPost<{ profile: { caseId: string; caseName: string } }>(page, '/api/cases', {
    caseName: '隔离测试案B-保密案件',
    caseNumber: '（2026）粤03民初9002号',
    court: '福田法院',
    stage: '一审',
    ourPosition: 'defendant',
    templateKey: 'civil_first'
  });
  assert.equal(caseBRes.status, 200);
  const caseB = caseBRes.data.profile;

  const dl1Res = await apiPost<{ deadline: { id: string; title: string } }>(page, `/api/cases/${caseA.caseId}/deadlines`, {
    eventType: '举证',
    title: '一审证据交换',
    eventDate: '2026-12-18',
    place: '第五法庭'
  });
  const dl1 = dl1Res.data.deadline;

  const dl2Res = await apiPost<{ deadline: { id: string; title: string } }>(page, `/api/cases/${caseA.caseId}/deadlines`, {
    eventType: '开庭',
    title: '一审开庭审理',
    eventDate: '2026-12-22',
    eventTime: '09:30'
  });
  const dl2 = dl2Res.data.deadline;

  const dlBRes = await apiPost<{ deadline: { id: string; title: string } }>(page, `/api/cases/${caseB.caseId}/deadlines`, {
    eventType: '开庭',
    title: '案B不可越权待办',
    eventDate: '2026-12-29'
  });
  const dlB = dlBRes.data.deadline;

  // 预设署名到 localStorage，并处理首次仓引导
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate((l) => {
    window.localStorage.setItem('litigation.work-author.v1', JSON.stringify({ id: l.id, name: l.name }));
  }, lawyer);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const onboardBtn = page.getByRole('button', { name: /^(开始使用|保留数据并继续)$/ });
  const mainBtn = page.getByRole('button', { name: '添加案件', exact: true });
  await onboardBtn.or(mainBtn).first().waitFor({ timeout: 20000 });
  if (await onboardBtn.count()) await onboardBtn.first().click();
  await mainBtn.waitFor({ timeout: 20000 });

  // 进入案件 A
  await page.getByText(caseA.caseName).first().click();
  await page.getByRole('tab', { name: '办案' }).waitFor({ state: 'visible' });
  const tabs = await page.getByRole('tab').allTextContents();
  assert.deepEqual(tabs, ['办案', '待办与日志', '案件资料']);

  // 验证「办案」页签发送后立即显示思考动画
  await page.route(`**/api/cases/${caseA.caseId}/route-command`, async (route) => {
    await new Promise((r) => setTimeout(r, 450));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ kind: 'assistant', skillId: 'case-qa' })
    });
  });
  await page.route(`**/api/cases/${caseA.caseId}/chat`, async (route) => {
    const postData = route.request().postDataJSON() as { channel?: string };
    if (postData?.channel === 'todos_logs') {
      // 模拟真实流式等待思考 + 触发后端删除审批卡
      await new Promise((r) => setTimeout(r, 500));
      const delRes = await fetch(`${baseUrl}/api/cases/${caseA.caseId}/todos-logs/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
        body: JSON.stringify({ deadlineIds: [dl2.id], reason: '测试删除确认' })
      });
      const delJson = await delRes.json() as { approvalId: string; items: Array<{ kind: 'deadline' | 'log'; id: string; title: string; date?: string }> };
      const assistantMsg = {
        id: `msg_mock_${Date.now()}`,
        caseId: caseA.caseId,
        channel: 'todos_logs',
        role: 'assistant',
        content: `已收到本案批量请求，删除「${dl2.title}」需二次确认（审批号 ${delJson.approvalId}）。`,
        metadata: {
          type: 'normal',
          pendingApprovals: [
            {
              approvalId: delJson.approvalId,
              tool: 'delete_case_todos_logs',
              summary: '共 1 项本案待删记录',
              items: delJson.items
            }
          ]
        },
        createdAt: new Date().toISOString()
      };
      const sseBody = [
        `event: start\ndata: ${JSON.stringify({ taskId: 'task_mock_tl', caseId: caseA.caseId })}\n\n`,
        `event: status\ndata: ${JSON.stringify({ message: '正在核对本案待办与日志…' })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ message: assistantMsg, taskId: 'task_mock_tl' })}\n\n`
      ].join('');
      await route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: sseBody });
      return;
    }

    const sseAssistant = [
      `event: start\ndata: ${JSON.stringify({ taskId: 'task_mock_asst', caseId: caseA.caseId })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ message: { id: 'm_asst', caseId: caseA.caseId, role: 'assistant', content: '已完成本案梳理。', createdAt: new Date().toISOString() }, taskId: 'task_mock_asst' })}\n\n`
    ].join('');
    await route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: sseAssistant });
  });

  const asstTab = page.getByRole('tab', { name: '办案' });
  await asstTab.click();
  const asstInput = page.getByLabel('直接说出要办理的事项');
  await asstInput.waitFor({ state: 'visible' });
  await asstInput.fill('梳理本案待办');
  await asstInput.press('Enter');
  await page.getByTestId('assistant-ai-thinking').waitFor({ state: 'visible', timeout: 2000 });
  const asstThinkingAttr = await page.getByTestId('assistant-ai-thinking').getAttribute('data-ai-thinking');
  assert.equal(asstThinkingAttr, 'true');

  // 切换到「待办与日志」合并页面
  await page.getByRole('tab', { name: '待办与日志' }).click();
  await page.getByTestId('todos-logs-ai-commander').waitFor({ state: 'visible' });
  const scopeText = await page.getByTestId('todos-logs-case-scope-badge').innerText();
  assert.match(scopeText, new RegExp(`仅限本案：${caseA.caseName}`));
  assert.match(scopeText, /禁止跨案/);

  // 验证左右双栏同时可见且左右并排不重叠
  const todoBox = await page.getByLabel('本案待办节点').boundingBox();
  const logBox = await page.getByLabel('本案办案日志').boundingBox();
  assert.ok(todoBox && logBox);
  assert.ok(todoBox.width > 300 && logBox.width > 300);
  assert.ok(todoBox.x + todoBox.width <= logBox.x + 12, '待办栏应在左，日志栏应在右，左右并排同时可见');

  // 验证模块化拖拉：把左栏 dl1 拖到右栏日志区
  const sourceCard = page.locator(`[data-deadline-id="${dl1.id}"]`);
  const dropZone = page.getByTestId('case-log-drop-zone');
  await sourceCard.waitFor({ state: 'visible' });
  await sourceCard.dragTo(dropZone);

  // 验证右侧生成源自待办的日志，且左侧原待办自动办结并标「已转日志」
  await page.getByText('源自待办').waitFor({ state: 'visible', timeout: 5000 });
  const logSectionText = await dropZone.innerText();
  assert.match(logSectionText, /一审证据交换/);
  const sourceCardText = await sourceCard.innerText();
  assert.match(sourceCardText, /已办结/);
  assert.match(sourceCardText, /已转日志/);

  // 原地编辑该条日志
  await page.getByRole('button', { name: /编辑日志/ }).first().click();
  const editBox = page.getByLabel('修改日志正文');
  await editBox.fill('已完成一审证据交换并提交补充目录');
  await page.getByRole('button', { name: '保存修改' }).click();
  await page.getByText('已完成一审证据交换并提交补充目录').waitFor({ state: 'visible' });

  // 二次确认删除该日志
  await page.getByRole('button', { name: /删除日志/ }).first().click();
  await page.getByText('确认删除这条工作日志？删除后不可自动恢复。').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '确认删除' }).click();
  await page.getByText('已完成一审证据交换并提交补充目录').waitFor({ state: 'hidden' });

  // 顶层 AI 主控对话框：发送指令，验证立刻显示思考动画，并随后弹出内联删除二次确认卡
  // 先拦截 listMessages(todos_logs) 在 onDone 时返回带 pendingApprovals 的持久消息（因为上面的 chat route 是 mock）
  let mockedApprovalPayload: unknown = null;
  await page.route(`**/api/cases/${caseA.caseId}/messages?channel=todos_logs`, async (route) => {
    if (mockedApprovalPayload) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ messages: [mockedApprovalPayload] })
      });
      return;
    }
    await route.continue();
  });

  // 同时先触发真实 409 审批单以便前端批准按钮真实落库执行
  const preApprovalRes = await apiPost<{ approvalId: string; items: Array<{ kind: 'deadline' | 'log'; id: string; title: string; date?: string }> }>(
    page,
    `/api/cases/${caseA.caseId}/todos-logs/delete`,
    { deadlineIds: [dl2.id], reason: 'E2E内联删除确认' },
    { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' }
  );
  assert.equal(preApprovalRes.status, 409);
  mockedApprovalPayload = {
    id: 'msg_mock_final',
    caseId: caseA.caseId,
    channel: 'todos_logs',
    role: 'assistant',
    content: `删除「${dl2.title}」已生成确认单 ${preApprovalRes.data.approvalId}，请点击确认。`,
    metadata: {
      type: 'normal',
      pendingApprovals: [
        {
          approvalId: preApprovalRes.data.approvalId,
          tool: 'delete_case_todos_logs',
          summary: '共 1 项本案待删记录',
          items: preApprovalRes.data.items
        }
      ]
    },
    createdAt: new Date().toISOString()
  };

  const tlInput = page.getByLabel('向本案待办与日志 AI 主控发送指令');
  await tlInput.fill('把开庭待办删掉');
  await tlInput.press('Enter');

  // 立刻可见 AI 思考动画
  await page.getByTestId('todos-logs-ai-thinking').waitFor({ state: 'visible', timeout: 2000 });
  assert.equal(await page.getByTestId('todos-logs-ai-thinking').getAttribute('data-ai-thinking'), 'true');

  // 完成后出现内联删除二次确认卡，点击确认删除后真实删掉 dl2
  const approvalCard = page.getByTestId(`inline-approval-${preApprovalRes.data.approvalId}`);
  await approvalCard.waitFor({ state: 'visible', timeout: 5000 });
  await approvalCard.getByRole('button', { name: '确认删除' }).click();
  await page.getByText('已确认并完成删除').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator(`[data-deadline-id="${dl2.id}"]`).waitFor({ state: 'hidden', timeout: 5000 });

  // 验证后端跨案硬拦截：案 A 无法批量操作案 B 的 dlB
  const crossRes = await apiPost<{ code?: string }>(page, `/api/cases/${caseA.caseId}/todos-logs/batch`, {
    operations: [{ op: 'complete_deadline', deadlineId: dlB.id }]
  });
  assert.equal(crossRes.status, 403);
  assert.equal(crossRes.data.code, 'CASE_SCOPE_VIOLATION');

  console.log('✅ 隔离浏览器端到端验收全部通过：双栏并行、模块化拖拉转日志、原地编辑与删除确认、AI思考动画、内联审批删除、跨案硬隔离');
}

try {
  await run();
} finally {
  await browser?.close().catch(() => {});
  if (server) {
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
  }
  fs.rmSync(browserProfile, { recursive: true, force: true });
  fs.rmSync(privateRoot, { recursive: true, force: true });
}
