import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { WorkLogActionV2 } from '@litigation/shared';
import { WORK_LOG_PROTOCOL_VERSION_V2 } from '@litigation/shared';
import { requireAuth } from '../auth.js';
import type { CollabConfig } from '../config.js';
import { signToken, verifyToken } from '../cursor.js';
import type { DbClient, DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { logVersionDigest } from '../fingerprint.js';
import { requireFeatureFlag } from '../features.js';
import {
  appendLogVersion, createLog, getLogForUpdate, lockLogs, WORK_LOG_COLUMNS_SQL, type LogRow
} from '../logDomain.js';
import { authorizeLog, type LogPolicyRow } from '../logPolicy.js';
import { latestLogPolicy, personalOwnerAllowedActions, toV2LogPayload } from '../logProjectionV2.js';
import { recordAccessAudit } from '../accessAudit.js';
import {
  dateSchema, parseWith, preservedText, requiredIdempotencyKey, sha256Schema,
  stableIdSchema, writeRequestFields
} from '../validation.js';
import { consumeV2Confirmation } from './confirmations.js';
import { executeWrite } from './helpers.js';
import { policyDenialError, recordPolicyDeny } from './workLogV2Helpers.js';

const workspaceParam = z.object({ workspaceId: z.string().min(1).max(120) }).strict();
const logParam = z.object({ workspaceId: z.string().min(1).max(120), logId: stableIdSchema }).strict();

const v2Base = {
  protocolVersion: z.literal(WORK_LOG_PROTOCOL_VERSION_V2),
  ...writeRequestFields
};

const createSchema = z.object({
  ...v2Base,
  logId: stableIdSchema,
  portableCaseId: stableIdSchema,
  logDate: dateSchema,
  content: preservedText(20_000),
  audience: z.literal('personal'),
  clientVisible: z.boolean().default(false),
  sourceReference: stableIdSchema.nullable().optional(),
  reason: z.string().max(2000).nullable().optional()
}).strict();

const patchSchema = z.object({
  ...v2Base,
  expectedRevision: z.number().int().positive(),
  logDate: dateSchema.optional(),
  content: preservedText(20_000).optional(),
  clientVisible: z.boolean().optional(),
  reason: z.string().min(1).max(2000).nullable().optional()
}).strict().refine((body) => body.logDate !== undefined || body.content !== undefined || body.clientVisible !== undefined, {
  message: 'At least one of logDate, content or clientVisible is required.'
});

const deleteSchema = z.object({
  ...v2Base,
  expectedRevision: z.number().int().positive(),
  confirmationId: z.string().uuid(),
  reason: z.string().min(1).max(2000)
}).strict();

const restoreSchema = z.object({
  ...v2Base,
  expectedRevision: z.number().int().positive(),
  sourceRevision: z.number().int().positive(),
  sourceDigest: sha256Schema,
  reason: z.string().min(1).max(2000),
  confirmationId: z.string().uuid().nullable().optional()
}).strict();

const restorePreviewSchema = z.object({
  protocolVersion: z.literal(WORK_LOG_PROTOCOL_VERSION_V2),
  expectedRevision: z.number().int().positive(),
  sourceRevision: z.number().int().positive()
}).strict();

const listQuerySchema = z.object({
  portableCaseId: stableIdSchema,
  date: dateSchema.optional(),
  author: z.string().uuid().optional(),
  pageToken: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50)
}).strict();

async function workspaceVersions(client: DbPool | DbClient, workspaceId: string): Promise<{ epoch: number; authzVersion: number }> {
  const result = await client.query<{ epoch: string; authz_version: string }>(
    'SELECT epoch, authz_version FROM workspaces WHERE workspace_id = $1', [workspaceId]
  );
  if (!result.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
  return { epoch: Number(result.rows[0].epoch), authzVersion: Number(result.rows[0].authz_version) };
}

async function requireAllowed(input: {
  pool: DbPool;
  request: Parameters<typeof requireAuth>[0];
  auth: ReturnType<typeof requireAuth>;
  action: WorkLogActionV2;
  resource: { logId?: string; portableCaseId?: string | null };
  purpose?: string;
  objectType?: string;
}) {
  const result = await authorizeLog({
    client: input.pool, auth: input.auth, action: input.action, resource: input.resource,
    purpose: input.purpose
  });
  if (!result.allow) {
    await recordPolicyDeny({
      client: input.pool, request: input.request, workspaceId: input.auth.workspaceId,
      auth: input.auth, action: input.action, result,
      objectType: input.objectType ?? 'work_log', objectId: input.resource.logId
    });
    throw policyDenialError(result);
  }
  return result;
}

export function registerWorkLogRoutesV2(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  // ─── 创建（个人空间） ─────────────────────────────────────────────
  app.post('/v2/workspaces/:workspaceId/logs', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const body = parseWith(createSchema, request.body);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    await requireAllowed({
      pool, request, auth, action: 'append', resource: { portableCaseId: body.portableCaseId }, objectType: 'work_log'
    });
    if (body.clientVisible === true) {
      await requireAllowed({
        pool, request, auth, action: 'mark_client', resource: { portableCaseId: body.portableCaseId }, objectType: 'work_log'
      });
    }
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'create_log', operationType: 'work_log', targetType: 'work_log', targetId: body.logId,
      eventCount: 1,
      lock: (client) => lockLogs(client, auth.workspaceId, [body.logId]),
      handler: async (context) => {
        const check = await authorizeLog({
          client: context.client, auth: context.auth, action: 'append',
          resource: { portableCaseId: body.portableCaseId }
        });
        if (!check.allow) throw policyDenialError(check);
        if (body.clientVisible === true) {
          const mark = await authorizeLog({
            client: context.client, auth: context.auth, action: 'mark_client',
            resource: { portableCaseId: body.portableCaseId }
          });
          if (!mark.allow) throw policyDenialError(mark);
        }
        const log = await createLog(context, {
          logId: body.logId, portableCaseId: body.portableCaseId, logDate: body.logDate,
          content: body.content, sourceReference: body.sourceReference ?? null,
          reason: body.reason ?? null,
          v2Policy: { audience: 'personal', clientVisible: body.clientVisible === true, classification: 'internal' }
        });
        await recordAccessAudit({
          client: context.client, workspaceId: context.auth.workspaceId, requestId: request.id,
          actorMemberUuid: context.auth.memberUuid, deviceId: context.auth.deviceId, channel: 'http',
          action: 'worklog.create', result: 'allow', reasonCode: 'OK', purpose: 'worklog',
          objectType: 'work_log', objectId: body.logId, objectVersion: 1,
          policyVersionBefore: check.policyVersion
        });
        return { log };
      }
    });
  });

  // ─── 编辑 ────────────────────────────────────────────────────────
  app.patch('/v2/workspaces/:workspaceId/logs/:logId', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(logParam, request.params);
    const body = parseWith(patchSchema, request.body);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    await requireAllowed({
      pool, request, auth, action: 'edit', resource: { logId: params.logId }
    });
    if (body.clientVisible === true) {
      await requireAllowed({
        pool, request, auth, action: 'mark_client', resource: { logId: params.logId }
      });
    }
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'update_log', operationType: 'work_log', targetType: 'work_log', targetId: params.logId,
      lock: (client) => lockLogs(client, auth.workspaceId, [params.logId]),
      eventCount: async (client) => {
        const current = await client.query<LogRow>(
          `SELECT ${WORK_LOG_COLUMNS_SQL} FROM work_logs WHERE workspace_id = $1 AND log_id = $2`,
          [auth.workspaceId, params.logId]
        );
        const row = current.rows[0];
        if (!row) return 1;
        const policy = await latestLogPolicy(client, auth.workspaceId, params.logId);
        const nextClientVisible = body.clientVisible ?? policy?.client_visible ?? row.client_visible === true;
        const same = !row.deleted && row.log_date === (body.logDate ?? row.log_date)
          && (row.content ?? '') === (body.content ?? row.content ?? '')
          && nextClientVisible === (policy?.client_visible === true);
        return same ? 0 : 1;
      },
      handler: async (context) => {
        const current = await getLogForUpdate(context, params.logId);
        const edit = await authorizeLog({ client: context.client, auth: context.auth, action: 'edit', resource: { logId: params.logId } });
        if (!edit.allow) throw policyDenialError(edit);
        if (current.deleted) throw new AppError(410, 'DELETED', 'A deleted log cannot be edited; explicitly restore it first.');
        const policy = await latestLogPolicy(context.client, context.auth.workspaceId, params.logId);
        if (!policy) throw new AppError(404, 'NOT_FOUND', 'The log policy version is missing.');
        if (body.clientVisible === true) {
          const mark = await authorizeLog({ client: context.client, auth: context.auth, action: 'mark_client', resource: { logId: params.logId } });
          if (!mark.allow) throw policyDenialError(mark);
        }
        const nextDate = body.logDate ?? current.log_date;
        const nextContent = body.content ?? current.content ?? '';
        const nextClientVisible = body.clientVisible ?? policy.client_visible === true;
        if (!current.deleted && current.log_date === nextDate && (current.content ?? '') === nextContent
          && nextClientVisible === (policy.client_visible === true)) {
          return { changed: false, log: toV2LogPayload(current, policy) };
        }
        if (Number(current.current_revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The log has a newer revision; preserve the draft and compare versions.', {
            current: toV2LogPayload(current, policy), openedRevision: body.expectedRevision
          });
        }
        const appended = await appendLogVersion({
          context, current, action: 'updated', logDate: nextDate, content: nextContent, deleted: false,
          reason: body.reason, sourceDigest: logVersionDigest(nextDate, nextContent),
          v2Policy: {
            audience: policy.audience, channelId: policy.channel_id,
            clientVisible: nextClientVisible, classification: policy.classification
          }
        });
        await recordAccessAudit({
          client: context.client, workspaceId: context.auth.workspaceId, requestId: request.id,
          actorMemberUuid: context.auth.memberUuid, deviceId: context.auth.deviceId, channel: 'http',
          action: 'worklog.update', result: 'allow', reasonCode: 'OK', purpose: 'worklog',
          objectType: 'work_log', objectId: params.logId, objectVersion: appended.revision,
          policyVersionBefore: edit.policyVersion
        });
        return { changed: true, revision: appended.revision, log: appended.payload };
      }
    });
  });

  // ─── 删除（一次性确认 + 所见版本） ──────────────────────────────
  app.post('/v2/workspaces/:workspaceId/logs/:logId/delete', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(logParam, request.params);
    const body = parseWith(deleteSchema, request.body);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    await requireAllowed({ pool, request, auth, action: 'delete', resource: { logId: params.logId } });
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'delete_log', operationType: 'work_log', targetType: 'work_log', targetId: params.logId,
      eventCount: 1,
      lock: (client) => lockLogs(client, auth.workspaceId, [params.logId]),
      handler: async (context) => {
        const current = await getLogForUpdate(context, params.logId);
        const check = await authorizeLog({ client: context.client, auth: context.auth, action: 'delete', resource: { logId: params.logId } });
        if (!check.allow) throw policyDenialError(check);
        if (current.deleted) throw new AppError(410, 'DELETED', 'The log is already deleted.');
        if (Number(current.current_revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The log changed after the delete preview.', {
            current: toV2LogPayload(current, check.policy)
          });
        }
        await consumeV2Confirmation({
          context, confirmationId: body.confirmationId, action: 'delete_log', logId: params.logId,
          targetOperationId: body.operationId, expectedRevision: body.expectedRevision,
          currentRevision: Number(current.current_revision)
        });
        const policy = check.policy;
        const appended = await appendLogVersion({
          context, current, action: 'deleted', logDate: current.log_date, content: null, deleted: true,
          reason: body.reason,
          v2Policy: policy ? {
            audience: policy.audience, channelId: policy.channel_id, clientVisible: false, classification: policy.classification
          } : undefined
        });
        await recordAccessAudit({
          client: context.client, workspaceId: context.auth.workspaceId, requestId: request.id,
          actorMemberUuid: context.auth.memberUuid, deviceId: context.auth.deviceId, channel: 'http',
          action: 'worklog.delete', result: 'allow', reasonCode: 'OK', purpose: 'worklog',
          objectType: 'work_log', objectId: params.logId, objectVersion: appended.revision,
          policyVersionBefore: check.policyVersion
        });
        return { revision: appended.revision, log: appended.payload };
      }
    });
  });

  // ─── 恢复（历史版本 / 已删除） ─────────────────────────────────
  app.post('/v2/workspaces/:workspaceId/logs/:logId/restore', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(logParam, request.params);
    const body = parseWith(restoreSchema, request.body);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    await requireAllowed({ pool, request, auth, action: 'restore', resource: { logId: params.logId } });
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'restore_log', operationType: 'work_log', targetType: 'work_log', targetId: params.logId,
      lock: (client) => lockLogs(client, auth.workspaceId, [params.logId]),
      eventCount: async (client) => {
        const current = await client.query<LogRow>(`SELECT ${WORK_LOG_COLUMNS_SQL} FROM work_logs WHERE workspace_id = $1 AND log_id = $2`, [auth.workspaceId, params.logId]);
        const source = await client.query<{ log_date: string; content: string | null }>(`
          SELECT log_date::text AS log_date, content FROM work_log_versions
          WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
        `, [auth.workspaceId, params.logId, body.sourceRevision]);
        const row = current.rows[0];
        if (!row || !source.rows[0] || source.rows[0].content === null) return 1;
        const policy = await latestLogPolicy(client, auth.workspaceId, params.logId);
        const same = !row.deleted && row.log_date === source.rows[0].log_date
          && row.content === source.rows[0].content && policy?.client_visible !== true;
        return same ? 0 : 1;
      },
      handler: async (context) => {
        const current = await getLogForUpdate(context, params.logId);
        const restore = await authorizeLog({ client: context.client, auth: context.auth, action: 'restore', resource: { logId: params.logId } });
        if (!restore.allow) throw policyDenialError(restore);
        const history = await authorizeLog({ client: context.client, auth: context.auth, action: 'history', resource: { logId: params.logId } });
        if (!history.allow) throw policyDenialError(history);
        if (current.deleted) {
          const deletedRead = await authorizeLog({ client: context.client, auth: context.auth, action: 'view_deleted', resource: { logId: params.logId } });
          if (!deletedRead.allow) throw policyDenialError(deletedRead);
        }
        if (Number(current.current_revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The current log changed after the restore preview.', {
            current: toV2LogPayload(current, restore.policy)
          });
        }
        const sourceResult = await context.client.query<{ log_date: string; content: string | null; deleted: boolean }>(`
          SELECT log_date::text AS log_date, content, deleted FROM work_log_versions
          WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
        `, [context.auth.workspaceId, params.logId, body.sourceRevision]);
        const source = sourceResult.rows[0];
        if (!source || source.deleted || source.content === null
          || logVersionDigest(source.log_date, source.content) !== body.sourceDigest) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The authoritative source revision or digest is invalid.');
        }
        const policy = restore.policy;
        if (current.deleted) {
          if (!body.confirmationId) {
            throw new AppError(403, 'CONFIRMATION_REQUIRED', 'Restoring a deleted log requires a new double-check confirmation.');
          }
          await consumeV2Confirmation({
            context, confirmationId: body.confirmationId, action: 'restore_log', logId: params.logId,
            targetOperationId: body.operationId, expectedRevision: body.expectedRevision,
            currentRevision: Number(current.current_revision),
            sourceRevision: body.sourceRevision, sourceDigest: body.sourceDigest
          });
        }
        if (!current.deleted && current.log_date === source.log_date && current.content === source.content
          && policy?.client_visible !== true) {
          return { changed: false, sourceRevision: body.sourceRevision, log: toV2LogPayload(current, policy) };
        }
        const appended = await appendLogVersion({
          context, current, action: 'restored', logDate: source.log_date, content: source.content,
          deleted: false, reason: body.reason, sourceRevision: body.sourceRevision, sourceDigest: body.sourceDigest,
          v2Policy: policy ? {
            audience: policy.audience, channelId: policy.channel_id,
            clientVisible: false, classification: policy.classification
          } : undefined
        });
        await recordAccessAudit({
          client: context.client, workspaceId: context.auth.workspaceId, requestId: request.id,
          actorMemberUuid: context.auth.memberUuid, deviceId: context.auth.deviceId, channel: 'http',
          action: 'worklog.restore', result: 'allow', reasonCode: 'OK', purpose: 'worklog',
          objectType: 'work_log', objectId: params.logId, objectVersion: appended.revision,
          policyVersionBefore: restore.policyVersion
        });
        return { changed: true, sourceRevision: body.sourceRevision, revision: appended.revision, log: appended.payload };
      }
    });
  });

  app.post('/v2/workspaces/:workspaceId/logs/:logId/restore-preview', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(logParam, request.params);
    const body = parseWith(restorePreviewSchema, request.body);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const access = await requireAllowed({
      pool, request, auth, action: 'restore', resource: { logId: params.logId }, purpose: 'restore_preview'
    });
    const current = access.log!;
    // P1-4：restore_version 需 history + restore；restore_deleted 另需 view_deleted，先败不泄露历史正文。
    await requireAllowed({
      pool, request, auth, action: 'history', resource: { logId: params.logId }, purpose: 'restore_preview'
    });
    if (current.deleted) {
      await requireAllowed({
        pool, request, auth, action: 'view_deleted', resource: { logId: params.logId }, purpose: 'restore_preview'
      });
    }
    if (Number(current.current_revision) !== body.expectedRevision) {
      throw new AppError(409, 'REVISION_CONFLICT', 'The current log changed; reload history before previewing.');
    }
    const source = await pool.query<{ log_date: string; content: string | null; deleted: boolean; revision: string; created_at: Date }>(`
      SELECT log_date::text AS log_date, content, deleted, revision, created_at
      FROM work_log_versions WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
    `, [auth.workspaceId, params.logId, body.sourceRevision]);
    const sourceRow = source.rows[0];
    if (!sourceRow || sourceRow.deleted || sourceRow.content === null) {
      throw new AppError(409, 'REVISION_CONFLICT', 'The source revision is missing or is a deletion marker.');
    }
    const changedFields: Array<'date' | 'content' | 'deleted'> = [];
    if (sourceRow.log_date !== current.log_date) changedFields.push('date');
    if (sourceRow.content !== current.content) changedFields.push('content');
    if (current.deleted) changedFields.push('deleted');
    const policy = await latestLogPolicy(pool, auth.workspaceId, params.logId);
    if (policy?.client_visible === true) changedFields.push('content');
    if (!changedFields.length) throw new AppError(409, 'VALIDATION_ERROR', 'The current content already equals the source revision.');
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.restore_preview', result: 'allow',
      reasonCode: 'OK', purpose: 'restore_preview', objectType: 'work_log', objectId: params.logId,
      objectVersion: Number(current.current_revision), policyVersionBefore: access.policyVersion
    });
    return {
      preview: {
        previewId: randomUUID(),
        logId: params.logId,
        sourceRevision: body.sourceRevision,
        sourceDigest: logVersionDigest(sourceRow.log_date, sourceRow.content),
        expectedRevision: body.expectedRevision,
        currentDeleted: current.deleted,
        changedFields: [...new Set(changedFields)],
        requiresDeletedConfirmation: current.deleted,
        source: {
          date: sourceRow.log_date, content: sourceRow.content,
          revision: Number(sourceRow.revision), createdAt: sourceRow.created_at
        },
        current: {
          date: current.log_date, content: current.deleted ? '' : (current.content ?? ''),
          revision: Number(current.current_revision), deleted: current.deleted
        },
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString()
      }
    };
  });

  // ─── 统一阅读：列表、详情、历史、已删元数据 ─────────────────────
  app.get('/v2/workspaces/:workspaceId/logs', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const query = parseWith(listQuerySchema, request.query);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const access = await requireAllowed({
      pool, request, auth, action: 'read', resource: { portableCaseId: query.portableCaseId }, purpose: 'list', objectType: 'work_log_list'
    });
    const versions = await workspaceVersions(pool, auth.workspaceId);
    const limit = query.limit ?? 50;
    let before: { logDate: string; logId: string } | null = null;
    if (query.pageToken) {
      const token = verifyToken<{
        kind: 'work_log_page'; workspaceId: string; memberUuid: string; deviceId: string;
        epoch: number; authzVersion: number; beforeLogDate: string; beforeLogId: string; protocolVersion: number;
      }>(config.cursorSecret, query.pageToken, 'work_log_page');
      if (token.workspaceId !== auth.workspaceId || token.memberUuid !== auth.memberUuid
        || token.deviceId !== auth.deviceId || token.epoch !== versions.epoch || token.authzVersion !== versions.authzVersion
        || token.protocolVersion !== 2) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The log page token is no longer valid.');
      }
      before = { logDate: token.beforeLogDate, logId: token.beforeLogId };
    }
    const rows = await pool.query<{ log_id: string }>(`
      SELECT l.log_id
      FROM work_logs l
      JOIN LATERAL (
        SELECT audience FROM log_policy_versions p
        WHERE p.workspace_id = l.workspace_id AND p.log_id = l.log_id
        ORDER BY p.revision DESC LIMIT 1
      ) p ON true
      WHERE l.workspace_id = $1 AND l.portable_case_id = $2 AND l.deleted = false
        AND p.audience = 'personal'
        AND ($3::date IS NULL OR l.log_date = $3::date)
        AND ($4::uuid IS NULL OR l.author_member_uuid = $4::uuid)
        AND ($5::date IS NULL OR l.log_date < $5::date OR (l.log_date = $5::date AND l.log_id < $6))
      ORDER BY l.log_date DESC, l.log_id DESC
      LIMIT $7
    `, [
      auth.workspaceId, query.portableCaseId, query.date ?? null, query.author ?? null,
      before?.logDate ?? null, before?.logId ?? '', limit + 1
    ]);
    const items: Array<Record<string, unknown>> = [];
    let lastSeen: { logDate: string; logId: string } | null = null;
    let hasMore = false;
    for (const row of rows.rows) {
      if (items.length >= limit) { hasMore = true; break; }
      const item = await authorizeLog({ client: pool, auth, action: 'read', resource: { logId: row.log_id } });
      if (!item.allow) continue;
      const log = item.log!;
      items.push({
        log: toV2LogPayload(log, item.policy),
        allowedActions: personalOwnerAllowedActions({ personalSync: true })
      });
      lastSeen = { logDate: log.log_date, logId: log.log_id };
    }
    const nextPageToken = hasMore && lastSeen ? signToken(config.cursorSecret, {
      kind: 'work_log_page', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
      deviceId: auth.deviceId ?? '', epoch: versions.epoch, authzVersion: versions.authzVersion,
      beforeLogDate: lastSeen.logDate, beforeLogId: lastSeen.logId, protocolVersion: 2
    }) : null;
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.list', result: 'allow', reasonCode: 'OK',
      purpose: 'list', objectType: 'work_log_list', objectId: query.portableCaseId,
      visibleCount: items.length, policyVersionBefore: access.policyVersion
    });
    return {
      workspaceId: auth.workspaceId,
      items,
      nextPageToken,
      asOf: new Date().toISOString(),
      accessState: 'ok',
      epoch: versions.epoch,
      authzVersion: versions.authzVersion
    };
  });

  app.get('/v2/workspaces/:workspaceId/logs/deleted', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const query = parseWith(z.object({
      portableCaseId: stableIdSchema,
      limit: z.coerce.number().int().min(1).max(100).default(50),
      pageToken: z.string().optional()
    }).strict(), request.query);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const access = await requireAllowed({
      pool, request, auth, action: 'view_deleted', resource: { portableCaseId: query.portableCaseId },
      purpose: 'list_deleted', objectType: 'work_log_list'
    });
    const versions = await workspaceVersions(pool, auth.workspaceId);
    const limit = query.limit ?? 50;
    let afterLogId = '';
    if (query.pageToken) {
      const token = verifyToken<{
        kind: 'deleted_page'; protocolVersion: number; workspaceId: string; memberUuid: string;
        deviceId: string; epoch: number; authzVersion: number; portableCaseId: string; afterLogId: string;
      }>(config.cursorSecret, query.pageToken, 'deleted_page');
      if (token.protocolVersion !== 2 || token.workspaceId !== auth.workspaceId
        || token.memberUuid !== auth.memberUuid || token.deviceId !== auth.deviceId
        || token.epoch !== versions.epoch || token.authzVersion !== versions.authzVersion
        || token.portableCaseId !== query.portableCaseId) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The deleted-log page token is no longer valid.');
      }
      afterLogId = token.afterLogId;
    }
    const logs: Array<{
      logId: string; portableCaseId: string | null; logDate: string;
      deletionRevision: number; deletedAt: Date | null;
    }> = [];
    const scanBatchSize = Math.max(limit, 50);
    let scanAfter = afterLogId;
    let hasMore = false;
    const fetchDeletedRows = async (after: string, batchSize: number) => pool.query<{ log_id: string }>(`
      SELECT l.log_id FROM work_logs l
      JOIN LATERAL (
        SELECT audience FROM log_policy_versions p
        WHERE p.workspace_id = l.workspace_id AND p.log_id = l.log_id ORDER BY p.revision DESC LIMIT 1
      ) p ON true
      WHERE l.workspace_id = $1 AND l.portable_case_id = $2 AND l.deleted = true
        AND p.audience = 'personal' AND l.log_id > $4
      ORDER BY l.log_id LIMIT $3
    `, [auth.workspaceId, query.portableCaseId, batchSize, after]);
    // P2-B：逐行鉴权拒绝时也必须继续向后扫描补齐 limit，下一页令牌绑定本页最后扫描到的 row.log_id。
    while (logs.length < limit) {
      const batch = await fetchDeletedRows(scanAfter, scanBatchSize);
      if (batch.rows.length === 0) break;
      for (const row of batch.rows) {
        scanAfter = row.log_id;
        const check = await authorizeLog({ client: pool, auth, action: 'view_deleted', resource: { logId: row.log_id } });
        if (!check.allow) continue;
        logs.push({
          logId: check.log!.log_id, portableCaseId: check.log!.portable_case_id,
          logDate: check.log!.log_date, deletionRevision: Number(check.log!.current_revision),
          deletedAt: check.log!.deleted_at ?? null
        });
        if (logs.length >= limit) break;
      }
      if (logs.length >= limit) {
        const remaining = await fetchDeletedRows(scanAfter, 1);
        hasMore = remaining.rows.length > 0;
        break;
      }
      if (batch.rows.length < scanBatchSize) break;
    }
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.list_deleted', result: 'allow',
      reasonCode: 'OK', purpose: 'list_deleted', objectType: 'work_log_list', objectId: query.portableCaseId,
      visibleCount: logs.length, policyVersionBefore: access.policyVersion
    });
    return {
      logs,
      nextPageToken: hasMore && scanAfter
        ? signToken(config.cursorSecret, {
          kind: 'deleted_page', protocolVersion: 2, workspaceId: auth.workspaceId,
          memberUuid: auth.memberUuid, deviceId: auth.deviceId ?? '',
          epoch: versions.epoch, authzVersion: versions.authzVersion,
          portableCaseId: query.portableCaseId, afterLogId: scanAfter
        }) : null
    };
  });

  app.get('/v2/workspaces/:workspaceId/logs/:logId', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(logParam, request.params);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const access = await requireAllowed({ pool, request, auth, action: 'read', resource: { logId: params.logId }, purpose: 'detail' });
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.detail', result: 'allow', reasonCode: 'OK',
      purpose: 'detail', objectType: 'work_log', objectId: params.logId,
      objectVersion: Number(access.log!.current_revision), policyVersionBefore: access.policyVersion
    });
    return {
      log: toV2LogPayload(access.log!, access.policy),
      allowedActions: personalOwnerAllowedActions({ personalSync: true })
    };
  });

  app.get('/v2/workspaces/:workspaceId/logs/:logId/versions', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(logParam, request.params);
    const query = parseWith(z.object({
      pageToken: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50)
    }).strict(), request.query);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const access = await requireAllowed({
      pool, request, auth, action: 'history', resource: { logId: params.logId }, purpose: 'history'
    });
    const current = access.log!;
    const versions = await workspaceVersions(pool, auth.workspaceId);
    if (current.deleted) {
      const deletedRead = await authorizeLog({ client: pool, auth, action: 'view_deleted', resource: { logId: params.logId } });
      if (!deletedRead.allow) throw policyDenialError(deletedRead);
    }
    let beforeRevision = Number.MAX_SAFE_INTEGER;
    if (query.pageToken) {
      const token = verifyToken<{
        kind: 'version_page'; workspaceId: string; memberUuid: string; logId: string;
        epoch: number; authzVersion: number; beforeRevision: number; protocolVersion?: number;
      }>(config.cursorSecret, query.pageToken, 'version_page');
      if (token.workspaceId !== auth.workspaceId || token.memberUuid !== auth.memberUuid
        || token.logId !== params.logId || token.epoch !== versions.epoch
        || token.authzVersion !== versions.authzVersion || token.protocolVersion !== 2) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The version page token is no longer valid.');
      }
      beforeRevision = token.beforeRevision;
    }
    const limit = query.limit ?? 50;
    const rows = await pool.query<{
      revision: string; log_date: string; content: string | null; deleted: boolean;
      operator_member_uuid: string; created_at: Date; source_revision: string | null;
      source_digest: string | null; reason: string | null; event_id: string;
    }>(`
      SELECT revision, log_date::text AS log_date, content, deleted, operator_member_uuid, created_at,
        source_revision, source_digest, reason, event_id
      FROM work_log_versions
      WHERE workspace_id = $1 AND log_id = $2 AND revision < $3
      ORDER BY revision DESC LIMIT $4
    `, [auth.workspaceId, params.logId, beforeRevision, limit + 1]);
    const page = rows.rows.slice(0, limit);
    const last = page.at(-1);
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.history', result: 'allow', reasonCode: 'OK',
      purpose: 'history', objectType: 'work_log', objectId: params.logId,
      objectVersion: Number(current.current_revision), visibleCount: page.length,
      policyVersionBefore: access.policyVersion
    });
    return {
      logId: params.logId,
      currentRevision: Number(current.current_revision),
      currentDeleted: current.deleted,
      versions: page.map((row) => ({
        revision: Number(row.revision),
        logDate: row.log_date,
        content: row.deleted ? null : row.content,
        deleted: row.deleted,
        operatorMemberUuid: row.operator_member_uuid,
        createdAt: row.created_at,
        sourceRevision: row.source_revision === null ? null : Number(row.source_revision),
        sourceDigest: row.source_digest,
        reason: row.reason,
        eventId: row.event_id,
        ...(row.deleted ? {} : { digest: logVersionDigest(row.log_date, row.content ?? '') })
      })),
      nextPageToken: rows.rows.length > limit && last ? signToken(config.cursorSecret, {
        kind: 'version_page', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
        logId: params.logId, epoch: versions.epoch, authzVersion: versions.authzVersion,
        beforeRevision: Number(last.revision), protocolVersion: 2
      }) : null
    };
  });
}
