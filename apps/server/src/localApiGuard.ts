import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  buildWorkbenchSessionCookie, consumeWorkbenchBootstrapTicket, getWorkbenchCsrfTokenForSession,
  isWorkbenchSessionRequest
} from './workbenchSession.js';

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

export function isWorkbenchOrigin(origin: string, host: string | undefined): boolean {
  return Boolean(host && isLoopbackOrigin(origin) && new URL(origin).host === host.toLowerCase());
}

function isV2WorkbenchPath(method: string, requestPath: string): boolean {
  if (requestPath.startsWith('/api/team-collab/v2/')) return true;
  if (requestPath === '/api/workbench/drafts' || requestPath.startsWith('/api/workbench/drafts/')) return true;
  if (requestPath === '/api/tasks/overview' || /^\/api\/tasks\/[^/]+\/(?:seen|progress|cancel)$/.test(requestPath)) return true;
  if (requestPath === '/api/agent-approvals' || /^\/api\/agent-approvals\/[^/]+(?:\/(?:approve|reject))?$/.test(requestPath)) return true;
  if (/^\/api\/deadlines\/[^/]+\/delete-preview$/.test(requestPath)) return true;
  if (method === 'DELETE' && /^\/api\/deadlines\/[^/]+$/.test(requestPath)) return true;
  if (method === 'DELETE' && /^\/api\/deadlines\/[^/]+\/complete$/.test(requestPath)) return true;
  if (/^\/api\/cases\/[^/]+\/export\/evidence-list\/operations\/[^/]+$/.test(requestPath)) return true;
  if (/^\/api\/cases\/create-operations\/[^/]+$/.test(requestPath)) return true;
  if (/^\/api\/cases\/[^/]+\/logs\/export-v2(?:\/timeline)?$/.test(requestPath)) return true;
  return false;
}

/** 跨站请求基础拒绝；不再把 Origin/Referer 当作会话发放认证依据。 */
function isCrossSiteRequest(req: FastifyRequest): boolean {
  const host = req.headers.host;
  if (!host) return false;
  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite === 'cross-site') return true;
  const origin = req.headers.origin;
  if (typeof origin === 'string') return !isWorkbenchOrigin(origin, host);
  const referer = req.headers.referer;
  if (typeof referer === 'string') {
    try {
      return !isWorkbenchOrigin(new URL(referer).origin, host);
    } catch { return true; }
  }
  return false;
}

export function registerLocalApiGuard(app: FastifyInstance): void {
  // P1-B：一次性启动票据换 HttpOnly+SameSite=Strict 会话 Cookie 与页面级 CSRF 令牌；
  // 无前置认证的 GET /api/workbench/session 已移除。
  app.post('/api/workbench/session/bootstrap', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = req.body as { ticket?: unknown } | undefined;
    const session = consumeWorkbenchBootstrapTicket(body?.ticket);
    if (!session) {
      return reply.code(401).send({
        code: 'WORKBENCH_BOOTSTRAP_INVALID',
        error: '一次性启动票据无效、已使用或已过期；请通过桌面启动器或首次启动提示的一次性地址重新打开工作台'
      });
    }
    reply.header('Set-Cookie', buildWorkbenchSessionCookie(session.sessionId));
    return { csrfToken: session.csrfToken, expiresAt: new Date(session.expiresAt).toISOString() };
  });
  app.get('/api/workbench/session/csrf', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const csrfToken = getWorkbenchCsrfTokenForSession(req);
    if (!csrfToken) {
      return reply.code(403).send({
        code: 'WORKBENCH_SESSION_REQUIRED',
        error: '需要已通过一次性启动票据绑定的 HttpOnly 工作台会话 Cookie'
      });
    }
    return { csrfToken };
  });
  app.addHook('onRequest', async (req, reply) => {
    const requestPath = req.url.split('?')[0];
    if (!(requestPath === '/api' || requestPath.startsWith('/api/'))) return;
    if (isCrossSiteRequest(req)) {
      return reply.code(403).send({ error: '仅允许本机工作台同源访问接口' });
    }
    // 引导与刷新 CSRF 由路由自身校验一次性票据 / HttpOnly Cookie，不依赖可伪造头。
    if (requestPath === '/api/workbench/session/bootstrap' || requestPath === '/api/workbench/session/csrf') return;
    // V2 工作台会话隔离覆盖 GET 与全部写接口；必须同时具有 HttpOnly Cookie 与页面级 CSRF 令牌。
    if (isV2WorkbenchPath(req.method, requestPath)) {
      if (req.method === 'OPTIONS') return;
      if (!isWorkbenchSessionRequest(req)) {
        return reply.code(403).send({
          code: 'WORKBENCH_SESSION_REQUIRED',
          error: 'V2 个人日志接口仅允许持有桌面票据绑定的工作台会话 Cookie 与 CSRF 令牌的页面访问'
        });
      }
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;

    if (req.headers['x-litigation-workbench'] !== '1') {
      return reply.code(403).send({ error: '缺少工作台请求标识' });
    }
  });
}
