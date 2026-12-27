import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth, type AuthContext } from '../auth.js';
import type { CollabConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { canonicalJson, logVersionDigest } from '../fingerprint.js';
import { requireLogEdit, requireLogHistory, requireResourceAction } from '../permissions.js';
import { parseWith, requiredIdempotencyKey, sha256Schema, stableIdSchema, writeRequestFields } from '../validation.js';
import type { WriteContext } from '../writer.js';
import { executeWrite } from './helpers.js';
import { requireFeatureFlag } from '../features.js';
import { authorizeLog } from '../logPolicy.js';
import { recordAccessAudit } from '../accessAudit.js';

const confirmationBodySchema = z.object({
  ...writeRequestFields,
  targetOperationId: stableIdSchema,
  action: z.enum(['delete_log', 'restore_log', 'cancel_daily_item']),
  logId: stableIdSchema.optional(),
  batchId: stableIdSchema.optional(),
  itemId: stableIdSchema.optional(),
  expectedRevision: z.number().int().positive(),
  sourceRevision: z.number().int().positive().nullable().optional(),
  sourceDigest: sha256Schema.nullable().optional(),
  reason: z.string().min(1).max(2000),
  approval: z.object({
    kind: z.enum(['user_double_check','member_session_double_check']),
    acknowledgement: z.literal('CONFIRM'),
    confirmedAt: z.string().datetime({ offset: true }),
    proof: sha256Schema
  }).strict()
}).strict().superRefine((body, context) => {
  if ((body.action === 'cancel_daily_item') !== Boolean(body.batchId && body.itemId)) {
    context.addIssue({ code: 'custom', message: 'Daily cancellation requires batchId and itemId; log actions forbid them.' });
  }
  if (body.action !== 'cancel_daily_item' && !body.logId) {
    context.addIssue({ code: 'custom', message: 'Log actions require logId.' });
  }
  const approvalTime = Date.parse(body.approval.confirmedAt);
  if (!Number.isFinite(approvalTime) || Math.abs(Date.now() - approvalTime) > 5 * 60_000) {
    context.addIssue({ code: 'custom', message: 'Double-check confirmation must be recent and not from the future.' });
  }
});

function targetFor(body: z.infer<typeof confirmationBodySchema>): { type: string; id: string } {
  return body.action === 'cancel_daily_item'
    ? { type: 'daily_item', id: `${body.batchId}:${body.itemId}` }
    : { type: 'work_log', id: body.logId! };
}

export function confirmationProof(
  secret: string,
  auth: Pick<AuthContext, 'workspaceId' | 'memberUuid'>,
  body: z.infer<typeof confirmationBodySchema>
): string {
  return createHmac('sha256', secret).update(canonicalJson({
    confirmationProofVersion: 1,
    workspaceId: auth.workspaceId,
    memberUuid: auth.memberUuid,
    action: body.action,
    targetOperationId: body.targetOperationId,
    target: targetFor(body),
    logId: body.logId ?? null,
    batchId: body.batchId ?? null,
    itemId: body.itemId ?? null,
    expectedRevision: body.expectedRevision,
    sourceRevision: body.sourceRevision ?? null,
    sourceDigest: body.sourceDigest ?? null,
    reason: body.reason,
    kind: body.approval.kind,
    acknowledgement: body.approval.acknowledgement,
    confirmedAt: body.approval.confirmedAt
  }), 'utf8').digest('hex');
}

export function assertConfirmationProof(
  config: CollabConfig,
  auth: AuthContext,
  body: z.infer<typeof confirmationBodySchema>
): void {
  const secret = body.approval.kind === 'member_session_double_check' ? auth.tokenHash : config.confirmationSecret;
  const expected = confirmationProof(secret, auth, body);
  const supplied = Buffer.from(body.approval.proof, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (supplied.length !== expectedBytes.length || !timingSafeEqual(supplied, expectedBytes)) {
    throw new AppError(403, 'CONFIRMATION_INVALID', 'The signed double-check credential is invalid for this exact request.');
  }
}

async function lockLog(client: PoolClient, workspaceId: string, logId: string): Promise<void> {
  await client.query('SELECT log_id FROM work_logs WHERE workspace_id = $1 AND log_id = $2 FOR UPDATE', [workspaceId, logId]);
}

async function lockDailyItem(client: PoolClient, workspaceId: string, batchId: string, itemId: string): Promise<void> {
  await client.query(`
    SELECT i.item_id FROM daily_log_items i
    WHERE i.workspace_id = $1 AND i.batch_id = $2 AND i.item_id = $3 FOR UPDATE
  `, [workspaceId, batchId, itemId]);
}

export async function consumeConfirmation(options: {
  context: WriteContext;
  confirmationId: string;
  action: 'delete_log' | 'restore_log' | 'cancel_daily_item';
  targetType: string;
  targetId: string;
  targetOperationId: string;
  expectedRevision: number;
  currentRevision: number;
  sourceRevision?: number;
  sourceDigest?: string;
}): Promise<void> {
  const { context } = options;
  const result = await context.client.query<{
    confirmation_id: string;
    target_version_set: { expectedRevision?: number; sourceRevision?: number | null; sourceDigest?: string | null };
    epoch: string;
    authz_version: string;
    expires_at: Date;
    consumed_at: Date | null;
  }>(`
    SELECT confirmation_id, target_version_set, epoch, authz_version, expires_at, consumed_at
    FROM action_confirmations
    WHERE workspace_id = $1 AND confirmation_id = $2 AND member_uuid = $3
      AND action = $4 AND target_type = $5 AND target_id = $6 AND target_operation_id = $7
    FOR UPDATE
  `, [
    context.auth.workspaceId, options.confirmationId, context.auth.memberUuid,
    options.action, options.targetType, options.targetId, options.targetOperationId
  ]);
  const row = result.rows[0];
  if (!row) throw new AppError(403, 'CONFIRMATION_INVALID', 'A valid, matching double-check confirmation is required.');
  if (row.consumed_at) throw new AppError(409, 'CONFIRMATION_CONSUMED', 'The confirmation has already been consumed.');
  if (row.expires_at.getTime() <= Date.now()) throw new AppError(410, 'CONFIRMATION_INVALID', 'The confirmation has expired.');
  if (Number(row.epoch) !== context.epoch || Number(row.authz_version) !== context.requestAuthzVersion) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The confirmation belongs to an old epoch or authorization version.');
  }
  const versions = row.target_version_set;
  if (versions.expectedRevision !== options.expectedRevision || options.currentRevision !== options.expectedRevision) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The target changed after confirmation; review and confirm again.');
  }
  if (options.sourceRevision !== undefined && versions.sourceRevision !== options.sourceRevision) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The restore source differs from the confirmed source.');
  }
  if (options.sourceDigest !== undefined && versions.sourceDigest !== options.sourceDigest) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The restore digest differs from the confirmed digest.');
  }
  await context.client.query(`
    UPDATE action_confirmations SET consumed_at = now(), consuming_operation_id = $3
    WHERE workspace_id = $1 AND confirmation_id = $2 AND consumed_at IS NULL
  `, [context.auth.workspaceId, options.confirmationId, context.operationId]);
  context.confirmationIds.push(options.confirmationId);
}

export function registerConfirmationRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.post('/v1/workspaces/:workspaceId/confirmations', async (request) => {
    const body = parseWith(confirmationBodySchema, request.body);
    const target = targetFor(body);
    assertConfirmationProof(config, requireAuth(request), body);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: `confirm_${body.action}`, operationType: 'confirmation', targetType: target.type,
      targetId: body.action === 'cancel_daily_item' ? body.itemId! : target.id,
      eventCount: 1,
      lock: async (client) => {
        if (body.logId) await lockLog(client, requireAuth(request).workspaceId, body.logId);
        else await lockDailyItem(client, requireAuth(request).workspaceId, body.batchId!, body.itemId!);
      },
      handler: async (context) => {
        if (body.logId) {
          const result = await context.client.query<{
            log_id: string; portable_case_id: string | null; author_member_uuid: string;
            current_revision: string; deleted: boolean;
          }>(`SELECT log_id, portable_case_id, author_member_uuid, current_revision, deleted
              FROM work_logs WHERE workspace_id = $1 AND log_id = $2`, [context.auth.workspaceId, body.logId]);
          const log = result.rows[0];
          if (!log) throw new AppError(404, 'NOT_FOUND', 'Log not found in the authorized scope.');
          if (Number(log.current_revision) !== body.expectedRevision) {
            throw new AppError(409, 'REVISION_CONFLICT', 'The log changed before confirmation.');
          }
          if (body.action === 'delete_log') {
            if (log.deleted) throw new AppError(410, 'DELETED', 'The log is already deleted.');
            await requireLogEdit(context.client, context.auth, log, 'delete');
          } else if (body.action === 'restore_log') {
            if (!log.deleted) throw new AppError(409, 'CONFIRMATION_INVALID', 'Deleted-log confirmation requires a deleted target.');
            await requireLogEdit(context.client, context.auth, log, 'restore');
            await requireLogHistory(context.client, context.auth, body.logId);
            if (!body.sourceRevision || !body.sourceDigest) {
              throw new AppError(400, 'VALIDATION_ERROR', 'Deleted restore requires sourceRevision and sourceDigest.');
            }
            const source = await context.client.query<{ log_date: string; content: string; deleted: boolean }>(`
              SELECT log_date::text AS log_date, content, deleted FROM work_log_versions
              WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
            `, [context.auth.workspaceId, body.logId, body.sourceRevision]);
            if (!source.rows[0] || source.rows[0].deleted
              || logVersionDigest(source.rows[0].log_date, source.rows[0].content!) !== body.sourceDigest) {
              throw new AppError(409, 'CONFIRMATION_STALE', 'The source version or digest is invalid.');
            }
          }
        } else {
          const item = await context.client.query<{
            portable_case_id: string | null; revision: string; status: string;
          }>(`SELECT portable_case_id, revision, status FROM daily_log_items
              WHERE workspace_id = $1 AND batch_id = $2 AND item_id = $3`,
          [context.auth.workspaceId, body.batchId, body.itemId]);
          if (!item.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Daily item not found.');
          if (Number(item.rows[0].revision) !== body.expectedRevision || item.rows[0].status !== 'reserved') {
            throw new AppError(409, 'CONFIRMATION_STALE', 'The daily item changed before confirmation.');
          }
          await requireResourceAction(context.client, context.auth, 'append', {
            portableCaseId: item.rows[0].portable_case_id
          });
        }
        const confirmationId = randomUUID();
        await context.client.query(`
          INSERT INTO action_confirmations(
            workspace_id, confirmation_id, member_uuid, action, target_type, target_id,
            target_operation_id, target_version_set, request_operation_id, approval,
            epoch, authz_version, expires_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11,$12,now() + ($13::text || ' milliseconds')::interval)
        `, [
          context.auth.workspaceId, confirmationId, context.auth.memberUuid, body.action, target.type, target.id,
          body.targetOperationId, JSON.stringify({
            expectedRevision: body.expectedRevision,
            sourceRevision: body.sourceRevision ?? null,
            sourceDigest: body.sourceDigest ?? null
          }), context.operationId, JSON.stringify(body.approval), body.epoch, body.authzVersion,
          String(config.confirmationTtlMs)
        ]);
        const event = await context.emit({
          objectType: target.type === 'work_log' ? 'confirmation' : 'daily_confirmation',
          objectId: confirmationId,
          previousRevision: null,
          newRevision: body.expectedRevision,
          action: body.action,
          payload: { targetType: target.type, targetId: target.id, targetOperationId: body.targetOperationId }
        });
        context.confirmationIds.push(confirmationId);
        return { confirmationId, targetOperationId: body.targetOperationId, eventId: event.eventId, expiresAt: new Date(Date.now() + config.confirmationTtlMs).toISOString() };
      }
    });
  });
}


// ─── V2 工作日志一次性确认（绑定用户、设备、动作、目标操作号、版本、授权代次与计划摘要） ───
export interface V2ConfirmationBody {
  protocolVersion: 2;
  operationId: string;
  epoch: number;
  authzVersion: number;
  targetOperationId: string;
  action: 'delete_log' | 'restore_log';
  logId: string;
  expectedRevision: number;
  sourceRevision?: number | null;
  sourceDigest?: string | null;
  reason: string;
  approval: {
    kind: 'user_double_check' | 'member_session_double_check';
    acknowledgement: 'CONFIRM';
    confirmedAt: string;
    proof: string;
  };
}

export function v2ConfirmationManifest(body: V2ConfirmationBody): Record<string, unknown> {
  return {
    action: body.action,
    logId: body.logId,
    targetOperationId: body.targetOperationId,
    expectedRevision: body.expectedRevision,
    sourceRevision: body.sourceRevision ?? null,
    sourceDigest: body.sourceDigest ?? null
  };
}

export function v2ConfirmationProof(
  secret: string,
  auth: Pick<AuthContext, 'workspaceId' | 'memberUuid' | 'deviceId'>,
  body: Omit<V2ConfirmationBody, 'approval'> & { approval: { kind: string; acknowledgement: string; confirmedAt: string } }
): string {
  return createHmac('sha256', secret).update(canonicalJson({
    confirmationProofVersion: 2,
    protocolVersion: 2,
    workspaceId: auth.workspaceId,
    memberUuid: auth.memberUuid,
    deviceId: auth.deviceId ?? null,
    action: body.action,
    targetOperationId: body.targetOperationId,
    logId: body.logId,
    expectedRevision: body.expectedRevision,
    sourceRevision: body.sourceRevision ?? null,
    sourceDigest: body.sourceDigest ?? null,
    reason: body.reason,
    kind: body.approval.kind,
    acknowledgement: body.approval.acknowledgement,
    confirmedAt: body.approval.confirmedAt
  }), 'utf8').digest('hex');
}

export function assertV2ConfirmationProof(config: CollabConfig, auth: AuthContext, body: V2ConfirmationBody): void {
  const secret = body.approval.kind === 'member_session_double_check' ? auth.tokenHash : config.confirmationSecret;
  const expected = v2ConfirmationProof(secret, auth, body);
  const supplied = Buffer.from(body.approval.proof, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (supplied.length !== expectedBytes.length || !timingSafeEqual(supplied, expectedBytes)) {
    throw new AppError(403, 'CONFIRMATION_INVALID', 'The V2 signed double-check credential is invalid for this exact request.');
  }
  const confirmedAt = Date.parse(body.approval.confirmedAt);
  if (!Number.isFinite(confirmedAt) || Math.abs(Date.now() - confirmedAt) > 5 * 60_000) {
    throw new AppError(403, 'CONFIRMATION_INVALID', 'The V2 double-check confirmation must be recent.');
  }
}

export async function consumeV2Confirmation(options: {
  context: WriteContext;
  confirmationId: string;
  action: 'delete_log' | 'restore_log';
  logId: string;
  targetOperationId: string;
  expectedRevision: number;
  currentRevision: number;
  sourceRevision?: number | null;
  sourceDigest?: string | null;
}): Promise<void> {
  const { context } = options;
  const result = await context.client.query<{
    confirmation_id: string; action: string; target_operation_id: string; object_manifest: Record<string, unknown>;
    manifest_digest: string; epoch: string; authz_version: string; expires_at: Date; consumed_at: Date | null;
    device_id: string;
  }>(`
    SELECT confirmation_id, action, target_operation_id, object_manifest, manifest_digest,
      epoch, authz_version, expires_at, consumed_at, device_id
    FROM log_change_confirmations
    WHERE workspace_id = $1 AND confirmation_id = $2 AND member_uuid = $3
      AND action = $4 AND target_operation_id = $5
    FOR UPDATE
  `, [
    context.auth.workspaceId, options.confirmationId, context.auth.memberUuid,
    options.action, options.targetOperationId
  ]);
  const row = result.rows[0];
  if (!row) throw new AppError(403, 'CONFIRMATION_INVALID', 'A valid, matching V2 double-check confirmation is required.');
  if (row.consumed_at) throw new AppError(409, 'CONFIRMATION_CONSUMED', 'The V2 confirmation has already been consumed.');
  if (row.expires_at.getTime() <= Date.now()) throw new AppError(410, 'CONFIRMATION_INVALID', 'The V2 confirmation has expired.');
  if (row.device_id !== context.auth.deviceId) {
    throw new AppError(403, 'CONFIRMATION_INVALID', 'The V2 confirmation belongs to another device.');
  }
  if (Number(row.epoch) !== context.epoch || Number(row.authz_version) !== context.requestAuthzVersion) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The confirmation belongs to an old epoch or authorization version.');
  }
  const manifest = row.object_manifest;
  if (manifest.logId !== options.logId || Number(manifest.expectedRevision) !== options.expectedRevision
    || options.currentRevision !== options.expectedRevision) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The target changed after confirmation; review and confirm again.');
  }
  if (options.sourceRevision !== undefined && options.sourceRevision !== null
    && Number(manifest.sourceRevision) !== options.sourceRevision) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The restore source differs from the confirmed source.');
  }
  if (options.sourceDigest !== undefined && options.sourceDigest !== null
    && manifest.sourceDigest !== options.sourceDigest) {
    throw new AppError(409, 'CONFIRMATION_STALE', 'The restore digest differs from the confirmed digest.');
  }
  await context.client.query(`
    UPDATE log_change_confirmations SET consumed_at = now(), consuming_operation_id = $3
    WHERE workspace_id = $1 AND confirmation_id = $2 AND consumed_at IS NULL
  `, [context.auth.workspaceId, options.confirmationId, context.operationId]);
  context.confirmationIds.push(options.confirmationId);
}

const v2ConfirmationSchema = z.object({
  protocolVersion: z.literal(2),
  operationId: stableIdSchema,
  epoch: z.number().int().nonnegative(),
  authzVersion: z.number().int().nonnegative(),
  targetOperationId: stableIdSchema,
  action: z.enum(['delete_log', 'restore_log']),
  logId: stableIdSchema,
  expectedRevision: z.number().int().positive(),
  sourceRevision: z.number().int().positive().nullable().optional(),
  sourceDigest: sha256Schema.nullable().optional(),
  reason: z.string().min(1).max(2000),
  approval: z.object({
    kind: z.enum(['user_double_check', 'member_session_double_check']),
    acknowledgement: z.literal('CONFIRM'),
    confirmedAt: z.string().datetime({ offset: true }),
    proof: sha256Schema
  }).strict()
}).strict();

export function registerV2ConfirmationRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.post('/v2/workspaces/:workspaceId/confirmations', async (request) => {
    const auth = requireAuth(request);
    const raw = parseWith(v2ConfirmationSchema, request.body) as V2ConfirmationBody;
    requiredIdempotencyKey(request.headers['idempotency-key'], raw.operationId);
    assertV2ConfirmationProof(config, auth, raw);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const access = await authorizeLog({ client: pool, auth, action: raw.action === 'delete_log' ? 'delete' : 'restore', resource: { logId: raw.logId } });
    const preLog = await pool.query<{ deleted: boolean }>(
      'SELECT deleted FROM work_logs WHERE workspace_id = $1 AND log_id = $2', [auth.workspaceId, raw.logId]
    );
    let additionalDenied: { allow: false; reasonCode: string; policyVersion: number } | null = null;
    if (access.allow && raw.action === 'restore_log') {
      if (!preLog.rows[0]) {
        additionalDenied = { allow: false, reasonCode: 'LOG_NOT_FOUND', policyVersion: access.policyVersion };
      } else if (!preLog.rows[0].deleted) {
        throw new AppError(409, 'CONFIRMATION_INVALID', 'Restore confirmation requires a deleted log.');
      } else {
        const history = await authorizeLog({ client: pool, auth, action: 'history', resource: { logId: raw.logId } });
        if (!history.allow) additionalDenied = history as any;
        else {
          const deletedRead = await authorizeLog({ client: pool, auth, action: 'view_deleted', resource: { logId: raw.logId } });
          if (!deletedRead.allow) additionalDenied = deletedRead as any;
        }
      }
    }
    if (access.allow && raw.action === 'delete_log' && preLog.rows[0]?.deleted) {
      throw new AppError(410, 'DELETED', 'The log is already deleted.');
    }
    const denial = !access.allow ? access : additionalDenied;
    if (denial) {
      await recordAccessAudit({
        client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
        deviceId: auth.deviceId, channel: 'http', action: `confirm_${raw.action}`, result: 'deny',
        reasonCode: denial.reasonCode, objectType: 'work_log', objectId: raw.logId,
        policyVersionBefore: denial.policyVersion
      });
      throw new AppError(denial.reasonCode === 'LOG_NOT_FOUND' ? 404 : 403,
        denial.reasonCode === 'LOG_NOT_FOUND' ? 'NOT_FOUND' : 'FORBIDDEN', 'The confirmation target is not authorized.');
    }
    return executeWrite({
      pool, config, request, rawBody: request.body, body: raw,
      action: `confirm_${raw.action}`, operationType: 'confirmation', targetType: 'work_log',
      targetId: raw.logId, eventCount: 1,
      lock: (client) => lockLog(client, auth.workspaceId, raw.logId),
      handler: async (context) => {
        const log = await context.client.query<{
          current_revision: string; deleted: boolean;
        }>('SELECT current_revision, deleted FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
          [context.auth.workspaceId, raw.logId]);
        if (!log.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Log not found.');
        // P1-4：写锁内重新完整鉴权（含 history 与已删 view_deleted），拒绝规则不能在锁内被绕过。
        const lockedRestore = await authorizeLog({
          client: context.client, auth: context.auth,
          action: raw.action === 'delete_log' ? 'delete' : 'restore',
          resource: { logId: raw.logId }
        });
        if (!lockedRestore.allow) {
          throw new AppError(lockedRestore.reasonCode === 'LOG_NOT_FOUND' ? 404 : 403,
            lockedRestore.reasonCode === 'LOG_NOT_FOUND' ? 'NOT_FOUND' : 'FORBIDDEN', 'The confirmation target is not authorized.');
        }
        if (raw.action === 'restore_log') {
          if (!log.rows[0].deleted) {
            throw new AppError(409, 'CONFIRMATION_INVALID', 'Restore confirmation requires a deleted log.');
          }
          const lockedHistory = await authorizeLog({
            client: context.client, auth: context.auth, action: 'history', resource: { logId: raw.logId }
          });
          if (!lockedHistory.allow) {
            throw new AppError(403, 'FORBIDDEN', 'The confirmation target history is not authorized.');
          }
          const lockedDeleted = await authorizeLog({
            client: context.client, auth: context.auth, action: 'view_deleted', resource: { logId: raw.logId }
          });
          if (!lockedDeleted.allow) {
            throw new AppError(403, 'FORBIDDEN', 'The confirmation target deleted history is not authorized.');
          }
        }
        if (Number(log.rows[0].current_revision) !== raw.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The log changed before confirmation.');
        }
        if (raw.action === 'delete_log' && log.rows[0].deleted) {
          throw new AppError(410, 'DELETED', 'The log is already deleted.');
        }
        if (raw.action === 'restore_log') {
          const source = await context.client.query<{ log_date: string; content: string | null; deleted: boolean }>(`
            SELECT log_date::text AS log_date, content, deleted FROM work_log_versions
            WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
          `, [context.auth.workspaceId, raw.logId, raw.sourceRevision ?? 0]);
          if (!raw.sourceRevision || !raw.sourceDigest || !source.rows[0] || source.rows[0].deleted
            || source.rows[0].content === null
            || logVersionDigest(source.rows[0].log_date, source.rows[0].content) !== raw.sourceDigest) {
            throw new AppError(409, 'CONFIRMATION_STALE', 'The restore source version or digest is invalid.');
          }
        }
        const manifest = v2ConfirmationManifest(raw);
        const digest = createHmac('sha256', config.confirmationSecret).update(canonicalJson(manifest), 'utf8').digest('hex');
        const confirmationId = randomUUID();
        await context.client.query(`
          INSERT INTO log_change_confirmations(
            workspace_id, confirmation_id, member_uuid, device_id, action, target_operation_id,
            object_manifest, manifest_digest, epoch, authz_version, expires_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,now() + ($11::text || ' milliseconds')::interval)
        `, [
          context.auth.workspaceId, confirmationId, context.auth.memberUuid, context.auth.deviceId ?? '',
          raw.action, raw.targetOperationId, JSON.stringify(manifest), digest, raw.epoch, raw.authzVersion,
          String(Math.min(config.confirmationTtlMs, 5 * 60_000))
        ]);
        const event = await context.emit({
          objectType: 'confirmation', objectId: confirmationId, previousRevision: null,
          newRevision: raw.expectedRevision, action: raw.action,
          payload: { targetType: 'work_log', targetId: raw.logId, targetOperationId: raw.targetOperationId }
        });
        context.confirmationIds.push(confirmationId);
        await recordAccessAudit({
          client: context.client, workspaceId: context.auth.workspaceId, requestId: request.id,
          actorMemberUuid: context.auth.memberUuid, deviceId: context.auth.deviceId, channel: 'http',
          action: `confirm_${raw.action}`, result: 'allow', reasonCode: 'OK', objectType: 'work_log',
          objectId: raw.logId, objectVersion: raw.expectedRevision, policyVersionBefore: access.policyVersion
        });
        return {
          confirmationId, targetOperationId: raw.targetOperationId, eventId: event.eventId,
          expiresAt: new Date(Date.now() + Math.min(config.confirmationTtlMs, 5 * 60_000)).toISOString()
        };
      }
    });
  });
}
