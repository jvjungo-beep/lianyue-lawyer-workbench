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
import { parseWith, sha256Schema, stableIdSchema, writeRequestFields } from '../validation.js';
import type { WriteContext } from '../writer.js';
import { executeWrite } from './helpers.js';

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
