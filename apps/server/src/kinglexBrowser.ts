import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FilingApprover, FilingDraft, KinglexConflictResult, KinglexDuplicateRecord, KinglexFilingProgress, KinglexSessionStatus } from '@litigation/shared';
import { FILING_PUBLIC_INTEREST_OPTIONS } from '@litigation/shared';
import { confirmRoute, KINGLEX_ORIGIN, latestFiling } from './kinglexService.js';

type PlaywrightCore = typeof import('playwright-core');
type Page = import('playwright-core').Page;
type FrameLocator = import('playwright-core').FrameLocator;
type BrowserContext = import('playwright-core').BrowserContext;
let playwrightModule: PlaywrightCore | null = null;

async function loadPlaywright(): Promise<PlaywrightCore> {
  if (!playwrightModule) playwrightModule = await import('playwright-core');
  return playwrightModule;
}

function detectChrome(): string {
  const candidates = [process.env.KINGLEX_CHROME_PATH || '', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].filter(Boolean);
  const executable = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executable) throw new Error('未找到本机 Chrome/Chromium/Edge，可用 KINGLEX_CHROME_PATH 指定浏览器路径');
  return executable;
}

interface SessionHolder {
  context: BrowserContext | null;
  page: Page | null;
  launching: Promise<KinglexSessionStatus> | null;
  operation: Promise<unknown>;
  connectedBrowser: import('playwright-core').Browser | null;
  dialogMessage: string;
}

const session: SessionHolder = { context: null, page: null, launching: null, operation: Promise.resolve(), connectedBrowser: null, dialogMessage: '' };
const guardedPages = new WeakSet<Page>();

/** 同一 Chrome 被多个 CDP 客户端连接时，提示框可能被另一方先行关闭；不能让竞态拖垮工作台。 */
export function installPageDialogGuard(page: Page): void {
  if (guardedPages.has(page)) return;
  guardedPages.add(page);
  page.on('dialog', (dialog) => {
    session.dialogMessage = dialog.message().slice(0, 1000);
    void dialog.dismiss().catch(() => { session.dialogMessage ||= '页面提示已被另一连接关闭'; });
  });
}

export function takePageDialogMessage(): string {
  const message = session.dialogMessage;
  session.dialogMessage = '';
  return message;
}
const LAW_FIRM_NAME = '广东连越（深圳）律师事务所';

export function profileDir(): string {
  return path.join(os.homedir(), '.kinglex-workbench', 'profile');
}

/** 凭据只能填进这个固定的、HTTPS 的官方站点，不能跟随任意重定向。 */
export function assertTrustedKinglexUrl(rawUrl: string): void {
  const url = new URL(rawUrl);
  if (url.origin !== KINGLEX_ORIGIN || url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('当前不是已校验的金助理 HTTPS 页面，已停止自动登录或资料填写');
  }
}

async function trustedPage(page: Page): Promise<void> {
  assertTrustedKinglexUrl(page.url());
  if (page.isClosed()) throw new Error('金助理页面已关闭，请重新打开会话');
}

async function inPageFetch(page: Page, apiPath: string, body: unknown): Promise<{ code: number; msg?: string; data?: unknown; raw?: string }> {
  if (!/^\/v3\/api\/[a-zA-Z0-9/_-]+$/.test(apiPath)) throw new Error('金助理接口路径不合法');
  await trustedPage(page);
  const response = await page.evaluate(async ({ apiPath, body }) => {
    try {
      const resp = await fetch(apiPath, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      if (new URL(resp.url).origin !== location.origin) return { code: -1, raw: '接口发生了跨站重定向，已停止' };
      const contentType = resp.headers.get('content-type') || '';
      if (!resp.ok || !contentType.includes('application/json')) {
        return { code: -1, raw: `金助理返回了非预期响应（HTTP ${resp.status}），请重新打开会话` };
      }
      return await resp.json();
    } catch (error) {
      return { code: -1, raw: `浏览器内请求失败：${(error as Error).message}` };
    }
  }, { apiPath, body }) as { code: number; msg?: string; data?: unknown; raw?: string };
  await trustedPage(page);
  return response;
}

export function sessionIdentity(data: { user?: { empName?: string; company?: { companyName?: string } }; company?: { companyName?: string } } | undefined): { empName: string; companyName: string } {
  return { empName: data?.user?.empName || '', companyName: data?.user?.company?.companyName || data?.company?.companyName || '' };
}

async function checkLogin(page: Page): Promise<KinglexSessionStatus> {
  await trustedPage(page);
  const userData = await inPageFetch(page, '/v3/api/account/getUserData', {});
  if (userData.code !== 0) return { browserOpen: true, loggedIn: false, homeUrl: page.url(), message: '登录态无效，请重新登录' };
  const { empName, companyName } = sessionIdentity(userData.data as Parameters<typeof sessionIdentity>[0]);
  if (companyName !== LAW_FIRM_NAME) return { browserOpen: true, loggedIn: false, homeUrl: page.url(), message: '当前登录机构与律师事务所不一致，已禁止写入' };
  return { browserOpen: true, loggedIn: true, empName, companyName, homeUrl: page.url() };
}

function credentialsFile(): string {
  return path.join(os.homedir(), '.kinglex-workbench', 'credentials.json');
}

function readCredentials(): { account: string; password: string } | null {
  try {
    const account = process.env.KINGLEX_ACCOUNT;
    const password = process.env.KINGLEX_PASSWORD;
    if (account && password) return { account, password };
    const raw = JSON.parse(fs.readFileSync(credentialsFile(), 'utf-8')) as { account?: string; password?: string };
    return raw.account && raw.password ? { account: raw.account, password: raw.password } : null;
  } catch { return null; }
}

export async function saveCredentials(account: string, password: string): Promise<void> {
  const credentials = path.dirname(credentialsFile());
  if (fs.existsSync(credentials)) fs.chmodSync(credentials, 0o700);
  if (fs.existsSync(profileDir())) fs.chmodSync(profileDir(), 0o700);
  fs.mkdirSync(credentials, { recursive: true, mode: 0o700 });
  const temporary = `${credentialsFile()}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ account, password }), { mode: 0o600 });
  fs.renameSync(temporary, credentialsFile());
}

export function hasCredentials(): boolean {
  return readCredentials() !== null;
}

async function autoLogin(page: Page): Promise<boolean> {
  const creds = readCredentials();
  if (!creds) return false;
  await page.goto(`${KINGLEX_ORIGIN}/ui/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  assertTrustedKinglexUrl(page.url());
  const filled = await page.evaluate((payload) => {
    const inputs = Array.from(document.querySelectorAll('input')).filter((el) => el.offsetParent !== null && el.type !== 'hidden');
    const accountInput = inputs.find((el) => el.type === 'tel' || el.type === 'text' || /手机|账号|帐号|user|phone|account/i.test(el.placeholder || el.name));
    const passwordInput = inputs.find((el) => el.type === 'password');
    if (!accountInput || !passwordInput) return false;
    for (const [element, value] of [[accountInput, payload.account], [passwordInput, payload.password]] as const) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set?.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }, creds);
  if (!filled) throw new Error('未识别到金助理登录表单，请人工登录，未自动填写凭据');
  const button = page.locator('button, .el-button').filter({ hasText: /^\s*登\s*录\s*$/ }).filter({ visible: true }).first();
  if (await button.count() !== 1) throw new Error('未找到唯一的登录按钮，请人工登录');
  await button.click();
  await page.waitForURL((url) => url.origin === KINGLEX_ORIGIN && !url.pathname.includes('/ui/login'), { timeout: 20000 }).catch(() => undefined);
  assertTrustedKinglexUrl(page.url());
  return (await inPageFetch(page, '/v3/api/account/getUserData', {})).code === 0;
}

export function cdpEndpoint(): string {
  const port = Number(process.env.KINGLEX_CDP_PORT || 9223);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CDP 端口无效');
  return `http://127.0.0.1:${port}`;
}

function resetClosedSession(): void {
  try {
    if (session.context && session.context.pages().length === 0) {
      session.context = null; session.page = null;
    }
  } catch { session.context = null; session.page = null; }
  if (session.page?.isClosed()) session.page = null;
}

export async function openSession(): Promise<KinglexSessionStatus> {
  resetClosedSession();
  if (session.launching) return session.launching;
  session.launching = (async () => {
    const playwright = await loadPlaywright();
    if (!session.context) {
      try {
        // 复用用户或工作台已启动的同一实例，不创建第二份浏览器 Profile。
        session.connectedBrowser = await playwright.chromium.connectOverCDP(cdpEndpoint(), { timeout: 2500 });
        session.context = session.connectedBrowser.contexts()[0] || null;
      } catch { session.connectedBrowser = null; }
    }
    if (!session.context) {
      fs.mkdirSync(profileDir(), { recursive: true, mode: 0o700 });
      session.context = await playwright.chromium.launchPersistentContext(profileDir(), {
        executablePath: detectChrome(), headless: false,
        // 如本机代理导致证书链异常，须由用户显式配置，不在代码中默认关闭验证。
        ignoreHTTPSErrors: process.env.KINGLEX_ALLOW_UNTRUSTED_CERT === '1',
        viewport: { width: 1440, height: 900 },
        args: [`--remote-debugging-port=${new URL(cdpEndpoint()).port}`, '--remote-debugging-address=127.0.0.1']
      });
    }
    session.context.on('close', () => { session.context = null; session.page = null; });
    session.page = session.context.pages().find((page) => {
      try { assertTrustedKinglexUrl(page.url()); return !page.isClosed(); } catch { return false; }
    }) || await session.context.newPage();
    session.page.on('close', () => { if (session.page?.isClosed()) session.page = null; });
    installPageDialogGuard(session.page);
    if (!session.page.url().startsWith(`${KINGLEX_ORIGIN}/`)) await session.page.goto(`${KINGLEX_ORIGIN}/ui/work/home`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await trustedPage(session.page);
    let status = await checkLogin(session.page);
    if (!status.loggedIn && !status.message?.includes('机构')) {
      if (await autoLogin(session.page)) {
        await session.page.goto(`${KINGLEX_ORIGIN}/ui/work/home`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        status = await checkLogin(session.page);
      }
    }
    return status;
  })().finally(() => { session.launching = null; });
  return session.launching;
}

export async function getSessionStatus(): Promise<KinglexSessionStatus> {
  resetClosedSession();
  if (!session.context || !session.page) return { browserOpen: false, loggedIn: false };
  try { return await checkLogin(session.page); } catch (error) { return { browserOpen: true, loggedIn: false, message: `会话检查失败：${(error as Error).message}` }; }
}

export async function closeSession(): Promise<void> {
  if (session.connectedBrowser) {
    await session.connectedBrowser.close();
  } else if (session.context) {
    await session.context.close().catch(() => undefined);
  }
  session.context = null; session.page = null; session.connectedBrowser = null;
}

async function serialized<T>(action: (page: Page) => Promise<T>): Promise<T> {
  const result = session.operation.then(async () => {
    session.dialogMessage = '';
    const opened = await openSession();
    if (!opened.loggedIn || !session.page) throw new Error(opened.message || '请先登录金助理并核对律师事务所');
    return action(session.page);
  });
  session.operation = result.catch(() => undefined);
  return result;
}

/** 只在识别到与本案当事人一致的真实结果区域时返回成功。 */
export async function runConflictCheck(parties: string[]): Promise<KinglexConflictResult> {
  const checkedParties = [...new Set(parties.map((name) => name.trim()).filter(Boolean))];
  if (!checkedParties.length) return { ok: false, message: '当事人列表为空', checkedParties };
  return serialized(async (page) => {
    await page.goto(`${KINGLEX_ORIGIN}/ui/shortcut/conflict-new`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const input = page.getByPlaceholder('如需同时检索多个当事人，请使用逗号、分号或顿号隔开', { exact: true });
    await input.waitFor({ state: 'visible', timeout: 15000 });
    await input.fill(checkedParties.join('、'));
    const search = page.getByRole('button', { name: '检索', exact: true }).filter({ visible: true });
    if (await search.count() !== 1 || !(await search.isEnabled())) return { ok: false, message: '未找到可执行的检索按钮，未视为完成检索', checkedParties };
    const responsePromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/v3/api/web/conflict/v2/getConflictMark' &&
      response.request().method() === 'POST' &&
      checkedParties.every((name) => (response.request().postData() || '').includes(name))
    , { timeout: 20000 });
    await search.click();
    const response = await responsePromise;
    const receipt = await response.json() as { code?: number; msg?: string };
    if (!response.ok() || receipt.code !== 0) return { ok: false, message: `利冲接口未成功：${receipt.msg || response.status()}`, checkedParties };
    await page.getByText('冲突结果加载中...', { exact: true }).first().waitFor({ state: 'hidden', timeout: 20000 }).catch(() => undefined);
    const resultText = (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim().slice(0, 5000);
    const compact = resultText.replace(/\s+/g, '');
    if (compact.includes('冲突结果加载中') || !compact.includes('当事人名称') || !checkedParties.every((name) => compact.includes(name))) {
      return { ok: false, message: '结果区域未能确认覆盖本案全部当事人，请人工核对', checkedParties };
    }
    return { ok: true, resultText, checkedParties };
  });
}

export async function runDuplicateCheck(caseName: string): Promise<{ ok: boolean; total?: number; records?: KinglexDuplicateRecord[]; message?: string }> {
  if (!caseName.trim()) return { ok: false, message: '案件名称为空' };
  return serialized(async (page) => {
    const now = new Date();
    const resp = await inPageFetch(page, '/v3/api/comprehensive/getCaseList', {
      caseName: [caseName.trim()], moneyType: 1, dateType: 1,
      startTime: '2000-01-01 00:00:00', endTime: `${now.getFullYear() + 5}-12-31 23:59:59`,
      pageQueryDto: { currentPage: 1, size: 50 }
    });
    if (resp.code !== 0) return { ok: false, message: `重复项目核对失败：${resp.msg || resp.raw || `code=${resp.code}`}` };
    const data = resp.data as { total?: string | number; records?: KinglexDuplicateRecord[] } | undefined;
    const records = (data?.records || []).map((record) => ({ caseId: String(record.caseId || ''), caseName: String(record.caseName || ''), caseStatus: record.caseStatus }));
    if (records.some((record) => !record.caseId)) return { ok: false, message: '候选项目缺少编号，请人工核对' };
    return { ok: true, total: Number(data?.total || 0), records };
  });
}

async function currentCaseFrame(page: Page): Promise<FrameLocator | undefined> {
  const visible = page.locator('iframe.iframe').filter({ visible: true });
  if (await visible.count() === 0) return undefined;
  if (await visible.count() !== 1) throw new Error('可见项目表单不唯一，已停止操作');
  return visible.contentFrame();
}

function scopeStageOption(frame: FrameLocator, stage: string) {
  return frame.locator('li').filter({ has: frame.locator('input[name="proxyTrial"]') }).filter({ has: frame.getByText(stage, { exact: true }) });
}

async function selectCaseOption(frame: FrameLocator, label: string, optionLabel: string, fieldName: string, expectedValue?: string): Promise<void> {
  const button = frame.getByRole('button', { name: label, exact: true }).filter({ visible: true });
  if (await button.count() !== 1) throw new Error(`未找到唯一的“${label}”选择框`);
  if (await button.getAttribute('aria-disabled') === 'true') throw new Error(`“${label}”当前禁用，请按页面提示记录依据，不擅自填值`);
  await button.click();
  const option = button.locator('xpath=..').locator('li').filter({ hasText: new RegExp(`^${optionLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).filter({ visible: true });
  if (await option.count() !== 1) throw new Error(`“${label}”没有唯一的“${optionLabel}”选项`);
  const optionValue = await option.getAttribute('data-value');
  if (!optionValue || (expectedValue !== undefined && optionValue !== expectedValue)) throw new Error(`“${label}”选项值与真实页面登记不一致`);
  await option.click();
  const input = frame.locator(`input[name="${fieldName}"]`);
  if (await input.count() !== 1) throw new Error(`“${label}”的核对字段不唯一`);
  const actual = await input.inputValue();
  if (actual !== optionValue) throw new Error(`“${label}”点击后未核对到所选值`);
}

async function selectYesNo(frame: FrameLocator, label: string, value: boolean, falseLabel = '否'): Promise<void> {
  const fieldName = { '是否涉外': 'isForeign', '是否法援': 'isLegalAid' }[label];
  if (!fieldName) throw new Error('未登记的事实字段');
  await selectCaseOption(frame, label, value ? '是' : falseLabel, fieldName);
}

async function selectProxySide(frame: FrameLocator, position: unknown): Promise<void> {
  const label = String(position || '');
  const input = frame.locator('input[name="proxyType"]');
  if (await input.count() !== 1) throw new Error('代理立场字段不唯一');
  const wrapper = input.locator('xpath=..');
  const trigger = wrapper.locator('span.cksyrw').filter({ visible: true });
  if (await trigger.count() !== 1) throw new Error('未找到唯一的代理立场选择框');
  await trigger.click();
  const option = wrapper.locator('#proxySideUL li').filter({ hasText: new RegExp(`^${label}$`) }).filter({ visible: true });
  if (await option.count() !== 1) throw new Error(`当前审理阶段没有唯一的“${label}”代理立场选项，请人工核对`);
  const expected = await option.getAttribute('data-value');
  await option.click();
  if (!expected || await input.inputValue() !== expected) throw new Error('代理立场点击后未核对到所选值');
}

export interface KinglexObservedDefaults {
  team: { teamId: string; teamName: string; displayLabel: string };
  businessSupervisor: { empId: string; name: string };
  leadLawyer: { empId: string; name: string };
}

async function hiddenValue(frame: FrameLocator, name: string): Promise<string> {
  const input = frame.locator(`input[name="${name}"]`);
  if (await input.count() !== 1) throw new Error(`真实表单字段 ${name} 不唯一`);
  return (await input.inputValue()).trim();
}

async function readSinglePerson(frame: FrameLocator, triggerId: string, idName: string, textName: string, empName: string): Promise<{ empId: string; name: string }> {
  const empId = await hiddenValue(frame, idName);
  const name = await hiddenValue(frame, textName);
  if (!empId || name !== empName) throw new Error(`“${textName}”未由团队选择自动回读为当前账号，已停止，不默认其他人员`);
  const selected = frame.locator(`#${triggerId} .lawyer_empName_selected_input`).filter({ visible: true });
  const selectedText = await selected.count() === 1 ? (await selected.innerText()).replace(/\s+/g, '').replace(/[x×]$/i, '') : '';
  if (await selected.count() !== 1 || await selected.getAttribute('data-value') !== empId || selectedText !== empName) {
    throw new Error(`“${textName}”的可见选择与隐藏 empId 不一致`);
  }
  return { empId, name };
}

async function selectCurrentAccountTeam(frame: FrameLocator, empName: string, draft: FilingDraft): Promise<KinglexObservedDefaults> {
  if (!empName) throw new Error('当前会话未回传账号姓名，不能默认团队或人员');
  let teamId = await hiddenValue(frame, 'teamId');
  let teamName = await hiddenValue(frame, 'teamName');
  let managerEmpId = '';
  if (!teamId && !teamName) {
    const trigger = frame.locator('#teamId_div').filter({ visible: true });
    if (await trigger.count() !== 1) throw new Error('未找到唯一的所属团队选择器');
    await trigger.click();
    const candidates = frame.locator('.team_biaoqian_div_nameSelect1_gr').filter({ visible: true });
    await candidates.first().waitFor({ state: 'visible', timeout: 10000 });
    const matches: number[] = [];
    for (let index = 0; index < await candidates.count(); index++) {
      const candidate = candidates.nth(index);
      if (await candidate.getAttribute('manageempname') === empName && await candidate.getAttribute('grade') === '2' && (await candidate.innerText()).trim() === empName) {
        matches.push(index);
      }
    }
    if (matches.length !== 1) throw new Error(`当前账号“${empName}”的律师团队选项不是唯一项，停止后续操作`);
    const selected = candidates.nth(matches[0]);
    managerEmpId = (await selected.getAttribute('manageempid') || '').trim();
    const expectedTeamId = (await selected.getAttribute('name') || '').trim();
    await selected.click();
    teamId = await hiddenValue(frame, 'teamId');
    teamName = await hiddenValue(frame, 'teamName');
    if (!managerEmpId || !expectedTeamId || teamId !== expectedTeamId) throw new Error('团队选择后 teamId/管理人 empId 回读不一致');
  }
  if (!teamId || teamName !== empName) throw new Error('已有团队与当前账号不一致或缺少 teamId，未覆盖，请人工核对');
  const businessSupervisor = await readSinglePerson(frame, 'chargeRersonEmpid_div', 'chargeRersonEmpid', 'chargeRerson', empName);
  const leadLawyer = await readSinglePerson(frame, 'undertaHostkeEmpId_div', 'undertaHostkeEmpId', 'undertaHostkeEmpName', empName);
  if (businessSupervisor.empId !== leadLawyer.empId || (managerEmpId && managerEmpId !== businessSupervisor.empId)) {
    throw new Error('团队管理人、业务主管与主办律师的 empId 不一致，停止后续操作');
  }
  for (const [label, before, actual] of [['所属团队', draft.team, teamName], ['业务主管', draft.businessSupervisor, businessSupervisor.name], ['主办律师', draft.leadLawyer, leadLawyer.name]] as const) {
    if (before && before !== actual) throw new Error(`准备单${label}“${before}”与真实页面回读“${actual}”不一致，未覆盖`);
  }
  return { team: { teamId, teamName, displayLabel: `${empName}律师团队` }, businessSupervisor, leadLawyer };
}

async function selectRiskFee(frame: FrameLocator, draft: FilingDraft): Promise<void> {
  if (draft.upfrontFeeCents === null) throw new Error('旧风险草稿或当前草稿缺少前期金额，请补录，系统不会从费用表述猜测');
  if (draft.riskPercent === null) throw new Error('风险收费必须填写执行回款比例');
  await frame.locator('[name="chargeTypeSmall"][value="6"]').filter({ visible: true }).check();
  const basis = frame.locator('.payment_left_lebel').filter({ has: frame.locator('[name="riskRateType"]') });
  if (await basis.count() !== 1) throw new Error('风险比例基数容器不唯一');
  const trigger = basis.locator('.payment_left_txt').filter({ visible: true });
  if (await trigger.count() !== 1) throw new Error('风险比例基数选择器不唯一');
  await trigger.click();
  const execution = basis.locator('li[data-value="1"]').filter({ hasText: /^按执行回款$/ }).filter({ visible: true });
  if (await execution.count() !== 1) throw new Error('“按执行回款”不是唯一真实选项');
  await execution.click();
  if (await hiddenValue(frame, 'riskRateType') !== '1') throw new Error('风险比例基数点击后未回读为“按执行回款”');
  const upfront = frame.locator('input[name="contractMoney"]').filter({ visible: true });
  const rate = frame.locator('input[name="riskChargeRate"]').filter({ visible: true });
  if (await upfront.count() !== 1 || await rate.count() !== 1) throw new Error('半风险前期金额或比例控件不唯一');
  await upfront.fill((draft.upfrontFeeCents / 100).toFixed(2));
  await rate.fill(String(draft.riskPercent));
  if (await upfront.inputValue() !== (draft.upfrontFeeCents / 100).toFixed(2) || await rate.inputValue() !== String(draft.riskPercent)) {
    throw new Error('半风险前期金额或比例填写后回读不一致');
  }
  // 页面会自动出现“律师费/风险费用”应收行；本流程只填前期金额与回款比例，不编造应收日期或金额。
}

export function uniqueApproverMatch<T extends FilingApprover>(candidates: T[], expected: FilingApprover): T {
  const matches = candidates.filter((candidate) => candidate.name === expected.name && candidate.role === expected.role && candidate.empId.trim());
  if (matches.length !== 1) throw new Error(`审批人“${expected.name}（${expected.role}）”的唯一匹配数为 ${matches.length}；已停止后续线上动作`);
  return matches[0];
}

export function observedRouteSummary(flow: string, approvalText: string, approver: FilingApprover): string {
  const normalizedFlow = flow.replace(/\s+/g, ' ').trim();
  const normalizedApprovers = approvalText.replace(/\s+/g, ' ').trim();
  if (!normalizedFlow || !normalizedApprovers || !approver.empId) throw new Error('真实审批流程、审批人和 empId 均须回读');
  if (/(^|\s)\+\d+($|\s)/.test(normalizedApprovers)) throw new Error('审批人仍有“+N”折叠项，请展开完整审批链后再试');
  if (!normalizedApprovers.includes(approver.name)) throw new Error('真实审批链未显示已回读的默认审批人');
  return `审批流程：${normalizedFlow}；审批人：${normalizedApprovers}；默认审批人已核对：${approver.name}（${approver.role}，empId=${approver.empId}）`;
}

async function confirmObservedApprovalRoute(currentPage: Page, progress: KinglexFilingProgress): Promise<{ routeSummary: string; approver: FilingApprover }> {
  const projectId = progress.ids.project || '';
  if (!projectId) throw new Error('缺少已保存项目编号，不能核对审批链');
  const pages = (session.context?.pages() || [currentPage]).filter((page) => {
    try {
      assertTrustedKinglexUrl(page.url());
      const url = new URL(page.url());
      return url.pathname === '/ui/project/caseHome' && url.searchParams.get('ids') === projectId && !page.isClosed();
    } catch { return false; }
  });
  if (pages.length !== 1) throw new Error('请在托管浏览器打开且仅打开本案的申请立案页面；未导航或新建其他项目');
  const page = pages[0];
  await trustedPage(page);
  const flowInput = page.locator('input[placeholder="选择相关流程"]').filter({ visible: true });
  const approvalLabel = page.getByText('审批人', { exact: true }).filter({ visible: true });
  if (await flowInput.count() !== 1 || await approvalLabel.count() !== 1) throw new Error('当前页面未显示唯一的审批流程与审批人，已停止');
  const approvalRow = approvalLabel.locator('xpath=ancestor::div[contains(@class,"k-apply-cell")][1]');
  if (await approvalRow.count() !== 1 || await approvalRow.locator('.approval-tags').filter({ visible: true }).count() !== 1) throw new Error('审批人区域不唯一，已停止');
  const options = page.locator('li[data-id], li[data-emp-id], li[data-empid], [role="option"][data-id], [role="option"][data-emp-id]').filter({ visible: true });
  const candidates: Array<FilingApprover & { index: number }> = [];
  for (let index = 0; index < await options.count(); index++) {
    const option = options.nth(index);
    const content = (await option.innerText()).replace(/\s+/g, ' ').trim();
    const name = (await option.getAttribute('data-name') || await option.getAttribute('data-empname') || '').trim() || (content.includes(progress.draft!.approver.name) ? progress.draft!.approver.name : '');
    const role = (await option.getAttribute('data-role') || await option.getAttribute('data-role-name') || '').trim() || (content.includes(progress.draft!.approver.role) ? progress.draft!.approver.role : '');
    const empId = (await option.getAttribute('data-emp-id') || await option.getAttribute('data-empid') || await option.getAttribute('data-id') || '').trim();
    if (name && role && empId) candidates.push({ name, role, empId, index });
  }
  let matched: FilingApprover & { index: number };
  try { matched = uniqueApproverMatch(candidates, progress.draft!.approver); }
  catch { throw new Error(`请在当前申请页展开审批人选择器，并确保“${progress.draft!.approver.name}（${progress.draft!.approver.role}）”只有一项；未执行提交`); }
  await options.nth(matched.index).click();
  const hidden = approvalRow.locator('input[type="hidden"]');
  let hiddenReadback = false;
  for (let index = 0; index < await hidden.count(); index++) {
    const value = (await hidden.nth(index).inputValue()).trim();
    if (value.split(/[,，;；]/).map((item) => item.trim()).includes(matched.empId)) hiddenReadback = true;
  }
  const selectedTags = approvalRow.locator('[data-id], [data-emp-id], [data-empid], [data-value]').filter({ visible: true });
  let tagReadback = false;
  for (let index = 0; index < await selectedTags.count(); index++) {
    const tag = selectedTags.nth(index);
    const id = (await tag.getAttribute('data-emp-id') || await tag.getAttribute('data-empid') || await tag.getAttribute('data-id') || await tag.getAttribute('data-value') || '').trim();
    if (id === matched.empId && (await tag.innerText()).includes(matched.name)) tagReadback = true;
  }
  if (!hiddenReadback && !tagReadback) throw new Error('审批人点击后未从隐藏字段或已选标签回读 empId，已停止后续线上动作');
  const approver = { name: matched.name, role: matched.role, empId: matched.empId };
  const routeSummary = observedRouteSummary(await flowInput.inputValue(), await approvalRow.locator('.approval-tags').filter({ visible: true }).innerText(), approver);
  await confirmRoute(progress.caseId, routeSummary, approver);
  return { routeSummary, approver };
}

async function closePartyPopups(frame: FrameLocator): Promise<void> {
  for (const [queryName, closeClass] of [['clinet_querytext', 'clinet_tanchukuang_i'], ['opponent_querytext', 'opponent_tanchukuang_i']] as const) {
    const query = frame.locator(`input[name="${queryName}"]`);
    if (!(await query.isVisible())) continue;
    const close = frame.locator(`i.${closeClass}`).filter({ visible: true });
    if (await close.count() !== 1) throw new Error('已完成的当事人弹层无法关闭');
    await close.click();
  }
}

export interface OpenFilingFormResult {
  fingerprint: string;
  message: string;
  disabledFields: string[];
  observedDefaults?: KinglexObservedDefaults;
  routeSummary?: string;
  approver?: FilingApprover;
}

/**
 * 只打开并填写已识别的字段，不点击保存项目或申请立案。
 * 团队、当前账号人员与审批链均以真实页面的可见选择和隐藏 ID 回读为准。
 */
export async function openFilingForm(caseId: string): Promise<OpenFilingFormResult> {
  return serialized(async (page) => {
    const progress = await latestFiling(caseId);
    if (!progress?.draft || !['draft', 'ready', 'authorized'].includes(progress.status)) throw new Error('请先保存完整准备单；已提交案件请先回查');
    if (progress.inFlight && progress.inFlight !== 'save_case') throw new Error('当前已有提交待回执，不能重新打开新案表单');
    const draft = progress.draft;
    const preparation = progress.preparation || {};
    if (preparation.case_type !== '民事' || draft.duplicate.outcome === 'resume_existing_draft') {
      throw new Error('当前自动填表仅支持新建民事合同案件；续提或其他类型请在托管浏览器中按准备单人工办理');
    }
    if (progress.nextStep === 'submit_case') {
      const observed = await confirmObservedApprovalRoute(page, progress);
      return {
        fingerprint: progress.fingerprint, disabledFields: [], ...observed,
        message: `已从当前申请页回读审批流程、完整审批人和默认审批人 empId，并登记同一指纹的审批链；本操作没有点击申请立案。`
      };
    }
    let frame = await currentCaseFrame(page);
    if (frame && await frame.locator('[name="case_submit"]').filter({ visible: true }).count() === 1) {
      const currentMatter = await frame.locator('[name="casebrief"]').inputValue();
      const currentClients = (await frame.locator('[name="clientName"]').inputValue()).split(/[,，、]/).filter(Boolean).sort();
      const currentOpponents = (await frame.locator('[name="opponentName"]').inputValue()).split(/[,，、]/).filter(Boolean).sort();
      const expectedClients = draft.clients.map((party) => party.name).sort();
      const expectedOpponents = draft.opponents.map((party) => party.name).sort();
      const currentSource = await frame.locator('input[name="sourceDesc"]').inputValue();
      const allowedClients = currentClients.length === 0 || JSON.stringify(currentClients) === JSON.stringify(expectedClients);
      const allowedOpponents = currentOpponents.length === 0 || JSON.stringify(currentOpponents) === JSON.stringify(expectedOpponents);
      if (currentMatter !== String(preparation.matter || '') || !allowedClients || !allowedOpponents || (draft.testNote && currentSource !== draft.testNote)) {
        throw new Error('浏览器中有其他案件或不同当事人的未保存表单，已停止覆盖');
      }
      await closePartyPopups(frame);
    } else {
      await page.goto(`${KINGLEX_ORIGIN}/ui/project/contract`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const create = page.getByText('创建新项目', { exact: true }).filter({ visible: true });
      await create.waitFor({ state: 'visible', timeout: 15000 });
      if (await create.count() !== 1) throw new Error('未找到唯一的“创建新项目”入口');
      await create.click();
      for (let i = 0; i < 75 && !(await currentCaseFrame(page)); i++) await page.waitForTimeout(200);
      frame = await currentCaseFrame(page);
      if (!frame) throw new Error('新建项目表单未出现');
    }
    if (await frame.locator('[name="case_submit"]').filter({ visible: true }).count() !== 1) {
      const expectedPath = draft.categoryPath.map((part, index) => index === 0 && part === '民事' ? '民事案件' : part);
      if (expectedPath[0] !== '民事案件' || expectedPath[1] !== '合同纠纷' || expectedPath.length < 3 || expectedPath.at(-1) !== String(preparation.matter || '')) {
        throw new Error('类别必须从真实选项中唯一匹配当前案由，已停止');
      }
      const categoryLabel = expectedPath.join('>');
      const categories = frame.locator('div.stepOne_radio').filter({ visible: true });
      await categories.first().waitFor({ state: 'visible', timeout: 10000 });
      const matches: number[] = [];
      for (let index = 0; index < await categories.count(); index++) {
        if ((await categories.nth(index).getAttribute('title'))?.trim() === categoryLabel) matches.push(index);
      }
      if (matches.length !== 1) throw new Error(`当前类别中没有唯一的“${categoryLabel}”，请人工核对类别`);
      const category = categories.nth(matches[0]);
      await category.click();
      const actualNames = (await category.locator('input[name^="usedName"]').evaluateAll((items) => items.map((item) => (item as HTMLInputElement).value.trim()).filter(Boolean)));
      const actualIds = (await category.locator('input[name^="usedType"]').evaluateAll((items) => items.map((item) => (item as HTMLInputElement).value.trim()).filter(Boolean)));
      if (JSON.stringify(actualNames) !== JSON.stringify(expectedPath) || actualIds.length !== expectedPath.length || actualIds.some((id) => !id)) {
        throw new Error('类别点击后 usedName/usedType 隐藏 ID 回读不一致');
      }
      const next = frame.locator('div.stepOne_foot_forward').filter({ visible: true });
      await next.waitFor({ state: 'visible', timeout: 10000 });
      if (await next.count() !== 1) throw new Error('未找到唯一的进入正式表单按钮');
      await next.click();
      await frame.locator('[name="case_submit"]').filter({ visible: true }).waitFor({ state: 'visible', timeout: 10000 });
    }
    await frame.locator('input[name="casebrief"]').fill(String(preparation.matter || ''));
    await frame.locator('input[name="acceptDate"]').fill(draft.acceptDate);
    await frame.locator('input[name="acceptDate"]').dispatchEvent('change');
    await frame.locator('input[name="acceptDate"]').press('Escape');
    if (draft.testNote) await frame.locator('input[name="sourceDesc"]').fill(draft.testNote);
    if (draft.subjectAmountCents !== null) await frame.locator('input[name="subjectMoney"]').fill((draft.subjectAmountCents / 100).toFixed(2));
    if (draft.subjectAmountReason) await frame.locator('input[name="subjectTitle"]').fill(draft.subjectAmountReason);
    if (draft.feeMode !== 'fixed' && draft.feeMode !== 'risk') throw new Error('当前真实表单自动填表仅支持定额或风险收费，请人工核对其他收费方式');
    await frame.locator(`[name="chargeType"][value="${draft.feeMode === 'fixed' ? 1 : 3}"]`).check();
    if (draft.feeMode === 'fixed') {
      if (draft.feeAmountCents === null) throw new Error('定额收费必须填写金额');
      const paymentLabel = draft.paymentMethod === 'installments' ? '分期支付' : '一次性支付';
      const payment = frame.getByLabel(paymentLabel, { exact: true });
      if (await payment.count() !== 1) throw new Error(`未找到唯一的“${paymentLabel}”选项`);
      await payment.check();
      const total = frame.locator('input[name="contractMoney0"]');
      await total.waitFor({ state: 'visible', timeout: 10000 });
      await total.fill((draft.feeAmountCents / 100).toFixed(2));
      await total.dispatchEvent('blur');
      const money = frame.locator('input[name="contractMoney"]');
      // 该旧版页面在一次支付时只显示合同金额；不得为凑字段而填写隐藏控件。
      if (await money.isVisible()) {
        await money.fill((draft.feeAmountCents / 100).toFixed(2));
        await money.dispatchEvent('blur');
      } else {
        const hiddenValue = (await money.inputValue()).trim();
        if (hiddenValue && hiddenValue !== (draft.feeAmountCents / 100).toFixed(2)) throw new Error('隐藏固定收费栏与准备单金额不一致，请人工核对');
      }
    } else {
      await selectRiskFee(frame, draft);
    }
    await frame.locator('[name="chargeRemark"]').fill([draft.feeTerms, ...draft.feePlans.map((plan) => `${plan.name}：${plan.amountCents === null ? '待核对' : (plan.amountCents / 100).toFixed(2)}元；${plan.expectedDate || plan.condition}`)].filter(Boolean).join('\n'));
    if (await frame.locator('#moreSelectTitle').count() === 1 && (draft.scopeStages.length || draft.proxyPermission)) {
      const stageHidden = Boolean(draft.scopeStages.length) && !(await scopeStageOption(frame, draft.scopeStages[0]).isVisible());
      const permissionHidden = Boolean(draft.proxyPermission) && await frame.locator('[name="caseProxyType"]').filter({ visible: true }).count() === 0;
      if (stageHidden || permissionHidden) await frame.locator('#moreSelectTitle').click();
    }
    for (const stage of draft.scopeStages) {
      const option = scopeStageOption(frame, stage);
      if (await option.count() !== 1) throw new Error(`代理审级“${stage}”未找到唯一选项`);
      const checkbox = option.locator('input[name="proxyTrial"]');
      if (!(await checkbox.isChecked())) await option.click();
      if (!(await checkbox.isChecked())) throw new Error(`代理审级“${stage}”点击后未确认选中`);
    }
    if (draft.proxyPermission) {
      const value = draft.proxyPermission === 'general' ? '0' : '1';
      const permission = frame.locator(`[name="caseProxyType"][value="${value}"]`).filter({ visible: true });
      if (await permission.count() !== 1) throw new Error('代理权限未找到唯一真实选项');
      await permission.check();
      if (!(await permission.isChecked())) throw new Error('代理权限点击后未确认选中');
    }
    if (!draft.opponents.length) {
      const noOpponent = frame.getByLabel('确定无关联当事人', { exact: true });
      if (await noOpponent.count() !== 1) throw new Error('无对方当事人时，未找到“确定无关联当事人”选项');
      await noOpponent.check();
    }
    await selectYesNo(frame, '是否涉外', draft.caseFlags.foreign);
    await selectProxySide(frame, preparation.position);
    const publicInterest = FILING_PUBLIC_INTEREST_OPTIONS.find((option) => option.value === draft.caseFlags.publicInterestKind);
    if (!publicInterest) throw new Error('公益项目必须按真实三态重新确认，旧草稿缺少补贴类型时不会猜测');
    await selectCaseOption(frame, '是否公益', publicInterest.label, 'charity', publicInterest.pageValue);
    const disabledFields: string[] = [];
    const legalAid = frame.getByRole('button', { name: '是否法援', exact: true }).filter({ visible: true });
    if (await legalAid.count() === 1 && await legalAid.getAttribute('aria-disabled') === 'true') {
      if (draft.caseFlags.legalAid || !draft.caseFlags.legalAidDisabledEvidence) throw new Error('法援当前禁用，请先在准备单记录页面依据，不能默认选择“否”');
      disabledFields.push('是否法援');
    } else await selectYesNo(frame, '是否法援', draft.caseFlags.legalAid);
    const identity = await checkLogin(page);
    const observedDefaults = await selectCurrentAccountTeam(frame, identity.empName || '', draft);
    const dialogMessage = takePageDialogMessage();
    if (dialogMessage) throw new Error(`金助理提示：${dialogMessage}`);
    return {
      fingerprint: progress.fingerprint,
      disabledFields,
      observedDefaults,
      message: `已按准备单核对并填写案由、日期、收费、标的额、审级及事实标记；团队“${observedDefaults.team.displayLabel}”、业务主管和主办律师均已按当前账号回读隐藏 ID。请继续在可见弹层选择当事人；案源、线索与合办人员保留人工选择。本操作没有点击保存项目或申请立案。${disabledFields.length ? `禁用项：${disabledFields.join('、')}。` : ''}`
    };
  });
}
