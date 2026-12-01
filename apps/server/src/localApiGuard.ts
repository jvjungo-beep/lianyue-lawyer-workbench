import type { FastifyInstance } from 'fastify';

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

export function registerLocalApiGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const requestPath = req.url.split('?')[0];
    if (!(requestPath === '/api' || requestPath.startsWith('/api/'))) return;
    const origin = req.headers.origin;
    if (req.headers['sec-fetch-site'] === 'cross-site' || (origin !== undefined && !isWorkbenchOrigin(origin, req.headers.host))) {
      return reply.code(403).send({ error: '仅允许本机工作台同源访问接口' });
    }
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;

    if (req.headers['x-litigation-workbench'] !== '1') {
      return reply.code(403).send({ error: '缺少工作台请求标识' });
    }
  });
}
