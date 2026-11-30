import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { KinglexConflictResult, KinglexDuplicateRecord, KinglexSessionStatus } from '@litigation/shared';
import { KINGLEX_ORIGIN, latestFiling } from './kinglexService.js';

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

async function selectYesNo(frame: FrameLocator, label: string, value: boolean, falseLabel = '否'): Promise<void> {
  const button = frame.getByRole('button', { name: label, exact: true }).filter({ visible: true });
  if (await button.count() !== 1) throw new Error(`未找到唯一的“${label}”选择框`);
  if (await button.getAttribute('aria-disabled') === 'true') throw new Error(`“${label}”当前禁用，请按页面提示记录依据，不擅自填值`);
  await button.click();
  const option = button.locator('xpath=..').locator('li').filter({ hasText: value ? /^是$/ : new RegExp(`^${falseLabel}$`) }).filter({ visible: true });
  if (await option.count() !== 1) throw new Error(`“${label}”没有唯一的“${value ? '是' : falseLabel}”选项`);
  const optionValue = await option.getAttribute('data-value');
  await option.click();
  const fieldName = { '是否涉外': 'isForeign', '是否公益': 'charity', '是否法援': 'isLegalAid' }[label];
  if (!fieldName) throw new Error('未登记的事实字段');
  const input = frame.locator(`input[name="${fieldName}"]`);
  if (await input.count() !== 1) throw new Error(`“${label}”的核对字段不唯一`);
  const actual = await input.inputValue();
  if (!optionValue || actual !== optionValue) throw new Error(`“${label}”点击后未核对到所选值`);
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

async function closePartyPopups(frame: FrameLocator): Promise<void> {
  for (const [queryName, closeClass] of [['clinet_querytext', 'clinet_tanchukuang_i'], ['opponent_querytext', 'opponent_tanchukuang_i']] as const) {
    const query = frame.locator(`input[name="${queryName}"]`);
    if (!(await query.isVisible())) continue;
    const close = frame.locator(`i.${closeClass}`).filter({ visible: true });
    if (await close.count() !== 1) throw new Error('已完成的当事人弹层无法关闭');
    await close.click();
  }
}

/**
 * 只打开并填写已识别的字段，不点击保存项目或申请立案。
 * 律师必须在可见弹层中选择当事人、团队、人员并核对实际审级。
 */
export async function openFilingForm(caseId: string): Promise<{ fingerprint: string; message: string; disabledFields: string[] }> {
  return serialized(async (page) => {
    const progress = await latestFiling(caseId);
    if (!progress?.draft || !['draft', 'ready', 'authorized'].includes(progress.status)) throw new Error('请先保存完整准备单；已提交案件请先回查');
    if (progress.inFlight && progress.inFlight !== 'save_case') throw new Error('当前已有提交待回执，不能重新打开新案表单');
    const draft = progress.draft;
    const preparation = progress.preparation || {};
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
      const categoryLabel = `民事案件>${draft.categoryPath[1] || '合同纠纷'}>${String(preparation.matter || '')}`;
      const category = frame.locator('div.stepOne_radio').filter({ hasText: categoryLabel }).filter({ visible: true });
      await category.waitFor({ state: 'visible', timeout: 10000 });
      if (await category.count() !== 1) throw new Error(`当前类别中没有唯一的“${categoryLabel}”，请人工核对类别`);
      await category.click();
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
      const rate = frame.locator('[name="riskChargeRate"]');
      await rate.waitFor({ state: 'visible', timeout: 10000 });
      await rate.fill(String(draft.riskPercent ?? ''));
    }
    await frame.locator('[name="chargeRemark"]').fill([draft.feeTerms, ...draft.feePlans.map((plan) => `${plan.name}：${plan.amountCents === null ? '待核对' : (plan.amountCents / 100).toFixed(2)}元；${plan.expectedDate || plan.condition}`)].filter(Boolean).join('\n'));
    if (await frame.locator('#moreSelectTitle').count() === 1 && draft.scopeStages.length) {
      if (!(await scopeStageOption(frame, draft.scopeStages[0]).isVisible())) await frame.locator('#moreSelectTitle').click();
    }
    for (const stage of draft.scopeStages) {
      const option = scopeStageOption(frame, stage);
      if (await option.count() !== 1) throw new Error(`代理审级“${stage}”未找到唯一选项`);
      const checkbox = option.locator('input[name="proxyTrial"]');
      if (!(await checkbox.isChecked())) await option.click();
      if (!(await checkbox.isChecked())) throw new Error(`代理审级“${stage}”点击后未确认选中`);
    }
    if (!draft.opponents.length) {
      const noOpponent = frame.getByLabel('确定无关联当事人', { exact: true });
      if (await noOpponent.count() !== 1) throw new Error('无对方当事人时，未找到“确定无关联当事人”选项');
      await noOpponent.check();
    }
    await selectYesNo(frame, '是否涉外', draft.caseFlags.foreign);
    await selectProxySide(frame, preparation.position);
    if (draft.caseFlags.publicInterest) {
      const charity = frame.getByRole('button', { name: '是否公益', exact: true }).filter({ visible: true });
      const charityText = (await charity.innerText()).replace(/\s+/g, '');
      if (!/^公益项目（(无|有)财政补贴）$/.test(charityText)) throw new Error('公益项目须由办理人在真实表单中明确区分无财政补贴或有财政补贴');
    } else await selectYesNo(frame, '是否公益', false, '非公益项目');
    const disabledFields: string[] = [];
    const legalAid = frame.getByRole('button', { name: '是否法援', exact: true }).filter({ visible: true });
    if (await legalAid.count() === 1 && await legalAid.getAttribute('aria-disabled') === 'true') {
      if (draft.caseFlags.legalAid || !draft.caseFlags.legalAidDisabledEvidence) throw new Error('法援当前禁用，请先在准备单记录页面依据，不能默认选择“否”');
      disabledFields.push('是否法援');
    } else await selectYesNo(frame, '是否法援', draft.caseFlags.legalAid);
    const dialogMessage = takePageDialogMessage();
    if (dialogMessage) throw new Error(`金助理提示：${dialogMessage}`);
    return {
      fingerprint: progress.fingerprint,
      disabledFields,
      message: `已按准备单核对并填写案由、日期、收费、标的额、审级及事实标记。请继续在可见弹层选择当事人、团队和人员；本操作没有点击保存项目或申请立案。${disabledFields.length ? `禁用项：${disabledFields.join('、')}。` : ''}`
    };
  });
}
