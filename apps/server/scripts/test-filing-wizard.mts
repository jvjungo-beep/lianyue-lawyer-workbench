import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '../node_modules/playwright-core/index.mjs';

/**
 * 自包含 v0.70 向导隔离验收：
 * EXPECTED_CASE_ROOT=/var/folders/.../空目录 npx tsx apps/server/scripts/test-filing-wizard.mts
 * 只允许显式临时仓；正式 3090、真实案卷与所有真实金助理接口均不可触碰。
 */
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
if (!fs.existsSync(serverEntry)) throw new Error('请先构建隔离服务端 apps/server/dist/index.js');
const port = 3600 + Math.floor(Math.random() * 400);
if (port === 3090) throw new Error('严禁使用正式 3090');
const baseUrl = `http://127.0.0.1:${port}`;
const ledgerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'filing-v070-private-ledger-'));
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'filing-v070-browser-'));
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'filing-v070-evidence-'));
const runId = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
const title = (suffix: string) => `隔离v070-${runId}-${suffix}`;
const apiHeaders = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' };
const screenshots: string[] = [];
let server: ChildProcess | null = null;
let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null;
let serverLog = '';

interface MockProgress {
  caseId: string;
  status: string;
  fingerprint: string;
  nextStep: 'save_case' | 'submit_case' | 'verify' | null;
  inFlight: 'save_case' | 'submit_case' | 'verify' | null;
  ids: { project?: string; workflow?: string };
  workflowStatus: string | null;
  finalFormChecked: boolean;
  route: { status?: string; summary?: string; source?: string } | null;
  notice: string;
  preparation: Record<string, unknown>;
  draft?: Record<string, unknown>;
}

const runs = new Map<string, MockProgress>();
const checkOrder: string[] = [];
const confirmEvidence: string[] = [];
const beginSteps: string[] = [];
const unexpectedKinglex: string[] = [];
let officialTouched = false;
let sessionOpenCount = 0;
let openFormCount = 0;
const fingerprint = (caseId: string) => `mock-fingerprint-${caseId}`;
const mockSession = {
  browserOpen: true, loggedIn: true, empName: '隔离虚拟账号', companyName: '隔离虚拟律所',
  homeUrl: 'https://www.kinglex.cn/', message: '隔离 mock，未访问官方站点'
};
const mockDuplicates = [
  { caseId: 'MOCK-DUP-1', caseName: '隔离候选项目一', caseStatus: 1 },
  { caseId: 'MOCK-DUP-2', caseName: '隔离候选项目二', caseStatus: 2 }
];

function progressFor(caseId: string, draft: Record<string, unknown>): MockProgress {
  const clients = Array.isArray(draft.clients) ? draft.clients as Array<{ name?: unknown }> : [];
  const opponents = Array.isArray(draft.opponents) ? draft.opponents as Array<{ name?: unknown }> : [];
  return {
    caseId, status: 'ready', fingerprint: fingerprint(caseId), nextStep: 'save_case', inFlight: null,
    ids: {}, workflowStatus: null, finalFormChecked: false, route: null, notice: '隔离 mock 准备单',
    preparation: {
      conflict: { checked_parties: [...clients, ...opponents].map((party) => String(party.name || '')) },
      duplicate: { existing_project_id: '' }
    },
    draft
  };
}

async function installKinglexMocks(page: Page): Promise<void> {
  await page.route('**/api/kinglex/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const body = request.postData() ? JSON.parse(request.postData()!) as Record<string, unknown> : {};
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });

    if (pathname === '/api/kinglex/session/open') {
      sessionOpenCount += 1;
      return json(mockSession);
    }
    if (pathname === '/api/kinglex/session/status') return json(mockSession);
    if (pathname === '/api/kinglex/session/conflict-check') {
      checkOrder.push('conflict');
      const parties = Array.isArray(body.parties) ? body.parties.map(String) : [];
      return json({ ok: true, checkedParties: parties, resultText: `隔离利冲结果原文：${parties.join('、')}；返回内容仅供律师核对` });
    }
    if (pathname === '/api/kinglex/session/duplicate-check') {
      checkOrder.push('duplicate');
      return json({ ok: true, total: 2, records: mockDuplicates });
    }
    if (pathname === '/api/kinglex/filing/latest') {
      return json(runs.get(String(url.searchParams.get('caseId') || '')) || null);
    }
    if (pathname === '/api/kinglex/filing/prepare') {
      const caseId = String(body.caseId || '');
      const draft = body.draft as Record<string, unknown>;
      assert.ok(caseId && draft);
      const next = progressFor(caseId, draft);
      runs.set(caseId, next);
      return json({ ok: true, fingerprint: next.fingerprint, preparation: next.preparation, gates: [] });
    }
    if (pathname === '/api/kinglex/filing/open-form') {
      openFormCount += 1;
      const caseId = String(body.caseId || '');
      const current = runs.get(caseId);
      if (!current?.draft) return json({ message: 'mock 缺少准备单' }, 400);
      const clients = (current.draft.clients || []) as Array<{ name: string }>;
      const opponents = (current.draft.opponents || []) as Array<{ name: string }>;
      return json({
        fingerprint: current.fingerprint,
        message: '隔离真实表单回读原文：必填项、审批链与当事人弹层均已核对；未保存、未申请。',
        disabledFields: ['是否法援'],
        observedDefaults: {
          team: { teamId: 'MOCK-TEAM-ID', teamName: '隔离律师团队', displayLabel: '隔离虚拟账号 / 律师团队' },
          businessSupervisor: { empId: 'MOCK-EMP-ID', name: '隔离虚拟账号' },
          leadLawyer: { empId: 'MOCK-EMP-ID', name: '隔离虚拟账号' }
        },
        observedParties: {
          allMatched: true, clientMatch: '', clientReference: 'MOCK-CLIENT-REFERENCE',
          allocationReview: '无另行分配', sourceOriginator: '隔离回读开拓人',
          parties: [
            ...clients.map((party, index) => ({ role: 'client', name: party.name, officialId: `MOCK-C-${index + 1}`, matchEvidence: '隔离官方客户弹层唯一精确回读' })),
            ...opponents.map((party, index) => ({ role: 'opponent', name: party.name, officialId: `MOCK-O-${index + 1}`, matchEvidence: '隔离官方对方弹层唯一精确回读' }))
          ]
        },
        routeSummary: '隔离审批链：风控专员 → 隔离审批人',
        approver: { name: '叶慧如', role: '风控专员', empId: 'MOCK-APPROVER-ID' }
      });
    }
    if (pathname === '/api/kinglex/filing/approve') {
      const caseId = String(body.caseId || '');
      const current = runs.get(caseId);
      if (!current || body.fingerprint !== current.fingerprint) return json({ message: 'mock 指纹不一致' }, 400);
      current.status = 'authorized';
      current.nextStep = 'submit_case';
      current.route = { status: 'confirmed', summary: '隔离审批链：风控专员 → 隔离审批人', source: 'mock-open-form' };
      current.ids.project = 'MOCK-PROJECT-ID';
      return json(current);
    }
    if (pathname === '/api/kinglex/filing/confirm-final-form') {
      const current = runs.get(String(body.caseId || ''));
      if (!current || !String(body.evidence || '').includes('最终表单真实回读摘要')) return json({ message: 'mock 最终摘要无效' }, 400);
      current.finalFormChecked = true;
      confirmEvidence.push(String(body.evidence));
      return json(current);
    }
    if (pathname === '/api/kinglex/filing/begin') {
      const current = runs.get(String(body.caseId || ''));
      const step = String(body.step || '') as MockProgress['inFlight'];
      if (!current || !step || (step === 'submit_case' && !current.finalFormChecked)) return json({ message: 'mock begin 闸门未通过' }, 400);
      beginSteps.push(step);
      current.inFlight = step;
      return json(current);
    }
    unexpectedKinglex.push(`${request.method()} ${pathname}`);
    return json({ message: `未登记的隔离 mock：${pathname}` }, 400);
  });
  await page.route('https://www.kinglex.cn/**', async (route) => {
    officialTouched = true;
    await route.abort('blockedbyclient');
  });
}

async function waitForHealth(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        const health = await response.json() as { storageRoot?: string };
        assert.equal(new URL(baseUrl).port, String(port));
        assert.notEqual(new URL(baseUrl).port, '3090');
        assert.equal(path.resolve(String(health.storageRoot || '')), expectedRoot, 'GUI 启动前必须核对真实 health.storageRoot');
        return;
      }
    } catch { /* 等待随机端口隔离服务 */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`隔离服务未启动：${serverLog.slice(-1200)}`);
}

async function readApi<T>(page: Page, apiPath: string): Promise<T> {
  const response = await page.request.get(`${baseUrl}${apiPath}`, { headers: { 'X-Litigation-Workbench': '1' } });
  assert.equal(response.ok(), true, await response.text());
  return await response.json() as T;
}

async function writeApi<T>(page: Page, apiPath: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(`${baseUrl}${apiPath}`, {
    method: 'POST', headers: apiHeaders, data: JSON.stringify(body)
  });
  assert.equal(response.ok(), true, await response.text());
  return await response.json() as T;
}

async function capture(page: Page, name: string): Promise<void> {
  const target = path.join(output, `${String(screenshots.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: target, fullPage: true });
  screenshots.push(target);
}

async function openNew(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: '关闭', exact: true });
  if (await close.count() && await close.isVisible()) await close.click();
  await page.getByRole('button', { name: '连越专属律师工作台', exact: true }).click();
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '空白新建案件', exact: true }).click();
}

async function createCivil(page: Page, suffix: string, attorney: string): Promise<string> {
  await page.getByRole('textbox', { name: '案件名称', exact: true }).fill(title(suffix));
  await page.getByRole('combobox', { name: '业务类别', exact: true }).selectOption('civil');
  await page.getByLabel('案由', { exact: true }).fill('服务合同纠纷');
  await page.getByLabel('当前阶段', { exact: true }).fill('一审');
  await page.getByLabel(/承办律师/).fill(attorney);
  await page.getByLabel('委托方（多人用顿号分隔）', { exact: true }).fill(`${title(suffix)}-委托方甲`);
  await page.getByLabel('对方当事人（可多人）', { exact: true }).fill(`${title(suffix)}-对方乙`);
  await page.getByRole('button', { name: '建立案件并初始化目录 →', exact: true }).click();
  await page.getByRole('button', { name: '确认保存到上述位置并生成', exact: true }).waitFor();
  const cases = await readApi<{ cases: Array<{ id: string; name: string }> }>(page, '/api/cases');
  const created = cases.cases.find((item) => item.name === title(suffix));
  assert.ok(created);
  return created.id;
}

async function continueFromCase(page: Page): Promise<void> {
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('tab', { name: '案件资料', exact: true }).click();
  await page.getByRole('button', { name: '金助理立案 / 继续办理', exact: true }).click();
  await page.getByRole('button', { name: '保存当前完整准备单', exact: true }).waitFor();
}

async function saveDraft(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: '保存当前完整准备单', exact: true });
  await button.click();
  await page.getByText('台账待解决项', { exact: true }).waitFor();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((item) => item.textContent === '保存当前完整准备单' && !item.disabled));
}

async function selectManualConclusions(page: Page): Promise<void> {
  const conflict = page.getByLabel(/本人已核对本案利益冲突检索结果/);
  if (!(await conflict.isChecked())) await conflict.check();
  await page.getByLabel('查重结论', { exact: true }).selectOption('checked_clear');
  const group = page.getByLabel(/本人确认本案不属于群体性案件/);
  if (!(await group.isChecked())) await group.check();
  const reviewed = page.getByLabel(/已核对当前金助理正式表单的必填项/);
  if (!(await reviewed.isChecked())) await reviewed.check();
}

try {
  server = spawn(process.execPath, [serverEntry], {
    cwd: workspace,
    env: {
      ...process.env, PORT: String(port), CASE_STORAGE_ROOT: expectedRoot,
      KINGLEX_DATA_ROOT: ledgerRoot, NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout?.on('data', (chunk) => { serverLog = `${serverLog}${chunk}`.slice(-5000); });
  server.stderr?.on('data', (chunk) => { serverLog = `${serverLog}${chunk}`.slice(-5000); });
  await waitForHealth();

  browser = await chromium.launchPersistentContext(browserProfile, {
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, viewport: { width: 1440, height: 1050 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(15000);
  await installKinglexMocks(page);

  const lawyer1 = await writeApi<{ id: string; name: string }>(page, '/api/lawyers', {
    name: `隔离名册甲-${runId}`, phone: '10000000001', title: '律师', isDefault: true
  });
  const lawyer2 = await writeApi<{ id: string; name: string }>(page, '/api/lawyers', {
    name: `隔离名册乙-${runId}`, phone: '10000000002', title: '律师', isDefault: false
  });
  assert.ok(lawyer1.id && lawyer2.id);

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  await page.getByRole('button', { name: /^(开始使用|添加案件)$/ }).waitFor();
  if (await start.count()) await start.click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();
  const initialCases = (await readApi<{ cases: unknown[] }>(page, '/api/cases')).cases.length;

  // 固定收费：同一当事人来源、返回不重复建案、默认目录一次确认、唯一命名与结果失效。
  await openNew(page);
  const fixedCaseId = await createCivil(page, '固定与分期', lawyer1.name);
  await page.getByRole('button', { name: '上一步', exact: true }).click();
  await page.getByRole('button', { name: '继续办理委托手续 →', exact: true }).click();
  assert.equal((await readApi<{ cases: unknown[] }>(page, '/api/cases')).cases.length, initialCases + 1, '返回与继续不得重复建案');
  assert.match(await page.getByLabel('委托方 / 签约方', { exact: true }).inputValue(), /委托方甲/);
  assert.match(await page.getByLabel('对方当事人 / 刑事被告人', { exact: true }).inputValue(), /对方乙/);
  assert.equal(await page.getByRole('checkbox', { name: new RegExp(lawyer1.name) }).isChecked(), true, '唯一同名承办律师优先于默认名册');
  await page.getByLabel('主体类型', { exact: true }).selectOption('individual');
  await page.getByLabel('固定收费金额（元）', { exact: true }).fill('80000');
  const displayedTarget = await page.getByTestId('save-target-dir').innerText();
  assert.ok(displayedTarget.startsWith(`${expectedRoot}/`));
  assert.match(displayedTarget, /01_基础信息与代理手续\/01_委托合同与授权委托书$/);

  await page.getByRole('button', { name: '确认保存到上述位置并生成', exact: true }).click();
  await page.getByText(/已生成 4 份文书/).waitFor();
  await page.getByText(`完整保存目录：${displayedTarget}`, { exact: true }).waitFor();
  let documents = (await readApi<{ documents: Array<{ id: string; fileName: string }> }>(page, `/api/cases/${fixedCaseId}/documents`)).documents;
  assert.equal(documents.length, 4);
  await capture(page, 'fixed-generated-full-directory');

  const secondGeneration = page.waitForResponse((response) => response.url().includes('/retainer/generate') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '确认保存到上述位置并生成', exact: true }).click();
  assert.equal((await secondGeneration).ok(), true);
  documents = (await readApi<{ documents: Array<{ id: string; fileName: string }> }>(page, `/api/cases/${fixedCaseId}/documents`)).documents;
  assert.equal(documents.length, 8);
  assert.ok(documents.some((document) => document.fileName.includes('（2）')), '再次生成必须唯一命名，不能覆盖');

  await page.getByLabel('固定收费金额（元）', { exact: true }).fill('90000');
  assert.equal(await page.getByText(/已生成 4 份文书/).count(), 0, '任一文书输入变化立即隐藏旧 genResult');
  await page.getByRole('button', { name: '暂不生成，进入金助理立案 →', exact: true }).waitFor();
  await capture(page, 'generation-invalidated');
  await page.getByRole('button', { name: '暂不生成，进入金助理立案 →', exact: true }).click();
  await page.getByText(/已登录 隔离虚拟账号/).waitFor();
  assert.equal(sessionOpenCount, 1, '每次进入第三步只自动检查会话一次');

  // 固定收费分期：一次性应收字段隐藏，非法金额和恢复均由当前 UI 数据源处理。
  await page.getByLabel('付款方式', { exact: true }).selectOption('installments');
  assert.equal(await page.getByLabel('一次性收款条件', { exact: true }).count(), 0);
  await page.getByLabel('第1期金额', { exact: true }).fill('50000');
  await page.getByRole('button', { name: '增加一期', exact: true }).click();
  await page.getByLabel('第2期金额', { exact: true }).fill('40000');
  await page.getByLabel('第1期约定日期', { exact: true }).fill('2026-12-15');
  await page.getByLabel('第2期付款条件', { exact: true }).fill('隔离合同约定第二期');

  await page.getByRole('button', { name: '执行核对', exact: true }).click();
  await page.waitForFunction(() => (document.querySelector('textarea[aria-label="查重核对依据"]') as HTMLTextAreaElement | null)?.value.includes('实际返回记录：2 条'));
  assert.deepEqual(checkOrder.slice(-2), ['conflict', 'duplicate'], '一个按钮串行调用利冲再查重');
  assert.match(await page.getByLabel('利冲核对依据', { exact: true }).inputValue(), /实际回读 2 人/);
  assert.match(await page.getByLabel('查重核对依据', { exact: true }).inputValue(), /实际返回记录：2 条；接口报告总数：2 条/);
  assert.equal(await page.getByLabel('利冲核对依据', { exact: true }).getAttribute('readonly'), '');
  assert.equal(await page.getByLabel('查重核对依据', { exact: true }).getAttribute('readonly'), '');
  await selectManualConclusions(page);
  await saveDraft(page);
  let fixedDraft = runs.get(fixedCaseId)?.draft;
  assert.deepEqual((fixedDraft?.feePlans as Array<{ amountCents: number }>).map((plan) => plan.amountCents), [5000000, 4000000]);

  const opensBeforeRestore = sessionOpenCount;
  await continueFromCase(page);
  await page.getByText(/已登录 隔离虚拟账号/).waitFor();
  assert.equal(sessionOpenCount, opensBeforeRestore + 1, '恢复进入第三步同样只自动尝试一次');
  assert.equal(await page.getByLabel('第1期金额', { exact: true }).inputValue(), '50000');
  assert.equal(await page.getByLabel('第2期金额', { exact: true }).inputValue(), '40000');
  assert.equal((await readApi<{ cases: unknown[] }>(page, '/api/cases')).cases.length, initialCases + 1, '恢复不得重复建案');
  await saveDraft(page);
  await capture(page, 'installments-restored-auto-evidence');

  // open-form：逐人 officialId/matchEvidence 进入草稿；法援依据只读；最终勾选前严禁 confirm/begin。
  await page.getByRole('button', { name: '打开真实表单核对（不保存）', exact: true }).click();
  await page.getByText('隔离真实表单回读原文：必填项、审批链与当事人弹层均已核对；未保存、未申请。', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('客户档案核对方式', { exact: true }).inputValue(), 'matched');
  assert.equal(await page.getByLabel('案源开拓人', { exact: true }).inputValue(), '隔离回读开拓人');
  assert.equal(await page.getByLabel('人员分配核对说明', { exact: true }).inputValue(), '无另行分配');
  await page.getByText(/禁用不等于非法援/).waitFor();
  assert.match(await page.getByLabel('法援禁用真实依据', { exact: true }).inputValue(), /隔离真实表单回读原文/);
  assert.equal(await page.getByLabel('法援禁用真实依据', { exact: true }).getAttribute('readonly'), '');

  await page.getByRole('button', { name: '核对完整内容并批准', exact: true }).click();
  await page.getByText(/已批准 · 当前环节：申请立案/).waitFor();
  fixedDraft = runs.get(fixedCaseId)?.draft;
  assert.equal((fixedDraft?.clients as Array<{ officialId: string }>)[0].officialId, 'MOCK-C-1');
  assert.equal((fixedDraft?.opponents as Array<{ officialId: string }>)[0].officialId, 'MOCK-O-1');
  assert.equal((fixedDraft?.caseFlags as { legalAid: string }).legalAid, 'disabled_verified');
  assert.match(await page.getByLabel('最终表单真实回读摘要', { exact: true }).inputValue(), /MOCK-C-1/);
  assert.equal(await page.getByLabel('最终表单真实回读摘要', { exact: true }).getAttribute('readonly'), '');

  await page.getByRole('button', { name: '开始申请立案（先核验表单和审批链）', exact: true }).click();
  await page.waitForTimeout(150);
  assert.equal(confirmEvidence.length, 0, '最终确认未勾选不得 confirm-final-form');
  assert.equal(beginSteps.length, 0, '最终确认未勾选不得 begin');
  const finalConfirmed = page.getByLabel(/本人已逐项核对上述真实回读摘要/);
  await finalConfirmed.check();
  await page.getByRole('button', { name: '开始申请立案（先核验表单和审批链）', exact: true }).click();
  await page.getByText(/已有“申请立案”操作待核对/).waitFor();
  assert.equal(confirmEvidence.length, 1);
  assert.deepEqual(beginSteps, ['submit_case']);
  assert.match(confirmEvidence[0], /隔离真实表单回读原文/);
  assert.match(confirmEvidence[0], /MOCK-C-1/);
  assert.match(confirmEvidence[0], /隔离审批链：风控专员 → 隔离审批人/);
  await capture(page, 'final-form-confirmed-with-real-summary');

  // 半风险：只采集前期金额与比例；律师变化作废旧生成结果；恢复不猜固定费用。
  await openNew(page);
  const riskCaseId = await createCivil(page, '半风险', lawyer1.name);
  await page.getByLabel('主体类型', { exact: true }).selectOption('organization');
  await page.getByText('签署前补充信息（可后补）', { exact: true }).click();
  await page.getByLabel('公司法定代表人', { exact: true }).fill('隔离法定代表人');
  await page.getByLabel('收费类型', { exact: true }).selectOption('semi-risk');
  await page.getByLabel('风险前期金额（元）', { exact: true }).fill('30000');
  await page.getByLabel('执行回款比例（%）', { exact: true }).fill('5');
  const riskGeneration = page.waitForResponse((response) => response.url().includes(`/${riskCaseId}/retainer/generate`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: '确认保存到上述位置并生成', exact: true }).click();
  const riskResponse = await riskGeneration;
  const riskPayload = await riskResponse.json() as { success: boolean; files: unknown[]; errors: string[]; pendingItems: string[] };
  assert.equal(riskResponse.ok(), true, JSON.stringify(riskPayload));
  assert.equal(riskPayload.success, true, JSON.stringify(riskPayload));
  const riskSuccessText = `已生成 ${riskPayload.files.length} 份文书`;
  await page.getByText(riskSuccessText, { exact: true }).waitFor();
  await page.getByRole('checkbox', { name: new RegExp(lawyer2.name) }).check();
  assert.equal(await page.getByText(riskSuccessText, { exact: true }).count(), 0, '律师变化必须作废旧 genResult');
  await page.getByRole('button', { name: '暂不生成，进入金助理立案 →', exact: true }).click();
  assert.equal(await page.getByLabel('付款方式', { exact: true }).count(), 0, '半风险不显示一次性/分期');
  assert.equal(await page.getByLabel('一次性收款条件', { exact: true }).count(), 0);
  await saveDraft(page);
  const riskDraft = runs.get(riskCaseId)?.draft;
  assert.equal(riskDraft?.feeMode, 'risk');
  assert.equal(riskDraft?.feeAmountCents, null);
  assert.equal(riskDraft?.upfrontFeeCents, 3000000);
  assert.equal(riskDraft?.riskPercent, 5);
  assert.equal(riskDraft?.paymentMethod, '');
  assert.deepEqual(riskDraft?.feePlans, []);
  await continueFromCase(page);
  assert.equal(await page.getByLabel('风险前期金额（元）', { exact: true }).inputValue(), '30000');
  assert.equal(await page.getByLabel('执行回款比例（%）', { exact: true }).inputValue(), '5');
  await capture(page, 'semi-risk-restored');

  assert.equal((await readApi<{ cases: unknown[] }>(page, '/api/cases')).cases.length, initialCases + 2);
  assert.deepEqual(unexpectedKinglex, [], '所有金助理接口都必须有隔离 mock');
  assert.equal(officialTouched, false, '不得访问真实金助理官方站点');
  assert.ok(openFormCount >= 2);
  console.log(JSON.stringify({
    ok: true,
    baseUrl,
    expectedCaseRoot: expectedRoot,
    scenarios: [
      '固定收费与本案目录一次确认', '返回/继续/恢复不重复建案', '文书生成与唯一命名',
      '文书输入及律师变化作废旧结果', '固定收费分期与恢复', '半风险费用与恢复',
      '第三步自动会话一次', '合并执行核对及真实只读依据', 'open-form 逐人匹配与法援禁用',
      '最终勾选前阻断 confirm/begin', '最终确认发送真实摘要'
    ],
    previewCallback: 'onPreviewGenerated(caseId, genResult) 已提供；App 右栏接线后由主 agent 补测',
    officialTouched,
    screenshots
  }, null, 2));
} catch (error) {
  if (browser) {
    const page = browser.pages()[0];
    if (page) await capture(page, 'failure').catch(() => undefined);
  }
  console.error(error);
  console.error(JSON.stringify({ baseUrl, expectedCaseRoot: expectedRoot, screenshots, serverLog: serverLog.slice(-1200) }));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server && !server.killed) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      server?.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}
