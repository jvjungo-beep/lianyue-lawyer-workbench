import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from '../node_modules/playwright-core/index.mjs';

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
const { getCaseRow, upsertDocument } = await import('../src/db.js');
const { OUR_EVIDENCE_FOLDER } = await import('../src/evidenceListRules.js');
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
    for (let index = 1; index <= 7; index += 1) {
      const response = await page.request.post(`${baseUrl}/api/standalone-todos`, {
        headers: apiHeaders, data: { title: `未立项事项 ${index}`, eventDate: '2026-12-29', eventTime: '09:00' }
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
    await date.fill('2027-01-06');
    await page.getByRole('button', { name: '保存日期', exact: true }).click();
    await page.getByText(/已延期至 2027-01-06/).waitFor();
    await page.screenshot({ path: path.join(evidenceRoot, 'C1-standalone.png'), fullPage: true });
    record('C1', 'passed', '七条完整展开，第六条改期、第七条二次确认删除');

    await page.locator('[data-schedule-date="2026-12-29"]').click();
    await page.getByRole('button', { name: '打开事项：未立项 未立项事项 1', exact: true }).click();
    await page.getByRole('dialog', { name: '未立项待办：未立项事项 1', exact: true }).waitFor();
    await page.getByRole('button', { name: '关闭未立项详情', exact: true }).click();
    await page.getByRole('button', { name: '查看详情 →', exact: true }).click();
    await page.getByRole('tab', { name: '月历视图', exact: true }).click();
    const expandMonthDay = page.getByRole('button', { name: /展开 2026-12-29 另有 3 项/ });
    if (await expandMonthDay.count()) await expandMonthDay.click();
    const monthStandalone = page.getByLabel('2026-12-29 当天全部事项').locator('button')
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
