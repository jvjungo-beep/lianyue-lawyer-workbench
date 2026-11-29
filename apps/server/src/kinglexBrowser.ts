import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { KinglexSessionStatus } from '@litigation/shared';
import { KINGLEX_BASE_URL } from './kinglexService.js';

// playwright-core 延迟加载：未安装依赖时给出可读错误而不是启动崩溃
type PlaywrightCore = typeof import('playwright-core');
let playwrightModule: PlaywrightCore | null = null;

async function loadPlaywright(): Promise<PlaywrightCore> {
  if (!playwrightModule) {
    try {
      playwrightModule = await import('playwright-core');
    } catch {
      throw new Error('缺少 playwright-core 依赖：请在 apps/server 下执行 npm install');
    }
  }
  return playwrightModule;
}

const CHROME_CANDIDATES = [
  process.env.KINGLEX_CHROME_PATH || '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
].filter(Boolean);

function detectChrome(): string {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch { /* continue */ }
  }
  throw new Error('未找到本机 Chrome/Chromium/Edge，可用环境变量 KINGLEX_CHROME_PATH 指定浏览器路径');
}

interface SessionHolder {
  context: import('playwright-core').BrowserContext | null;
  page: import('playwright-core').Page | null;
  launching: Promise<KinglexSessionStatus> | null;
}

const session: SessionHolder = { context: null, page: null, launching: null };

export function profileDir(): string {
  // 浏览器 profile 与凭据必须放在本机非同步目录（坚果云等），杜绝 Cookie/凭据上云
  return path.join(os.homedir(), '.kinglex-workbench', 'profile');
}

/** 页面上下文内 fetch 金助理接口（WAF 只认浏览器内同源请求，严禁导出 Cookie 外调） */
async function inPageFetch(page: import('playwright-core').Page, apiPath: string, body: unknown): Promise<{ code: number; msg?: string; data?: unknown; raw?: string }> {
  return page.evaluate(async ({ apiPath, body }) => {
    try {
      const resp = await fetch(apiPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined || body === null ? JSON.stringify({}) : JSON.stringify(body)
      });
      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        const text = await resp.text();
        return { code: -1, raw: `WAF/HTML 响应（status=${resp.status}）：${text.slice(0, 200)}` };
      }
      return await resp.json();
    } catch (error) {
      return { code: -1, raw: `fetch 异常：${(error as Error).message}` };
    }
  }, { apiPath, body }) as unknown as { code: number; msg?: string; data?: unknown; raw?: string };
}

async function checkLogin(page: import('playwright-core').Page): Promise<KinglexSessionStatus> {
  const userData = await inPageFetch(page, '/v3/api/account/getUserData', {});
  const url = page.url();
  if (userData.code === 0) {
    const data = userData.data as { user?: { empName?: string }; company?: { companyName?: string } } | undefined;
    return {
      browserOpen: true,
      loggedIn: true,
      empName: data?.user?.empName || '',
      companyName: data?.company?.companyName || '',
      homeUrl: url
    };
  }
  return { browserOpen: true, loggedIn: false, homeUrl: url, message: '登录态无效（code=301 或未登录），请在托管浏览器窗口中人工登录' };
}

// ─── 凭据存储与自动登录（凭据只存本机私有目录，绝不入仓库/日志） ──────────

function credentialsFile(): string {
  return path.join(os.homedir(), '.kinglex-workbench', 'credentials.json');
}

interface StoredCredentials {
  account: string;
  password: string;
}

function readCredentials(): StoredCredentials | null {
  try {
    const envAccount = process.env.KINGLEX_ACCOUNT;
    const envPassword = process.env.KINGLEX_PASSWORD;
    if (envAccount && envPassword) return { account: envAccount, password: envPassword };
    const raw = fs.readFileSync(credentialsFile(), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoredCredentials>;
    if (parsed.account && parsed.password) return { account: parsed.account, password: parsed.password };
    return null;
  } catch {
    return null;
  }
}

export async function saveCredentials(account: string, password: string): Promise<void> {
  fs.mkdirSync(profileDir(), { recursive: true });
  fs.writeFileSync(credentialsFile(), JSON.stringify({ account, password }, null, 2), { mode: 0o600 });
}

export function hasCredentials(): boolean {
  return readCredentials() !== null;
}

/** 自动登录：打开登录页 → 自动填账号密码 → 点击登录 → 校验登录态 */
async function autoLogin(page: import('playwright-core').Page): Promise<boolean> {
  const creds = readCredentials();
  if (!creds) return false;
  try {
    if (!page.url().includes('/ui/login')) {
      await page.goto(`${KINGLEX_BASE_URL}/ui/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(3000);
    }
    const filled = await page.evaluate((payload) => {
      const inputs = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
      const visible = inputs.filter((el) => el.offsetParent !== null && el.type !== 'hidden');
      const accountInput = visible.find((el) => el.type === 'tel' || el.type === 'text' || /手机|账号|帐号|user|phone|account/i.test(el.placeholder || el.name || ''));
      const passwordInput = visible.find((el) => el.type === 'password');
      if (!accountInput || !passwordInput) return false;
      const protoSetter = (el: HTMLInputElement) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
      protoSetter(accountInput)?.call(accountInput, payload.account);
      accountInput.dispatchEvent(new Event('input', { bubbles: true }));
      protoSetter(passwordInput)?.call(passwordInput, payload.password);
      passwordInput.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }, creds);
    if (!filled) return false;
    await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button, .el-button, span')) as HTMLElement[];
      const target = buttons.find((el) => /^\s*登\s*录\s*$/.test(el.textContent || '') && el.offsetParent !== null);
      target?.click();
    });
    await page.waitForTimeout(6000);
    const after = await inPageFetch(page, '/v3/api/account/getUserData', {});
    return after.code === 0;
  } catch {
    return false;
  }
}

export async function openSession(): Promise<KinglexSessionStatus> {
  if (session.launching) return session.launching;
  session.launching = (async () => {
    const playwright = await loadPlaywright();
    const executablePath = detectChrome();
    fs.mkdirSync(profileDir(), { recursive: true });
    if (!session.context) {
      // 长驻托管浏览器：开放 CDP 调试端口，后续所有自动化脚本一律 connectOverCDP 复用同一实例，绝不另开浏览器
      session.context = await playwright.chromium.launchPersistentContext(profileDir(), {
        executablePath,
        headless: false,
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
        args: ['--disable-blink-features=AutomationControlled', `--remote-debugging-port=${cdpPort()}`]
      });
    }
    const pages = session.context.pages();
    session.page = pages.length ? pages[0] : await session.context.newPage();
    const page = session.page;
    if (!page.url().includes('kinglex.cn')) {
      await page.goto(`${KINGLEX_BASE_URL}/ui/work/home`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(4000);
    }
    const status = await checkLogin(page);
    if (!status.loggedIn) {
      // 会话失效：优先用本地凭据自动登录（零人工）；无凭据才请人工在窗口登录
      const autoLoggedIn = await autoLogin(page);
      if (autoLoggedIn) {
        await page.goto(`${KINGLEX_BASE_URL}/ui/work/home`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => { /* ignore */ });
        return checkLogin(page);
      }
    }
    return status;
  })().finally(() => { session.launching = null; });
  return session.launching;
}

// ─── CDP 端点：外部自动化脚本连接同一长驻浏览器 ──────────────────

export function cdpPort(): number {
  return Number(process.env.KINGLEX_CDP_PORT || 9223);
}

export function cdpEndpoint(): string {
  return `http://127.0.0.1:${cdpPort()}`;
}

export async function getSessionStatus(): Promise<KinglexSessionStatus> {
  if (!session.context || !session.page) return { browserOpen: false, loggedIn: false };
  try {
    return await checkLogin(session.page);
  } catch (error) {
    return { browserOpen: true, loggedIn: false, message: `会话检查失败：${(error as Error).message}` };
  }
}

export async function closeSession(): Promise<void> {
  if (session.context) {
    try { await session.context.close(); } catch { /* ignore */ }
    session.context = null;
    session.page = null;
  }
}

/** 利益冲突检索：在正式检索页输入全部当事人并执行（真实页面操作） */
export async function runConflictCheck(parties: string[]): Promise<{ ok: boolean; pageUrl?: string; resultText?: string; message?: string }> {
  if (!session.page) return { ok: false, message: '金助理会话未打开' };
  const page = session.page;
  const names = parties.filter(Boolean).join('、');
  if (!names) return { ok: false, message: '当事人列表为空' };
  try {
    await page.goto(`${KINGLEX_BASE_URL}/ui/shortcut/conflict-new`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(3000);
    const filled = await page.evaluate((value) => {
      const inputs = Array.from(document.querySelectorAll('textarea, input[type="text"]')) as Array<HTMLTextAreaElement | HTMLInputElement>;
      const target = inputs.find((el) => el.offsetParent !== null);
      if (!target) return false;
      // 必须使用目标元素自身原型上的 value setter，跨类型调用会抛 Illegal invocation
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')?.set
        || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(target, value);
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.focus();
      return true;
    }, names);
    if (!filled) return { ok: false, pageUrl: page.url(), message: '未找到当事人输入框，请在托管浏览器中手动完成检索' };
    await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button, .el-button')) as HTMLElement[];
      const target = buttons.find((el) => /检索|查询|搜索/.test(el.textContent || '') && el.offsetParent !== null);
      target?.click();
    });
    await page.waitForTimeout(5000);
    const resultText = await page.evaluate(() => {
      const dialogs = Array.from(document.querySelectorAll('.el-dialog, .el-message-box, .el-table')) as HTMLElement[];
      const visible = dialogs.filter((el) => el.offsetParent !== null);
      return (visible.map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()).join('\n') || document.body.innerText).slice(0, 3000);
    });
    return { ok: true, pageUrl: page.url(), resultText };
  } catch (error) {
    return { ok: false, pageUrl: page.url(), message: `利益冲突检索失败：${(error as Error).message}` };
  }
}

/** 重复项目核对：综合查询接口按案件名检索（skill 已验证契约，只读） */
export async function runDuplicateCheck(caseName: string): Promise<{ ok: boolean; total?: number; records?: Array<{ caseId?: string; caseName?: string; caseStatus?: number }>; message?: string }> {
  if (!session.page) return { ok: false, message: '金助理会话未打开' };
  const page = session.page;
  const now = new Date();
  const start = `${now.getFullYear() - 30}-01-01 00:00:00`;
  const end = `${now.getFullYear() + 5}-12-31 23:59:59`;
  const body = {
    caseName: [caseName],
    moneyType: 1,
    dateType: 1,
    startTime: start,
    endTime: end,
    pageQueryDto: { currentPage: 1, size: 50 }
  };
  const resp = await inPageFetch(page, '/v3/api/comprehensive/getCaseList', body);
  if (resp.code !== 0) {
    return { ok: false, message: `重复项目核对失败：code=${resp.code} ${resp.msg || resp.raw || ''}` };
  }
  const data = resp.data as { total?: string | number; records?: Array<{ caseId?: string; caseName?: string; caseStatus?: number }> } | undefined;
  const records = (data?.records || []).map((r) => ({ caseId: r.caseId, caseName: r.caseName, caseStatus: r.caseStatus }));
  return { ok: true, total: Number(data?.total || 0), records };
}

/**
 * 联调捕获模式：注入 XHR/fetch hook 后由人工在托管浏览器中操作页面，
 * 服务端读取 window.__apiLog 得到保存项目/申请立案的真实请求契约。
 */
export async function startHookCapture(): Promise<{ ok: boolean; message?: string }> {
  if (!session.page) return { ok: false, message: '金助理会话未打开' };
  await session.page.evaluate(() => {
    const w = window as unknown as { __hooked?: boolean; __apiLog?: Array<{ url: string; body: string | null }> };
    if (!w.__hooked) {
      w.__hooked = true;
      w.__apiLog = [];
      const of = window.fetch;
      window.fetch = function (...args: Parameters<typeof fetch>) {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] instanceof Request ? args[0].url : String(args[0]));
        if (url && url.includes('/v3/api/')) {
          const body = args[1] && typeof args[1].body === 'string' ? args[1].body : null;
          w.__apiLog!.push({ url, body });
        }
        return of.apply(this, args);
      };
      const oo = XMLHttpRequest.prototype.open;
      const os = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
        (this as XMLHttpRequest & { __u?: string }).__u = String(url);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (oo as any).apply(this, [method, url, ...rest]);
      };
      XMLHttpRequest.prototype.send = function (this: XMLHttpRequest & { __u?: string }, body?: Document | XMLHttpRequestBodyInit | null) {
        if (this.__u && this.__u.includes('/v3/api/')) {
          w.__apiLog!.push({ url: this.__u, body: typeof body === 'string' ? body : null });
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (os as any).apply(this, [body]);
      };
    }
    w.__apiLog = [];
  });
  return { ok: true, message: 'hook 已注入；请在托管浏览器中沿正常菜单操作立案流程，完成后调用读取接口' };
}

export async function readHookLog(): Promise<{ ok: boolean; entries: Array<{ url: string; body: string | null }>; message?: string }> {
  if (!session.page) return { ok: false, entries: [], message: '金助理会话未打开' };
  const entries = await session.page.evaluate(() => {
    const w = window as unknown as { __apiLog?: Array<{ url: string; body: string | null }> };
    return w.__apiLog ? [...w.__apiLog] : [];
  });
  // 落盘供后续精确重放分析（不含 Cookie；请求体可能含当事人信息，仅存本机私有目录）
  try {
    const dir = profileDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `hook-log-${Date.now()}.json`), JSON.stringify(entries, null, 2), 'utf-8');
  } catch { /* 非致命 */ }
  return { ok: true, entries };
}
