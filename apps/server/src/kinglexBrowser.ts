import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FilingApprover, FilingDraft, FilingFeePlan, KinglexConflictResult, KinglexDuplicateRecord, KinglexFilingProgress, KinglexSessionStatus } from '@litigation/shared';
import { FILING_PUBLIC_INTEREST_OPTIONS, parseMoneyToCents } from '@litigation/shared';
import { confirmRoute, KINGLEX_ORIGIN, kinglexStorageRoot, latestFiling, type FilingRunIdentity, type KinglexFilingSnapshot } from './kinglexService.js';

type PlaywrightCore = typeof import('playwright-core');
type Page = import('playwright-core').Page;
type FrameLocator = import('playwright-core').FrameLocator;
type Locator = import('playwright-core').Locator;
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
  currentEmpId: string;
}

const session: SessionHolder = { context: null, page: null, launching: null, operation: Promise.resolve(), connectedBrowser: null, dialogMessage: '', currentEmpId: '' };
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

function hasIsolatedDataRoot(): boolean {
  return Boolean(process.env.KINGLEX_DATA_ROOT?.trim());
}

function browserDataRoot(): string {
  return hasIsolatedDataRoot() ? kinglexStorageRoot() : path.join(os.homedir(), '.kinglex-workbench');
}

export function profileDir(): string {
  return path.join(browserDataRoot(), 'profile');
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
  if (userData.code !== 0) { session.currentEmpId = ''; return { browserOpen: true, loggedIn: false, homeUrl: page.url(), message: '登录态无效，请重新登录' }; }
  const { empName, companyName } = sessionIdentity(userData.data as Parameters<typeof sessionIdentity>[0]);
  if (companyName !== LAW_FIRM_NAME) { session.currentEmpId = ''; return { browserOpen: true, loggedIn: false, homeUrl: page.url(), message: '当前登录机构与律师事务所不一致，已禁止写入' }; }
  session.currentEmpId = String((userData.data as { user?: { empId?: unknown } } | undefined)?.user?.empId || '').trim();
  return { browserOpen: true, loggedIn: true, empName, companyName, homeUrl: page.url() };
}

function credentialsFile(): string {
  return path.join(browserDataRoot(), 'credentials.json');
}

function readCredentials(): { account: string; password: string } | null {
  try {
    if (!hasIsolatedDataRoot()) {
      const account = process.env.KINGLEX_ACCOUNT;
      const password = process.env.KINGLEX_PASSWORD;
      if (account && password) return { account, password };
    }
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

export function cdpEndpoint(): string | null {
  if (hasIsolatedDataRoot()) return null;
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
    const endpoint = cdpEndpoint();
    if (!session.context && endpoint) {
      try {
        // 正式环境复用已启动的托管浏览器。隔离环境使用自己的浏览器资料。
        session.connectedBrowser = await playwright.chromium.connectOverCDP(endpoint, { timeout: 2500 });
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
        args: endpoint ? [`--remote-debugging-port=${new URL(endpoint).port}`, '--remote-debugging-address=127.0.0.1'] : []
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
  session.context = null; session.page = null; session.connectedBrowser = null; session.currentEmpId = '';
}

export async function serialized<T>(action: (page: Page) => Promise<T>): Promise<T> {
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

/** 旧版弹层可能遮挡控件；DOM click 仍会触发官方 jQuery 事件，不受指针拦截影响。 */
async function domClick(locator: Locator): Promise<void> {
  await locator.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error('控件不是可点击元素');
    element.click();
  });
}

async function selectCaseOption(frame: FrameLocator, label: string, optionLabel: string, fieldName: string, expectedValue?: string): Promise<void> {
  const button = frame.getByRole('button', { name: label, exact: true }).filter({ visible: true });
  if (await button.count() !== 1) throw new Error(`未找到唯一的“${label}”选择框`);
  if (await button.getAttribute('aria-disabled') === 'true') throw new Error(`“${label}”当前禁用，请按页面提示记录依据，不擅自填值`);
  await domClick(button);
  const option = button.locator('xpath=..').locator('li').filter({ hasText: new RegExp(`^${optionLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).filter({ visible: true });
  if (await option.count() !== 1) throw new Error(`“${label}”没有唯一的“${optionLabel}”选项`);
  const optionValue = await option.getAttribute('data-value');
  if (!optionValue || (expectedValue !== undefined && optionValue !== expectedValue)) throw new Error(`“${label}”选项值与真实页面登记不一致`);
  await domClick(option);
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

export type LegalAidBrowserAction = { action: 'record_disabled' } | { action: 'select'; value: boolean };

export function legalAidBrowserAction(value: boolean | 'disabled_verified', disabledEvidence: string, pageDisabled: boolean): LegalAidBrowserAction {
  if (pageDisabled) {
    if (value === true || !disabledEvidence.trim()) throw new Error('法援当前禁用，请先在准备单记录真实页面依据；禁用不等于非法援，不能默认选择“否”');
    return { action: 'record_disabled' };
  }
  if (value === 'disabled_verified') throw new Error('准备单记录法援禁用，但当前页面并未确认禁用；请人工重新核对，不自动改为“否”');
  return { action: 'select', value };
}

async function selectProxySide(frame: FrameLocator, position: unknown): Promise<void> {
  const label = String(position || '');
  const input = frame.locator('input[name="proxyType"]');
  if (await input.count() !== 1) throw new Error('代理立场字段不唯一');
  const wrapper = input.locator('xpath=..');
  const trigger = wrapper.locator('span.cksyrw').filter({ visible: true });
  if (await trigger.count() !== 1) throw new Error('未找到唯一的代理立场选择框');
  await domClick(trigger);
  const option = wrapper.locator('#proxySideUL li').filter({ hasText: new RegExp(`^${label}$`) }).filter({ visible: true });
  if (await option.count() !== 1) throw new Error(`当前审理阶段没有唯一的“${label}”代理立场选项，请人工核对`);
  const expected = await option.getAttribute('data-value');
  await domClick(option);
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

async function readSinglePerson(frame: FrameLocator, triggerId: string, idName: string, textName: string, empName: string, expectedEmpId?: string): Promise<{ empId: string; name: string }> {
  const empId = await hiddenValue(frame, idName);
  const name = await hiddenValue(frame, textName);
  if (!empId || name !== empName || (expectedEmpId && empId !== expectedEmpId)) throw new Error(`“${textName}”未由团队选择自动回读为当前账号，已停止，不默认其他人员`);
  const selected = frame.locator(`#${triggerId} .lawyer_empName_selected_input`).filter({ visible: true });
  // 工作台 API 通道按真实 empId 回填隐藏字段；官方弹层联动重置后可见标签可缺失。
  if (await selected.count() === 0) return { empId, name };
  const selectedText = await selected.count() === 1 ? (await selected.innerText()).replace(/\s+/g, '').replace(/[x×]$/i, '') : '';
  if (await selected.count() !== 1 || await selected.getAttribute('data-value') !== empId || selectedText !== empName) {
    throw new Error(`“${textName}”的可见选择与隐藏 empId 不一致`);
  }
  return { empId, name };
}

interface CurrentAccountPersonSpec {
  triggerId: string;
  idName: string;
  textName: string;
  label: string;
}

async function closeCurrentPersonPopup(frame: FrameLocator): Promise<void> {
  const search = frame.locator('input[placeholder="请输入律师姓名搜索"]').filter({ visible: true });
  if (await search.count() === 0) return;
  if (await search.count() !== 1) throw new Error('人员搜索弹层不唯一，请人工关闭，未继续填写');
  const popup = search.locator('xpath=ancestor::div[contains(@class,"widget_select_warp_module_")][1]');
  const directClose = frame.locator('div.widget_select_warp_head_btn').filter({ visible: true });
  // 2026-12-01 实测：按“关闭”文本可能点中外层容器；人员选中后关闭按钮也可能晚一拍出现。
  await frame.locator('div.widget_select_warp_head_btn').first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
  const close = await directClose.count() === 1 ? directClose : popup.getByText(/^(取消|关闭)$/).filter({ visible: true });
  if (await close.count() !== 1) throw new Error('人员弹层没有唯一取消/关闭入口，请人工关闭');
  await close.click();
  // 仅对无业务副作用的关闭控件补一次 DOM click；官方页面偶发不响应首次点击。
  await search.waitFor({ state: 'hidden', timeout: 800 }).catch(() => undefined);
  if (await search.isVisible()) {
    const currentClose = frame.locator('div.widget_select_warp_head_btn').filter({ visible: true });
    if (await currentClose.count() === 1) await currentClose.evaluate((element) => {
      if (element instanceof HTMLElement) element.click();
      else element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }
  await search.waitFor({ state: 'hidden', timeout: 5000 });
}

export function uniqueCurrentAccountCandidateIndex(candidates: Array<{ empId: string; name: string }>, empName: string, currentEmpId: string): number {
  const idMatches = candidates.flatMap((candidate, index) => candidate.empId === currentEmpId ? [{ candidate, index }] : []);
  if (idMatches.length !== 1 || idMatches[0].candidate.name !== empName) {
    throw new Error(`当前账号人员唯一匹配数为 ${idMatches.length}，未默认本人`);
  }
  return idMatches[0].index;
}

/** 当前账号人员唯一选择/回读；已有他人时不覆盖，同名或同 ID 多项时不猜。 */
async function selectCurrentAccountPerson(frame: FrameLocator, spec: CurrentAccountPersonSpec, empName: string, currentEmpId: string): Promise<{ empId: string; name: string }> {
  const unresolved = { empId: '', name: '' };
  if (!empName || !currentEmpId) throw new Error(`${spec.label}需要当前账号姓名和 empId 的唯一会话回读，不能默认本人`);
  const existingId = await hiddenValue(frame, spec.idName);
  const existingName = await hiddenValue(frame, spec.textName);
  if (existingId || existingName) {
    if (existingId !== currentEmpId || existingName !== empName) throw new Error(`${spec.label}已有其他人员或回读不一致，未覆盖，请人工核对`);
    return readSinglePerson(frame, spec.triggerId, spec.idName, spec.textName, empName, currentEmpId);
  }
  const trigger = frame.locator(`#${spec.triggerId}`).filter({ visible: true });
  if (await trigger.count() !== 1) return unresolved;
  try { await trigger.click(); } catch { return unresolved; }
  const search = frame.locator('input[placeholder="请输入律师姓名搜索"]').filter({ visible: true });
  try { await search.waitFor({ state: 'visible', timeout: 10000 }); } catch { return unresolved; }
  if (await search.count() !== 1) return unresolved;
  try {
    if (await search.getAttribute('readonly') !== null) await search.click();
    await search.fill(empName);
  } catch { return unresolved; }
  const resultScope = search.locator('xpath=ancestor::div[contains(@class,"widget_select_warp_module_search_div")][1]');
  const results = resultScope.locator('li[data-id]').filter({ visible: true });
  try { await results.first().waitFor({ state: 'visible', timeout: 10000 }); } catch { return unresolved; }
  const candidates: Array<{ empId: string; name: string }> = await results.evaluateAll((elements, expectedName) =>
    elements.map((element) => ({
      empId: (element.getAttribute('data-id') || '').trim(),
      name: Array.from(element.querySelectorAll('*')).some((child) => (child.textContent || '').trim() === expectedName) ? expectedName : ''
    })), empName);
  let matchedIndex: number;
  try { matchedIndex = uniqueCurrentAccountCandidateIndex(candidates, empName, currentEmpId); }
  catch { return unresolved; }
  await results.nth(matchedIndex).click();
  const selected = await readSinglePerson(frame, spec.triggerId, spec.idName, spec.textName, empName, currentEmpId);
  await closeCurrentPersonPopup(frame);
  return selected;
}

async function hasUndertakeLawyers(frame: FrameLocator): Promise<boolean> {
  const selected = frame.locator('#undertakeLawyer_div .lawyer_empName_selected_input').filter({ visible: true });
  if (await selected.count() > 0) return true;
  const fields = frame.locator('input[name="undertakeLawyer"], input[name="undertakeLawyerEmpId"], input[name="undertakeLawyerEmpIds"], input[name="undertakeLawyerIds"]');
  for (let index = 0; index < await fields.count(); index++) {
    if ((await fields.nth(index).inputValue()).trim()) return true;
  }
  return false;
}

async function observeExplicitLeadTeam(frame: FrameLocator, draft: FilingDraft): Promise<KinglexObservedDefaults> {
  const teamId = await hiddenValue(frame, 'teamId');
  const teamName = await hiddenValue(frame, 'teamName');
  if (!teamId || !teamName) throw new Error('明确主办律师不是当前登录账号时，请先人工选择团队与主办；当前账号仅作操作人，不自动覆盖');
  if (!draft.businessSupervisor.trim()) throw new Error('明确主办律师不是当前登录账号时，业务主管也须明确并人工选择后回读');
  const businessSupervisor = await readSinglePerson(frame, 'chargeRersonEmpid_div', 'chargeRersonEmpid', 'chargeRerson', draft.businessSupervisor);
  const leadLawyer = await readSinglePerson(frame, 'undertaHostkeEmpId_div', 'undertaHostkeEmpId', 'undertaHostkeEmpName', draft.leadLawyer);
  for (const [label, before, actual] of [['所属团队', draft.team, teamName], ['业务主管', draft.businessSupervisor, businessSupervisor.name], ['主办律师', draft.leadLawyer, leadLawyer.name]] as const) {
    if (before && before !== actual) throw new Error(`准备单${label}“${before}”与真实页面回读“${actual}”不一致，未覆盖`);
  }
  return { team: { teamId, teamName, displayLabel: teamName }, businessSupervisor, leadLawyer };
}

async function selectCurrentAccountTeam(frame: FrameLocator, empName: string, draft: FilingDraft): Promise<KinglexObservedDefaults> {
  if (!empName) throw new Error('当前会话未回传账号姓名，不能默认团队或人员');
  if (draft.leadLawyer.trim() && draft.leadLawyer.trim() !== empName) return observeExplicitLeadTeam(frame, draft);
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
  const businessSupervisor = await readSinglePerson(frame, 'chargeRersonEmpid_div', 'chargeRersonEmpid', 'chargeRerson', empName, session.currentEmpId || undefined);
  const leadLawyer = await readSinglePerson(frame, 'undertaHostkeEmpId_div', 'undertaHostkeEmpId', 'undertaHostkeEmpName', empName, session.currentEmpId || undefined);
  if (businessSupervisor.empId !== leadLawyer.empId || (managerEmpId && managerEmpId !== businessSupervisor.empId)) {
    throw new Error('团队管理人、业务主管与主办律师的 empId 不一致，停止后续操作');
  }
  for (const [label, before, actual] of [['所属团队', draft.team, teamName], ['业务主管', draft.businessSupervisor, businessSupervisor.name], ['主办律师', draft.leadLawyer, leadLawyer.name]] as const) {
    if (before && before !== actual) throw new Error(`准备单${label}“${before}”与真实页面回读“${actual}”不一致，未覆盖`);
  }
  return { team: { teamId, teamName, displayLabel: `${empName}律师团队` }, businessSupervisor, leadLawyer };
}

interface ObservedFilingRoles {
  sourceOriginator: { empId: string; name: string };
  gainClue: { empId: string; name: string };
  hasCoCounsel: boolean;
  unresolvedRoles: string[];
  allocationReview?: string;
}

export function factualAllocationReview(defaults: KinglexObservedDefaults, sourceOriginator: { empId: string; name: string }, gainClue: { empId: string; name: string }, hasCoCounsel: boolean): string | undefined {
  if (hasCoCounsel) return undefined;
  return [
    `官方表单事实回读：团队=${defaults.team.displayLabel}(teamId=${defaults.team.teamId})`,
    `业务主管=${defaults.businessSupervisor.name}(empId=${defaults.businessSupervisor.empId})`,
    `主办律师=${defaults.leadLawyer.name}(empId=${defaults.leadLawyer.empId})`,
    `案源开拓人=${sourceOriginator.name}(empId=${sourceOriginator.empId})`,
    `线索获取人=${gainClue.name}(empId=${gainClue.empId})`,
    '未见已选合办人员；未自动填写或推定分配比例'
  ].join('；');
}

async function observeCurrentAccountFilingRoles(frame: FrameLocator, empName: string, draft: FilingDraft, defaults: KinglexObservedDefaults): Promise<ObservedFilingRoles> {
  const sourceOriginator = await selectCurrentAccountPerson(frame, {
    triggerId: 'sourceEmpId_div', idName: 'sourceEmpId', textName: 'sourceEmpName', label: '案源开拓人'
  }, empName, session.currentEmpId);
  const gainClue = await selectCurrentAccountPerson(frame, {
    triggerId: 'gainClueEmpId_div', idName: 'gainClueEmpId', textName: 'gainClueEmpName', label: '线索获取人'
  }, empName, session.currentEmpId);
  const unresolvedRoles: string[] = [];
  if (!sourceOriginator.empId) unresolvedRoles.push('案源开拓人');
  if (!gainClue.empId) unresolvedRoles.push('线索获取人');
  if (draft.sourceOriginator && sourceOriginator.empId && draft.sourceOriginator !== sourceOriginator.name) {
    throw new Error(`准备单案源开拓人“${draft.sourceOriginator}”与当前账号唯一回读“${sourceOriginator.name}”不一致，未覆盖`);
  }
  // undertakeLawyer 只观察是否已有合办；绝不打开选择器或把当前账号填成合办人员。
  const hasCoCounsel = await hasUndertakeLawyers(frame);
  const allocationReview = sourceOriginator.empId && gainClue.empId
    ? factualAllocationReview(defaults, sourceOriginator, gainClue, hasCoCounsel)
    : undefined;
  return { sourceOriginator, gainClue, hasCoCounsel, unresolvedRoles, allocationReview };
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
  const roleMatches = candidates.filter((candidate) => candidate.name === expected.name && candidate.role === expected.role);
  if (roleMatches.length !== 1) throw new Error(`审批人“${expected.name}（${expected.role}）”的唯一匹配数为 ${roleMatches.length}；已停止后续线上动作`);
  const sameName = candidates.filter((candidate) => candidate.name === expected.name);
  if (sameName.length !== 1) throw new Error(`审批人“${expected.name}”存在同名不同角色或重复候选，已停止后续线上动作`);
  if (!roleMatches[0].empId.trim()) throw new Error(`审批人“${expected.name}（${expected.role}）”未回读 empId；已停止后续线上动作`);
  return roleMatches[0];
}

function exactDelimitedTextIncludes(content: string, expected: string): boolean {
  const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[\\s,，、;；→=>])${escaped}(?=$|[\\s,，、;；→=>（(【\\[])`).test(content);
}

export function observedRouteSummary(flow: string, approvalText: string, approver: FilingApprover): string {
  const normalizedFlow = flow.replace(/\s+/g, ' ').trim();
  const normalizedApprovers = approvalText.replace(/\s+/g, ' ').trim();
  if (!normalizedFlow || !normalizedApprovers || !approver.empId) throw new Error('真实审批流程、审批人和 empId 均须回读');
  if (/[+＋]\s*\d+/.test(normalizedApprovers)) throw new Error('审批人仍有“+N”折叠项，请展开完整审批链后再试');
  if (!exactDelimitedTextIncludes(normalizedApprovers, approver.name)) throw new Error('真实审批链未显示独立姓名项形式的默认审批人');
  return `审批流程：${normalizedFlow}；审批人：${normalizedApprovers}；默认审批人已核对：${approver.name}（${approver.role}，empId=${approver.empId}）`;
}

export interface ApprovalRouteDependencies {
  readLatest: (caseId: string) => Promise<KinglexFilingProgress | null>;
  writeConfirmedRoute: (caseId: string, summary: string, approver: FilingApprover) => Promise<unknown>;
}

const defaultApprovalRouteDependencies: ApprovalRouteDependencies = {
  readLatest: latestFiling,
  writeConfirmedRoute: async (caseId, summary, approver) => confirmRoute(caseId, summary, approver)
};

async function assertApprovalFingerprint(progress: KinglexFilingProgress, dependencies: ApprovalRouteDependencies): Promise<void> {
  const latest = await dependencies.readLatest(progress.caseId);
  const expectedRunId = (progress as KinglexFilingSnapshot).runId || '';
  const latestRunId = latest ? (latest as KinglexFilingSnapshot).runId || '' : '';
  if (!latest || latest.fingerprint !== progress.fingerprint || latest.ids.project !== progress.ids.project || latest.nextStep !== 'submit_case'
    || (expectedRunId && latestRunId !== expectedRunId)) {
    throw new Error('准备单指纹或项目状态已变化，已停止把旧审批页面写入新准备单');
  }
}

async function approvalPage(currentPage: Page, projectId: string): Promise<Page> {
  if (!projectId) throw new Error('缺少已保存项目编号，不能核对审批链');
  const find = () => (currentPage.context()?.pages() || session.context?.pages() || [currentPage]).filter((page) => {
    try {
      assertTrustedKinglexUrl(page.url());
      const url = new URL(page.url());
      return url.pathname === '/ui/project/caseHome' && url.searchParams.get('ids') === projectId && !page.isClosed();
    } catch { return false; }
  });
  let pages = find();
  if (pages.length === 0) {
    // 工作台 API 通道自动导航到本案申请立案页，不要求人工切换托管浏览器。
    await currentPage.goto(`${KINGLEX_ORIGIN}/ui/project/caseHome?ids=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await trustedPage(currentPage);
    pages = find();
  }
  if (pages.length !== 1) throw new Error('请在托管浏览器打开且仅打开本案的申请立案页面；未导航或新建其他项目');
  const target = pages[0];
  // 申请立案表单由官方 Vue 的 openPutOnRecord 消息展开；工作台自动触发，不需要人工点菜单。
  const flowInput = target.locator('input[placeholder="选择相关流程"]').filter({ visible: true });
  if (await flowInput.count() === 0) {
    await target.evaluate((caseId) => {
      window.postMessage({ type: 'openPutOnRecord', data: { caseId } }, '*');
    }, projectId);
    for (let attempt = 0; attempt < 40; attempt++) {
      if (await target.locator('input[placeholder="选择相关流程"]').filter({ visible: true }).count() === 1) break;
      await target.waitForTimeout(300);
    }
  }
  await trustedPage(target);
  return target;
}

interface ApprovalPageParts {
  flowInput: Locator;
  approvalRow: Locator;
  options: Locator;
}

async function approvalPageParts(page: Page, requireVisibleOptions = true): Promise<ApprovalPageParts> {
  const flowInput = page.locator('input[placeholder="选择相关流程"]').filter({ visible: true });
  const approvalLabel = page.getByText('审批人', { exact: true }).filter({ visible: true });
  if (await flowInput.count() !== 1 || await approvalLabel.count() !== 1) throw new Error('当前页面未显示唯一的审批流程与审批人，已停止');
  const approvalRow = approvalLabel.locator('xpath=ancestor::div[contains(@class,"k-apply-cell")][1]');
  if (await approvalRow.count() !== 1 || await approvalRow.locator('.approval-tags').filter({ visible: true }).count() !== 1) throw new Error('审批人区域不唯一，已停止');
  const linkedTrigger = approvalRow.locator('[role="combobox"][aria-controls][aria-expanded], button[aria-controls][aria-expanded], input[aria-controls][aria-expanded]').filter({ visible: true });
  if (await linkedTrigger.count() === 1) {
    const controls = (await linkedTrigger.getAttribute('aria-controls') || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_.:-]*$/.test(controls)) throw new Error('审批人选择器关联ID不明确，请人工展开并核对');
    const linked = page.locator(`[id="${controls}"]`).filter({ visible: true });
    if (await linked.count() === 1) return { flowInput, approvalRow, options: linked };
    if (!requireVisibleOptions) return { flowInput, approvalRow, options: linked };
  }
  const localOptions = approvalRow.locator('[data-approval-options], .approval-options, .approver-options').filter({ visible: true });
  if (await localOptions.count() === 1) return { flowInput, approvalRow, options: localOptions };
  throw new Error('请在当前申请页人工展开默认审批人选择器；未识别到可安全自动展开且唯一关联的审批控件');
}

/** 只在 ARIA 明确关联唯一候选容器时自动展开；其余情况交给人工，不点击全页猜测按钮。 */
async function expandApprovalOptionsSafely(page: Page): Promise<void> {
  try {
    await approvalPageParts(page);
    return;
  } catch {
    const approvalLabel = page.getByText('审批人', { exact: true }).filter({ visible: true });
    if (await approvalLabel.count() !== 1) throw new Error('当前页面未显示唯一审批人区域，请人工核对');
    const approvalRow = approvalLabel.locator('xpath=ancestor::div[contains(@class,"k-apply-cell")][1]');
    const trigger = approvalRow.locator('[role="combobox"][aria-controls][aria-expanded], button[aria-controls][aria-expanded], input[aria-controls][aria-expanded]').filter({ visible: true });
    if (await trigger.count() !== 1) throw new Error('请人工展开默认审批人选择器；没有可安全自动展开的唯一审批控件');
    if (await trigger.getAttribute('aria-disabled') === 'true' || await trigger.isDisabled()) throw new Error('默认审批人选择器当前禁用，请人工核对');
    if (await trigger.getAttribute('aria-expanded') !== 'false') throw new Error('默认审批人选择器展开状态不明确，请人工展开');
    await trigger.click();
    if (await trigger.getAttribute('aria-expanded') !== 'true') throw new Error('审批人选择器点击后未确认展开，请人工处理');
    await approvalPageParts(page);
  }
}

async function structuredCandidateText(option: Locator, attributes: string[], childSelector: string): Promise<string> {
  for (const attribute of attributes) {
    const value = (await option.getAttribute(attribute) || '').trim();
    if (value) return value;
  }
  const child = option.locator(childSelector).filter({ visible: true });
  if (await child.count() === 1) return (await child.innerText()).replace(/\s+/g, ' ').trim();
  return '';
}

interface ApprovalCandidateWithIndex extends FilingApprover { index: number }
export interface ObservedApprovalRoute {
  flow: string;
  approvalText: string;
  approver: FilingApprover;
  candidateIndex: number;
  candidates: ApprovalCandidateWithIndex[];
}
interface ApprovalObservation extends ObservedApprovalRoute {
  parts: ApprovalPageParts;
}

async function readApprovalObservation(page: Page, expected: FilingApprover): Promise<ApprovalObservation> {
  const parts = await approvalPageParts(page);
  const options = parts.options.locator('li[data-id], li[data-emp-id], li[data-empid], [role="option"][data-id], [role="option"][data-emp-id], [role="option"][data-empid]').filter({ visible: true });
  const candidates: ApprovalCandidateWithIndex[] = [];
  for (let index = 0; index < await options.count(); index++) {
    const option = options.nth(index);
    // 姓名和角色只接受明确 data 属性或专属子元素；绝不用“整段文本包含”推定。
    const name = await structuredCandidateText(option, ['data-approver-name', 'data-name', 'data-empname', 'data-emp-name'], '[data-approver-name], [data-emp-name], .approver-name');
    const role = await structuredCandidateText(option, ['data-approver-role', 'data-role', 'data-role-name'], '[data-approver-role], [data-role-name], .approver-role');
    const empId = (await option.getAttribute('data-emp-id') || await option.getAttribute('data-empid') || await option.getAttribute('data-id') || '').trim();
    candidates.push({ name, role, empId, index });
  }
  const matched = uniqueApproverMatch(candidates, expected);
  const approvalText = (await parts.approvalRow.locator('.approval-tags').filter({ visible: true }).innerText()).replace(/\s+/g, ' ').trim();
  if (/[+＋]\s*\d+/.test(approvalText)) throw new Error('审批链仍有“+N”折叠项，请人工展开完整审批链后再观察');
  const flow = (await parts.flowInput.inputValue()).replace(/\s+/g, ' ').trim();
  if (!flow) throw new Error('真实审批流程为空，已停止');
  return {
    flow, approvalText, candidates, candidateIndex: matched.index,
    approver: { name: matched.name, role: matched.role, empId: matched.empId }, parts
  };
}

/** 纯观察：不展开、不点击候选人、不写本地台账。开始与结束均校验准备单指纹。 */
async function observeApprovalRouteInternal(currentPage: Page, progress: KinglexFilingProgress, dependencies: ApprovalRouteDependencies): Promise<ApprovalObservation> {
  await assertApprovalFingerprint(progress, dependencies);
  const page = await approvalPage(currentPage, progress.ids.project || '');
  const observed = await readApprovalObservation(page, progress.draft!.approver);
  await assertApprovalFingerprint(progress, dependencies);
  return observed;
}

export async function observeApprovalRoute(currentPage: Page, progress: KinglexFilingProgress, dependencies: ApprovalRouteDependencies = defaultApprovalRouteDependencies): Promise<ObservedApprovalRoute> {
  const { parts: _parts, ...observed } = await observeApprovalRouteInternal(currentPage, progress, dependencies);
  return observed;
}

/** 选择并确认才会点击候选人、回读 empId 并写台账；confirm 前再次校验同一指纹。 */
export async function selectAndConfirmApprovalRoute(currentPage: Page, progress: KinglexFilingProgress, dependencies: ApprovalRouteDependencies = defaultApprovalRouteDependencies): Promise<{ routeSummary: string; approver: FilingApprover }> {
  await assertApprovalFingerprint(progress, dependencies);
  const page = await approvalPage(currentPage, progress.ids.project || '');
  await expandApprovalOptionsSafely(page);
  const observed = await observeApprovalRouteInternal(currentPage, progress, dependencies);
  await assertApprovalFingerprint(progress, dependencies);
  const current = await readApprovalObservation(page, progress.draft!.approver);
  if (JSON.stringify(current.candidates) !== JSON.stringify(observed.candidates) || current.candidateIndex !== observed.candidateIndex) {
    throw new Error('审批候选在观察后发生变化，未点击或登记，请重新观察');
  }
  await current.parts.options.locator('li[data-id], li[data-emp-id], li[data-empid], [role="option"][data-id], [role="option"][data-emp-id], [role="option"][data-empid]').filter({ visible: true }).nth(observed.candidateIndex).click();
  const hidden = current.parts.approvalRow.locator('input[type="hidden"]');
  let hiddenReadback = false;
  for (let index = 0; index < await hidden.count(); index++) {
    const value = (await hidden.nth(index).inputValue()).trim();
    if (value.split(/[,，;；]/).map((item) => item.trim()).includes(observed.approver.empId)) hiddenReadback = true;
  }
  const selectedTags = current.parts.approvalRow.locator('.approval-tags [data-id], .approval-tags [data-emp-id], .approval-tags [data-empid], .approval-tags [data-value]').filter({ visible: true });
  let tagReadback = false;
  for (let index = 0; index < await selectedTags.count(); index++) {
    const tag = selectedTags.nth(index);
    const id = (await tag.getAttribute('data-emp-id') || await tag.getAttribute('data-empid') || await tag.getAttribute('data-id') || await tag.getAttribute('data-value') || '').trim();
    const tagName = await structuredCandidateText(tag, ['data-approver-name', 'data-name', 'data-empname'], '[data-approver-name], [data-emp-name], .approver-name');
    if (id === observed.approver.empId && tagName === observed.approver.name) tagReadback = true;
  }
  if (!hiddenReadback && !tagReadback) throw new Error('审批人点击后未从隐藏字段或结构化已选标签回读 empId，已停止后续线上动作');
  const routeSummary = observedRouteSummary(await current.parts.flowInput.inputValue(), await current.parts.approvalRow.locator('.approval-tags').filter({ visible: true }).innerText(), observed.approver);
  await assertApprovalFingerprint(progress, dependencies);
  await dependencies.writeConfirmedRoute(progress.caseId, routeSummary, observed.approver);
  return { routeSummary, approver: observed.approver };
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

interface PartySelection {
  names: string[];
  ids: string[];
}

function splitPartyValues(value: string): string[] {
  return value.split(/[,，;；、]/).map((item) => item.trim()).filter(Boolean);
}

async function readPartySelection(frame: FilingFormScope, nameField: string, idField: string): Promise<PartySelection> {
  const names = splitPartyValues(await frame.locator(`input[name="${nameField}"]`).inputValue());
  const ids = splitPartyValues(await frame.locator(`input[name="${idField}"]`).inputValue());
  if (new Set(names).size !== names.length) throw new Error(`${nameField} 存在重复姓名，无法逐人对应官方 ID`);
  if (names.length !== ids.length) {
    if (!names.length && !ids.length) return { names, ids };
    throw new Error(`${nameField} 与 ${idField} 数量不一致，不能猜测当事人和官方 ID 的对应关系`);
  }
  return { names, ids };
}

function assertExpectedExistingParties(selection: PartySelection, expectedNames: string[], label: string): void {
  if (new Set(expectedNames).size !== expectedNames.length) throw new Error(`准备单${label}存在重复姓名，不能自动区分同名人员`);
  const unexpected = selection.names.filter((name) => !expectedNames.includes(name));
  if (unexpected.length) throw new Error(`官方表单已有不同的${label}“${unexpected.join('、')}”，未覆盖或自动新增`);
}

async function closeMatchedPartyPopup(frame: FrameLocator, closeClass: string): Promise<void> {
  const close = frame.locator(`i.${closeClass}`).filter({ visible: true });
  if (await close.count() !== 1) throw new Error('当事人检索完成后没有唯一关闭入口，请人工关闭弹层');
  await close.click();
}

interface PartyDomSpec {
  role: 'client' | 'opponent';
  label: string;
  triggerSelector: string;
  queryName: string;
  searchName: string;
  closeClass: string;
  nameField: string;
  idField: string;
}

async function matchOneOfficialParty(page: Page, frame: FrameLocator, spec: PartyDomSpec, name: string, before: PartySelection): Promise<KinglexObservedParty> {
  const trigger = frame.locator(spec.triggerSelector).filter({ visible: true });
  if (await trigger.count() !== 1) throw new Error(`${spec.label}“${name}”的官方检索入口不唯一`);
  await trigger.click();
  const query = frame.locator(`input[name="${spec.queryName}"]`).filter({ visible: true });
  await query.waitFor({ state: 'visible', timeout: 10000 });
  if (await query.count() !== 1) throw new Error(`${spec.label}“${name}”的检索框不唯一`);
  await query.fill(name);
  const search = frame.locator(`input[name="${spec.searchName}"]`).filter({ visible: true });
  if (await search.count() !== 1) throw new Error(`${spec.label}“${name}”的检索按钮不唯一`);
  // 只观察本次真实点击的响应以确定结果已加载；不保存、不重放请求体，也不读取 Cookie。
  const responsePromise = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    let body = response.request().postData() || '';
    try { body = decodeURIComponent(body.replace(/\+/g, ' ')); } catch { /* 保留编码用于精确匹配 */ }
    return body.includes(name);
  }, { timeout: 20000 });
  await search.click();
  const response = await responsePromise;
  if (!response.ok()) throw new Error(`${spec.label}“${name}”官方检索失败，未选择或新增`);
  const popup = query.locator('xpath=ancestor::div[contains(@class,"tanchukuang")][1]');
  if (await popup.count() !== 1) throw new Error(`${spec.label}“${name}”的结果弹层不唯一`);
  const items = popup.locator('ul li, [role="option"]').filter({ visible: true });
  const matches: number[] = [];
  for (let index = 0; index < await items.count(); index++) {
    const item = items.nth(index);
    if (await item.locator('input, textarea').filter({ visible: true }).count() > 0) continue;
    const exactName = item.getByText(name, { exact: true }).filter({ visible: true });
    if (await exactName.count() === 1) matches.push(index);
  }
  if (matches.length !== 1) {
    await closeMatchedPartyPopup(frame, spec.closeClass);
    return {
      role: spec.role, name, officialId: '', matchSource: '金助理官方当事人检索弹层（只读观察）',
      matchEvidence: `官方可见表单逐人检索“${name}”的精确同名结果为 ${matches.length} 项；未选择，未自动新增`
    };
  }
  const item = items.nth(matches[0]);
  const candidateId = (await item.getAttribute('data-client-id') || await item.getAttribute('data-party-id') || await item.getAttribute('data-id') || await item.getAttribute('data-value') || '').trim();
  const existingIndex = before.names.indexOf(name);
  if (existingIndex >= 0) {
    const officialId = before.ids[existingIndex] || '';
    if (!officialId || (candidateId && candidateId !== officialId)) throw new Error(`${spec.label}“${name}”已选官方 ID 与唯一检索结果不一致，未覆盖`);
    await closeMatchedPartyPopup(frame, spec.closeClass);
    return {
      role: spec.role, name, officialId, matchSource: '金助理官方当事人检索弹层与已选隐藏字段（只读观察）',
      matchEvidence: `官方可见表单已有该人，且逐人检索精确同名结果唯一；${spec.idField} 回读官方 ID 与候选一致；姓名=${name}；officialId=${officialId}`
    };
  }
  await item.click();
  let after: PartySelection | null = null;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const current = await readPartySelection(frame, spec.nameField, spec.idField);
      if (current.names.includes(name)) { after = current; break; }
    } catch { /* 等页面完成同一次选择的名称/ID 联动回读 */ }
    await page.waitForTimeout(100);
  }
  if (!after) throw new Error(`${spec.label}“${name}”点击后名称与官方 ID 未完成一致回读，未重复点击`);
  const afterIndexes = after.names.flatMap((currentName, index) => currentName === name ? [index] : []);
  if (afterIndexes.length !== 1) throw new Error(`${spec.label}“${name}”点击后的已选姓名不唯一`);
  const officialId = after.ids[afterIndexes[0]] || '';
  if (!officialId || (candidateId && candidateId !== officialId)) throw new Error(`${spec.label}“${name}”点击后官方 ID 回读缺失或与候选不一致`);
  assertExpectedExistingParties(after, [...before.names, name], spec.label);
  await closeMatchedPartyPopup(frame, spec.closeClass);
  return {
    role: spec.role, name, officialId, matchSource: '金助理官方当事人检索弹层与已选隐藏字段（只读观察）',
    matchEvidence: `官方可见表单逐人检索精确同名唯一结果，点击后由 ${spec.idField} 按已选姓名顺序回读官方 ID；姓名=${name}；officialId=${officialId}`
  };
}

export function summarizeObservedParties(parties: KinglexObservedParty[], noOpponentReason: string): KinglexObservedParties {
  const opponentOk = parties.some((party) => party.role === 'opponent') || Boolean(noOpponentReason.trim());
  const allMatched = opponentOk && parties.length > 0 && parties.every((party) => Boolean(party.officialId.trim() && party.matchEvidence.trim()));
  return {
    allMatched,
    clientMatch: allMatched ? 'matched' : '',
    clientReference: parties.map((party) => `${party.role === 'client' ? '委托人' : '对方'}：${party.name}；officialId=${party.officialId || '未回读'}；${party.matchEvidence}`).join('\n'),
    parties
  };
}

/**
 * 旧版表单在点击保存前还会校验若干隐藏/可见字段。工作台 API 通道按准备单和
 * 当前账号一次性补齐，不再逐个打开人员或当事人弹层；已有值不覆盖。
 */
export async function completeOfficialRequiredFields(
  frame: FrameLocator,
  draft: FilingDraft,
  me: { empId: string; empName: string },
  defaults?: KinglexObservedDefaults
): Promise<void> {
  const values: Record<string, string> = {
    sourceEmpId: me.empId, sourceEmpName: me.empName,
    gainClueEmpId: me.empId, gainClueEmpName: me.empName,
    proxyFrom: draft.clients.map((party) => party.name).join(','),
    proxyTo: draft.opponents.map((party) => party.name).join(','),
    collectCondition: draft.feePlans[0]?.condition || '按委托合同约定'
  };
  // 回填当事人会触发官方联动，把团队与人员隐藏字段清空；按刚回读的真实值补回。
  if (defaults) {
    Object.assign(values, {
      teamId: defaults.team.teamId, teamName: defaults.team.teamName,
      chargeRersonEmpid: defaults.businessSupervisor.empId, chargeRerson: defaults.businessSupervisor.name,
      undertaHostkeEmpId: defaults.leadLawyer.empId, undertaHostkeEmpName: defaults.leadLawyer.name
    });
  }
  await frame.locator('#caseInsertForm').evaluate((form: HTMLElement, fields: Record<string, string>) => {
    for (const [name, value] of Object.entries(fields)) {
      const field = form.querySelector(`[name="${name}"]`) as HTMLInputElement | null;
      if (!field || field.value) continue;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, values);
}

/**
 * 准备单已逐人带官方回读 ID 与证明时，工作台 API 通道直接回填表单隐藏字段，
 * 不再依赖旧版选择器弹层；回填后必须按姓名与 ID 同序回读。
 */
export async function bindVerifiedPartiesFromPreparation(frame: FrameLocator, draft: FilingDraft): Promise<KinglexObservedParties | null> {
  const specs: Array<{ role: 'client' | 'opponent'; label: string; nameField: string; idField: string; list: FilingDraft['clients'] }> = [
    { role: 'client', label: '委托人', nameField: 'clientName', idField: 'clientId', list: draft.clients },
    { role: 'opponent', label: '对方当事人', nameField: 'opponentName', idField: 'opponentId', list: draft.opponents }
  ];
  const observed: KinglexObservedParty[] = [];
  for (const spec of specs) {
    for (const party of spec.list) {
      const verified = party as unknown as { officialId?: string; matchSource?: string; matchEvidence?: string };
      const officialId = (verified.officialId || '').trim();
      const matchSource = (verified.matchSource || '').trim();
      const matchEvidence = (verified.matchEvidence || '').trim();
      if (!officialId || !matchSource || !matchEvidence) return null;
      observed.push({
        role: spec.role, name: party.name, officialId, matchSource,
        matchEvidence: `${matchEvidence}；工作台按已核验官方 ID 直接回填并回读`
      });
    }
  }
  if (!observed.length) return null;
  for (const spec of specs) {
    const names = spec.list.map((party) => party.name).join(',');
    const ids = spec.list.map((party) => (party as unknown as { officialId?: string }).officialId || '').join(',');
    await frame.locator('#caseInsertForm').evaluate((
      form: HTMLElement,
      args: { nameField: string; idField: string; nameValue: string; idValue: string }
    ) => {
      for (const [name, value] of [[args.nameField, args.nameValue], [args.idField, args.idValue]] as const) {
        const field = form.querySelector(`[name="${name}"]`) as HTMLInputElement | null;
        if (!field) throw new Error(`官方表单缺少 ${name}，不能回填当事人`);
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, { nameField: spec.nameField, idField: spec.idField, nameValue: names, idValue: ids });
    const readback = await readPartySelection(frame, spec.nameField, spec.idField);
    if (readback.names.join(',') !== names || readback.ids.join(',') !== ids) {
      throw new Error(`${spec.label}按已核验官方 ID 回填后回读不一致，已停止`);
    }
  }
  return summarizeObservedParties(observed, draft.noOpponentReason);
}

export async function observeOfficialParties(page: Page, frame: FrameLocator, draft: FilingDraft): Promise<KinglexObservedParties> {
  const specs: Array<{ spec: PartyDomSpec; list: FilingDraft['clients'] }> = [
    { spec: { role: 'client', label: '委托人', triggerSelector: '#client1', queryName: 'clinet_querytext', searchName: 'clinet_searchBut', closeClass: 'clinet_tanchukuang_i', nameField: 'clientName', idField: 'clientId' }, list: draft.clients },
    { spec: { role: 'opponent', label: '对方当事人', triggerSelector: '#opponent', queryName: 'opponent_querytext', searchName: 'opponent_searchBut', closeClass: 'opponent_tanchukuang_i', nameField: 'opponentName', idField: 'opponentId' }, list: draft.opponents }
  ];
  const observed: KinglexObservedParty[] = [];
  for (const { spec, list } of specs) {
    const selection = await readPartySelection(frame, spec.nameField, spec.idField);
    assertExpectedExistingParties(selection, list.map((party) => party.name), spec.label);
    let current = selection;
    for (const party of list) {
      const result = await matchOneOfficialParty(page, frame, spec, party.name, current);
      observed.push(result);
      if (result.officialId) current = await readPartySelection(frame, spec.nameField, spec.idField);
    }
  }
  return summarizeObservedParties(observed, draft.noOpponentReason);
}

export interface KinglexObservedParty {
  role: 'client' | 'opponent';
  name: string;
  officialId: string;
  matchSource: string;
  matchEvidence: string;
}

export interface FilingObservationBinding extends FilingRunIdentity {
  projectId: string;
}

export interface KinglexObservedParties {
  allMatched: boolean;
  clientMatch: 'matched' | '';
  /** 仅作界面汇总展示；台账必须逐人使用 parties[].matchEvidence，不得把本字段复制给所有人。 */
  clientReference: string;
  allocationReview?: string;
  sourceOriginator?: string;
  /** 未能唯一默认本人、已保留人工选择的人员项。 */
  unresolvedRoles?: string[];
  /** 每次打开表单重新生成；最终摘要必须核对该绑定，禁止拼接旧 draft。 */
  binding?: FilingObservationBinding;
  parties: KinglexObservedParty[];
}

export interface OpenFilingFormResult extends FilingObservationBinding {
  formFacts: Record<string, string>;
  message: string;
  disabledFields: string[];
  observedDefaults?: KinglexObservedDefaults;
  observedParties?: KinglexObservedParties;
  routeSummary?: string;
  approver?: FilingApprover;
}

export function filingFormAction(progress: Pick<KinglexFilingProgress, 'ids' | 'nextStep'>): 'observe_saved_approval' | 'new_form' {
  return progress.ids.project && progress.nextStep === 'submit_case' ? 'observe_saved_approval' : 'new_form';
}

type FilingFormScope = FrameLocator | Page;

function identityForProgress(progress: KinglexFilingProgress): FilingObservationBinding {
  const runId = (progress as KinglexFilingSnapshot).runId;
  if (!runId) throw new Error('当前台账缺少 runId，不能把旧草稿伪装成新观察；请人工核对后新建准备单');
  return { fingerprint: progress.fingerprint, runId, projectId: progress.ids.project || '' };
}

function bindObservedParties(observed: KinglexObservedParties, binding: FilingObservationBinding): KinglexObservedParties {
  return { ...observed, binding: { ...binding }, parties: observed.parties.map((party) => ({ ...party })) };
}

async function assertOpenFormCurrent(progress: KinglexFilingProgress, dependencies: ApprovalRouteDependencies): Promise<void> {
  const latest = await dependencies.readLatest(progress.caseId);
  const expected = identityForProgress(progress);
  const actualRunId = latest ? (latest as KinglexFilingSnapshot).runId : '';
  if (!latest || latest.fingerprint !== expected.fingerprint || actualRunId !== expected.runId
    || (latest.ids.project || '') !== expected.projectId || latest.nextStep !== progress.nextStep) {
    throw new Error('open-form 返回前 fingerprint/runId/projectId 或步骤已变化，本次观察作废');
  }
}

const FORM_FACT_FIELDS = [
  'casebrief', 'acceptDate', 'sourceDesc', 'subjectMoney', 'subjectTitle', 'contractMoney0', 'contractMoney',
  'riskChargeRate', 'chargeRemark', 'clientName', 'clientId', 'opponentName', 'opponentId', 'teamId', 'teamName',
  'chargeRersonEmpid', 'chargeRerson', 'undertaHostkeEmpId', 'undertaHostkeEmpName'
] as const;

async function readFilingFormFacts(scope: FilingFormScope): Promise<Record<string, string>> {
  const facts: Record<string, string> = {};
  for (const name of FORM_FACT_FIELDS) {
    const field = scope.locator(`input[name="${name}"], textarea[name="${name}"]`);
    if (await field.count() > 1) throw new Error(`真实表单字段 ${name} 不唯一，无法形成可靠回读`);
    facts[name] = await field.count() === 1 ? await field.inputValue() : '';
  }
  const chargeType = scope.locator('input[name="chargeType"]:checked');
  if (await chargeType.count() > 1) throw new Error('收费方式回读不唯一');
  facts.chargeType = await chargeType.count() === 1 ? (await chargeType.getAttribute('value') || '') : '';
  if (!facts.casebrief.trim() || !facts.acceptDate.trim()) throw new Error('真实表单案由或受理日期未回读，不能用旧 draft 伪造最终摘要');
  return facts;
}

function observedMoney(value: string, label: string): number | null {
  if (!value.trim()) return null;
  try { return parseMoneyToCents(value); } catch { throw new Error(`${label}回读金额不是合法数字或千分位`); }
}

/** 提交前确认官方联动没有清空团队、人员与当事人 ID，避免半张表被 POST。 */
async function assertOfficialRequiredFields(frame: FrameLocator): Promise<void> {
  const missing = await frame.locator('#caseInsertForm').evaluate((form: HTMLElement) => {
    const names = ['teamId', 'chargeRersonEmpid', 'undertaHostkeEmpId', 'sourceEmpId', 'clientId', 'clientName', 'opponentId', 'opponentName'];
    return names.filter((name) => !(form.querySelector(`[name="${name}"]`) as HTMLInputElement | null)?.value);
  });
  if (missing.length) throw new Error(`官方表单关键字段未回读，已停止提交：${missing.join('、')}`);
}

function assertFormFactsMatchDraft(facts: Record<string, string>, progress: KinglexFilingProgress): void {
  const draft = progress.draft!;
  const preparation = progress.preparation || {};
  if (facts.casebrief !== String(preparation.matter || '') || facts.acceptDate !== draft.acceptDate) {
    throw new Error('真实表单案由或受理日期与当前 fingerprint 对应准备单不一致');
  }
  if (draft.testNote && facts.sourceDesc !== draft.testNote) throw new Error('真实表单办理备注与当前准备单不一致');
  if (draft.subjectAmountCents !== null && observedMoney(facts.subjectMoney, '标的额') !== draft.subjectAmountCents) {
    throw new Error('真实表单标的额与当前准备单不一致或未回读');
  }
  if (draft.feeMode === 'fixed' && observedMoney(facts.contractMoney0, '合同金额') !== draft.feeAmountCents) {
    throw new Error('真实表单合同金额与当前准备单不一致或未回读');
  }
  if (draft.feeMode === 'risk') {
    if (observedMoney(facts.contractMoney, '风险前期金额') !== draft.upfrontFeeCents || facts.riskChargeRate !== String(draft.riskPercent)) {
      throw new Error('真实表单风险前期金额或比例与当前准备单不一致');
    }
  }
}

async function readOnlySavedParties(scope: FilingFormScope, draft: FilingDraft, binding: FilingObservationBinding): Promise<KinglexObservedParties> {
  const observed: KinglexObservedParty[] = [];
  const specs = [
    { role: 'client' as const, label: '委托人', nameField: 'clientName', idField: 'clientId', list: draft.clients },
    { role: 'opponent' as const, label: '对方当事人', nameField: 'opponentName', idField: 'opponentId', list: draft.opponents }
  ];
  for (const spec of specs) {
    const selection = await readPartySelection(scope, spec.nameField, spec.idField);
    assertExpectedExistingParties(selection, spec.list.map((party) => party.name), spec.label);
    if (selection.names.length !== spec.list.length) throw new Error(`已保存项目的${spec.label}数量与当前准备单不一致，不能用旧 draft 补造`);
    for (const party of spec.list) {
      const index = selection.names.indexOf(party.name);
      const officialId = index >= 0 ? selection.ids[index] : '';
      if (!officialId) throw new Error(`${spec.label}“${party.name}”未从已保存项目回读官方 ID`);
      observed.push({
        role: spec.role, name: party.name, officialId,
        matchSource: `金助理已保存项目 ${binding.projectId} 申请表单（只读回读）`,
        matchEvidence: `项目=${binding.projectId}；fingerprint=${binding.fingerprint}；runId=${binding.runId}；${spec.nameField}/${spec.idField} 同序逐人回读；姓名=${party.name}；officialId=${officialId}`
      });
    }
  }
  return bindObservedParties(summarizeObservedParties(observed, draft.noOpponentReason), binding);
}

async function selectedApprovalReadback(parts: ApprovalPageParts, approver: FilingApprover): Promise<void> {
  const hidden = parts.approvalRow.locator('input[type="hidden"]');
  let hiddenReadback = false;
  for (let index = 0; index < await hidden.count(); index++) {
    const value = (await hidden.nth(index).inputValue()).trim();
    if (value.split(/[,，;；]/).map((item) => item.trim()).includes(approver.empId)) hiddenReadback = true;
  }
  const selectedTags = parts.approvalRow.locator('.approval-tags [data-id], .approval-tags [data-emp-id], .approval-tags [data-empid], .approval-tags [data-value]').filter({ visible: true });
  let tagReadback = false;
  for (let index = 0; index < await selectedTags.count(); index++) {
    const tag = selectedTags.nth(index);
    const id = (await tag.getAttribute('data-emp-id') || await tag.getAttribute('data-empid') || await tag.getAttribute('data-id') || await tag.getAttribute('data-value') || '').trim();
    const tagName = await structuredCandidateText(tag, ['data-approver-name', 'data-name', 'data-empname'], '[data-approver-name], [data-emp-name], .approver-name');
    if (id === approver.empId && tagName === approver.name) tagReadback = true;
  }
  if (!hiddenReadback && !tagReadback) throw new Error('默认审批人尚未在官方页面选择并回读 empId；请人工完成后重试，本流程不自动点击审批人');
}

const INSTALLMENT_FIELDS = ['moneyName', 'collectMoney', 'planCollectTime', 'collectCondition'] as const;

/** 分期必须逐期真实填写并回读官方字段；控件缺失/数量不符时明确阻断自动表单转人工。 */
export async function applyOfficialInstallmentPlans(scope: FilingFormScope, plans: FilingFeePlan[], write: boolean): Promise<Array<Record<string, string>>> {
  if (!plans.length) throw new Error('分期应收计划为空，自动表单已阻断，请转人工');
  const fields = Object.fromEntries(INSTALLMENT_FIELDS.map((name) => [name, scope.locator(`[name="${name}"]`)])) as Record<typeof INSTALLMENT_FIELDS[number], Locator>;
  for (const name of INSTALLMENT_FIELDS) {
    if (await fields[name].count() !== plans.length) {
      throw new Error(`官方分期字段 ${name} 数量 ${await fields[name].count()} 与计划 ${plans.length} 不一致；自动表单已阻断，请转人工逐期填写并回读，不得只写备注`);
    }
  }
  const readback: Array<Record<string, string>> = [];
  for (let index = 0; index < plans.length; index++) {
    const plan = plans[index];
    if (!plan.category.trim() || !plan.name.trim() || plan.amountCents === null || plan.amountCents <= 0 || (!plan.expectedDate && !plan.condition.trim())) {
      throw new Error(`第 ${index + 1} 期名称、金额、日期或条件不完整；自动表单已阻断，请转人工`);
    }
    const expected: Record<typeof INSTALLMENT_FIELDS[number], string> = {
      moneyName: plan.name,
      collectMoney: (plan.amountCents / 100).toFixed(2),
      planCollectTime: plan.expectedDate,
      collectCondition: plan.condition
    };
    if (write) {
      for (const name of INSTALLMENT_FIELDS) {
        await fields[name].nth(index).fill(expected[name]);
        await fields[name].nth(index).dispatchEvent(name === 'planCollectTime' ? 'change' : 'blur');
      }
    }
    const actual: Record<string, string> = {};
    for (const name of INSTALLMENT_FIELDS) actual[name] = await fields[name].nth(index).inputValue();
    if (actual.moneyName !== expected.moneyName || actual.planCollectTime !== expected.planCollectTime || actual.collectCondition !== expected.collectCondition
      || observedMoney(actual.collectMoney, `第 ${index + 1} 期金额`) !== plan.amountCents) {
      throw new Error(`第 ${index + 1} 期官方 moneyName/collectMoney/planCollectTime/collectCondition 填写或回读不一致；自动表单已阻断，请转人工`);
    }
    readback.push(actual);
  }
  return readback;
}

export async function observeSavedFilingApproval(currentPage: Page, progress: KinglexFilingProgress, dependencies: ApprovalRouteDependencies = defaultApprovalRouteDependencies): Promise<OpenFilingFormResult> {
  if (!progress.draft || !progress.ids.project) throw new Error('缺少已保存项目或结构化准备单，不能观察审批表单');
  const binding = identityForProgress(progress);
  const page = await approvalPage(currentPage, binding.projectId);
  const observedRoute = await observeApprovalRouteInternal(page, progress, dependencies);
  await selectedApprovalReadback(observedRoute.parts, observedRoute.approver);
  const routeSummary = observedRouteSummary(observedRoute.flow, observedRoute.approvalText, observedRoute.approver);
  const scope = (await currentCaseFrame(page)) || page;
  const formFacts = await readFilingFormFacts(scope);
  assertFormFactsMatchDraft(formFacts, progress);
  if (progress.draft.paymentMethod === 'installments') await applyOfficialInstallmentPlans(scope, progress.draft.feePlans, false);
  const observedParties = await readOnlySavedParties(scope, progress.draft, binding);
  if (!observedParties.allMatched) throw new Error('已保存项目当事人未全部逐人回读官方 ID，最终摘要不可形成');
  await assertOpenFormCurrent(progress, dependencies);
  await dependencies.writeConfirmedRoute(progress.caseId, routeSummary, observedRoute.approver);
  await assertOpenFormCurrent(progress, dependencies);
  // 返回前再读一次页面事实与审批链，防止把观察后已变化的 DOM 当作当前事实。
  const finalRoute = await readApprovalObservation(page, progress.draft.approver);
  await selectedApprovalReadback(finalRoute.parts, finalRoute.approver);
  const finalSummary = observedRouteSummary(finalRoute.flow, finalRoute.approvalText, finalRoute.approver);
  const finalFacts = await readFilingFormFacts(scope);
  const finalParties = await readOnlySavedParties(scope, progress.draft, binding);
  if (finalSummary !== routeSummary || JSON.stringify(finalFacts) !== JSON.stringify(formFacts) || JSON.stringify(finalParties) !== JSON.stringify(observedParties)) {
    throw new Error('open-form 返回前真实表单、当事人或审批链发生变化，本次观察作废');
  }
  return {
    ...binding, formFacts: finalFacts, observedParties: finalParties, routeSummary: finalSummary, approver: finalRoute.approver,
    disabledFields: [],
    message: `已对项目 ${binding.projectId} 完成真实只读回读：fingerprint=${binding.fingerprint}、runId=${binding.runId}、逐人官方 ID、表单事实和完整审批链均已绑定；未点击保存项目或申请立案。`
  };
}

/**
 * 只打开并填写已识别的字段，不点击保存项目或申请立案。
 * 团队、当前账号人员与审批链均以真实页面的可见选择和隐藏 ID 回读为准。
 */
export async function openFilingForm(caseId: string): Promise<OpenFilingFormResult> {
  return serialized(async (page) => {
    const progress = await latestFiling(caseId);
    if (!progress?.draft || !['draft', 'ready', 'authorized'].includes(progress.status)) throw new Error('请先保存完整准备单；已提交案件请先回查');
    if (progress.nextStep === 'verify' || progress.status === 'verified') throw new Error('申请已提交，请先独立回查；不能重新打开新案表单');
    if (progress.inFlight && progress.inFlight !== 'save_case') throw new Error('当前已有提交待回执，不能重新打开新案表单');
    const draft = progress.draft;
    const preparation = progress.preparation || {};
    const binding = identityForProgress(progress);
    if (filingFormAction(progress) === 'observe_saved_approval') {
      return observeSavedFilingApproval(page, progress);
    }
    if (preparation.case_type !== '民事' || draft.duplicate.outcome === 'resume_existing_draft') {
      throw new Error('当前自动填表仅支持新建民事合同案件；续提或其他类型请在托管浏览器中按准备单人工办理');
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
      // 官方校验失败会重置整张表单；完全空白的未保存表单可以按当前准备单重新填写。
      const emptyForm = !currentMatter && currentClients.length === 0 && currentOpponents.length === 0 && !currentSource;
      if (!emptyForm && (currentMatter !== String(preparation.matter || '') || !allowedClients || !allowedOpponents || (draft.testNote && currentSource !== draft.testNote))) {
        throw new Error('浏览器中有其他案件或不同当事人的未保存表单，已停止覆盖');
      }
      if (emptyForm) {
        // 校验失败重置的不只是可见输入，类别 ID、团队与人员隐藏字段也会丢失；
        // 重新打开新建向导，让官方页面自己完成第一步初始化。
        await page.goto(`${KINGLEX_ORIGIN}/ui/project/contract`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        const create = page.getByText('创建新项目', { exact: true }).filter({ visible: true });
        await create.waitFor({ state: 'visible', timeout: 15000 });
        if (await create.count() !== 1) throw new Error('未找到唯一的“创建新项目”入口');
        await create.click();
        for (let i = 0; i < 75 && !(await currentCaseFrame(page)); i++) await page.waitForTimeout(200);
        frame = await currentCaseFrame(page);
        if (!frame) throw new Error('新建项目表单未出现');
      } else {
        await closePartyPopups(frame);
      }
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
      if (draft.paymentMethod === 'installments') await applyOfficialInstallmentPlans(frame, draft.feePlans, true);
    } else {
      await selectRiskFee(frame, draft);
    }
    await frame.locator('[name="chargeRemark"]').fill([draft.feeTerms, draft.planDifferenceReason ? `应收计划差异说明：${draft.planDifferenceReason}` : ''].filter(Boolean).join('\n'));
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
    // 上一次失败可能残留人员/当事人选择弹层；先关闭，避免遮挡后续官方控件。
    await closePartyPopups(frame);
    try { await closeCurrentPersonPopup(frame); } catch { /* 无残留人员弹层 */ }
    await selectYesNo(frame, '是否涉外', draft.caseFlags.foreign);
    await selectProxySide(frame, preparation.position);
    const publicInterest = FILING_PUBLIC_INTEREST_OPTIONS.find((option) => option.value === draft.caseFlags.publicInterestKind);
    if (!publicInterest) throw new Error('公益项目必须按真实三态重新确认，旧草稿缺少补贴类型时不会猜测');
    await selectCaseOption(frame, '是否公益', publicInterest.label, 'charity', publicInterest.pageValue);
    const disabledFields: string[] = [];
    const legalAidValue = draft.caseFlags.legalAid as boolean | 'disabled_verified';
    const legalAid = frame.getByRole('button', { name: '是否法援', exact: true }).filter({ visible: true });
    const pageLegalAidDisabled = await legalAid.count() === 1 && await legalAid.getAttribute('aria-disabled') === 'true';
    const legalAidAction = legalAidBrowserAction(legalAidValue, draft.caseFlags.legalAidDisabledEvidence, pageLegalAidDisabled);
    if (legalAidAction.action === 'record_disabled') {
      // disabled_verified（或旧草稿的 false+真实禁用依据）只记录观察，绝不自动点“否”。
      disabledFields.push('是否法援');
    } else await selectYesNo(frame, '是否法援', legalAidAction.value);
    const identity = await checkLogin(page);
    const observedDefaults = await selectCurrentAccountTeam(frame, identity.empName || '', draft);
    const observedRoles = await observeCurrentAccountFilingRoles(frame, identity.empName || '', draft, observedDefaults);
    let observedParties = await observeOfficialParties(page, frame, draft);
    if (!observedParties.allMatched && draft.clientMatch === 'created_and_verified') {
      const bound = await bindVerifiedPartiesFromPreparation(frame, draft);
      if (bound) observedParties = bound;
    }
    // 官方弹层联动会清空部分人员字段，所有选择/回填完成后再补齐必填项。
    await completeOfficialRequiredFields(frame, draft, {
      empId: observedDefaults.businessSupervisor.empId, empName: identity.empName || ''
    }, observedDefaults);
    if (observedRoles.sourceOriginator.empId) observedParties.sourceOriginator = observedRoles.sourceOriginator.name;
    if (observedRoles.unresolvedRoles.length) observedParties.unresolvedRoles = observedRoles.unresolvedRoles;
    if (observedRoles.allocationReview) observedParties.allocationReview = observedRoles.allocationReview;
    const boundObservedParties = bindObservedParties(observedParties, binding);
    await assertOfficialRequiredFields(frame);
    const formFacts = await readFilingFormFacts(frame);
    assertFormFactsMatchDraft(formFacts, progress);
    if (draft.paymentMethod === 'installments') await applyOfficialInstallmentPlans(frame, draft.feePlans, false);
    await assertOpenFormCurrent(progress, defaultApprovalRouteDependencies);
    const finalFacts = await readFilingFormFacts(frame);
    if (JSON.stringify(finalFacts) !== JSON.stringify(formFacts)) throw new Error('open-form 返回前真实表单发生变化，本次观察作废');
    const dialogMessage = takePageDialogMessage();
    if (dialogMessage) throw new Error(`金助理提示：${dialogMessage}`);
    return {
      ...binding,
      formFacts: finalFacts,
      disabledFields,
      observedDefaults,
      observedParties: boundObservedParties,
      message: `已按准备单核对并填写案由、日期、收费、标的额、审级及事实标记；团队“${observedDefaults.team.displayLabel}”、业务主管和主办律师均已按当前账号回读隐藏 ID。当事人${observedParties.allMatched ? '已逐人唯一检索并回读官方 ID' : '仍有未唯一匹配项，未自动新增，请人工处理'}；${observedRoles.unresolvedRoles.length ? `${observedRoles.unresolvedRoles.join('、')}未唯一默认，已保留人工选择` : '案源开拓人与线索获取人按当前账号唯一回读'}，合办人员${observedRoles.hasCoCounsel ? '已有选择，分配复核保留人工' : '未选择，未默认本人'}。本操作没有点击保存项目或申请立案。${disabledFields.length ? `禁用项：${disabledFields.join('、')}。` : ''}`
    };
  });
}
