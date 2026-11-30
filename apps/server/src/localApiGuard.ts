import type { FastifyInstance } from 'fastify';

export function registerLocalApiGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const requestPath = req.url.split('?')[0];
    const kinglex = requestPath.startsWith('/api/kinglex/');
    const caseLogs = requestPath.startsWith('/api/case-logs/') || /^\/api\/cases\/[^/]+\/logs(?:\/export)?$/.test(requestPath);
    if (!kinglex && !caseLogs) return;
    const origin = req.headers.origin;
    if (origin) {
      let hostname = '';
      try { hostname = new URL(origin).hostname; } catch { /* reject below */ }
      if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(hostname)) {
        return reply.code(403).send({ error: kinglex ? '仅允许本机工作台访问金助理接口' : '仅允许本机工作台访问办案日志' });
      }
    }
    // 自定义请求头迫使跨源请求先预检；非浏览器的本机运维调用仍可显式声明。
    if (req.headers['x-litigation-workbench'] !== '1') return reply.code(403).send({ error: '缺少工作台请求标识' });
  });
}
