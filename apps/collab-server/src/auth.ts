import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DbClient, DbPool } from './db.js';
import { AppError } from './errors.js';
import { sendError } from './errors.js';

import { extractShareKeyHeader } from './capability.js';

export type MemberRole = 'admin' | 'lawyer' | 'assistant' | 'read_only';

export interface AuthContext {
  workspaceId: string;
  memberUuid: string;
  tokenId: string;
  tokenHash: string;
  displayName: string;
  role: MemberRole;
  /** 本次请求头携带的单案文件夹能力码（严禁记录日志或放入响应）。 */
  caseShareKey?: string;
  /** 仅限 sync/pull 验证通过后的单请求授权案件集合。 */
  authorizedCaseIds?: Set<string>;
}

declare module 'fastify' {
  interface FastifyRequest {
    collabAuth: AuthContext;
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export async function authenticate(
  client: DbPool | DbClient,
  authorization: string | undefined,
  workspaceId: string
): Promise<AuthContext> {
  if (!authorization?.startsWith('Bearer ') || authorization.length <= 7) {
    throw new AppError(401, 'UNAUTHORIZED', 'A member Bearer token is required.');
  }
  const token = authorization.slice(7);
  const tokenHash = hashToken(token);
  const result = await client.query<{
    workspace_id: string;
    member_uuid: string;
    token_id: string;
    display_name: string;
    role: MemberRole;
    expires_at: Date | null;
  }>(`
    SELECT m.workspace_id, m.member_uuid, t.token_id, m.display_name, m.role, t.expires_at
    FROM member_tokens t
    JOIN members m ON m.workspace_id = t.workspace_id AND m.member_uuid = t.member_uuid
    WHERE t.token_hash = $1
      AND t.revoked_at IS NULL AND m.status = 'active'
  `, [tokenHash]);
  const row = result.rows[0];
  if (!row) throw new AppError(401, 'UNAUTHORIZED', 'The member token is invalid, revoked, or inactive.');
  if (row.workspace_id !== workspaceId) {
    throw new AppError(403, 'FORBIDDEN', 'The member is not active in the requested workspace.');
  }
  if (row.expires_at && row.expires_at.getTime() <= Date.now()) {
    throw new AppError(401, 'TOKEN_EXPIRED', 'The member token has expired.');
  }
  return {
    workspaceId: row.workspace_id,
    memberUuid: row.member_uuid,
    tokenId: row.token_id,
    tokenHash,
    displayName: row.display_name,
    role: row.role
  };
}

export async function recheckAuthentication(client: DbClient, auth: AuthContext): Promise<void> {
  const result = await client.query(`
    SELECT 1
    FROM member_tokens t
    JOIN members m ON m.workspace_id = t.workspace_id AND m.member_uuid = t.member_uuid
    WHERE t.workspace_id = $1 AND t.token_id = $2 AND t.member_uuid = $3
      AND t.revoked_at IS NULL AND m.status = 'active'
      AND (t.expires_at IS NULL OR t.expires_at > now())
  `, [auth.workspaceId, auth.tokenId, auth.memberUuid]);
  if (result.rowCount !== 1) throw new AppError(401, 'UNAUTHORIZED', 'The member token is no longer active.');
}

export function registerAuthentication(app: import('fastify').FastifyInstance, pool: DbPool): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/v1/')) return;
    const match = request.url.match(/^\/v1\/workspaces\/([^/?]+)/);
    if (!match?.[1]) throw new AppError(404, 'NOT_FOUND', 'Route not found.');
    try {
      const auth = await authenticate(pool, request.headers.authorization, decodeURIComponent(match[1]));
      const shareKey = extractShareKeyHeader(request.headers['x-case-share-key']);
      if (shareKey) auth.caseShareKey = shareKey;
      request.collabAuth = auth;
    } catch (error) {
      if (error instanceof AppError) return sendError(reply, error, request.id);
      throw error;
    }
  });
}

export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.collabAuth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required.');
  return request.collabAuth;
}

export function rejectAuthenticationReply(reply: FastifyReply): boolean {
  return reply.sent;
}
