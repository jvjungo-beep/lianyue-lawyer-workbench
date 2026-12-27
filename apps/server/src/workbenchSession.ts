import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';

/**
 * P0-4 每进程随机工作台会话/CSRF 令牌。
 * - 只存在于本进程内存；不写入环境变量、不注入 dsh/MCP/后台任务子进程；
 * - 浏览器通过同源 `/api/workbench/session` 取得（需同源 Origin/Referer）；
 * - `/api/team-collab/v2/*` 与其导出写入口必须携带 `X-Litigation-Workbench-Session`。
 */
export const WORKBENCH_SESSION_HEADER = 'x-litigation-workbench-session';

let sessionToken = randomBytes(32).toString('base64url');

export function getWorkbenchSessionToken(): string {
  return sessionToken;
}

/** 仅用于测试进程隔离重置；正常运行期间不轮换，避免并发请求失效。 */
export function resetWorkbenchSessionForTest(next?: string): string {
  sessionToken = next ?? randomBytes(32).toString('base64url');
  return sessionToken;
}

export function matchesWorkbenchSessionToken(supplied: unknown): boolean {
  if (typeof supplied !== 'string' || supplied.length < 20) return false;
  const left = Buffer.from(supplied, 'utf8');
  const right = Buffer.from(sessionToken, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isWorkbenchSessionRequest(request: Pick<FastifyRequest, 'headers'>): boolean {
  return matchesWorkbenchSessionToken(request.headers[WORKBENCH_SESSION_HEADER]);
}
