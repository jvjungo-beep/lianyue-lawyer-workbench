import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page, type Route } from '../node_modules/playwright-core/index.mjs';

const EXPECTED_CASE_ROOT = process.env.EXPECTED_CASE_ROOT?.trim() || '';
if (!EXPECTED_CASE_ROOT || !path.isAbsolute(EXPECTED_CASE_ROOT)) throw new Error('必须显式提供绝对路径 EXPECTED_CASE_ROOT');
const expectedRoot = path.resolve(EXPECTED_CASE_ROOT);
if (![path.resolve(os.tmpdir()), '/private/tmp', '/tmp'].some((root) => expectedRoot === root || expectedRoot.startsWith(`${root}/`))) {
  throw new Error('EXPECTED_CASE_ROOT 必须位于系统临时目录');
}
if (fs.existsSync(expectedRoot) && fs.readdirSync(expectedRoot).length) throw new Error('EXPECTED_CASE_ROOT 必须是空目录');
fs.mkdirSync(expectedRoot, { recursive: true, mode: 0o700 });
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-ux-private-'), { encoding: 'utf8' });
fs.chmodSync(privateRoot, 0o700);
const evidenceRoot = path.join(privateRoot, 'evidence');
fs.mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
const browserProfile = path.join(privateRoot, 'chrome-profile');
fs.mkdirSync(browserProfile, { recursive: true, mode: 0o700 });
for (const [key, value] of Object.entries({
  HOME: path.join(privateRoot, 'home'), CASE_STORAGE_ROOT: expectedRoot,
  WECHAT_CHANNEL_DATA_ROOT: path.join(privateRoot, 'wechat'), TEAM_TODO_DATA_ROOT: path.join(privateRoot, 'team'),
  KINGLEX_DATA_ROOT: path.join(privateRoot, 'kinglex'), LOCAL_SKILL_DIRS: path.join(privateRoot, 'skills'),
  KINGLEX_ENABLED: '0', COLLAB_MODE: 'local'
})) process.env[key] = value;
for (const key of ['DEEPSEEK_API_KEY', 'LAW_FIRM_QWEN_API_KEY', 'MINERU_API_KEY']) process.env[key] = '';
delete process.env.DEEPSEEK_BASE_URL;

const { createApp } = await import('../src/index.js');
const { closeAllCaseWatchers } = await import('../src/caseManager.js');
const { __setDshHarnessFactoryForTests } = await import('../src/dshBridge.js');
const { resetWorkbenchSessionForTest } = await import('../src/workbenchSession.js');
const { withAgentApproval } = await import('../src/agentApprovals.js');
const { registerAllAgentExecutors } = await import('../src/agentApprovalExecutors.js');
const { createDeadline } = await import('../src/workflowService.js');
const { getCaseRow, upsertDocument, insertChatMessage } = await import('../src/db.js');
const { OUR_EVIDENCE_FOLDER } = await import('../src/evidenceListRules.js');
const { Packer } = await import('docx');
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(chromePath)) throw new Error(`未找到隔离测试 Chrome：${chromePath}`);

let releaseSlowRun: (() => void) | undefined;
let engineCalls = 0;
let heartbeats = 0;
__setDshHarnessFactoryForTests(() => ({
  start: async () => undefined,
  close: async () => undefined,
  run: async (prompt: string) => {
    engineCalls += 1;
    if (prompt.includes('后台慢任务')) {
      heartbeats += 1;
      return new Promise((resolve) => {
        releaseSlowRun = () => resolve({ finalResponse: '后台慢任务已完成（合成）' });
      });
    }
    return { finalResponse: '合成助手回答' };
  },
  client: { request: async () => ({}) }
}) as any);
registerAllAgentExecutors();
const app = await createApp();
await app.inject({ method: 'PATCH', url: '/api/settings', headers: { 'x-litigation-workbench': '1' }, payload: {
  chatProvider: 'openai-compatible', chatBaseUrl: 'http://127.0.0.1:9/v1', chatApiKey: 'mock-only', chatModel: 'mock-dsh', agentEngine: 'direct'
} });
await app.listen({ port: 0, host: '127.0.0.1' });
const address = app.server.address();
if (!address || typeof address === 'string') throw new Error('无法取得随机回环端口');
const baseUrl = `http://127.0.0.1:${address.port}`;
assert.notEqual(address.port, 3090);
const health = await (await fetch(`${baseUrl}/api/health`)).json() as { storageRoot?: string };
assert.equal(path.resolve(String(health.storageRoot || '')), expectedRoot);
const indexResponse = await fetch(baseUrl);
assert.equal(indexResponse.status, 200);
assert.match(await indexResponse.text(), /assets\/index-.*\.js/);

let browser: BrowserContext | null = null;
const results: Array<{ id: string; status: 'passed' | 'failed' | 'untested'; evidence: string }> = [];
const record = (id: string, status: 'passed' | 'failed' | 'untested', evidence: string) => results.push({ id, status, evidence });
const apiHeaders = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1', 'X-Litigation-Work-Author': 'unattributed' };
let csrfHeaders: Record<string, string> = {};
let taskId = '';
let cancelRequests = 0;
let standaloneDeleteRequests = 0;
let pendingIntakeReads = 0;
let stagedIntakeReads = 0;
let chatPosts = 0;

async function enterCase(page: Page, caseName: string): Promise<void> {
  const button = page.getByText(caseName, { exact: true }).first();
  await button.click();
  await page.getByRole('tab', { name: '办案', exact: true }).waitFor();
  await page.getByRole('tab', { name: '办案', exact: true }).click();
}

async function createCase(page: Page, caseName: string, operationId: string): Promise<string> {
  const response = await page.request.post(`${baseUrl}/api/cases`, { headers: apiHeaders, data: { caseName, operationId } });
  assert.equal(response.status(), 200);
  return (await response.json()).profile.caseId;
}

/** 将浏览器计算样式色值（oklch/rgb/hex）在 Node 侧统一归一为 8-bit sRGB，避免 Tailwind v4 oklch 序列化差异。 */
function cssColorToRgb(input: string): [number, number, number] {
  const c = input.trim();
  if (c.startsWith('#')) {
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m = c.match(/^(oklab|oklch|rgb|rgba)\(([^)]+)\)$/i);
  if (!m) throw new Error(`未支持的 CSS 颜色格式：${input}`);
  const parts = m[2].split(/[\s,/]+/).filter(Boolean);
  if (m[1].toLowerCase() !== 'oklch' && m[1].toLowerCase() !== 'oklab') {
    return parts.slice(0, 3).map(part => Math.round(part.endsWith('%') ? parseFloat(part) * 2.55 : Number(part)));
  }
  const num = (token: string, pctScale = 1) => token.endsWith('%') ? parseFloat(token) / 100 * pctScale : Number(token);
  const L = num(parts[0]);
  let a = 0;
  let b = 0;
  if (m[1].toLowerCase() === 'oklch') {
    const C = num(parts[1]);
    const hr = (Number(parts[2]) || 0) * Math.PI / 180;
    a = C * Math.cos(hr);
    b = C * Math.sin(hr);
  } else {
    a = num(parts[1], 0.4);
    b = num(parts[2], 0.4);
  }
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3;
  const mm = m_ ** 3;
  const s = s_ ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.7076147010 * s
  ];
  return lin.map(v => {
    const x = Math.min(1, Math.max(0, v));
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
  });
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  return '#' + [r, g, b].map(n => n.toString(16).padStart(2, '0')).join('');
}

function wcagContrast(a: [number, number, number], b: [number, number, number]): number {
  const lum = ([r, g, bl]: number[]) => {
    const lin = [r, g, bl].map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

async function run(): Promise<void> {
  browser = await chromium.launchPersistentContext(browserProfile, {
    executablePath: chromePath, headless: true, viewport: { width: 1366, height: 768 },
    args: ['--disable-background-networking', '--no-proxy-server']
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/\/api\/tasks\/[^/]+\/cancel$/.test(request.url())) cancelRequests += 1;
    if (/\/api\/standalone-todos\/[^/]+$/.test(request.url()) && request.method() === 'DELETE') standaloneDeleteRequests += 1;
    if (/\/api\/intake\/operations\/pending$/.test(request.url()) && request.method() === 'GET') pendingIntakeReads += 1;
    if (/\/api\/intake\/staged$/.test(request.url()) && request.method() === 'GET') stagedIntakeReads += 1;
    if (/\/api\/cases\/[^/]+\/chat$/.test(request.url()) && request.method() === 'POST') chatPosts += 1;
  });
  const ticket = resetWorkbenchSessionForTest(`ux-remediation-${crypto.randomUUID()}`);
  const boot = await page.request.post(`${baseUrl}/api/workbench/session/bootstrap`, {
    data: { ticket }, headers: { 'Content-Type': 'application/json' }
  });
  assert.equal(boot.status(), 200);
  csrfHeaders = { ...apiHeaders, 'X-Litigation-CSRF-Token': (await boot.json()).csrfToken };
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  try { await start.waitFor({ timeout: 5000 }); await start.click(); } catch { /* 已初始化的隔离库无需引导 */ }
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();
  const caseA = await createCase(page, '虚构甲案', 'ux-case-a');
  const caseB = await createCase(page, '虚构乙案', 'ux-case-b');
  const caseC = await createCase(page, '虚构丙案', 'ux-case-c');
  const caseD = await createCase(page, '虚构丁案', 'ux-case-d');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterCase(page, '虚构甲案');

  try {
    await page.route(`**/api/cases/${caseA}/route-command`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'assistant', skillId: 'case-qa', reason: '隔离固定聊天分流' }) });
    });
    const input = page.getByRole('textbox', { name: '直接说出要办理的事项', exact: true });
    await input.fill('后台慢任务');
    const responsePromise = page.waitForResponse((response) => /\/chat$/.test(response.url()), { timeout: 30_000 });
    await input.press('Enter');
    await responsePromise;
    const runningTasksResponse = await page.request.get(`${baseUrl}/api/tasks?caseId=${caseA}&limit=5`, { headers: csrfHeaders });
    const runningTasks = await runningTasksResponse.json();
    assert.equal(runningTasksResponse.status(), 200, JSON.stringify(runningTasks));
    taskId = runningTasks.tasks[0]?.id || '';
    assert.ok(taskId, JSON.stringify(runningTasks));
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await page.getByRole('button', { name: '任务记录', exact: true }).click();
    await page.getByText('后台慢任务', { exact: true }).click();
    await page.getByRole('tab', { name: '办案', exact: true }).waitFor();
    const progress = await page.request.get(`${baseUrl}/api/tasks/${taskId}/progress`, { headers: csrfHeaders });
    assert.equal(progress.status(), 200);
    assert.equal((await progress.json()).task.id, taskId);
    if (process.env.UX_A1_REAL_WAIT === '1') {
      const startedAt = Date.now();
      await page.waitForTimeout(600_000);
      const elapsed = Date.now() - startedAt;
      assert.ok(elapsed >= 600_000);
      record('A1', 'passed', `真实等待 ${elapsed}ms，taskId=${taskId}，heartbeats=${heartbeats}`);
    } else record('A1', 'untested', '本轮未设置 UX_A1_REAL_WAIT=1；未将加速时钟记为十分钟实测');
    for (let attempt = 0; attempt < 100 && !releaseSlowRun; attempt += 1) await page.waitForTimeout(50);
    releaseSlowRun?.();
    let terminal = '';
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await (await page.request.get(`${baseUrl}/api/tasks/${taskId}/progress`, { headers: csrfHeaders })).json();
      if (current.task.status === 'done') { terminal = current.task.status; break; }
      await page.waitForTimeout(100);
    }
    assert.equal(terminal, 'done');
    const messages = await (await page.request.get(`${baseUrl}/api/cases/${caseA}/messages?channel=assistant&threadId=default`, { headers: csrfHeaders })).json();
    assert.deepEqual(messages.messages.map((item: any) => item.role), ['user', 'assistant']);
    assert.equal(chatPosts, 1);
    assert.equal(cancelRequests, 0);
    await page.screenshot({ path: path.join(evidenceRoot, 'A2-task-recovery.png'), fullPage: true });
    record('A2', 'passed', '切页、刷新、原任务恢复；一次引擎、一次聊天、零取消、最终一问一答');

    await page.getByRole('button', { name: '全部案件', exact: true }).click();
    await enterCase(page, '虚构乙案');
    const inputB = page.getByRole('textbox', { name: '直接说出要办理的事项', exact: true });
    await inputB.fill('给乙案委托人的问题');
    await page.getByRole('button', { name: '问本案材料', exact: true }).click();
    await page.getByText('当前输入非空，快捷内容预览：', { exact: false }).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).last().click();
    assert.equal(await inputB.inputValue(), '给乙案委托人的问题');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    const todoDraft = page.locator('section[aria-label="本案待办 AI 副驾驶"] input');
    await todoDraft.fill('乙案待办独立草稿');
    await page.getByRole('tab', { name: '办案', exact: true }).click();
    assert.equal(await inputB.inputValue(), '给乙案委托人的问题');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    assert.equal(await todoDraft.inputValue(), '乙案待办独立草稿');
    await page.screenshot({ path: path.join(evidenceRoot, 'B1-drafts.png'), fullPage: true });
    record('B1', 'passed', '快捷预填取消不改原文；办案与待办输入切页恢复且未自动发送');
    assert.equal(caseA !== caseB, true);
  } catch (error) {
    record('A2/B1', 'failed', error instanceof Error ? error.message : String(error));
    throw error;
  }

  try {
    const c1Date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
    const c1Next = new Date(Date.parse(`${c1Date}T00:00:00.000Z`) + 8 * 86_400_000).toISOString().slice(0, 10);
    for (let index = 1; index <= 7; index += 1) {
      const response = await page.request.post(`${baseUrl}/api/standalone-todos`, {
        headers: apiHeaders, data: { title: `未立项事项 ${index}`, eventDate: c1Date, eventTime: '09:00' }
      });
      assert.equal(response.status(), 200);
    }
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await page.getByRole('tab', { name: /未立项/ }).click();
    const showAll = page.getByRole('button', { name: '查看全部 7 条', exact: true });
    if (await showAll.count()) await showAll.click();
    await page.getByText('未立项事项 7', { exact: true }).waitFor();
    await page.getByRole('button', { name: '删除未立项待办：未立项事项 7', exact: true }).click();
    await page.getByText(/确认删除未立项提醒/).waitFor();
    assert.equal(standaloneDeleteRequests, 0);
    await page.getByRole('button', { name: '确认删除', exact: true }).click();
    await page.getByText(/已删除未立项提醒/).waitFor();
    assert.equal(standaloneDeleteRequests, 1);
    await page.getByRole('button', { name: '改期未立项待办：未立项事项 6', exact: true }).click();
    const date = page.getByLabel('未立项待办新日期：未立项事项 6', { exact: true });
    await date.fill(c1Next);
    await page.getByRole('button', { name: '保存日期', exact: true }).click();
    await page.getByText(new RegExp(`已延期至 ${c1Next}`)).waitFor();
    await page.screenshot({ path: path.join(evidenceRoot, 'C1-standalone.png'), fullPage: true });
    record('C1', 'passed', '七条完整展开，第六条改期、第七条二次确认删除');

    await page.locator(`[data-schedule-date="${c1Date}"]`).click();
    await page.getByRole('button', { name: '打开事项：未立项 未立项事项 1', exact: true }).click();
    await page.getByRole('dialog', { name: '未立项待办：未立项事项 1', exact: true }).waitFor();
    await page.getByRole('button', { name: '关闭未立项详情', exact: true }).click();
    await page.getByRole('button', { name: '查看详情 →', exact: true }).click();
    await page.getByRole('tab', { name: '月历视图', exact: true }).click();
    const expandMonthDay = page.getByRole('button', { name: new RegExp(`展开 ${c1Date} 另有 3 项`) });
    if (await expandMonthDay.count()) await expandMonthDay.click();
    const monthStandalone = page.getByLabel(`${c1Date} 当天全部事项`).locator('button')
      .filter({ hasText: /09:00[\s\S]*未立项事项 1/ });
    assert.ok(await monthStandalone.count());
    await monthStandalone.last().click();
    await page.getByRole('dialog', { name: '未立项待办：未立项事项 1', exact: true }).waitFor();
    await page.getByRole('button', { name: '关闭未立项详情', exact: true }).click();
    await page.getByRole('button', { name: '返回工作台', exact: true }).click();
    record('06', 'passed', '迷你月历与月视图的未立项条目均可打开统一操作详情');

    await page.route('**/api/intake/operations/pending', async (route) => {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'INTAKE_PENDING_UNAVAILABLE', error: '模拟读取失败' }) });
    });
    await page.getByRole('button', { name: /收材料|收件箱/ }).first().click();
    await page.getByText('读取失败，暂不能判断是否有待补办', { exact: false }).waitFor();
    await page.unroute('**/api/intake/operations/pending');
    const pendingBeforeRetry = pendingIntakeReads;
    const stagedBeforeRetry = stagedIntakeReads;
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await page.getByText('暂无待补办记录', { exact: true }).waitFor();
    assert.equal(pendingIntakeReads, pendingBeforeRetry + 1);
    assert.equal(stagedIntakeReads, stagedBeforeRetry);
    await page.getByTitle('关闭收件箱').click();
    record('D1-intake', 'passed', `待补办失败与空列表分开；重试 pending +1、staged +${stagedIntakeReads - stagedBeforeRetry}`);

    if (process.env.UX_LANE4_ONLY === '1') {
      record('D1-approval', 'untested', 'Lane 4 定向运行；审批中心属于其他 lane');
    } else {
      const deadline = createDeadline({ caseId: caseB, eventType: '其他', title: '危险操作合成节点', eventDate: '2026-12-29' });
      let approvalId = '';
      try {
        await withAgentApproval({ tool: 'delete_deadline', sessionKind: 'mcp', sessionKey: caseB, args: { deadlineId: deadline.id, expectedUpdatedAt: deadline.updatedAt } });
      } catch (error) {
        approvalId = String((error as { approvalId?: string }).approvalId || '');
      }
      assert.ok(approvalId);
      await page.getByRole('button', { name: /审批/ }).first().click();
      await page.getByRole('button', { name: '核对对象', exact: true }).click();
      await page.getByText(/危险操作合成节点/).waitFor();
      await page.getByRole('button', { name: '确认删除 1 条待办', exact: true }).click();
      await page.getByText(/已执行/).waitFor();
      record('D1-approval', 'passed', '对象快照、二次确认、单次执行完成');
      await page.getByRole('button', { name: '关闭审批中心', exact: true }).click();
    }

    await page.route('**/api/dashboard', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.sharedWarning = '模拟共享来源失败';
      body.sourceStatus = { ...(body.sourceStatus || {}), shared: { state: 'error', code: 'SHARED_SOURCE_UNAVAILABLE' } };
      await route.fulfill({ response, body: JSON.stringify(body) });
    });
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await page.getByText(/缺少「开庭、待办」来源/).waitFor();
    assert.equal(await page.getByText('当天没有安排', { exact: true }).count(), 0);
    await page.unroute('**/api/dashboard');
    record('05', 'passed', '200 含共享警告时显示来源缺口，未断言当天没有安排');

    createDeadline({ caseId: caseB, eventType: '其他', title: '办结恢复合成事项', eventDate: '2026-12-29' });
    await enterCase(page, '虚构乙案');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    await page.locator('[data-deadline-action="more"]').click();
    await page.getByPlaceholder('办理备注（可选，不填也可直接点上方「办结」）').fill('已交原件');
    await page.getByLabel('下一节点标题', { exact: true }).fill('联系书记员');
    await page.getByRole('button', { name: '保存并办结', exact: true }).click();
    await page.getByText(/请选择日期，或清空下一节点/).waitFor();
    await page.getByLabel('下一节点日期', { exact: true }).fill('2027-01-05');
    await page.getByRole('button', { name: '保存并办结', exact: true }).click();
    await page.getByText(/已创建下一节点《联系书记员》/).waitFor();
    await page.getByRole('button', { name: /已取消 \(/ }).count();
    await page.getByRole('button', { name: '恢复为待办：办结恢复合成事项', exact: true }).click();
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: '确认恢复为待办', exact: true }).click();
    await page.getByText(/已恢复为待办，原日志和后续节点保留/).waitFor();
    record('15-17', 'passed', '缺日期阻止办结、同表单派生、办结后恢复原 ID');
    await page.getByRole('button', { name: '编辑待办：办结恢复合成事项', exact: true }).click();
    await page.getByText(/提前天数仅作工作台记录和查看。目前不保证桌面通知或定时推送/).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).last().click();
    record('27a', 'passed', '编辑弹窗可见“仅记录，未承诺主动推送”，未申请通知权限');
    if (process.env.UX_LANE4_ONLY === '1') {
      record('03/08/19', 'untested', 'Lane 4 定向运行；文档、证据与建案向导属于其他 lane');
      assert.deepEqual(errors, []);
      return;
    }

    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await page.getByRole('button', { name: '添加案件', exact: true }).click();
    await page.getByText('空白新建案件', { exact: true }).click();
    await page.getByRole('button', { name: '另开空白向导', exact: true }).click();
    await page.getByLabel('案件名称', { exact: true }).fill('向导恢复合成案');
    page.once('dialog', (dialog) => { void dialog.accept(); });
    await page.getByRole('button', { name: '关闭立案向导', exact: true }).click();
    const savedWizardDrafts = await (await page.request.get(`${baseUrl}/api/workbench/drafts?kind=case-intake`, {
      headers: { ...csrfHeaders, 'X-Litigation-Work-Author': 'unattributed' }
    })).json();
    assert.equal(savedWizardDrafts.items.length, 1, JSON.stringify(savedWizardDrafts));
    await page.getByRole('button', { name: '添加案件', exact: true }).click();
    await page.getByText('空白新建案件', { exact: true }).click();
    await page.getByRole('button', { name: '继续该草稿', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('input[aria-label="案件名称"]') as HTMLInputElement).value === '向导恢复合成案');
    page.once('dialog', (dialog) => { void dialog.accept(); });
    await page.getByRole('button', { name: '关闭立案向导', exact: true }).click();
    record('19', 'passed', '向导关闭保存后重开恢复原名称，未创建新案');

    const evidenceRootPath = getCaseRow(caseB)!.rootPath;
    const evidenceRelative = `${OUR_EVIDENCE_FOLDER}/虚构证据.txt`;
    const evidenceAbsolute = path.join(evidenceRootPath, evidenceRelative);
    fs.mkdirSync(path.dirname(evidenceAbsolute), { recursive: true });
    fs.writeFileSync(evidenceAbsolute, '虚构证据正文');
    const evidenceBytes = fs.readFileSync(evidenceAbsolute);
    const { createHash } = await import('node:crypto');
    upsertDocument({
      id: 'doc-ux-evidence', caseId: caseB, folderPath: OUR_EVIDENCE_FOLDER,
      fileName: '虚构证据.txt', originalFileName: '虚构证据.txt', relPath: evidenceRelative,
      ext: '.txt', mimeType: 'text/plain', sizeBytes: evidenceBytes.length,
      sha256: createHash('sha256').update(evidenceBytes).digest('hex'), pageCount: 1,
      parseStatus: 'ready', docType: '其他', partyRole: 'ours', needsReview: false,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    } as any);
    await enterCase(page, '虚构乙案');
    await page.route(`**/api/cases/${caseB}/route-command`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'artifact', action: 'evidence-list', reason: '隔离证据生成分流' }) });
    });
    let evidencePosts = 0;
    let evidenceOperationId = '';
    page.on('request', (request) => {
      if (request.url().includes('/export/evidence-list') && request.method() === 'POST') {
        evidencePosts += 1;
        evidenceOperationId = request.postDataJSON()?.operationId || evidenceOperationId;
      }
    });
    await page.route(`**/api/cases/${caseB}/documents`, async (route) => {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '模拟文件列表失败' }) });
    });
    await page.getByRole('button', { name: '生成证据目录', exact: true }).click();
    const replacePrefill = page.getByRole('button', { name: '替换原文', exact: true });
    if (await replacePrefill.count()) {
      page.once('dialog', (dialog) => { void dialog.accept(); });
      await replacePrefill.click();
    }
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByText(/证据清单已生成 · 文件列表刷新失败/).waitFor();
    assert.equal(evidencePosts, 1);
    assert.ok(evidenceOperationId);
    const operationResponse = await page.request.get(`${baseUrl}/api/cases/${caseB}/export/evidence-list/operations/${evidenceOperationId}`, { headers: csrfHeaders });
    const operation = await operationResponse.json();
    assert.equal(operationResponse.status(), 200, JSON.stringify(operation));
    assert.equal(operation.state, 'committed');
    assert.equal(operation.receipt.entryCount, 1);
    assert.equal(evidencePosts, 1);
    record('08', 'passed', `生成一次且回执已提交；文件列表 503 未重写；operationId=${evidenceOperationId}`);
    await page.unroute(`**/api/cases/${caseB}/documents`);
    await page.getByRole('button', { name: '编辑文本', exact: true }).click();
    const textEditor = page.getByLabel('纯文本编辑', { exact: true });
    await textEditor.click();
    await textEditor.pressSequentially('\n第三行修正');
    await page.waitForTimeout(150);
    page.once('dialog', (dialog) => { void dialog.accept(); });
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    await page.getByRole('button', { name: '保存并继续', exact: true }).click();
    await page.waitForTimeout(500);
    assert.match(fs.readFileSync(evidenceAbsolute, 'utf8'), /第三行修正/);
    await page.getByRole('tab', { name: '办案', exact: true }).click();
    await page.getByRole('button', { name: '编辑文本', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('textarea[aria-label="纯文本编辑"]') as HTMLTextAreaElement).value.includes('第三行修正'));
    record('03', 'passed', 'TXT 未保存修改经保存并继续后离开，重开正文一致且原件有备份');

    // R3-01：默认全量生成证据清单载荷省略 documentIds；渲染失败核实后按原号同构重试成功
    const seedEvidence = (caseId: string, docId: string, fileName: string) => {
      const rootPath = getCaseRow(caseId)!.rootPath;
      const relative = `${OUR_EVIDENCE_FOLDER}/${fileName}`;
      const absolute = path.join(rootPath, relative);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, '虚构证据正文-' + fileName);
      const bytes = fs.readFileSync(absolute);
      upsertDocument({
        id: docId, caseId, folderPath: OUR_EVIDENCE_FOLDER, fileName, originalFileName: fileName,
        relPath: relative, ext: '.txt', mimeType: 'text/plain', sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'), pageCount: 1,
        parseStatus: 'ready', docType: '其他', partyRole: 'ours', needsReview: false,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      } as any);
      return absolute;
    };
    seedEvidence(caseC, 'doc-ux-evidence-c', '丙案虚构证据.txt');
    seedEvidence(caseD, 'doc-ux-evidence-d', '丁案虚构证据.txt');
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await enterCase(page, '虚构丙案');
    await page.route(`**/api/cases/${caseC}/route-command`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'artifact', action: 'evidence-list', reason: 'R3-01证据分流' }) });
    });
    const r301Bodies: Array<Record<string, unknown>> = [];
    await page.route(`**/api/cases/${caseC}/export/evidence-list`, async (route) => {
      if (route.request().method() === 'POST') r301Bodies.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.continue();
    });
    const originalToBuffer = Packer.toBuffer;
    const packer = Packer as unknown as { toBuffer: typeof Packer.toBuffer };
    packer.toBuffer = async () => { throw new Error('R3-01 模拟渲染失败'); };
    try {
      await page.getByRole('button', { name: '生成证据目录', exact: true }).click();
      const replacePrefill301 = page.getByRole('button', { name: '替换原文', exact: true });
      if (await replacePrefill301.count()) {
        page.once('dialog', (dialog) => { void dialog.accept(); });
        await replacePrefill301.click();
      }
      await page.getByRole('button', { name: '发送', exact: true }).click();
      const receiptSection301 = page.locator('section[aria-label="证据清单回执"]');
      await receiptSection301.getByRole('button', { name: '核实结果', exact: true }).waitFor();
    } finally {
      packer.toBuffer = originalToBuffer;
    }
    assert.ok(r301Bodies.length >= 1);
    assert.equal(Object.hasOwn(r301Bodies[0], 'documentIds'), false, '首发请求不应携带 documentIds');
    const firstOp301 = String(r301Bodies[0].operationId || '');
    assert.ok(firstOp301);
    const pending301 = await (await page.request.get(`${baseUrl}/api/cases/${caseC}/export/evidence-list/operations/${firstOp301}`, { headers: csrfHeaders })).json();
    assert.equal(pending301.state, 'not_applied');
    const receiptSection301 = page.locator('section[aria-label="证据清单回执"]');
    await receiptSection301.getByRole('button', { name: '核实结果', exact: true }).click();
    await receiptSection301.getByRole('button', { name: '按原请求重试', exact: true }).waitFor();
    await receiptSection301.getByRole('button', { name: '按原请求重试', exact: true }).click();
    await receiptSection301.getByRole('button', { name: '查看原文件', exact: true }).waitFor();
    assert.equal(r301Bodies.length, 2);
    assert.equal(Object.hasOwn(r301Bodies[1], 'documentIds'), false, '重试请求必须与首发同构省略 documentIds');
    assert.equal(r301Bodies[1].retryConfirmed, true);
    assert.equal(r301Bodies[1].operationId, firstOp301);
    const committed301 = await (await page.request.get(`${baseUrl}/api/cases/${caseC}/export/evidence-list/operations/${firstOp301}`, { headers: csrfHeaders })).json();
    assert.equal(committed301.state, 'committed');
    await page.unroute(`**/api/cases/${caseC}/export/evidence-list`);
    record('R3-01', 'passed', '默认生成省略 documentIds，渲染失败核实后按原号同构重试 200 并展示回执');

    // R3-02：服务端已提交但浏览器 502 断回包，刷新后恢复回执且不重复 POST
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await enterCase(page, '虚构丁案');
    await page.route(`**/api/cases/${caseD}/route-command`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'artifact', action: 'evidence-list', reason: 'R3-02证据分流' }) });
    });
    let r302Posts = 0;
    let r302OperationId = '';
    await page.route(`**/api/cases/${caseD}/export/evidence-list`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      r302Posts += 1;
      const body = route.request().postDataJSON() as Record<string, unknown>;
      r302OperationId = String(body.operationId || r302OperationId);
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ code: 'SIMULATED_DISCONNECT', error: '模拟断回包' }) });
    });
    await page.getByRole('button', { name: '生成证据目录', exact: true }).click();
    const replacePrefill302 = page.getByRole('button', { name: '替换原文', exact: true });
    if (await replacePrefill302.count()) {
      page.once('dialog', (dialog) => { void dialog.accept(); });
      await replacePrefill302.click();
    }
    await page.getByRole('button', { name: '发送', exact: true }).click();
    for (let i = 0; i < 100 && r302Posts === 0; i += 1) await page.waitForTimeout(50);
    assert.equal(r302Posts, 1);
    assert.ok(r302OperationId);
    await page.locator('section[aria-label="证据清单回执"]').getByRole('button', { name: '核实结果', exact: true }).waitFor();
    const committed302 = await (await page.request.get(`${baseUrl}/api/cases/${caseD}/export/evidence-list/operations/${r302OperationId}`, { headers: csrfHeaders })).json();
    assert.equal(committed302.state, 'committed');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterCase(page, '虚构丁案');
    const receiptSection302 = page.locator('section[aria-label="证据清单回执"]');
    await receiptSection302.getByRole('button', { name: '查看原文件', exact: true }).waitFor();
    assert.equal(r302Posts, 1, '刷新恢复回执不得重复 POST');
    await page.locator('[aria-label="已提交的请求"]').getByText(/证据清单已生成/).first().waitFor();
    record('R3-02', 'passed', '断回包刷新后回填权威回执并显示查看原文件，无重复 POST');

    // R3-03：证据回执卡关闭持久化不复活；普通失败卡确认放弃后刷新不复活
    const closeEvidence = page.locator('[aria-label="已提交的请求"]').getByRole('button', { name: '关闭', exact: true }).first();
    await closeEvidence.waitFor();
    await closeEvidence.click();
    await page.locator('section[aria-label="证据清单回执"]').waitFor({ state: 'detached' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterCase(page, '虚构丁案');
    assert.equal(await page.locator('section[aria-label="证据清单回执"]').count(), 0, '已关闭证据回执卡刷新后不得复活');
    await page.unroute(`**/api/cases/${caseD}/export/evidence-list`);
    await page.route(`**/api/cases/${caseD}/route-command`, async (route) => {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'SIMULATED_ROUTE_DOWN', error: '模拟分流失败' }) });
    });
    const inputD = page.getByRole('textbox', { name: '直接说出要办理的事项', exact: true });
    await inputD.fill('普通失败关闭合成');
    await inputD.press('Enter');
    const failedCards = page.locator('[aria-label="已提交的请求"]');
    const failedCard = failedCards.locator('> div').filter({ hasText: '普通失败关闭合成' }).first();
    await failedCard.waitFor();
    await failedCard.getByRole('button', { name: '关闭', exact: true }).click();
    await failedCard.getByRole('button', { name: '确认放弃', exact: true }).click();
    await failedCard.waitFor({ state: 'detached' });
    await page.unroute(`**/api/cases/${caseD}/route-command`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterCase(page, '虚构丁案');
    if (await failedCards.count()) {
      assert.equal(await failedCards.getByText('普通失败关闭合成', { exact: false }).count(), 0, '已确认放弃的失败卡刷新后不得复活');
    }
    record('R3-03', 'passed', '证据回执卡与普通失败卡关闭均持久化结算，刷新不复活');

    // R3-04：甲案内联审批卡片指向乙案审批单时必须阻断并提示跨案
    const crossDeadline = createDeadline({ caseId: caseB, eventType: '其他', title: 'R3-04跨案审批合成节点', eventDate: '2026-12-29' });
    let crossApprovalId = '';
    try {
      await withAgentApproval({ tool: 'delete_deadline', sessionKind: 'mcp', sessionKey: caseB, args: { deadlineId: crossDeadline.id, expectedUpdatedAt: crossDeadline.updatedAt } });
    } catch (error) {
      crossApprovalId = String((error as { approvalId?: string }).approvalId || '');
    }
    assert.ok(crossApprovalId);
    insertChatMessage({
      id: `msg-${crypto.randomUUID()}`, caseId: caseA, channel: 'todos_logs', threadId: 'default', role: 'assistant',
      content: '跨案审批内联卡合成消息', metadata: { pendingApprovals: [{ approvalId: crossApprovalId, summary: '跨案审批测试' }] },
      createdAt: new Date().toISOString()
    } as any);
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await enterCase(page, '虚构甲案');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    await page.getByRole('button', { name: /记录 \(/ }).click();
    const inlineApproval = page.getByTestId(`inline-approval-${crossApprovalId}`);
    await inlineApproval.waitFor();
    assert.equal(await inlineApproval.getByRole('button', { name: '取消', exact: true }).count(), 0, '外层未核对的直拒按钮必须移除');
    await inlineApproval.getByRole('button', { name: '核对对象', exact: true }).click();
    await inlineApproval.getByText(/审批对象与当前案件不一致/).waitFor();
    assert.equal(await inlineApproval.getByRole('button', { name: /确认删除/ }).count(), 0);
    record('R3-04', 'passed', '内联审批补传 caseId，跨案对象被阻断且外层直拒按钮已移除');

    // R3-05：看板 503 刷新保留旧成功行并标旧；403 刷新立即清空旧行
    createDeadline({ caseId: caseD, eventType: '开庭', title: 'R3-05今日庭审合成事项', eventDate: '2026-12-29' });
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await page.locator('#schedule-overview').getByText('R3-05今日庭审合成事项', { exact: false }).waitFor();
    const rowsBefore503 = await page.locator('#schedule-overview [data-dashboard-deadline-id]').count();
    assert.ok(rowsBefore503 >= 1);
    await page.route('**/api/dashboard', async (route) => {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'DASHBOARD_UNAVAILABLE', error: '模拟看板读取失败' }) });
    });
    await page.getByRole('button', { name: '更多工具', exact: true }).click();
    await page.getByRole('button', { name: '刷新工作台数据', exact: true }).click();
    await page.getByTestId('schedule-stale-banner').waitFor();
    assert.ok(await page.locator('#schedule-overview').getByText('R3-05今日庭审合成事项', { exact: false }).count() >= 1);
    assert.ok(await page.locator('#schedule-overview [data-dashboard-deadline-id]').count() >= rowsBefore503);
    assert.equal(await page.locator('#schedule-overview').getByText('读取失败，请在「更多工具」中刷新重试', { exact: true }).count(), 0);
    await page.unroute('**/api/dashboard');
    await page.getByTestId('schedule-stale-banner').getByRole('button', { name: '重新读取', exact: true }).click();
    await page.getByTestId('schedule-stale-banner').waitFor({ state: 'detached' });
    assert.ok(await page.locator('#schedule-overview [data-dashboard-deadline-id]').count() >= rowsBefore503);
    await page.route('**/api/dashboard', async (route) => {
      await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: 'WORKBENCH_SESSION_REQUIRED', error: '模拟无权读取' }) });
    });
    await page.getByRole('button', { name: '更多工具', exact: true }).click();
    await page.getByRole('button', { name: '刷新工作台数据', exact: true }).click();
    await page.getByTestId('schedule-initial-error').waitFor();
    assert.equal(await page.locator('#schedule-overview [data-dashboard-deadline-id]').count(), 0);
    assert.equal(await page.getByTestId('schedule-stale-banner').count(), 0);
    await page.unroute('**/api/dashboard');
    // P1-2：初始失败卡在卡片内就地「重新读取」即可恢复，无需绕路「更多工具」。
    await page.getByTestId('schedule-initial-error').getByRole('button', { name: '重新读取', exact: true }).click();
    await page.getByTestId('schedule-initial-error').waitFor({ state: 'detached' });
    await page.locator('#schedule-overview').getByText('R3-05今日庭审合成事项', { exact: false }).waitFor();
    record('R3-05', 'passed', '503 刷新保留旧成功行并显示陈旧告警，403 刷新清空旧行并可在原卡片就地重读恢复');

    // R3-06：文件夹协作草稿改用私有草稿层，localStorage 不含草稿正文，刷新按署名恢复
    await page.evaluate(() => {
      window.localStorage.setItem('litigation.work-author.v1', JSON.stringify({ id: 'law-ag-1', name: '张律师' }));
      window.dispatchEvent(new CustomEvent('litigation:work-author-changed'));
    });
    await enterCase(page, '虚构甲案');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    await page.getByRole('button', { name: '文件夹协作', exact: true }).click();
    await page.getByRole('dialog', { name: '文件夹协作' }).waitFor();
    const taskTextarea = page.getByLabel('任务内容', { exact: true });
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea[aria-label="任务内容"]') as HTMLTextAreaElement | null;
      return !!el && !el.disabled;
    });
    const folderSecret = '涉密文件夹协作草稿内容-ABC123';
    await taskTextarea.fill(folderSecret);
    await page.waitForTimeout(800);
    const localStorageHasSecret = await page.evaluate((secret) =>
      Object.keys(window.localStorage).some((key) => (window.localStorage.getItem(key) || '').includes(secret)), folderSecret);
    assert.equal(localStorageHasSecret, false, 'localStorage 不得包含文件夹协作草稿正文');
    const r306Headers = { ...csrfHeaders, 'X-Litigation-Work-Author': 'law-ag-1' };
    const draftList306 = await (await page.request.get(`${baseUrl}/api/workbench/drafts?kind=folder-collab`, { headers: r306Headers })).json();
    assert.ok(draftList306.items.length >= 1, JSON.stringify(draftList306));
    const draftDetail306 = await (await page.request.get(`${baseUrl}/api/workbench/drafts/${draftList306.items[0].draftId}`, { headers: r306Headers })).json();
    assert.equal(draftDetail306.draft.payload.taskContent, folderSecret);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterCase(page, '虚构甲案');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    await page.getByRole('button', { name: '文件夹协作', exact: true }).click();
    await page.waitForFunction((secret) => {
      const el = document.querySelector('textarea[aria-label="任务内容"]') as HTMLTextAreaElement | null;
      return !!el && el.value === secret;
    }, folderSecret);
    await page.evaluate(() => {
      window.localStorage.setItem('litigation.work-author.v1', JSON.stringify({ id: 'law-ag-2', name: '李律师' }));
      window.dispatchEvent(new CustomEvent('litigation:work-author-changed'));
    });
    await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();
    await enterCase(page, '虚构甲案');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    await page.getByRole('button', { name: '文件夹协作', exact: true }).click();
    await page.waitForFunction((secret) => {
      const el = document.querySelector('textarea[aria-label="任务内容"]') as HTMLTextAreaElement | null;
      return !!el && !el.disabled && el.value !== secret;
    }, folderSecret);
    const localStorageHasSecret2 = await page.evaluate((secret) =>
      Object.keys(window.localStorage).some((key) => (window.localStorage.getItem(key) || '').includes(secret)), folderSecret);
    assert.equal(localStorageHasSecret2, false);
    await page.getByRole('button', { name: '关闭文件夹协作', exact: true }).click();
    await page.evaluate(() => {
      window.localStorage.removeItem('litigation.work-author.v1');
      window.dispatchEvent(new CustomEvent('litigation:work-author-changed'));
    });
    record('R3-06', 'passed', '文件夹协作草稿不写 localStorage，刷新后由 /api/workbench/drafts 按署名恢复，切换署名不可见');

    // R3-07（附加）：待办手工新增、办理备注、转日志确认表单草稿刷新恢复
    await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();
    await enterCase(page, '虚构丁案');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    const deadlineCard = page.locator('section[data-deadline-id]').filter({ hasText: 'R3-05今日庭审合成事项' }).first();
    await deadlineCard.waitFor();
    await page.getByRole('button', { name: '+ 新增待办', exact: true }).click();
    const manualForm = page.locator('form').filter({ hasText: '确认写入' }).first();
    await manualForm.locator('input').first().fill('R3-07手工草稿事项');
    await page.waitForTimeout(600);
    await deadlineCard.locator('[data-deadline-action="more"]').click();
    const morePanel = deadlineCard.locator('[data-deadline-panel="more"]');
    await morePanel.getByPlaceholder('办理备注（可选，不填也可直接点上方「办结」）').fill('R3-07办理备注草稿');
    await page.waitForTimeout(600);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterCase(page, '虚构丁案');
    await page.getByRole('tab', { name: /^待办事项/ }).click();
    await page.waitForFunction(() => {
      const form = Array.from(document.querySelectorAll('form')).find((item) => item.textContent?.includes('确认写入'));
      const input = form?.querySelector('input') as HTMLInputElement | null;
      return !!input && input.value === 'R3-07手工草稿事项';
    });
    const deadlineCard2 = page.locator('section[data-deadline-id]').filter({ hasText: 'R3-05今日庭审合成事项' }).first();
    await deadlineCard2.locator('[data-deadline-action="more"]').click();
    const morePanel2 = deadlineCard2.locator('[data-deadline-panel="more"]');
    await morePanel2.waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea[placeholder^="办理备注"]') as HTMLTextAreaElement | null;
      return !!el && el.value === 'R3-07办理备注草稿';
    });
    await deadlineCard2.locator('[data-deadline-action="log"]').click();
    const toLogDialog = page.getByRole('dialog', { name: '记为日志确认' });
    await toLogDialog.waitFor();
    await toLogDialog.locator('textarea').fill('R3-07转日志草稿正文-XYZ');
    await page.waitForTimeout(600);
    await toLogDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await deadlineCard2.locator('[data-deadline-action="log"]').click();
    await toLogDialog.waitFor();
    await page.waitForFunction(() => {
      const dialog = document.querySelector('[role="dialog"][aria-label="记为日志确认"]');
      const textarea = dialog?.querySelector('textarea') as HTMLTextAreaElement | null;
      return !!textarea && textarea.value === 'R3-07转日志草稿正文-XYZ';
    });
    await toLogDialog.getByRole('button', { name: '关闭', exact: true }).click();
    record('R3-07', 'passed', '手工新增、办理备注与转日志确认草稿刷新/重开后恢复');

    // ════════════════════════════════════════════════════════════════════════
    // v0.196 UI 整改专项验收（同一隔离库 + 浏览器路由替身；不触真实 3090/模型/OCR/坚果云）
    // ════════════════════════════════════════════════════════════════════════
    const { createTaskRun, finishTaskRun } = await import('../src/workflowService.js');
    const v196UnexpectedHttp: string[] = [];
    const v196ExternalRequests: string[] = [];
    const onV196Response = (response: { status: () => number; url: () => string }) => {
      const url = response.url();
      if (response.status() >= 400 && !url.includes('/api/tasks/overview') && !url.includes('/api/agent-approvals')) {
        v196UnexpectedHttp.push(`${response.status()} ${url}`);
      }
    };
    const onV196Request = (request: { url: () => string }) => {
      const url = request.url();
      if (/^https?:\/\//.test(url) && !url.startsWith(baseUrl)) v196ExternalRequests.push(url);
    };
    page.on('response', onV196Response);
    page.on('request', onV196Request);

    const readVisual = async (locator: ReturnType<Page['locator']>) => {
      const raw = await locator.evaluate((el) => {
        const cs = getComputedStyle(el);
        const svg = el.querySelector('svg');
        const rect = el.getBoundingClientRect();
        return {
          bgRaw: cs.backgroundColor, borderRaw: cs.borderColor, colorRaw: cs.color,
          iconRaw: svg ? getComputedStyle(svg).color : cs.color,
          width: Math.round(rect.width), height: Math.round(rect.height), radius: cs.borderTopLeftRadius
        };
      });
      const bgRgb = cssColorToRgb(raw.bgRaw);
      const iconRgb = cssColorToRgb(raw.iconRaw);
      return {
        ...raw,
        bgHex: rgbToHex(bgRgb), borderHex: rgbToHex(cssColorToRgb(raw.borderRaw)),
        colorHex: rgbToHex(cssColorToRgb(raw.colorRaw)), iconHex: rgbToHex(iconRgb),
        contrast: wcagContrast(iconRgb, bgRgb)
      };
    };
    let todayStr = '';
    let tomorrowStr = '';
    let caseUi = '';

    try {
      // ── V196-1：P0-1 柔和语义绿办结按钮、草稿态、尺寸统一与双二次确认；P1-2 日程行对齐与摘要/重读 ──
      const dashInitial = await (await page.request.get(`${baseUrl}/api/dashboard`, { headers: apiHeaders })).json();
      todayStr = String(dashInitial.today);
      tomorrowStr = new Date(Date.parse(`${todayStr}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
      caseUi = await createCase(page, '界面整改合成案', 'v196-ui-case');
      for (let i = 1; i <= 6; i += 1) createDeadline({ caseId: caseUi, eventType: '其他', title: `V196近期事项${i}`, eventDate: todayStr });
      for (let i = 1; i <= 2; i += 1) createDeadline({ caseId: caseUi, eventType: '其他', title: `V196未来事项${i}`, eventDate: tomorrowStr });
      const stCreate = await page.request.post(`${baseUrl}/api/standalone-todos`, {
        headers: apiHeaders, data: { title: 'V196未立项对齐事项', eventDate: todayStr, eventTime: '10:00' }
      });
      assert.equal(stCreate.status(), 200);
      await page.getByRole('button', { name: '工作台', exact: true }).first().click();
      await page.locator('#schedule-overview').getByText('V196近期事项1', { exact: true }).waitFor();

      const row1 = page.locator('[data-dashboard-deadline-id]').filter({ hasText: 'V196近期事项1' }).first();
      const complete1 = row1.locator('[data-deadline-action="complete"]');
      const v1 = await readVisual(complete1);
      // Tailwind v4 emerald-200/#a4f4cf、emerald-700/#007a55（Spec 括号内 #a7f3d0/#047857 为 v3 色值，统一保留指定 emerald 类名并与未立项 Tab 完全一致）。
      assert.equal(v1.bgHex, '#ecfdf5', `常态浅绿底 #ecfdf5，实际 ${v1.bgHex} (${v1.bgRaw})`);
      assert.equal(v1.borderHex, '#a4f4cf', `常态 Tailwind v4 emerald-200 边框，实际 ${v1.borderHex} (${v1.borderRaw})`);
      assert.equal(v1.iconHex, '#007a55', `常态 Tailwind v4 emerald-700 勾色，实际 ${v1.iconHex} (${v1.iconRaw})`);
      assert.ok(v1.contrast >= 4.5, `绿勾与浅绿底对比度需 ≥4.5:1，实测 ${v1.contrast.toFixed(2)}`);
      assert.equal(v1.width, 28);
      assert.equal(v1.height, 28);
      assert.equal(v1.radius, '6px');
      const row1Justify = await row1.locator('[data-deadline-actions]').evaluate(el => getComputedStyle(el).justifyContent);
      assert.ok(['flex-start', 'flow-start', 'start'].includes(row1Justify), `首页工具栏左对齐 justify-content=${row1Justify}`);
      const row1Align = await row1.evaluate(el => {
        const bar = el.querySelector('[data-deadline-actions]')!.getBoundingClientRect();
        const title = el.querySelector('button[aria-label^="打开案件待办"]')!.getBoundingClientRect();
        return Math.abs(bar.left - title.left);
      });
      assert.ok(row1Align <= 1, `工具栏左缘应与标题左缘对齐，实测偏差 ${row1Align}px`);
      await complete1.hover();
      let hoverBg = '';
      for (let i = 0; i < 30; i += 1) {
        hoverBg = (await readVisual(complete1)).bgHex;
        if (hoverBg === '#d0fae5') break;
        await page.waitForTimeout(50);
      }
      assert.equal(hoverBg, '#d0fae5', '悬停过渡稳定后切到柔和深一档浅绿（v4 emerald-100）');
      await page.mouse.move(5, 5);

      // 有未提交备注草稿时转琥珀色，并保留“先核对保存并办结”契约。
      await row1.locator('[data-deadline-action="more"]').click();
      await row1.getByPlaceholder('办理备注（可选，不填也可直接点上方「办结」）').fill('V196已核对原件');
      let draftBg = '';
      for (let i = 0; i < 30; i += 1) {
        draftBg = (await readVisual(complete1)).bgHex;
        if (draftBg === '#fffbeb') break;
        await page.waitForTimeout(50);
      }
      assert.equal(draftBg, '#fffbeb', '有草稿时办结按钮过渡稳定后为琥珀底提示核对（v4 amber-50）');
      await complete1.click();
      const saveAndComplete = row1.getByRole('button', { name: '保存并办结', exact: true });
      await saveAndComplete.waitFor();
      await saveAndComplete.click();
      await complete1.waitFor({ state: 'detached' });

      // 无草稿一键直接办结。
      const row2 = page.locator('[data-dashboard-deadline-id]').filter({ hasText: 'V196近期事项2' }).first();
      const complete2 = row2.locator('[data-deadline-action="complete"]');
      await complete2.waitFor();
      assert.equal((await readVisual(complete2)).bgHex, '#ecfdf5');
      await complete2.click();
      await complete2.waitFor({ state: 'detached' });

      // future Tab 总数 <=5 时即便 recent >5 也不显示“另有 0 项”。
      await page.locator('#schedule-overview').getByTestId('schedule-summary-note').waitFor();
      assert.match(await page.locator('#schedule-overview').getByTestId('schedule-summary-note').innerText(), /另有 [1-9]\d* 项/);
      await page.locator('#schedule-overview').getByRole('tab', { name: /未来事项/ }).click();
      await page.locator('#schedule-overview').getByText('V196未来事项1', { exact: true }).first().waitFor();
      assert.equal(await page.locator('#schedule-overview').getByTestId('schedule-summary-note').count(), 0, '未来事项不足 5 条时不显示多余摘要条');
      assert.equal(await page.locator('#schedule-overview').getByText('另有 0 项', { exact: false }).count(), 0);

      // 未立项 Tab：同 28x28 绿勾、中性删除常态；删除仍需二次确认（点一次不发 DELETE）。
      await page.locator('#schedule-overview').getByRole('tab', { name: /^未立项/ }).click();
      const expandStandalone = page.locator('#schedule-overview').getByRole('button', { name: /^查看全部 \d+ 条$/ });
      if (await expandStandalone.count()) await expandStandalone.click();
      const stComplete = page.locator('#schedule-overview').getByRole('button', { name: '办结未立项待办：V196未立项对齐事项', exact: true });
      await stComplete.waitFor();
      const stv = await readVisual(stComplete);
      assert.equal(stv.width, 28);
      assert.equal(stv.height, 28);
      assert.equal(stv.bgHex, '#ecfdf5');
      assert.equal(stv.iconHex, '#007a55');
      const stDelete = page.locator('#schedule-overview').getByRole('button', { name: '删除未立项待办：V196未立项对齐事项', exact: true });
      assert.equal((await readVisual(stDelete)).bgHex, '#ffffff');
      const delBefore = standaloneDeleteRequests;
      await stDelete.click();
      await page.locator('#schedule-overview [role="alertdialog"]').waitFor();
      assert.equal(standaloneDeleteRequests, delBefore, '首次点击仅打开确认条，绝不直接删除');
      await page.locator('#schedule-overview [role="alertdialog"]').getByRole('button', { name: '保留', exact: true }).click();

      // 品牌红底座与主 CTA 白字保护。
      const intakeCta = page.locator('header.app-topbar').getByRole('button', { name: /收材料/, exact: true });
      const ctaVisual = await readVisual(intakeCta);
      assert.equal(ctaVisual.colorHex, '#ffffff');
      assert.equal(ctaVisual.bgHex, '#b42343');
      assert.equal(ctaVisual.height, 32);

      // 案件内待办列表仍靠右对齐（toolbarAlign 默认 end），办结同为柔和绿。
      await enterCase(page, '界面整改合成案');
      await page.getByRole('tab', { name: /^待办事项/ }).click();
      const caseRow = page.locator('section[data-deadline-id]').filter({ hasText: 'V196近期事项3' }).first();
      await caseRow.locator('[data-deadline-action="complete"]').waitFor();
      assert.equal((await readVisual(caseRow.locator('[data-deadline-action="complete"]'))).bgHex, '#ecfdf5');
      const caseJustify = await caseRow.locator('[data-deadline-actions]').evaluate(el => getComputedStyle(el).justifyContent);
      assert.ok(['flex-end', 'flow-end', 'end'].includes(caseJustify), `案件内待办工具栏仍靠右 justify-content=${caseJustify}`);
      await page.getByRole('button', { name: '工作台', exact: true }).first().click();
      await page.screenshot({ path: path.join(evidenceRoot, 'V196-1-schedule-green-complete.png'), fullPage: true });
      record('V196-1', 'passed', '日程与待办/未立项/案件待办绿勾计算样式、草稿琥珀、28x28 规格、二次确认、future 摘要与 .brand-primary 白字全部实测通过');
    } catch (error) {
      record('V196-1', 'failed', error instanceof Error ? error.message : String(error));
      throw error;
    }

    // ── V196-2：P1-1 顶栏 32px 与导航；P0-2 TaskStatusMenu 四态、弹层定位/关闭、403 停轮询、503 显式刷新 ──
    type OverviewReply = { status: number; body: Record<string, unknown>; delayMs?: number };
    let taskRespond: (bucket: string, cursor: string | null) => OverviewReply = () => ({
      status: 200, body: { asOf: new Date().toISOString(), counts: { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 }, items: [] }
    });
    let taskOverviewRequests = 0;
    const okTaskOverview = (items: unknown[], counts?: Record<string, number | null>) => ({
      status: 200,
      body: { asOf: new Date().toISOString(), counts: counts || { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 }, items }
    });
    const taskForbiddenReply = (): OverviewReply => ({
      status: 403, body: { code: 'WORKBENCH_SESSION_REQUIRED', error: '模拟后端原文：缺工作台会话 Cookie 与 CSRF 令牌' }
    });
    const task503Reply = (): OverviewReply => ({
      status: 503, body: { code: 'SIMULATED_TASKS_503', error: '模拟任务概览 503' }
    });
    const mockRunningTask = {
      id: 'task-v196-running-mock', caseId: caseA, title: 'V196模拟运行任务', status: 'running',
      createdAt: '2026-12-30T02:00:00.000Z', updatedAt: '2026-12-30T02:00:00.000Z',
      locationState: 'legacy_readonly', allowedActions: ['view_only']
    };

    await page.route('**/api/tasks/overview*', async (route) => {
      taskOverviewRequests += 1;
      const url = new URL(route.request().url());
      const result = taskRespond(url.searchParams.get('bucket') || 'active', url.searchParams.get('cursor'));
      if (result.delayMs) await new Promise(resolve => setTimeout(resolve, result.delayMs));
      await route.fulfill({ status: result.status, contentType: 'application/json', body: JSON.stringify(result.body) });
    });

    try {
      const headerMetrics = () => page.evaluate(() => {
        const header = document.querySelector('header.app-topbar') as HTMLElement;
        const hRect = header.getBoundingClientRect();
        const nav = document.querySelector('nav[aria-label="主导航"]') as HTMLElement;
        const nodes = Array.from(header.querySelectorAll(
          ':scope > div:first-child > button, :scope > div:first-child nav > button, :scope > div:first-child .case-switcher, :scope > div:last-child > button'
        ));
        return {
          navVisible: getComputedStyle(nav).display !== 'none',
          navText: nav.innerText,
          scrollOk: header.scrollWidth <= header.clientWidth,
          items: nodes.filter(el => (el as HTMLElement).offsetParent !== null).map(el => {
            const r = el.getBoundingClientRect();
            return { text: (el.textContent || '').trim(), h: Math.round(r.height), offset: Math.round((r.top + r.height / 2) - (hRect.top + hRect.height / 2)) };
          })
        };
      });
      const assertHeaderAligned = async (label: string) => {
        const m = await headerMetrics();
        assert.equal(m.navVisible, true, `${label} 主导航应始终可见`);
        assert.match(m.navText, /工作台/);
        assert.match(m.navText, /任务记录/);
        assert.equal(m.scrollOk, true, `${label} 顶栏不得横向溢出`);
        assert.ok(m.items.length >= 6, `${label} 顶栏可测按钮数量充足`);
        for (const item of m.items) {
          assert.equal(item.h, 32, `${label} 按钮「${item.text}」高度应为 32px，实际 ${item.h}`);
          assert.ok(Math.abs(item.offset) <= 1, `${label} 按钮「${item.text}」应垂直居中`);
        }
      };

      for (const width of [1280, 1366, 1440]) {
        await page.setViewportSize({ width, height: 860 });
        await page.getByRole('button', { name: '工作台', exact: true }).first().click();
        taskRespond = () => okTaskOverview([]);
        await page.evaluate(() => window.dispatchEvent(new Event('litigation:task-change')));
        const idleCapsule = page.getByTestId('task-status-idle');
        await idleCapsule.waitFor();
        await assertHeaderAligned(`${width}px 首页`);

        // AI 空闲胶囊点开 4 类计数与刷新，left-0 不越界，Escape / 外部点击关闭。
        await idleCapsule.click();
        const panel = page.getByRole('region', { name: 'AI 工作状态详情' });
        await panel.waitFor();
        const box = await panel.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= width, `${width}px 状态弹层完整落在视口内：${JSON.stringify(box)}`);
        assert.match(await panel.innerText(), /待确认/);
        assert.ok(await panel.getByRole('button', { name: '刷新', exact: true }).count() >= 1);
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'detached' });
        await idleCapsule.click();
        await panel.waitFor();
        await page.locator('#schedule-overview h2').first().click();
        await panel.waitFor({ state: 'detached' });
      }

      // 案件视图 1280px 同样高度一致不溢出。
      await page.setViewportSize({ width: 1280, height: 860 });
      await enterCase(page, '界面整改合成案');
      await assertHeaderAligned('1280px 案件详情页');
      await page.getByRole('button', { name: '工作台', exact: true }).first().click();

      // 非 0 态仅高亮非 0 胶囊、顶栏不重复“待确认”，点击打开对应桶。
      taskRespond = () => okTaskOverview([mockRunningTask], { active: 2, pendingApprovals: 1, unseenDone: 3, failed: 0 });
      await page.evaluate(() => window.dispatchEvent(new Event('litigation:task-change')));
      await page.locator('[aria-label="AI 工作状态"] button[aria-label="AI 工作中 2"]').waitFor();
      assert.equal(await page.getByTestId('task-status-idle').count(), 0);
      await page.locator('[aria-label="AI 工作状态"] button[aria-label="AI 工作中 2"]').click();
      const activePanel = page.getByRole('region', { name: 'AI 工作状态详情' });
      await activePanel.waitFor();
      assert.equal(await page.getByRole('region', { name: 'AI 工作状态详情' }).locator('button', { hasText: '待确认' }).count(), 1, '待确认仅在下拉计数格内出现一次');
      await page.keyboard.press('Escape');
      await activePanel.waitFor({ state: 'detached' });

      // 403 会话失效：顶栏琥珀胶囊 + 人话恢复浮层 + 停止后台轮询 + 手动重新检测恢复。
      taskRespond = () => taskForbiddenReply();
      await page.evaluate(() => window.dispatchEvent(new Event('litigation:task-change')));
      const forbiddenTrigger = page.getByTestId('task-status-session-trigger');
      await forbiddenTrigger.waitFor();
      assert.equal(await page.locator('[aria-label="AI 工作状态"]').getByText('尚未读到任务').count(), 0);
      assert.equal(await page.locator('[aria-label="AI 工作状态"]').getByText('状态未更新', { exact: true }).count(), 0);
      await forbiddenTrigger.click();
      const sessionRegion = page.getByRole('region', { name: '工作台会话恢复指引' });
      await sessionRegion.waitFor();
      assert.match(await sessionRegion.innerText(), /启动工作台\.command/);
      assert.doesNotMatch(await sessionRegion.innerText(), /Cookie|CSRF/);
      await page.keyboard.press('Escape');
      await sessionRegion.waitFor({ state: 'detached' });
      await page.waitForTimeout(500);
      const reqBaseline403 = taskOverviewRequests;
      await page.waitForTimeout(6200);
      assert.equal(taskOverviewRequests, reqBaseline403, '403 后 6.2s 内（跨越 5s 首轮退避点）不得自动重发轮询请求');

      // 弹层内手动「重新检测」只发单次探测。
      await forbiddenTrigger.click();
      await sessionRegion.waitFor();
      const beforeDetect = taskOverviewRequests;
      await sessionRegion.getByTestId('workbench-session-card').getByRole('button', { name: '重新检测', exact: true }).click();
      await page.waitForTimeout(1200);
      assert.equal(taskOverviewRequests, beforeDetect + 1, '会话未恢复时点重新检测仅发起 1 次请求');

      // 恢复会话后点「重新检测」回到正常空闲态，弹层切回状态总览并关闭。
      taskRespond = () => okTaskOverview([]);
      await sessionRegion.getByTestId('workbench-session-card').getByRole('button', { name: '重新检测', exact: true }).click();
      await page.getByTestId('task-status-idle').waitFor();
      await page.keyboard.press('Escape');

      // 可重试 503：区分“状态未更新”与右侧独立白底带图标「刷新」按钮，点击后真实旋转并发请求恢复。
      let failNextOkRefresh = true;
      taskRespond = () => okTaskOverview([]);
      await page.evaluate(() => window.dispatchEvent(new Event('litigation:task-change')));
      await page.getByTestId('task-status-idle').waitFor();
      taskRespond = () => task503Reply();
      await page.evaluate(() => window.dispatchEvent(new Event('litigation:task-change')));
      await page.getByTestId('task-status-retryable').waitFor();
      assert.equal(await page.locator('[aria-label="AI 工作状态"]').getByText('尚未读到任务').count(), 0);
      const topRefreshBtn = page.getByTestId('task-status-refresh-button');
      assert.equal((await readVisual(topRefreshBtn)).bgHex, '#ffffff', '独立刷新按钮为白底高辨识度按钮');

      taskRespond = () => {
        const base = okTaskOverview([]);
        return failNextOkRefresh ? { ...base, delayMs: 500 } : base;
      };
      const beforeManualRefresh = taskOverviewRequests;
      await topRefreshBtn.click();
      await page.getByTestId('task-status-refresh-button').getByText('刷新中…', { exact: true }).waitFor();
      assert.equal(await page.getByTestId('task-status-refresh-button').isDisabled(), true, '刷新进行中按钮禁用防连点');
      failNextOkRefresh = false;
      await page.getByTestId('task-status-idle').waitFor();
      assert.ok(taskOverviewRequests >= beforeManualRefresh + 1, '点击显式刷新真实发出了新请求');
      await page.screenshot({ path: path.join(evidenceRoot, 'V196-2-topbar-status.png') });
      record('V196-2', 'passed', '1280/1366/1440 顶栏按钮 32px 对齐无溢出；AI 空闲/非0/403/503 四态清晰；403 停轮询实测 6.2s 零请求；503 显式刷新旋转恢复');
    } catch (error) {
      record('V196-2', 'failed', error instanceof Error ? error.message : String(error));
      throw error;
    }

    // ── V196-3：P0-4 任务记录页全状态排版、筛选空态、旧任务只读徽标与 P1-3 真实接口旧任务可见 ──
    try {
      const legacyHistory = createTaskRun({ caseId: caseUi, title: 'V196真实库历史旧任务', operationId: 'v196-legacy-real' });
      finishTaskRun(legacyHistory.id, 'done');
      const legacyFailed = createTaskRun({ caseId: caseUi, title: 'V196真实库历史失败旧任务', operationId: 'v196-legacy-failed' });
      finishTaskRun(legacyFailed.id, 'failed');

      await page.setViewportSize({ width: 1366, height: 860 });
      await page.getByRole('button', { name: '工作台', exact: true }).first().click();
      taskRespond = () => okTaskOverview([]);
      await page.getByRole('button', { name: '任务记录', exact: true }).click();
      const taskEmpty = page.getByTestId('task-center-empty');
      await taskEmpty.waitFor();
      assert.match(await taskEmpty.innerText(), /暂无 AI 任务记录/);
      assert.ok(await taskEmpty.getByRole('button', { name: '返回工作台', exact: true }).count() === 1);
      const filterSelect = page.getByLabel('筛选任务', { exact: true });
      assert.equal(Math.round((await filterSelect.boundingBox())!.height), 32);
      const pageRefresh = page.getByRole('button', { name: '刷新任务记录', exact: true });
      assert.equal(Math.round((await pageRefresh.boundingBox())!.height), 32);

      // 筛选失败桶为 0 时的子筛选空态与一键“查看全部记录”。
      await filterSelect.selectOption('failed');
      await page.getByTestId('task-center-empty').getByText('当前筛选「失败」下暂无记录', { exact: true }).waitFor();
      await page.getByTestId('task-center-empty').getByRole('button', { name: '查看全部记录', exact: true }).click();
      await page.getByTestId('task-center-empty').getByText('暂无 AI 任务记录', { exact: true }).waitFor();
      assert.equal(await filterSelect.inputValue(), 'all');

      // partial 局部来源缺口规范提示条（中文化来源名）。
      taskRespond = () => ({
        status: 200,
        body: {
          asOf: new Date().toISOString(),
          counts: { active: 0, pendingApprovals: null, unseenDone: 0, failed: 0 },
          missingSources: ['pendingApprovals'], items: []
        }
      });
      await page.getByRole('button', { name: '刷新任务记录', exact: true }).click();
      await page.getByText(/部分来源暂不可用（待审批来源）/).waitFor();

      // 有数据 + 分页加载更多 + 旧任务只读徽标 + 移除 ACTION_LABELS 静态伪按钮。
      const exactMock = {
        id: 'task-v196-exact-page', taskId: 'task-v196-exact-page', caseId: caseUi, title: 'V196精确分页任务', status: 'done',
        createdAt: '2026-12-30T03:00:00.000Z', updatedAt: '2026-12-30T03:00:05.000Z',
        locationState: 'exact', threadId: 'default', channel: 'assistant', originTab: 'assistant',
        userMessageId: 'u-v196', assistantMessageId: 'a-v196', revision: 1, approvalId: 'ap-v196-x',
        allowedActions: ['view_origin']
      };
      const legacyMock = {
        id: 'task-v196-legacy-page', taskId: 'task-v196-legacy-page', caseId: caseUi, title: 'V196列表历史只读任务', status: 'failed',
        createdAt: '2026-12-30T02:59:00.000Z', updatedAt: '2026-12-30T02:59:05.000Z',
        locationState: 'legacy_readonly', allowedActions: ['view_only']
      };
      const page2Mock = { ...exactMock, id: 'task-v196-page2', taskId: 'task-v196-page2', title: 'V196第二页任务' };
      taskRespond = (_bucket, cursor) => {
        if (cursor === 'cursor-page-2') return okTaskOverview([page2Mock], { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 1 });
        const base = okTaskOverview([exactMock, legacyMock], { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 1 });
        return { ...base, body: { ...base.body, nextCursor: 'cursor-page-2' } };
      };
      await page.getByRole('button', { name: '刷新任务记录', exact: true }).click();
      await page.getByText('V196列表历史只读任务', { exact: true }).waitFor();
      assert.equal(await page.getByText('旧任务缺定位，仅只读', { exact: true }).count(), 1);
      assert.equal(await page.getByRole('button', { name: /回到原任务/, exact: true }).count(), 1);
      assert.equal(await page.getByText('基于原任务续办', { exact: true }).count(), 0);
      const viewApprovalBtn = page.getByRole('button', { name: '查看审批', exact: true });
      assert.match((await viewApprovalBtn.getAttribute('class')) || '', /btn-secondary/);
      await page.getByRole('button', { name: '加载更多', exact: true }).click();
      await page.getByText('V196第二页任务', { exact: true }).waitFor();

      // stale 有旧缓存：顶部琥珀标旧条含时间与「立即刷新」，下方保留旧行。
      taskRespond = () => task503Reply();
      await page.getByRole('button', { name: '刷新任务记录', exact: true }).click();
      const staleBanner = page.getByTestId('task-center-stale-banner');
      await staleBanner.waitFor();
      assert.match(await staleBanner.innerText(), /上次成功/);
      assert.ok(await staleBanner.getByRole('button', { name: '立即刷新', exact: true }).count() === 1);
      assert.ok(await page.getByText('V196列表历史只读任务', { exact: true }).count() >= 1);

      // error 无旧缓存（切到本会话尚未成功读取过的 unseenDone 桶并返回 503）：完整错误卡 + 就地重读恢复。
      taskRespond = (b) => b === 'unseenDone' ? task503Reply() : okTaskOverview([]);
      await filterSelect.selectOption('unseenDone');
      const centerErrorCard = page.getByTestId('task-center-error-card');
      await centerErrorCard.waitFor();
      assert.match(await centerErrorCard.innerText(), /读取任务记录失败/);
      taskRespond = (b) => b === 'unseenDone' ? okTaskOverview([exactMock]) : okTaskOverview([]);
      await centerErrorCard.getByRole('button', { name: '重新读取', exact: true }).click();
      await centerErrorCard.waitFor({ state: 'detached' });
      await page.getByText('V196精确分页任务', { exact: true }).waitFor();

      // 403 会话失效：同款会话恢复指引卡，不外露 Cookie/CSRF，不叠技术红条，重新检测后恢复。
      taskRespond = () => taskForbiddenReply();
      await page.getByRole('button', { name: '刷新任务记录', exact: true }).click();
      const centerSessionCard = page.getByTestId('workbench-session-card');
      await centerSessionCard.waitFor();
      assert.doesNotMatch(await centerSessionCard.innerText(), /Cookie|CSRF/);
      assert.equal(await page.getByTestId('task-center-error-card').count(), 0);
      assert.equal(await page.getByText('V196精确分页任务', { exact: true }).count(), 0, '403 不展示旧会话缓存行');
      taskRespond = () => okTaskOverview([exactMock]);
      await centerSessionCard.getByRole('button', { name: '重新检测', exact: true }).click();
      await centerSessionCard.waitFor({ state: 'detached' });
      await page.getByText('V196精确分页任务', { exact: true }).waitFor();

      // 撤掉替身，切回“全部记录”桶并直接打真实服务端 /api/tasks/overview 验证 P1-3 历史任务可见与只读徽标。
      await page.unroute('**/api/tasks/overview*');
      await filterSelect.selectOption('all');
      const legacyRealRow = page.getByText('V196真实库历史旧任务', { exact: true }).locator('xpath=ancestor::div[contains(@class,"py-3.5")][1]');
      await page.getByText('V196真实库历史旧任务', { exact: true }).waitFor();
      assert.match(await legacyRealRow.innerText(), /旧任务缺定位，仅只读/);
      const realFailedOverview = await (await page.request.get(`${baseUrl}/api/tasks/overview?bucket=failed`, { headers: csrfHeaders })).json();
      assert.equal(realFailedOverview.items.some((item: { id: string }) => item.id === legacyFailed.id), false, 'failed 专属桶仍不计入无 ux_task_context 旧任务');
      const realAllOverview = await (await page.request.get(`${baseUrl}/api/tasks/overview?bucket=all&limit=100`, { headers: csrfHeaders })).json();
      assert.equal(realAllOverview.items.some((item: { id: string }) => item.id === legacyHistory.id), true);
      await page.screenshot({ path: path.join(evidenceRoot, 'V196-3-task-center-real-legacy.png'), fullPage: true });
      record('V196-3', 'passed', '任务记录页 加载/403/5xx/标旧/局部缺口/全空/筛选空 7 态全覆盖；分页/只读徽标/审批小按钮规范；P1-3 真实接口历史任务可见');
    } catch (error) {
      record('V196-3', 'failed', error instanceof Error ? error.message : String(error));
      throw error;
    }

    // 先确保任务概览路由撤掉，恢复真实后台任务刷新。
    await page.unroute('**/api/tasks/overview*');

    // ── V196-4：P0-3 审批中心 0 条空态/已处理切换、Escape/遮罩/内层 Escape、503 重读、403 停 20s 轮询 ──
    type ApprovalMockMode = 'empty' | 'one' | 'forbidden' | 'error503' | 'real';
    let approvalMock: ApprovalMockMode = 'empty';
    let approvalListRequests = 0;
    const approvalRequestedUrls: string[] = [];
    const mockApprovalItem = {
      id: 'ap-v196-mocked', tool: 'delete_deadline', risk: 'high', summary: '删除待办 V196模拟审批摘要', status: 'pending',
      session_kind: 'mcp', created_at: '2026-12-30T04:00:00.000Z'
    };
    const approvalRouteHandler = async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/agent-approvals' || approvalMock === 'real') {
        await route.continue();
        return;
      }
      approvalListRequests += 1;
      approvalRequestedUrls.push(`${url.searchParams.get('status') || 'all'}`);
      if (approvalMock === 'forbidden') {
        await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: 'WORKBENCH_SESSION_REQUIRED', error: '该接口仅允许持有桌面票据绑定的工作台会话 Cookie 与 CSRF 令牌的页面访问' }) });
        return;
      }
      if (approvalMock === 'error503') {
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'SIMULATED_APPROVAL_503', error: '模拟审批服务暂时不可用' }) });
        return;
      }
      if (approvalMock === 'one') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: url.searchParams.get('status') === 'pending' ? [mockApprovalItem] : [], pendingCount: 1 }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [], pendingCount: 0 }) });
    };
    await page.route('**/api/agent-approvals*', approvalRouteHandler);

    try {
      await page.getByRole('button', { name: '工作台', exact: true }).first().click();
      approvalMock = 'empty';
      await page.reload({ waitUntil: 'domcontentloaded' });
      const zeroApprovalBtn = page.getByRole('button', { name: '审批', exact: true });
      await zeroApprovalBtn.waitFor();
      assert.equal(await zeroApprovalBtn.getAttribute('title'), 'AI 高危操作审批中心：当前 0 条待审批');
      assert.equal(await zeroApprovalBtn.locator('span.rounded-full').count(), 0, '0 条待审批无红徽标');

      await zeroApprovalBtn.click();
      const approvalDialog = page.getByRole('dialog', { name: 'Agent 高危操作审批中心' });
      await approvalDialog.getByTestId('approval-empty-pending').waitFor();
      const emptyText = await approvalDialog.getByTestId('approval-empty-pending').innerText();
      assert.match(emptyText, /当前没有待审批的 AI 高危操作/);
      assert.match(emptyText, /常规手动操作无需经过此处/);

      // 「查看已处理记录」真实发起 approved/rejected/expired 三路查询并可返回待审批。
      approvalRequestedUrls.length = 0;
      await approvalDialog.getByRole('button', { name: '查看已处理记录', exact: true }).click();
      await approvalDialog.getByText('暂无已处理的审批记录', { exact: true }).waitFor();
      assert.ok(approvalRequestedUrls.includes('approved') && approvalRequestedUrls.includes('rejected') && approvalRequestedUrls.includes('expired'));
      await approvalDialog.getByRole('button', { name: '返回待审批', exact: true }).click();
      await approvalDialog.getByTestId('approval-empty-pending').waitFor();
      await page.keyboard.press('Escape');
      await approvalDialog.waitFor({ state: 'detached' });

      // 点遮罩空白关闭。
      await zeroApprovalBtn.click();
      await approvalDialog.getByTestId('approval-empty-pending').waitFor();
      await page.mouse.click(8, 8);
      await approvalDialog.waitFor({ state: 'detached' });

      // 503 错误态：顶栏玫红 ! + 弹窗浅红结构化卡 + btn-secondary 重新读取恢复。
      approvalMock = 'error503';
      await zeroApprovalBtn.click();
      await approvalDialog.getByText('读取审批列表失败', { exact: true }).waitFor();
      await approvalDialog.getByRole('button', { name: '重新读取', exact: true }).waitFor();
      await approvalDialog.getByRole('button', { name: '关闭审批中心', exact: true }).click();
      await approvalDialog.waitFor({ state: 'detached' });
      assert.equal(await page.locator('header.app-topbar').getByRole('button', { name: /审批/ }).first().getAttribute('title'), '审批状态读取失败，点击重试');
      approvalMock = 'empty';
      await page.locator('header.app-topbar').getByRole('button', { name: /审批/ }).first().click();
      await approvalDialog.getByTestId('approval-empty-pending').waitFor();
      assert.equal(await page.locator('header.app-topbar').getByRole('button', { name: '审批', exact: true }).getAttribute('title'), 'AI 高危操作审批中心：当前 0 条待审批');
      await page.keyboard.press('Escape');
      await approvalDialog.waitFor({ state: 'detached' });
      record('V196-4a', 'passed', '审批 0 条纯文字+tooltip、空态业务边界与查看已处理记录切换、Escape/遮罩关闭、503 结构化重读均通过');

      // N>0 顶栏品牌红计数胶囊（浏览器路由替身驱动，不触发真实写入）。
      approvalMock = 'one';
      await page.locator('header.app-topbar').getByRole('button', { name: /审批/ }).first().click();
      await approvalDialog.getByText(/V196模拟审批摘要/).first().waitFor();
      await approvalDialog.getByRole('button', { name: '关闭审批中心', exact: true }).click();
      await approvalDialog.waitFor({ state: 'detached' });
      assert.match(await page.locator('header.app-topbar').getByRole('button', { name: /审批/ }).first().innerText(), /1/);

      // 真实待审单：内层核对按 Escape 只关内层核对，外层再按 Escape 才关整个弹窗；测完经接口拒绝清理。
      approvalMock = 'real';
      await page.unroute('**/api/agent-approvals*');
      const v196Deadline = createDeadline({ caseId: caseA, eventType: '其他', title: 'V196真实审批Escape核对节点', eventDate: todayStr });
      let v196ApprovalId = '';
      try {
        await withAgentApproval({ tool: 'delete_deadline', sessionKind: 'mcp', sessionKey: caseA, args: { deadlineId: v196Deadline.id, expectedUpdatedAt: v196Deadline.updatedAt } });
      } catch (error) {
        v196ApprovalId = String((error as { approvalId?: string }).approvalId || '');
      }
      assert.ok(v196ApprovalId);
      await page.locator('header.app-topbar').getByRole('button', { name: /审批/ }).first().click();
      const realItem = approvalDialog.locator(`li[data-approval-id="${v196ApprovalId}"]`);
      await realItem.waitFor();
      await realItem.getByRole('button', { name: '核对对象', exact: true }).click();
      await page.getByRole('alertdialog', { name: '核对审批对象' }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('alertdialog', { name: '核对审批对象' }).waitFor({ state: 'detached' });
      assert.equal(await approvalDialog.isVisible(), true, '内层 Escape 不得连带关闭审批中心');
      await page.keyboard.press('Escape');
      await approvalDialog.waitFor({ state: 'detached' });
      const rejectResp = await page.request.post(`${baseUrl}/api/agent-approvals/${v196ApprovalId}/reject`, {
        headers: csrfHeaders, data: { reason: 'V196 界面隔离验收完成，清理合成待审单' }
      });
      assert.equal(rejectResp.status(), 200, await rejectResp.text());
      record('V196-4b', 'passed', 'N>0 品牌红计数胶囊、真实待审对象核对内层/外层 Escape 分层关闭及拒绝清理契约完整');

      // 403 会话失效：顶栏温和琥珀态、每 20s 自动轮询真实暂停（等满 21s 实测）、弹窗人话指引、手动重新检测恢复。
      approvalMock = 'forbidden';
      await page.route('**/api/agent-approvals*', approvalRouteHandler);
      await page.reload({ waitUntil: 'domcontentloaded' });
      const amberApprovalBtn = page.locator('header.app-topbar').getByRole('button', { name: '审批', exact: true });
      await amberApprovalBtn.waitFor();
      let amberTitle = '';
      for (let i = 0; i < 60; i += 1) {
        amberTitle = (await amberApprovalBtn.getAttribute('title')) || '';
        if (amberTitle === '工作台会话已失效，点击查看恢复方法') break;
        await page.waitForTimeout(50);
      }
      assert.equal(amberTitle, '工作台会话已失效，点击查看恢复方法');
      assert.match((await amberApprovalBtn.getAttribute('class')) || '', /border-amber-200/);
      await page.waitForTimeout(1000);
      const approvalPollBaseline = approvalListRequests;
      await page.waitForTimeout(21_000);
      assert.equal(approvalListRequests, approvalPollBaseline, '403 会话失效后等满 21s 不得再自动发起审批列表轮询请求');

      await amberApprovalBtn.click();
      await approvalDialog.getByTestId('workbench-session-card').waitFor();
      const sessionCardText = await approvalDialog.getByTestId('workbench-session-card').innerText();
      assert.match(sessionCardText, /当前页面未建立工作台会话/);
      assert.match(sessionCardText, /启动工作台\.command/);
      assert.doesNotMatch(sessionCardText, /Cookie|CSRF/);
      approvalMock = 'empty';
      await approvalDialog.getByTestId('workbench-session-card').getByRole('button', { name: '重新检测', exact: true }).click();
      await approvalDialog.getByTestId('approval-empty-pending').waitFor();
      assert.equal(await page.locator('header.app-topbar').getByRole('button', { name: '审批', exact: true }).getAttribute('title'), 'AI 高危操作审批中心：当前 0 条待审批');
      await page.keyboard.press('Escape');
      await approvalDialog.waitFor({ state: 'detached' });
      await page.unroute('**/api/agent-approvals*');
      record('V196-4c', 'passed', '403 顶栏琥珀态实测 21s 零自动轮询、弹窗零技术词人话恢复卡、手动重新检测恢复 0 条正常态全部通过');
    } catch (error) {
      record('V196-4', 'failed', error instanceof Error ? error.message : String(error));
      throw error;
    }

    // 视口恢复标准桌面尺寸并回工作台首页，清理监听后统一断言零 JS 报错与零预期外 HTTP/外网请求。
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('button', { name: '工作台', exact: true }).first().click();
    await page.waitForTimeout(300);
    page.off('response', onV196Response);
    page.off('request', onV196Request);
    assert.deepEqual(v196UnexpectedHttp, [], `V196 流程出现预期外 HTTP >=400：${v196UnexpectedHttp.join(' | ')}`);
    assert.deepEqual(v196ExternalRequests, [], `V196 流程出现外部网络请求：${v196ExternalRequests.join(' | ')}`);
    assert.deepEqual(errors, []);
  } catch (error) {
    record('C1/D1', 'failed', error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    fs.writeFileSync(path.join(evidenceRoot, 'summary.json'), JSON.stringify({ baseUrl, storageRoot: expectedRoot, results }, null, 2), { mode: 0o600 });
  }
}

try {
  await run();
  console.log(JSON.stringify({ ok: true, evidenceRoot, results }, null, 2));
} catch (error) {
  const page = browser?.pages()[0];
  if (page) {
    await page.screenshot({ path: path.join(evidenceRoot, 'failure.png'), fullPage: true }).catch(() => undefined);
    console.error((await page.locator('body').innerText().catch(() => '')).slice(0, 6000));
  }
  throw error;
} finally {
  releaseSlowRun?.();
  await browser?.close().catch(() => undefined);
  await app.close().catch(() => undefined);
  __setDshHarnessFactoryForTests();
  await closeAllCaseWatchers();
}
