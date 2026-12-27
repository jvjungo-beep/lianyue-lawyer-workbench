import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DbClient, DbPool } from './db.js';
import { AppError } from './errors.js';
import { sendError } from './errors.js';

import { extractShareKeyHeader } from './capability.js';
import { accountRefFor } from './identityAssertion.js';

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
  /** V2 严格空间身份信息；旧 V1 请求保持缺省。 */
  accountUserId?: string;
  accountRef?: string;
  deviceId?: string;
  sessionId?: string;
  sessionRevision?: number;
  bindingKind?: 'owner' | 'staff' | 'guest' | 'operator';
  workspaceKind?: 'personal' | 'team';
  policyMode?: 'strict_v2' | 'legacy';
  serverInstanceId?: string;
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

/**
 * V2 严格空间认证：令牌必须绑定设备会话、账号绑定与 strict_v2 空间策略。
 * 旧 V1 令牌或 legacy 空间不得进入 V2 业务路由。
 */
export async function authenticateV2(
  client: DbPool | DbClient,
  authorization: string | undefined,
  workspaceId: string,
  serverInstanceId: string,
  now = new Date()
): Promise<AuthContext> {
  const profile = await client.query<{ policy_mode: string; min_protocol: number }>(
    'SELECT policy_mode, min_protocol FROM workspace_profiles WHERE workspace_id = $1',
    [workspaceId]
  );
  if (!profile.rows[0] || profile.rows[0].policy_mode !== 'strict_v2' || Number(profile.rows[0].min_protocol) !== 2) {
    throw new AppError(409, 'PROTOCOL_NOT_ENABLED', 'V2 protocol is not enabled for this workspace.');
  }
  if (!authorization?.startsWith('Bearer ') || authorization.length <= 7) {
    throw new AppError(401, 'SESSION_INVALID', 'A V2 device session Bearer token is required.');
  }
  const token = authorization.slice(7);
  const tokenHash = hashToken(token);
  const result = await client.query<{
    workspace_id: string; member_uuid: string; token_id: string; display_name: string; role: MemberRole;
    token_expires_at: Date | null; token_revoked_at: Date | null; session_id: string; device_id: string; session_revision: string;
    session_expires_at: Date; session_revoked_at: Date | null;
    user_id: string; binding_kind: 'owner' | 'staff' | 'guest' | 'operator'; binding_revision: string;
    workspace_kind: 'personal' | 'team'; policy_mode: 'strict_v2' | 'legacy'; owner_user_id: string | null;
    issuer: string; subject: string;
  }>(`
    SELECT t.workspace_id, t.member_uuid, t.token_id, m.display_name, m.role,
      t.expires_at AS token_expires_at, t.revoked_at AS token_revoked_at, ds.session_id, ds.device_id, ds.session_revision,
      ds.expires_at AS session_expires_at, ds.revoked_at AS session_revoked_at,
      mb.user_id, mb.kind AS binding_kind, mb.binding_revision,
      wp.kind AS workspace_kind, wp.policy_mode, wp.owner_user_id, a.issuer, a.subject
    FROM member_tokens t
    JOIN members m ON m.workspace_id = t.workspace_id AND m.member_uuid = t.member_uuid
    JOIN device_sessions ds ON ds.workspace_id = t.workspace_id AND ds.token_id = t.token_id
      AND ds.member_uuid = t.member_uuid
    JOIN member_bindings mb ON mb.workspace_id = t.workspace_id AND mb.member_uuid = t.member_uuid
    JOIN workspace_profiles wp ON wp.workspace_id = t.workspace_id
    JOIN accounts a ON a.user_id = mb.user_id
    WHERE t.token_hash = $1 AND m.status = 'active' AND a.status = 'active'
  `, [tokenHash]);
  const row = result.rows[0];
  if (!row) throw new AppError(401, 'SESSION_INVALID', 'The V2 device session token is invalid or inactive.');
  if (row.workspace_id !== workspaceId) {
    throw new AppError(403, 'FORBIDDEN', 'The member is not active in the requested workspace.');
  }
  if (row.session_revoked_at) throw new AppError(401, 'DEVICE_REVOKED', 'This device session has been revoked.');
  if (row.token_revoked_at) throw new AppError(401, 'SESSION_INVALID', 'The device token has been rotated or revoked.');
  if (row.session_expires_at.getTime() <= now.getTime()) {
    throw new AppError(401, 'SESSION_INVALID', 'The device session has expired.');
  }
  if (row.token_expires_at && row.token_expires_at.getTime() <= now.getTime()) {
    throw new AppError(401, 'TOKEN_EXPIRED', 'The member token has expired.');
  }
  return {
    workspaceId: row.workspace_id,
    memberUuid: row.member_uuid,
    tokenId: row.token_id,
    tokenHash,
    displayName: row.display_name,
    role: row.role,
    accountUserId: row.user_id,
    accountRef: accountRefFor(row.issuer, row.subject),
    deviceId: row.device_id,
    sessionId: row.session_id,
    sessionRevision: Number(row.session_revision),
    bindingKind: row.binding_kind,
    workspaceKind: row.workspace_kind,
    policyMode: row.policy_mode,
    serverInstanceId
  };
}

export async function recheckAuthentication(client: DbClient, auth: AuthContext): Promise<void> {
  if (auth.policyMode === 'strict_v2' || auth.deviceId) {
    const result = await client.query(`
      SELECT 1
      FROM member_tokens t
      JOIN members m ON m.workspace_id = t.workspace_id AND m.member_uuid = t.member_uuid
      JOIN device_sessions ds ON ds.workspace_id = t.workspace_id AND ds.token_id = t.token_id
        AND ds.member_uuid = t.member_uuid
      JOIN member_bindings mb ON mb.workspace_id = t.workspace_id AND mb.member_uuid = t.member_uuid
      JOIN accounts a ON a.user_id = mb.user_id
      JOIN workspace_profiles wp ON wp.workspace_id = t.workspace_id
      WHERE t.workspace_id = $1 AND t.token_id = $2 AND t.member_uuid = $3
        AND ds.device_id = $4 AND t.revoked_at IS NULL AND m.status = 'active' AND a.status = 'active'
        AND ds.revoked_at IS NULL AND ds.expires_at > now()
        AND (t.expires_at IS NULL OR t.expires_at > now())
        AND wp.policy_mode = 'strict_v2' AND wp.min_protocol = 2
    `, [auth.workspaceId, auth.tokenId, auth.memberUuid, auth.deviceId ?? '']);
    if (result.rowCount !== 1) throw new AppError(401, 'SESSION_INVALID', 'The V2 device session is no longer active.');
    return;
  }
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

async function assertV1AllowedForWorkspace(pool: DbPool, workspaceId: string): Promise<void> {
  // 严格空间不得退回旧 V1 宽策略（含 admin/whoami/sync/pull/snapshot/events/能力码入口）。
  const profile = await pool.query<{ policy_mode: string; min_protocol: number }>(
    'SELECT policy_mode, min_protocol FROM workspace_profiles WHERE workspace_id = $1',
    [workspaceId]
  );
  const row = profile.rows[0];
  if (row && (row.policy_mode === 'strict_v2' || Number(row.min_protocol) >= 2)) {
    throw new AppError(426, 'CLIENT_UPGRADE_REQUIRED', 'This strict workspace requires the V2 protocol.');
  }
}

export function registerAuthentication(
  app: import('fastify').FastifyInstance,
  pool: DbPool,
  serverInstanceId = 'collab-isolated-dev'
): void {
  app.addHook('onRequest', async (request, reply) => {
    const isV1 = request.url.startsWith('/v1/');
    const isV2Workspace = request.url.startsWith('/v2/workspaces/');
    if (!isV1 && !isV2Workspace) return;
    const match = request.url.match(/^\/(?:v1|v2)\/workspaces\/([^/?]+)/);
    if (!match?.[1]) throw new AppError(404, 'NOT_FOUND', 'Route not found.');
    let workspaceId: string;
    try {
      workspaceId = decodeURIComponent(match[1]);
    } catch {
      return sendError(reply, new AppError(400, 'VALIDATION_ERROR', 'Invalid workspace id encoding.'), request.id);
    }
    try {
      if (isV1) {
        await assertV1AllowedForWorkspace(pool, workspaceId);
        const auth = await authenticate(pool, request.headers.authorization, workspaceId);
        const shareKey = extractShareKeyHeader(request.headers['x-case-share-key']);
        if (shareKey) auth.caseShareKey = shareKey;
        request.collabAuth = auth;
      } else {
        request.collabAuth = await authenticateV2(
          pool, request.headers.authorization, workspaceId, serverInstanceId
        );
      }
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
