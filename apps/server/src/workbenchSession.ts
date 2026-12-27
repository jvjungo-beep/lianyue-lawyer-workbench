import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';

/**
 * P1-B 工作台会话采用桌面启动票据引导：
 * - 启动器生成一次性随机票据（也可由服务端首次启动生成并在控制台给出一次性地址），
 *   通过 `/#wb_bootstrap=<ticket>` 交给首开页面；
 * - 页面用一次性票据 POST `/api/workbench/session/bootstrap`，换取
 *   `HttpOnly; SameSite=Strict` 会话 Cookie（页面脚本不可读取）与页面级 CSRF 令牌；
 * - 不再提供仅凭可伪造 Origin/Referer/Sec-Fetch-Site 即可取回全局令牌的无认证接口；
 * - 会话 Cookie 与 CSRF 令牌只存在于本进程内存，不写入环境变量、不注入 dsh/MCP/后台任务子进程；
 * - `/api/team-collab/v2/*` 与导出写入口必须同时携带会话 Cookie 与 `X-Litigation-CSRF-Token`。
 */
export const WORKBENCH_SESSION_COOKIE = 'litigation_workbench_session';
export const WORKBENCH_CSRF_HEADER = 'x-litigation-csrf-token';
const BOOTSTRAP_ENV = 'WORKBENCH_BOOTSTRAP_TICKET';
const BOOTSTRAP_TTL_MS = 15 * 60_000;
const SESSION_TTL_MS = 12 * 60 * 60_000;

interface WorkbenchSession {
  sessionId: string;
  csrfToken: string;
  expiresAt: number;
}

const sessions = new Map<string, WorkbenchSession>();
let bootstrapTicket = '';
let bootstrapTicketExpiresAt = 0;
let bootstrapConsumed = false;
let bootstrapFromEnv = false;

function takeBootstrapTicketFromEnv(): string | null {
  const raw = process.env[BOOTSTRAP_ENV];
  // 立即从进程环境移除，避免后续派生的 dsh/MCP/子进程继承。
  delete process.env[BOOTSTRAP_ENV];
  if (typeof raw === 'string' && raw.trim().length >= 20) return raw.trim();
  return null;
}

function rotateBootstrapTicket(nextTicket?: string): string {
  bootstrapTicket = nextTicket ?? randomBytes(32).toString('base64url');
  bootstrapTicketExpiresAt = Date.now() + BOOTSTRAP_TTL_MS;
  bootstrapConsumed = false;
  return bootstrapTicket;
}

const envTicket = takeBootstrapTicketFromEnv();
if (envTicket) {
  bootstrapFromEnv = true;
  rotateBootstrapTicket(envTicket);
} else {
  bootstrapFromEnv = false;
  rotateBootstrapTicket();
}

/** 仅用于服务端本机首次打开提示/测试；启动器票据由 `启动工作台.command` 直接放入 URL fragment。 */
export function getWorkbenchBootstrapTicketForLauncher(): string {
  return bootstrapTicket;
}

export function workbenchBootstrapTicketFromEnv(): boolean {
  return bootstrapFromEnv;
}

export function resetWorkbenchSessionForTest(nextTicket?: string): string {
  sessions.clear();
  bootstrapFromEnv = false;
  return rotateBootstrapTicket(nextTicket);
}

export function consumeWorkbenchBootstrapTicket(ticket: unknown): WorkbenchSession | null {
  if (typeof ticket !== 'string' || ticket.length < 20) return null;
  if (bootstrapConsumed || Date.now() > bootstrapTicketExpiresAt) return null;
  const supplied = Buffer.from(ticket, 'utf8');
  const expected = Buffer.from(bootstrapTicket, 'utf8');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  bootstrapConsumed = true;
  const session: WorkbenchSession = {
    sessionId: randomBytes(32).toString('base64url'),
    csrfToken: randomBytes(32).toString('base64url'),
    expiresAt: Date.now() + SESSION_TTL_MS
  };
  // 一次性启动会话：新启动票据换取的新会话替换旧会话，避免长期多会话。
  sessions.clear();
  sessions.set(session.sessionId, session);
  return session;
}

export function buildWorkbenchSessionCookie(sessionId: string, maxAgeMs = SESSION_TTL_MS): string {
  const maxAgeSeconds = Math.max(1, Math.floor(maxAgeMs / 1000));
  return `${WORKBENCH_SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

function parseCookie(header: string | undefined, name: string): string {
  if (!header) return '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function activeSessionFromCookie(req: Pick<FastifyRequest, 'headers'>): WorkbenchSession | null {
  const sessionId = parseCookie(req.headers.cookie, WORKBENCH_SESSION_COOKIE);
  if (!sessionId) return null;
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return session;
}

export function getWorkbenchCsrfTokenForSession(req: Pick<FastifyRequest, 'headers'>): string | null {
  return activeSessionFromCookie(req)?.csrfToken ?? null;
}

export function verifyWorkbenchSessionRequest(
  req: Pick<FastifyRequest, 'headers'>
): { ok: true; sessionId: string } | { ok: false } {
  const session = activeSessionFromCookie(req);
  if (!session) return { ok: false };
  const supplied = req.headers[WORKBENCH_CSRF_HEADER];
  if (typeof supplied !== 'string' || supplied.length < 20) return { ok: false };
  const left = Buffer.from(supplied, 'utf8');
  const right = Buffer.from(session.csrfToken, 'utf8');
  if (left.length !== right.length || !timingSafeEqual(left, right)) return { ok: false };
  return { ok: true, sessionId: session.sessionId };
}

export function isWorkbenchSessionRequest(request: Pick<FastifyRequest, 'headers'>): boolean {
  return verifyWorkbenchSessionRequest(request).ok;
}
