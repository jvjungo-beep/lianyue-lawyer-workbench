import type { FastifyInstance, FastifyRequest } from 'fastify';
import { WORKBENCH_SESSION_HEADER, getWorkbenchSessionToken, isWorkbenchSessionRequest } from './workbenchSession.js';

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

function isV2WorkbenchPath(requestPath: string): boolean {
  return requestPath.startsWith('/api/team-collab/v2/')
    || /^\/api\/cases\/[^/]+\/logs\/export-v2(?:\/timeline)?$/.test(requestPath);
}

/**
 * 同源浏览器校验：Origin 或 Referer 必须匹配当前 Host，且 Sec-Fetch-Site 不得跨站。
 * MCP/dsh/curl 默认既不带 Origin/Referer 也不带会话令牌，因此无法取得会话令牌或读取 V2 接口。
 */
function isSameOriginBrowserRequest(req: FastifyRequest): boolean {
  const host = req.headers.host;
  if (!host) return false;
  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite !== 'same-origin' && secFetchSite !== 'none') return false;
  const origin = req.headers.origin;
  if (typeof origin === 'string') return isWorkbenchOrigin(origin, host);
  const referer = req.headers.referer;
  if (typeof referer === 'string') {
    try {
      const url = new URL(referer);
      return isWorkbenchOrigin(url.origin, host);
    } catch { return false; }
  }
  return false;
}

export function registerLocalApiGuard(app: FastifyInstance): void {
  app.get('/api/workbench/session', async (req, reply) => {
    if (req.method !== 'GET' || !isSameOriginBrowserRequest(req)) {
      return reply.code(403).send({ code: 'WORKBENCH_SESSION_DENIED', error: '仅同源工作台页面可取得本次会话令牌' });
    }
    reply.header('Cache-Control', 'no-store');
    return { token: getWorkbenchSessionToken(), header: WORKBENCH_SESSION_HEADER };
  });
  app.addHook('onRequest', async (req, reply) => {
    const requestPath = req.url.split('?')[0];
    if (!(requestPath === '/api' || requestPath.startsWith('/api/'))) return;
    const origin = req.headers.origin;
    if (req.headers['sec-fetch-site'] === 'cross-site' || (origin !== undefined && !isWorkbenchOrigin(origin, req.headers.host))) {
      return reply.code(403).send({ error: '仅允许本机工作台同源访问接口' });
    }
    // V2 工作台会话隔离覆盖 GET 与全部写接口；不接受静态 X-Litigation-Workbench 替代。
    if (isV2WorkbenchPath(requestPath)) {
      if (req.method === 'OPTIONS') return;
      if (!isWorkbenchSessionRequest(req)) {
        return reply.code(403).send({
          code: 'WORKBENCH_SESSION_REQUIRED',
          error: 'V2 个人日志接口仅允许持有本进程工作台会话令牌的桌面页面访问'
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
