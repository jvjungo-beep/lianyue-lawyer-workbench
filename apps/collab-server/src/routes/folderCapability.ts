import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashToken, requireAuth, type AuthContext } from '../auth.js';
import {
  CASE_SHARE_KEY_RE,
  constantTimeHexEquals,
  extractShareKeyHeader,
  hashCaseShareKey,
  verifyCaseShareKey
} from '../capability.js';
import type { CollabConfig } from '../config.js';
import { signToken, verifyToken } from '../cursor.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { assertWriteRole, canReadResource } from '../permissions.js';
import { parseWith, stableIdSchema } from '../validation.js';

const workspaceParam = z.object({ workspaceId: z.string() }).strict();

const registerFolderSchema = z.object({
  portableCaseId: stableIdSchema,
  caseName: z.string().min(1).max(500),
  caseNumber: z.string().max(200).nullable().optional(),
  businessCategory: z.enum(['civil', 'criminal', 'retainer', 'non_litigation', 'bankruptcy']).nullable().optional()
}).strict();

const rotateKeySchema = z.object({
  expectedKeyVersion: z.number().int().positive(),
  newShareKey: z.string().regex(CASE_SHARE_KEY_RE)
}).strict();

const syncPullSchema = z.object({
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(500).default(200),
  caseProofs: z.array(z.object({
    portableCaseId: stableIdSchema,
    shareKey: z.string().min(1).max(200)
  }).strict()).max(500).default([]),
  knownCaseIds: z.array(stableIdSchema).max(1000).default([])
}).strict();

const adminCreateMemberSchema = z.object({
  displayName: z.string().min(1).max(200),
  role: z.enum(['admin', 'lawyer', 'assistant', 'read_only']),
  memberUuid: z.string().uuid().optional(),
  issueToken: z.boolean().default(true),
  expiresDays: z.number().int().min(1).max(3650).default(365)
}).strict();

const adminPatchMemberSchema = z.object({
  displayName: z.string().min(1).max(200).optional(),
  role: z.enum(['admin', 'lawyer', 'assistant', 'read_only']).optional(),
  status: z.enum(['active', 'disabled', 'left']).optional(),
  revokeTokens: z.boolean().optional()
}).strict();

const adminIssueTokenSchema = z.object({
  expiresDays: z.number().int().min(1).max(3650).default(365)
}).strict();

const adminSettingsSchema = z.object({
  capabilityEditPolicy: z.enum(['author_only', 'all_case_holders']).optional(),
  unassignedAccessMode: z.enum(['active_workspace_members', 'grant_list']).optional()
}).strict();

function requireAdmin(auth: AuthContext): void {
  if (auth.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'Administrator role is required.');
  }
}

interface EventRow {
  seq: string; event_id: string; transaction_id: string; transaction_index: number;
  transaction_count: number; operation_id: string; object_type: string; object_id: string;
  previous_revision: string | null; new_revision: string | null; action: string;
  actor_member_uuid: string; payload: Record<string, unknown>; committed_at: Date;
}

export function registerFolderCapabilityRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  /** 验证当前 Bearer Token 并返回成员与工作区策略信息（供设置页「测试连接」）。 */
  app.get('/v1/workspaces/:workspaceId/whoami', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const result = await pool.query<{
      epoch: string;
      authz_version: string;
      capability_edit_policy: string;
      unassigned_access_mode: string;
      name: string;
    }>(`
      SELECT name, epoch, authz_version, capability_edit_policy, unassigned_access_mode
      FROM workspaces WHERE workspace_id = $1
    `, [auth.workspaceId]);
    const ws = result.rows[0];
    if (!ws) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
    return {
      workspaceId: auth.workspaceId,
      workspaceName: ws.name,
      memberUuid: auth.memberUuid,
      displayName: auth.displayName,
      role: auth.role,
      epoch: Number(ws.epoch),
      authzVersion: Number(ws.authz_version),
      capabilityEditPolicy: ws.capability_edit_policy,
      unassignedAccessMode: ws.unassigned_access_mode
    };
  });

  /**
   * 凭案卷 `_案件标识.md` 的 256 位随机 `caseShareKey` 首次登记或核验案件。
   * 服务端只保存 `share_key_hash`（SHA-256），绝不落盘明文。
   */
  app.post('/v1/workspaces/:workspaceId/cases/register-by-folder', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    assertWriteRole(auth);
    const body = parseWith(registerFolderSchema, request.body);
    const shareKey = extractShareKeyHeader(request.headers['x-case-share-key']);
    if (!shareKey) {
      throw new AppError(400, 'CASE_SHARE_KEY_REQUIRED', 'A valid X-Case-Share-Key header is required.');
    }
    const keyHash = hashCaseShareKey(shareKey);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT head_seq FROM workspace_heads WHERE workspace_id = $1 FOR UPDATE', [auth.workspaceId]);
      const existing = await client.query<{
        access_mode: 'grant_list' | 'folder_capability';
        share_key_hash: string | null;
        key_version: number;
        status: string;
      }>(`
        SELECT access_mode, share_key_hash, key_version, status
        FROM case_bindings WHERE workspace_id = $1 AND portable_case_id = $2 FOR UPDATE
      `, [auth.workspaceId, body.portableCaseId]);

      if (!existing.rows[0]) {
        await client.query(`
          INSERT INTO case_bindings(
            workspace_id, portable_case_id, case_name, case_number, status,
            access_mode, share_key_hash, key_version, business_category
          ) VALUES ($1,$2,$3,$4,'active','folder_capability',$5,1,$6)
        `, [auth.workspaceId, body.portableCaseId, body.caseName, body.caseNumber ?? null, keyHash, body.businessCategory ?? null]);
        await client.query(`
          INSERT INTO case_key_events(workspace_id, event_id, portable_case_id, action, key_version, actor_member_uuid)
          VALUES ($1,$2,$3,'registered',1,$4)
        `, [auth.workspaceId, randomUUID(), body.portableCaseId, auth.memberUuid]);
        await client.query('COMMIT');
        return {
          status: 'registered',
          portableCaseId: body.portableCaseId,
          accessMode: 'folder_capability',
          keyVersion: 1
        };
      }

      const row = existing.rows[0];
      if (row.access_mode !== 'folder_capability' || !row.share_key_hash) {
        throw new AppError(409, 'ACCESS_MODE_CONFLICT', 'This case uses strict grant_list access control.');
      }
      if (row.status !== 'active') {
        throw new AppError(403, 'CASE_INACTIVE', 'Case is no longer active.');
      }
      if (!constantTimeHexEquals(keyHash, row.share_key_hash)) {
        throw new AppError(403, 'CASE_KEY_MISMATCH', 'The folder share key does not match this case.');
      }
      await client.query(`
        UPDATE case_bindings SET case_name = $3, case_number = COALESCE($4, case_number),
          business_category = COALESCE($5, business_category), updated_at = now()
        WHERE workspace_id = $1 AND portable_case_id = $2
      `, [auth.workspaceId, body.portableCaseId, body.caseName, body.caseNumber ?? null, body.businessCategory ?? null]);
      await client.query('COMMIT');
      return {
        status: 'verified',
        portableCaseId: body.portableCaseId,
        accessMode: 'folder_capability',
        keyVersion: Number(row.key_version)
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  /** 轮换单案云端协作码（用于移出坚果云共享文件夹后踢人收权；`portableCaseId` 不变）。 */
  app.post('/v1/workspaces/:workspaceId/cases/:portableCaseId/rotate-key', async (request) => {
    const auth = requireAuth(request);
    assertWriteRole(auth);
    const params = parseWith(workspaceParam.extend({ portableCaseId: stableIdSchema }).strict(), request.params);
    const body = parseWith(rotateKeySchema, request.body);
    const currentKey = extractShareKeyHeader(request.headers['x-case-share-key']);
    if (!currentKey) throw new AppError(400, 'CASE_SHARE_KEY_REQUIRED', 'Current X-Case-Share-Key header is required.');
    const currentHash = hashCaseShareKey(currentKey);
    const nextHash = hashCaseShareKey(body.newShareKey);
    if (constantTimeHexEquals(currentHash, nextHash)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'New share key must differ from current share key.');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT head_seq FROM workspace_heads WHERE workspace_id = $1 FOR UPDATE', [auth.workspaceId]);
      const existing = await client.query<{
        access_mode: string; share_key_hash: string | null; key_version: number; status: string;
      }>(`
        SELECT access_mode, share_key_hash, key_version, status
        FROM case_bindings WHERE workspace_id = $1 AND portable_case_id = $2 FOR UPDATE
      `, [auth.workspaceId, params.portableCaseId]);
      const row = existing.rows[0];
      if (!row || row.access_mode !== 'folder_capability' || !row.share_key_hash || row.status !== 'active') {
        throw new AppError(404, 'NOT_FOUND', 'Capability-managed case not found.');
      }
      if (!constantTimeHexEquals(currentHash, row.share_key_hash)) {
        throw new AppError(403, 'CASE_KEY_REVOKED', 'Current folder share key is invalid or revoked.');
      }
      if (Number(row.key_version) !== body.expectedKeyVersion) {
        throw new AppError(409, 'CASE_KEY_VERSION_OUTDATED', `Expected keyVersion ${row.key_version}.`);
      }
      const nextVersion = Number(row.key_version) + 1;
      await client.query(`
        UPDATE case_bindings
        SET share_key_hash = $3, key_version = $4, key_rotated_at = now(), key_rotated_by = $5, updated_at = now()
        WHERE workspace_id = $1 AND portable_case_id = $2
      `, [auth.workspaceId, params.portableCaseId, nextHash, nextVersion, auth.memberUuid]);
      await client.query(`
        INSERT INTO case_key_events(workspace_id, event_id, portable_case_id, action, key_version, actor_member_uuid)
        VALUES ($1,$2,$3,'rotated',$4,$5)
      `, [auth.workspaceId, randomUUID(), params.portableCaseId, nextVersion, auth.memberUuid]);
      await client.query('COMMIT');
      return {
        ok: true,
        portableCaseId: params.portableCaseId,
        previousKeyVersion: body.expectedKeyVersion,
        keyVersion: nextVersion
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  /**
   * 按本机持有的案卷能力码列表批量增量拉取事件（避免把 500 案密钥放入 GET URL）。
   * 单个案件密钥过期或失败仅列入 `rejectedCases`，不阻断其他合法案件同步。
   */
  app.post('/v1/workspaces/:workspaceId/sync/pull', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const body = parseWith(syncPullSchema, request.body);

    const headResult = await pool.query<{ epoch: string; authz_version: string; durable_seq: string }>(`
      SELECT w.epoch, w.authz_version, h.durable_seq
      FROM workspaces w JOIN workspace_heads h ON h.workspace_id = w.workspace_id
      WHERE w.workspace_id = $1
    `, [auth.workspaceId]);
    const headRow = headResult.rows[0];
    if (!headRow) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
    const head = { epoch: Number(headRow.epoch), authzVersion: Number(headRow.authz_version), watermark: Number(headRow.durable_seq) };

    const authorizedCaseIds = new Set<string>();
    const rejectedCases: Array<{ portableCaseId: string; reason: string }> = [];
    for (const proof of body.caseProofs ?? []) {
      const check = await verifyCaseShareKey(pool, auth.workspaceId, proof.portableCaseId, proof.shareKey);
      if (check.ok) {
        authorizedCaseIds.add(proof.portableCaseId);
      } else {
        rejectedCases.push({
          portableCaseId: proof.portableCaseId,
          reason: check.reason === 'KEY_MISMATCH' ? 'CASE_KEY_REVOKED' : check.reason
        });
      }
    }
    const sortedAuthorized = Array.from(authorizedCaseIds).sort();
    const knownSet = new Set(body.knownCaseIds);
    const snapshotRequiredCaseIds = sortedAuthorized.filter((id) => !knownSet.has(id));
    const authorizedCaseSetHash = createHash('sha256').update(sortedAuthorized.join('\n'), 'utf8').digest('hex');

    let afterSeq = 0;
    if (body.cursor) {
      const cursor = verifyToken<{
        kind: 'event_cursor'; workspaceId: string; memberUuid: string;
        epoch: number; authzVersion: number; afterSeq: number;
      }>(config.cursorSecret, body.cursor, 'event_cursor');
      if (cursor.workspaceId !== auth.workspaceId || cursor.memberUuid !== auth.memberUuid
        || cursor.epoch !== head.epoch || cursor.authzVersion !== head.authzVersion) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The cursor identity, epoch, or authorization version is stale.');
      }
      afterSeq = cursor.afterSeq;
    }
    if (afterSeq > head.watermark) {
      throw new AppError(410, 'CURSOR_EXPIRED', 'The cursor is beyond the confirmed watermark.');
    }

    const requestAuth: AuthContext = { ...auth, authorizedCaseIds };
    const rows = await pool.query<EventRow>(`
      SELECT seq, event_id, transaction_id, transaction_index, transaction_count,
        operation_id, object_type, object_id, previous_revision, new_revision,
        action, actor_member_uuid, payload, committed_at
      FROM collab_events
      WHERE workspace_id = $1 AND seq > $2 AND seq <= $3
      ORDER BY seq
    `, [auth.workspaceId, afterSeq, head.watermark]);
    const groups: EventRow[][] = [];
    for (const row of rows.rows) {
      const group = groups.at(-1);
      if (!group || group[0]!.transaction_id !== row.transaction_id) groups.push([row]);
      else group.push(row);
    }

    const pageLimit = body.limit ?? 200;
    const events: unknown[] = [];
    let scannedThrough = afterSeq;
    for (const group of groups) {
      const visibleRows: EventRow[] = [];
      for (const row of group) {
        let visible = false;
        if (row.object_type === 'confirmation' || row.object_type === 'daily_confirmation') {
          visible = row.actor_member_uuid === auth.memberUuid;
        } else {
          const portableCaseId = typeof row.payload.portableCaseId === 'string' ? row.payload.portableCaseId : null;
          visible = await canReadResource(pool, requestAuth, {
            portableCaseId,
            ...(row.object_type === 'work_log' ? { objectType: 'log' as const, objectId: row.object_id } : {}),
            ...(row.object_type === 'team_todo' ? { objectType: 'todo' as const, objectId: row.object_id } : {})
          });
        }
        if (visible) visibleRows.push(row);
      }
      if (!visibleRows.length) {
        scannedThrough = Number(group.at(-1)!.seq);
        continue;
      }
      if (events.length >= pageLimit || (events.length > 0 && events.length + visibleRows.length > pageLimit)) break;
      for (const [visibleIndex, row] of visibleRows.entries()) {
        events.push({
          seq: Number(row.seq), eventId: row.event_id, transactionId: row.transaction_id,
          transactionIndex: row.transaction_index, transactionCount: row.transaction_count,
          visibleTransactionIndex: visibleIndex + 1,
          visibleTransactionCount: visibleRows.length,
          visibleTransactionFirstSeq: Number(visibleRows[0]!.seq),
          visibleTransactionLastSeq: Number(visibleRows.at(-1)!.seq),
          visibleTransactionComplete: true,
          operationId: row.operation_id,
          objectType: row.object_type, objectId: row.object_id,
          previousRevision: row.previous_revision === null ? null : Number(row.previous_revision),
          newRevision: row.new_revision === null ? null : Number(row.new_revision),
          action: row.action, actorMemberUuid: row.actor_member_uuid,
          payload: row.payload, committedAt: row.committed_at
        });
      }
      scannedThrough = Number(group.at(-1)!.seq);
    }

    const fromCursor = signToken(config.cursorSecret, {
      kind: 'event_cursor', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
      epoch: head.epoch, authzVersion: head.authzVersion, afterSeq
    });
    const nextCursor = signToken(config.cursorSecret, {
      kind: 'event_cursor', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
      epoch: head.epoch, authzVersion: head.authzVersion, afterSeq: scannedThrough
    });
    return {
      workspaceId: auth.workspaceId,
      epoch: head.epoch,
      authzVersion: head.authzVersion,
      authorizedCaseSetHash,
      authorizedCaseIds: sortedAuthorized,
      snapshotRequiredCaseIds,
      rejectedCases,
      fromCursor,
      nextCursor,
      afterSeq,
      nextAfterSeq: scannedThrough,
      watermark: head.watermark,
      hasMore: scannedThrough < head.watermark,
      events
    };
  });

  // ─── 轻量管理接口（仅 admin；绝不返回 Token 哈希或历史明文） ───────────────────
  app.get('/v1/workspaces/:workspaceId/admin/members', async (request) => {
    const auth = requireAuth(request);
    requireAdmin(auth);
    const result = await pool.query<{
      member_uuid: string; display_name: string; role: string; status: string; active_token_count: number; created_at: Date;
    }>(`
      SELECT m.member_uuid, m.display_name, m.role, m.status, m.created_at,
        (SELECT count(*)::int FROM member_tokens t
          WHERE t.workspace_id = m.workspace_id AND t.member_uuid = m.member_uuid
            AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())) AS active_token_count
      FROM members m WHERE m.workspace_id = $1 ORDER BY m.created_at
    `, [auth.workspaceId]);
    return {
      members: result.rows.map((r) => ({
        memberUuid: r.member_uuid,
        displayName: r.display_name,
        role: r.role,
        status: r.status,
        activeTokenCount: r.active_token_count,
        createdAt: r.created_at
      }))
    };
  });

  app.post('/v1/workspaces/:workspaceId/admin/members', async (request) => {
    const auth = requireAuth(request);
    requireAdmin(auth);
    const body = parseWith(adminCreateMemberSchema, request.body);
    const memberUuid = body.memberUuid || randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        INSERT INTO members(workspace_id, member_uuid, display_name, role, status)
        VALUES ($1,$2,$3,$4,'active')
      `, [auth.workspaceId, memberUuid, body.displayName, body.role]);
      let issued: { tokenId: string; token: string } | undefined;
      if (body.issueToken) {
        const token = `clb_${randomBytes(32).toString('base64url')}`;
        const tokenId = randomUUID();
        await client.query(`
          INSERT INTO member_tokens(workspace_id, token_id, member_uuid, token_hash, expires_at)
          VALUES ($1,$2,$3,$4, now() + ($5::text || ' days')::interval)
        `, [auth.workspaceId, tokenId, memberUuid, hashToken(token), String(body.expiresDays)]);
        issued = { tokenId, token };
      }
      await client.query('COMMIT');
      return {
        member: { memberUuid, displayName: body.displayName, role: body.role, status: 'active' },
        ...(issued ? { tokenId: issued.tokenId, token: issued.token } : {})
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.patch('/v1/workspaces/:workspaceId/admin/members/:memberUuid', async (request) => {
    const auth = requireAuth(request);
    requireAdmin(auth);
    const params = parseWith(workspaceParam.extend({ memberUuid: z.string().uuid() }).strict(), request.params);
    const body = parseWith(adminPatchMemberSchema, request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query('SELECT 1 FROM members WHERE workspace_id = $1 AND member_uuid = $2 FOR UPDATE', [
        auth.workspaceId, params.memberUuid
      ]);
      if (existing.rowCount !== 1) throw new AppError(404, 'NOT_FOUND', 'Member not found.');
      await client.query(`
        UPDATE members SET
          display_name = COALESCE($3, display_name),
          role = COALESCE($4, role),
          status = COALESCE($5, status),
          updated_at = now()
        WHERE workspace_id = $1 AND member_uuid = $2
      `, [auth.workspaceId, params.memberUuid, body.displayName ?? null, body.role ?? null, body.status ?? null]);
      if (body.revokeTokens || body.status === 'left' || body.status === 'disabled') {
        await client.query(`
          UPDATE member_tokens SET revoked_at = now()
          WHERE workspace_id = $1 AND member_uuid = $2 AND revoked_at IS NULL
        `, [auth.workspaceId, params.memberUuid]);
      }
      await client.query('COMMIT');
      return { ok: true, memberUuid: params.memberUuid };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/v1/workspaces/:workspaceId/admin/members/:memberUuid/tokens', async (request) => {
    const auth = requireAuth(request);
    requireAdmin(auth);
    const params = parseWith(workspaceParam.extend({ memberUuid: z.string().uuid() }).strict(), request.params);
    const body = parseWith(adminIssueTokenSchema, request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const member = await client.query(`
        SELECT 1 FROM members WHERE workspace_id = $1 AND member_uuid = $2 AND status = 'active' FOR UPDATE
      `, [auth.workspaceId, params.memberUuid]);
      if (member.rowCount !== 1) throw new AppError(404, 'NOT_FOUND', 'Active member not found.');
      const token = `clb_${randomBytes(32).toString('base64url')}`;
      const tokenId = randomUUID();
      await client.query(`
        INSERT INTO member_tokens(workspace_id, token_id, member_uuid, token_hash, expires_at)
        VALUES ($1,$2,$3,$4, now() + ($5::text || ' days')::interval)
      `, [auth.workspaceId, tokenId, params.memberUuid, hashToken(token), String(body.expiresDays)]);
      await client.query('COMMIT');
      return { tokenId, memberUuid: params.memberUuid, token };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/v1/workspaces/:workspaceId/admin/tokens/:tokenId/revoke', async (request) => {
    const auth = requireAuth(request);
    requireAdmin(auth);
    const params = parseWith(workspaceParam.extend({ tokenId: z.string().uuid() }).strict(), request.params);
    const res = await pool.query(`
      UPDATE member_tokens SET revoked_at = now()
      WHERE workspace_id = $1 AND token_id = $2 AND revoked_at IS NULL
    `, [auth.workspaceId, params.tokenId]);
    if (res.rowCount !== 1) throw new AppError(404, 'NOT_FOUND', 'Active token not found.');
    return { ok: true, tokenId: params.tokenId };
  });

  app.patch('/v1/workspaces/:workspaceId/admin/settings', async (request) => {
    const auth = requireAuth(request);
    requireAdmin(auth);
    const body = parseWith(adminSettingsSchema, request.body);
    await pool.query(`
      UPDATE workspaces SET
        capability_edit_policy = COALESCE($2, capability_edit_policy),
        unassigned_access_mode = COALESCE($3, unassigned_access_mode)
      WHERE workspace_id = $1
    `, [auth.workspaceId, body.capabilityEditPolicy ?? null, body.unassignedAccessMode ?? null]);
    return { ok: true, ...body };
  });
}
