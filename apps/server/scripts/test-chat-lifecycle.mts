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

const port = 4700 + Math.floor(Math.random() * 300);
const baseUrl = `http://127.0.0.1:${port}`;
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-lifecycle-browser-'));
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-lifecycle-private-'));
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
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`隔离服务未启动：${serverLog.slice(-1200)}`);
}

async function apiPost<T>(page: Page, apiPath: string, body: unknown): Promise<{ status: number; data: T }> {
  const res = await page.request.fetch(`${baseUrl}${apiPath}`, { method: 'POST', headers: apiHeaders, data: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status(), data: (text ? JSON.parse(text) : {}) as T };
}

async function openHistoryAndSelect(page: Page, title: string, threadId: string): Promise<void> {
  const responsePromise = page.waitForResponse((response) => {
    if (!response.url().includes('/messages?')) return false;
    return new URL(response.url()).searchParams.get('threadId') === threadId;
  }, { timeout: 15000 });
  await page.getByRole('button', { name: /历史 \(\d+\)/ }).click();
  await page.getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).click();
  await responsePromise;
}

async function clickHistoryAndSelect(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: /历史 \(\d+\)/ }).click();
  await page.getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).click();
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
  const pageErrors: string[] = [];
  let lastChatThreadId = '';
  page.on('request', (request) => {
    if (!request.url().endsWith('/chat')) return;
    try {
      const payload = request.postDataJSON() as { threadId?: string };
      lastChatThreadId = payload.threadId || 'default';
    } catch { /* ignore non-JSON requests */ }
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.setDefaultTimeout(15000);

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '开始使用', exact: true }).click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();

  const caseRes = await apiPost<{ profile: { caseId: string; caseName: string } }>(page, '/api/cases', {
    operationId: 'chat-lifecycle-case', caseName: '线程生命周期合成案', causeOfAction: '测试合同纠纷', stage: '一审', businessCategory: 'civil'
  });
  assert.equal(caseRes.status, 200);
  const caseId = caseRes.data.profile.caseId;
  const threadARes = await apiPost<{ thread: { id: string } }>(page, `/api/cases/${caseId}/chat/threads`, { channel: 'assistant', title: '线程 A' });
  const threadBRes = await apiPost<{ thread: { id: string } }>(page, `/api/cases/${caseId}/chat/threads`, { channel: 'assistant', title: '线程 B' });
  assert.equal(threadARes.status, 200);
  assert.equal(threadBRes.status, 200);
  const threadA = threadARes.data.thread.id;
  const threadB = threadBRes.data.thread.id;

  let chatMode: 'done' | 'hold' = 'done';
  await page.route(`**/api/cases/${caseId}/route-command`, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'assistant', skillId: 'case-qa' }) });
  });
  const registerChatMock = async () => {
    await page.route(`**/api/cases/${caseId}/chat`, async (route) => {
    if (chatMode === 'hold') {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await route.continue();
      return;
    }
    const payload = route.request().postDataJSON() as { threadId?: string; message?: string };
    const threadId = payload.threadId || 'default';
    const assistantMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      caseId,
      channel: payload.threadId ? 'assistant' : 'todos_logs',
      threadId,
      role: 'assistant',
      content: `${payload.message || '测试'} · 回答`,
      createdAt: new Date().toISOString()
    };
    const taskId = `task_${Date.now()}`;
    const body = [
      `event: start\ndata: ${JSON.stringify({ taskId, caseId })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ message: assistantMessage, taskId })}\n\n`
    ].join('');
    await route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body });
    });
  };

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: `进入案件 ${caseRes.data.profile.caseName}`, exact: true }).click();
  await page.getByRole('tab', { name: '办案', exact: true }).waitFor();

  const sendAssistant = async (text: string, doneText: string) => {
    const input = page.getByRole('textbox', { name: '直接说出要办理的事项', exact: true });
    await input.fill(text);
    const responsePromise = page.waitForResponse((response) => response.url().endsWith('/chat'), { timeout: 45000 });
    await input.press('Enter');
    await responsePromise;
    try {
      await page.getByRole('main').getByText(doneText, { exact: false }).waitFor();
    } catch (error) {
      await page.screenshot({ path: '/tmp/chat-lifecycle-failure.png', fullPage: true });
      const allMessages = await page.request.get(`${baseUrl}/api/cases/${caseId}/messages?channel=assistant`);
      console.error('当前全部消息 API：', await allMessages.text());
      console.error('页面异常：', pageErrors);
      console.error('当前合成页面文本：\n' + (await page.locator('body').innerText()).slice(0, 12000));
      throw error;
    }
  };

  await openHistoryAndSelect(page, '线程 A', threadA);
  await sendAssistant('A 的用户消息', 'A 的用户消息');
  await openHistoryAndSelect(page, '线程 B', threadB);
  await sendAssistant('B 的用户消息', 'B 的用户消息');
  await registerChatMock();

  // 流式期间历史与菜单必须锁定；取消失败不得伪成功，第二次可成功。
  chatMode = 'hold';
  const streamInput = page.getByRole('textbox', { name: '直接说出要办理的事项', exact: true });
  await streamInput.fill('流式锁测试');
  await streamInput.press('Enter');
  try {
    await page.getByRole('button', { name: '停止', exact: true }).waitFor();
  } catch (error) {
    await page.screenshot({ path: '/tmp/chat-lifecycle-stream-failure.png', fullPage: true });
    console.error('流式启动失败页面：\n' + (await page.locator('body').innerText()).slice(0, 12000));
    throw error;
  }
  assert.equal(await page.getByRole('button', { name: /历史 \(\d+\)/ }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '对话操作菜单', exact: true }).isDisabled(), true);

  await page.route('**/api/tasks/task_*/cancel', async (route) => {
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '模拟停止失败' }) });
  });
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await page.getByText(/停止未被确认|模拟停止失败/).first().waitFor();
  assert.equal(await page.getByText('已取消', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '停止', exact: true }).isEnabled(), true);

  await page.unroute('**/api/tasks/task_*/cancel');
  await page.route('**/api/tasks/task_*/cancel', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, status: 'cancelling' }) });
  });
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await page.getByText('已取消', { exact: true }).waitFor();

  // 已完成的终态任务不得被改报为“已取消”。
  await page.route(`**/api/cases/${caseId}/chat`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await route.continue();
  });
  await streamInput.fill('终态停止测试');
  const terminalResponse = page.waitForResponse((response) => response.url().endsWith('/chat'), { timeout: 15000 });
  await streamInput.press('Enter');
  await terminalResponse;
  await page.getByRole('button', { name: '停止', exact: true }).waitFor();
  await page.unroute('**/api/tasks/task_*/cancel');
  await page.route('**/api/tasks/task_*/cancel', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, status: 'done', message: '任务已经结束' }) });
  });
  await page.getByRole('button', { name: '停止', exact: true }).click();
  try {
    await page.getByText(/任务已经结束，不得将其改报为本次取消成功/).waitFor();
  } catch (error) {
    console.error('终态停止页面：\n' + (await page.locator('body').innerText()).slice(0, 12000));
    throw error;
  }
  assert.equal(await page.getByText('已取消', { exact: true }).count(), 0);
  await page.unroute(`**/api/cases/${caseId}/chat`);
  await registerChatMock();

  // 普通历史加载逆序：A 慢、B 快，最终只能显示 B。
  await page.route(`**/api/cases/${caseId}/messages?*`, async (route) => {
    const url = new URL(route.request().url());
    const threadId = url.searchParams.get('threadId');
    await new Promise((resolve) => setTimeout(resolve, threadId === threadA ? 350 : threadId === threadB ? 20 : 0));
    await route.continue();
  });
  await clickHistoryAndSelect(page, '线程 A');
  await clickHistoryAndSelect(page, '线程 B');
  await page.getByText('B 的用户消息', { exact: false }).waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.getByText('A 的用户消息', { exact: false }).count(), 0);

  await openHistoryAndSelect(page, '线程 A', threadA);
  await page.unroute(`**/api/cases/${caseId}/messages?*`);
  await page.route(`**/api/cases/${caseId}/messages?*`, async (route) => {
    const url = new URL(route.request().url());
    const threadId = url.searchParams.get('threadId');
    await new Promise((resolve) => setTimeout(resolve, threadId === threadB ? 450 : 0));
    await route.continue();
  });
  await clickHistoryAndSelect(page, '线程 B');
  await sendAssistant('B 最新线程请求校验', 'B 最新线程请求校验');
  assert.equal(lastChatThreadId, threadB);

  // 全局收件提交后，当前线程仍只显示自己的消息，不并入另一线程。
  const stagedItem = {
    intakeId: 'ui_lifecycle_intake',
    originalFileName: '合成证据.txt',
    ext: '.txt', sizeBytes: 12, pageCount: 1,
    extractedCaseNumber: '', extractedCourt: '', extractedParties: [], extractedCauseOfAction: '',
    docType: '其他', docDate: '', summary: '合成材料',
    suggestedFileName: '合成证据.txt', matchedCaseId: caseId, matchedCaseName: caseRes.data.profile.caseName,
    matchConfidence: 1, matchReason: '隔离测试指定', matchMethod: 'manual',
    targetFolderPath: '04_法院程序文件', status: 'staged'
  };
  await page.route('**/api/intake/analyze', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [stagedItem] }) });
  });
  await page.route('**/api/intake/staged', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [stagedItem], todoAddedIds: [] }) });
  });
  await page.route('**/api/intake/commit', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [{ intakeId: stagedItem.intakeId, ok: true, caseId, docId: 'doc_lifecycle', fileName: stagedItem.suggestedFileName }] }) });
  });
  await page.getByRole('button', { name: '收材料', exact: true }).click();
  await page.locator('input[type="file"]').first().setInputFiles({ name: '合成证据.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await page.getByRole('button', { name: '开始分析 1 份材料', exact: true }).click();
  await page.getByRole('button', { name: '确认归档', exact: true }).click();
  await page.getByText(/已归档 1 份材料/).waitFor();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await page.getByText('B 的用户消息', { exact: false }).count(), 1);
  assert.equal(await page.getByText('A 的用户消息', { exact: false }).count(), 0);

  // 待办切页签后必须恢复输入，不因 localRefresh 误 abort。
  chatMode = 'hold';
  await page.getByRole('tab', { name: '待办事项', exact: true }).click();
  const todoInput = page.locator('section[aria-label="本案待办 AI 副驾驶"] input');
  await todoInput.fill('待办流式恢复测试');
  await todoInput.press('Enter');
  await page.getByTestId('todos-logs-ai-thinking').waitFor();
  await page.getByRole('tab', { name: '办案日志', exact: true }).click();
  await page.getByRole('tab', { name: '待办事项', exact: true }).click();
  assert.equal(await todoInput.isEnabled(), true);

  // 日志页切页签后同样恢复；重命名期间切线程必须取消编辑而非改错对象。
  await page.getByRole('tab', { name: '办案日志', exact: true }).click();
  const logInput = page.locator('textarea[placeholder*="批量整理、润色或合并本案日志"]');
  await logInput.fill('日志流式恢复测试');
  await logInput.press('Enter');
  await page.getByTestId('todos-logs-ai-thinking').waitFor();
  await page.getByRole('tab', { name: '待办事项', exact: true }).click();
  await page.getByRole('tab', { name: '办案日志', exact: true }).click();
  assert.equal(await logInput.isEnabled(), true);

  chatMode = 'done';
  await page.getByRole('tab', { name: '办案', exact: true }).click();
  await page.getByRole('button', { name: '对话操作菜单', exact: true }).click();
  await page.getByRole('button', { name: '重命名对话', exact: true }).click();
  await page.getByRole('textbox', { name: '新对话标题', exact: true }).fill('不应错投的标题');
  await openHistoryAndSelect(page, '线程 A', threadA);
  await page.getByRole('textbox', { name: '新对话标题', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('textbox', { name: '新对话标题', exact: true }).count(), 0);

  assert.deepEqual(pageErrors, []);
  console.log('PASS: 流式历史锁、取消失败/重试、历史逆序、全局收件隔离、切页签恢复及重命名切换均通过');
}

try {
  await run();
} finally {
  if (browser) await browser.close();
  if (server) server.kill('SIGTERM');
}
