import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { WorkLogActionV2, WorkLogBindingKind, WorkLogFeatureFlags, WorkLogSpaceKind } from '@litigation/shared';
import { WORK_LOG_PROTOCOL_VERSION_V2 } from '@litigation/shared';
import { requireAuth } from '../auth.js';
import type { CollabConfig } from '../config.js';
import { canonicalJson } from '../fingerprint.js';
import { hashToken } from '../auth.js';
import { AppError } from '../errors.js';
import { getWorkspaceFeatureFlags } from '../features.js';
import { verifyLoginAssertion, accountRefFor } from '../identityAssertion.js';
import { recordAccessAudit } from '../accessAudit.js';
import type { DbPool } from '../db.js';
import { parseWith, stableIdSchema } from '../validation.js';

const deviceIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,160}$/);

const exchangeSchema = z.object({
  issuer: z.string().min(1).max(200),
  subject: z.string().min(1).max(240),
  displayName: z.string().min(1).max(200).optional(),
  audience: z.string().min(1).max(200),
  nonce: z.string().min(16).max(200),
  issuedAt: z.string().min(1).max(64),
  expiresAt: z.string().min(1).max(64),
  space: z.object({
    kind: z.enum(['personal', 'team']),
    workspaceId: z.string().min(1).max(120).optional(),
    orgId: z.string().min(1).max(160).optional(),
    createPersonal: z.boolean().optional()
  }).strict(),
  device: z.object({
    deviceId: deviceIdSchema,
    label: z.string().min(1).max(200).optional()
  }).strict(),
  assertion: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();

const revokeSchema = z.object({
  operationId: stableIdSchema,
  expectedRevision: z.number().int().positive(),
  confirmation: z.object({
    kind: z.enum(['user_double_check', 'member_session_double_check']),
    acknowledgement: z.literal('CONFIRM'),
    confirmedAt: z.string().datetime({ offset: true }),
    proof: z.string().regex(/^[a-f0-9]{64}$/)
  }).strict()
}).strict();

export function deviceRevokeProof(
  secret: string,
  input: {
    workspaceId: string;
    memberUuid: string;
    deviceId: string;
    expectedRevision: number;
    confirmedAt: string;
    acknowledgement: string;
    kind?: 'user_double_check' | 'member_session_double_check';
  }
): string {
  return createHmac('sha256', secret).update(canonicalJson({
    confirmationProofVersion: 2,
    action: 'revoke_device',
    kind: input.kind ?? 'user_double_check',
    workspaceId: input.workspaceId,
    memberUuid: input.memberUuid,
    deviceId: input.deviceId,
    expectedRevision: input.expectedRevision,
    confirmedAt: input.confirmedAt,
    acknowledgement: input.acknowledgement
  }), 'utf8').digest('hex');
}

function ownerAllowedActions(): WorkLogActionV2[] {
  return ['read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
    'client_export', 'log_backup', 'mark_client', 'audit_read'];
}

const OWNER_TEMPLATE_ACTIONS: readonly WorkLogActionV2[] = [
  'read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
  'client_export', 'log_backup', 'mark_client', 'audit_read'
];

export function registerLogSessionRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.post('/v2/session/exchange', async (request) => {
    const parsed = parseWith(exchangeSchema, request.body);
    if (config.env === 'production' && config.productionProtectionError
      && /IDENTITY_SECRET|SERVER_INSTANCE_ID/.test(config.productionProtectionError)) {
      throw new AppError(503, 'IDENTITY_UNAVAILABLE', 'Trusted identity verification is not configured.');
    }
    const verified = verifyLoginAssertion(config, parsed);
    if (!verified.ok) {
      throw new AppError(401, 'SESSION_INVALID', 'The login assertion is invalid or expired.', { reason: verified.reason });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // 一次性 nonce：重放同一登录结果必须拒绝。
      const nonce = await client.query(`
        INSERT INTO identity_assertion_nonces(issuer, nonce, expires_at) VALUES ($1, $2, $3)
        ON CONFLICT (issuer, nonce) DO NOTHING RETURNING issuer
      `, [parsed.issuer, parsed.nonce, new Date(parsed.expiresAt)]);
      if (nonce.rowCount !== 1) throw new AppError(401, 'SESSION_INVALID', 'The login assertion nonce has already been used.');

      let account = (await client.query<{ user_id: string; status: string }>(
        'SELECT user_id, status FROM accounts WHERE issuer = $1 AND subject = $2',
        [parsed.issuer, parsed.subject]
      )).rows[0];
      if (!account) {
        const userId = randomUUID();
        account = { user_id: userId, status: 'active' };
        await client.query('INSERT INTO accounts(user_id, issuer, subject) VALUES ($1,$2,$3)', [userId, parsed.issuer, parsed.subject]);
      }
      if (account.status !== 'active') throw new AppError(403, 'FORBIDDEN', 'The account is disabled.');
      const userId = account.user_id;
      const displayName = parsed.displayName?.trim() || parsed.subject.slice(0, 200);

      let workspaceId: string;
      let spaceKind: WorkLogSpaceKind;
      let memberUuid: string;
      let bindingKind: WorkLogBindingKind;
      if (parsed.space.kind === 'personal') {
        const existing = (await client.query<{ workspace_id: string }>(
          "SELECT workspace_id FROM workspace_profiles WHERE kind = 'personal' AND owner_user_id = $1",
          [userId]
        )).rows[0];
        if (existing) {
          workspaceId = existing.workspace_id;
          spaceKind = 'personal';
          bindingKind = 'owner';
          const owner = (await client.query<{ member_uuid: string }>(
            "SELECT member_uuid FROM member_bindings WHERE workspace_id = $1 AND user_id = $2 AND kind = 'owner'",
            [workspaceId, userId]
          )).rows[0];
          if (!owner) throw new AppError(500, 'INTERNAL_ERROR', 'Personal owner binding is missing.');
          memberUuid = owner.member_uuid;
        } else {
          if (parsed.space.createPersonal !== true) {
            throw new AppError(409, 'SCOPE_REQUIRED', 'Personal space creation requires explicit user consent.');
          }
          workspaceId = `personal-${randomUUID().replace(/-/g, '')}`;
          spaceKind = 'personal';
          bindingKind = 'owner';
          memberUuid = randomUUID();
          await client.query('INSERT INTO workspaces(workspace_id, name) VALUES ($1, $2)',
            [workspaceId, `${displayName} 的个人工作日志`]);
          await client.query('INSERT INTO workspace_heads(workspace_id) VALUES ($1)', [workspaceId]);
          await client.query(`
            INSERT INTO workspace_profiles(workspace_id, org_id, kind, owner_user_id, policy_mode, min_protocol)
            VALUES ($1, $2, 'personal', $3, 'strict_v2', 2)
          `, [workspaceId, parsed.space.orgId ?? 'personal', userId]);
          await client.query(`
            INSERT INTO members(workspace_id, member_uuid, display_name, role) VALUES ($1,$2,$3,'lawyer')
          `, [workspaceId, memberUuid, displayName]);
          await client.query(`
            INSERT INTO member_bindings(workspace_id, member_uuid, user_id, kind)
            VALUES ($1,$2,$3,'owner')
          `, [workspaceId, memberUuid, userId]);
          // 个人空间所有者创建时取得空间日志读写、历史、已删、恢复、对客标记、审计、导出与备份资格。
          for (const action of OWNER_TEMPLATE_ACTIONS) {
            await client.query(`
              INSERT INTO log_privileges(
                workspace_id, privilege_id, member_uuid, scope_type, scope_id, action,
                approval_ref, granted_by
              ) VALUES ($1,$2,$3,'workspace',$1,$4,'personal_creation_template',$3)
            `, [workspaceId, randomUUID(), memberUuid, action]);
          }
        }
      } else {
        if (!parsed.space.workspaceId) throw new AppError(400, 'VALIDATION_ERROR', 'Team space requires workspaceId.');
        const team = (await client.query<{
          workspace_id: string; member_uuid: string; binding_kind: WorkLogBindingKind; member_status: string;
        }>(`
          SELECT wp.workspace_id, mb.member_uuid, mb.kind AS binding_kind, m.status AS member_status
          FROM workspace_profiles wp
          JOIN member_bindings mb ON mb.workspace_id = wp.workspace_id
          JOIN members m ON m.workspace_id = mb.workspace_id AND m.member_uuid = mb.member_uuid
          WHERE wp.workspace_id = $1 AND wp.kind = 'team' AND wp.policy_mode = 'strict_v2'
            AND mb.user_id = $2
        `, [parsed.space.workspaceId, userId])).rows[0];
        if (!team || team.member_status !== 'active') {
          throw new AppError(403, 'FORBIDDEN', 'No verified membership exists in the requested team workspace.');
        }
        workspaceId = team.workspace_id;
        memberUuid = team.member_uuid;
        bindingKind = team.binding_kind;
        spaceKind = 'team';
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + config.deviceSessionTtlMs);
      const token = `wlv2_${randomBytes(32).toString('base64url')}`;
      const tokenId = randomUUID();
      const existingDevice = (await client.query<{
        session_id: string; token_id: string; revoked_at: Date | null; session_revision: string;
      }>(`
        SELECT session_id, token_id, revoked_at, session_revision
        FROM device_sessions
        WHERE workspace_id = $1 AND member_uuid = $2 AND device_id = $3 FOR UPDATE
      `, [workspaceId, memberUuid, parsed.device.deviceId])).rows[0];
      if (existingDevice?.revoked_at) {
        throw new AppError(403, 'DEVICE_REVOKED', 'A revoked device identity cannot silently revive; register a new device.');
      }
      let sessionId: string;
      if (existingDevice) {
        // 凭据刷新不替换设备身份：复用同一 session_id 与 device_id，轮换令牌并吊销旧令牌。
        sessionId = existingDevice.session_id;
        await client.query(`
          INSERT INTO member_tokens(workspace_id, token_id, member_uuid, token_hash, expires_at)
          VALUES ($1,$2,$3,$4,$5)
        `, [workspaceId, tokenId, memberUuid, hashToken(token), expiresAt]);
        await client.query(`
          UPDATE member_tokens SET revoked_at = now() WHERE workspace_id = $1 AND token_id = $2 AND revoked_at IS NULL
        `, [workspaceId, existingDevice.token_id]);
        await client.query(`
          UPDATE device_sessions SET token_id = $3, expires_at = $4, session_revision = session_revision + 1,
            last_seen_at = $5, device_label = COALESCE($6, device_label)
          WHERE workspace_id = $1 AND session_id = $2
        `, [workspaceId, sessionId, tokenId, expiresAt, now, parsed.device.label ?? null]);
      } else {
        sessionId = randomUUID();
        await client.query(`
          INSERT INTO member_tokens(workspace_id, token_id, member_uuid, token_hash, expires_at)
          VALUES ($1,$2,$3,$4,$5)
        `, [workspaceId, tokenId, memberUuid, hashToken(token), expiresAt]);
        await client.query(`
          INSERT INTO device_sessions(
            workspace_id, session_id, member_uuid, token_id, device_id, device_label, expires_at, last_seen_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        `, [workspaceId, sessionId, memberUuid, tokenId, parsed.device.deviceId, parsed.device.label ?? null, expiresAt, now]);
      }
      const head = await client.query<{ epoch: string; authz_version: string }>(
        'SELECT epoch, authz_version FROM workspaces WHERE workspace_id = $1', [workspaceId]
      );
      const flags = await getWorkspaceFeatureFlags(client, workspaceId);
      await client.query('COMMIT');
      return {
        token,
        tokenExpiresAt: expiresAt.toISOString(),
        protocolVersion: WORK_LOG_PROTOCOL_VERSION_V2,
        serverInstanceId: config.serverInstanceId,
        workspaceId,
        spaceKind,
        memberUuid,
        displayName,
        role: spaceKind === 'personal' ? 'lawyer' : 'staff',
        bindingKind,
        deviceId: parsed.device.deviceId,
        sessionId,
        accountRef: accountRefFor(parsed.issuer, parsed.subject),
        epoch: Number(head.rows[0]?.epoch ?? 1),
        authzVersion: Number(head.rows[0]?.authz_version ?? 1),
        flags
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.get('/v2/workspaces/:workspaceId/whoami', async (request) => {
    const auth = requireAuth(request);
    const profile = await pool.query<{
      kind: WorkLogSpaceKind; org_id: string; owner_user_id: string | null; policy_mode: string; min_protocol: number;
      epoch: string; authz_version: string; workspace_name: string;
      session_expires_at: Date; device_label: string | null; session_revision: string;
    }>(`
      SELECT wp.kind, wp.org_id, wp.owner_user_id, wp.policy_mode, wp.min_protocol,
        w.epoch, w.authz_version, w.name AS workspace_name,
        ds.expires_at AS session_expires_at, ds.device_label, ds.session_revision
      FROM workspace_profiles wp
      JOIN workspaces w ON w.workspace_id = wp.workspace_id
      JOIN device_sessions ds ON ds.workspace_id = wp.workspace_id AND ds.session_id = $2
      WHERE wp.workspace_id = $1
    `, [auth.workspaceId, auth.sessionId ?? '']);
    const row = profile.rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Workspace profile not found.');
    const flags: WorkLogFeatureFlags = await getWorkspaceFeatureFlags(pool, auth.workspaceId);
    const isPersonalOwner = row.kind === 'personal' && auth.bindingKind === 'owner' && row.owner_user_id === auth.accountUserId;
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'session.whoami', result: 'allow', reasonCode: 'OK',
      metadata: { counts: { flags: Object.values(flags).filter(Boolean).length } }
    });
    return {
      workspaceId: auth.workspaceId,
      workspaceName: row.workspace_name,
      spaceKind: row.kind,
      orgId: row.org_id,
      policyMode: row.policy_mode,
      minProtocol: Number(row.min_protocol),
      protocolVersion: WORK_LOG_PROTOCOL_VERSION_V2,
      serverInstanceId: config.serverInstanceId,
      accountRef: auth.accountRef,
      accountUserId: auth.accountUserId,
      memberUuid: auth.memberUuid,
      displayName: auth.displayName,
      role: auth.role,
      bindingKind: auth.bindingKind,
      deviceId: auth.deviceId,
      deviceLabel: row.device_label,
      sessionId: auth.sessionId,
      sessionRevision: Number(row.session_revision),
      sessionExpiresAt: row.session_expires_at,
      epoch: Number(row.epoch),
      authzVersion: Number(row.authz_version),
      flags,
      featureFlags: flags,
      allowedActions: isPersonalOwner && flags.personalSync ? ownerAllowedActions() : []
    };
  });

  app.get('/v2/workspaces/:workspaceId/devices', async (request) => {
    const auth = requireAuth(request);
    const rows = await pool.query<{
      device_id: string; session_id: string; session_revision: string; issued_at: Date;
      expires_at: Date; revoked_at: Date | null; revoke_reason: string | null; device_label: string | null;
    }>(`
      SELECT device_id, session_id, session_revision, issued_at, expires_at, revoked_at, revoke_reason, device_label
      FROM device_sessions
      WHERE workspace_id = $1 AND member_uuid = $2
      ORDER BY issued_at
    `, [auth.workspaceId, auth.memberUuid]);
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'device.list', result: 'allow', reasonCode: 'OK',
      metadata: { counts: { visible: rows.rows.length } }
    });
    return {
      devices: rows.rows.map((row) => ({
        deviceId: row.device_id,
        sessionId: row.session_id,
        deviceLabel: row.device_label,
        sessionRevision: Number(row.session_revision),
        issuedAt: row.issued_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
        revokeReason: row.revoke_reason,
        current: row.session_id === auth.sessionId
      }))
    };
  });

  app.post('/v2/workspaces/:workspaceId/devices/:deviceId/revoke', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(z.object({ workspaceId: z.string(), deviceId: deviceIdSchema }).strict(), request.params);
    const body = parseWith(revokeSchema, request.body);
    const revokeSecret = body.confirmation.kind === 'member_session_double_check'
      ? auth.tokenHash : config.confirmationSecret;
    const expected = deviceRevokeProof(revokeSecret, {
      kind: body.confirmation.kind,
      workspaceId: auth.workspaceId, memberUuid: auth.memberUuid, deviceId: params.deviceId,
      expectedRevision: body.expectedRevision, confirmedAt: body.confirmation.confirmedAt,
      acknowledgement: body.confirmation.acknowledgement
    });
    const supplied = Buffer.from(body.confirmation.proof, 'utf8');
    const expectedBytes = Buffer.from(expected, 'utf8');
    const confirmedAt = Date.parse(body.confirmation.confirmedAt);
    if (supplied.length !== expectedBytes.length || !timingSafeEqual(supplied, expectedBytes)
      || !Number.isFinite(confirmedAt) || Math.abs(Date.now() - confirmedAt) > 5 * 60_000) {
      await recordAccessAudit({
        client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
        deviceId: auth.deviceId, channel: 'http', action: 'device.revoke', result: 'deny',
        reasonCode: 'CONFIRMATION_INVALID', objectType: 'device', objectId: params.deviceId
      });
      throw new AppError(403, 'CONFIRMATION_INVALID', 'A recent signed double-check credential is required to revoke a device.');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const target = (await client.query<{
        session_id: string; token_id: string; session_revision: string; revoked_at: Date | null; expires_at: Date;
      }>(`
        SELECT session_id, token_id, session_revision, revoked_at, expires_at
        FROM device_sessions
        WHERE workspace_id = $1 AND member_uuid = $2 AND device_id = $3 FOR UPDATE
      `, [auth.workspaceId, auth.memberUuid, params.deviceId])).rows[0];
      if (!target) throw new AppError(404, 'NOT_FOUND', 'Device session not found.');
      if (target.revoked_at) throw new AppError(409, 'STATUS_CONFLICT', 'The device session is already revoked.');
      if (Number(target.session_revision) !== body.expectedRevision) {
        throw new AppError(409, 'REVISION_CONFLICT', 'The device session changed after confirmation.');
      }
      const now = new Date();
      await client.query(`
        UPDATE device_sessions SET revoked_at = $3, revoke_reason = 'user_revoked', session_revision = session_revision + 1
        WHERE workspace_id = $1 AND session_id = $2
      `, [auth.workspaceId, target.session_id, now]);
      await client.query(`
        UPDATE member_tokens SET revoked_at = $3 WHERE workspace_id = $1 AND token_id = $2 AND revoked_at IS NULL
      `, [auth.workspaceId, target.token_id, now]);
      await recordAccessAudit({
        client, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
        deviceId: auth.deviceId, channel: 'http', action: 'device.revoke', result: 'allow', reasonCode: 'OK',
        objectType: 'device', objectId: params.deviceId, metadata: { counts: { revoked: 1 } }
      });
      await client.query('COMMIT');
      return {
        revoked: true, deviceId: params.deviceId, revokedAt: now.toISOString(),
        sessionRevision: Number(target.session_revision) + 1
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });
}

