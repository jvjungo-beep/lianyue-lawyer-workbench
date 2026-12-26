import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import type { CollabConfig } from '../config.js';
import { signToken, verifyToken } from '../cursor.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { logVersionDigest } from '../fingerprint.js';
import {
  appendLogVersion, createLog, getLogForUpdate, lockLogs, logPayload,
  type LogCreateInput, type LogRow
} from '../logDomain.js';
import {
  canReadResource, requireLogEdit, requireLogHistory, requireResourceAction
} from '../permissions.js';
import {
  dateSchema, parseWith, sha256Schema, stableIdSchema, preservedText, writeRequestFields
} from '../validation.js';
import { consumeConfirmation } from './confirmations.js';
import { executeWrite } from './helpers.js';

const createFields = {
  logId: stableIdSchema,
  portableCaseId: stableIdSchema.nullable(),
  logDate: dateSchema,
  content: preservedText(20_000),
  sourceTodoId: stableIdSchema.nullable().optional(),
  sourceReference: stableIdSchema.nullable().optional(),
  sourceDailyItemId: stableIdSchema.nullable().optional(),
  clientVisible: z.boolean().optional(),
  reason: z.string().max(2000).nullable().optional(),
  // Accepted only for compatibility. Authentication always determines the actual author.
  memberUuid: z.string().uuid().nullable().optional(),
  operatorPersonKey: z.string().max(500).nullable().optional()
};
const createLogSchema = z.object({ ...writeRequestFields, ...createFields }).strict();
const createLogItemSchema = z.object(createFields).strict();
const batchSchema = z.object({
  ...writeRequestFields,
  logs: z.array(createLogItemSchema).min(1).max(100)
}).strict();
const patchSchema = z.object({
  ...writeRequestFields,
  portableCaseId: stableIdSchema.optional(),
  expectedRevision: z.number().int().positive(),
  logDate: dateSchema.optional(),
  content: preservedText(20_000).optional(),
  reason: z.string().min(1).max(2000).nullable().optional()
}).strict().refine((body) => body.logDate !== undefined || body.content !== undefined, {
  message: 'At least one of logDate or content is required.'
});
const deleteSchema = z.object({
  ...writeRequestFields,
  portableCaseId: stableIdSchema.optional(),
  expectedRevision: z.number().int().positive(),
  confirmationId: z.string().uuid(),
  reason: z.string().min(1).max(2000)
}).strict();
const restoreSchema = z.object({
  ...writeRequestFields,
  sourceRevision: z.number().int().positive(),
  sourceDigest: sha256Schema,
  expectedRevision: z.number().int().positive(),
  reason: z.string().min(1).max(2000),
  confirmationId: z.string().uuid().nullable().optional()
}).strict();
const logParamsSchema = z.object({ workspaceId: z.string(), logId: stableIdSchema }).strict();

function unchanged(current: LogRow, logDate: string, content: string): boolean {
  return !current.deleted && current.log_date === logDate && current.content === content;
}

async function currentWorkspaceVersion(pool: DbPool, workspaceId: string) {
  const result = await pool.query<{ epoch: string; authz_version: string }>(
    'SELECT epoch, authz_version FROM workspaces WHERE workspace_id = $1', [workspaceId]
  );
  if (!result.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
  return { epoch: Number(result.rows[0].epoch), authzVersion: Number(result.rows[0].authz_version) };
}

export function registerLogRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.post('/v1/workspaces/:workspaceId/logs', async (request) => {
    const body = parseWith(createLogSchema, request.body);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'create_log', operationType: 'work_log', targetType: 'work_log', targetId: body.logId,
      eventCount: 1,
      lock: (client) => lockLogs(client, requireAuth(request).workspaceId, [body.logId]),
      handler: async (context) => ({ log: await createLog(context, body as LogCreateInput) })
    });
  });

  app.post('/v1/workspaces/:workspaceId/log-batches', async (request) => {
    const body = parseWith(batchSchema, request.body);
    const ids = body.logs.map((log) => log.logId);
    if (new Set(ids).size !== ids.length) throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate logId in batch.');
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'create_log_batch', operationType: 'work_log_batch', targetType: 'work_log', targetId: null,
      eventCount: body.logs.length,
      lock: (client) => lockLogs(client, requireAuth(request).workspaceId, ids),
      handler: async (context) => {
        const logs = [];
        for (const input of body.logs) logs.push(await createLog(context, input as LogCreateInput));
        return { logs };
      }
    });
  });

  app.patch('/v1/workspaces/:workspaceId/logs/:logId', async (request) => {
    const body = parseWith(patchSchema, request.body);
    const params = parseWith(logParamsSchema, request.params);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'update_log', operationType: 'work_log', targetType: 'work_log', targetId: params.logId,
      lock: (client) => lockLogs(client, requireAuth(request).workspaceId, [params.logId]),
      eventCount: async (client) => {
        const result = await client.query<LogRow>(
          'SELECT * FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
          [requireAuth(request).workspaceId, params.logId]
        );
        const current = result.rows[0];
        return current && unchanged(current, body.logDate ?? current.log_date, body.content ?? current.content ?? '') ? 0 : 1;
      },
      handler: async (context) => {
        const current = await getLogForUpdate(context, params.logId);
        if (body.portableCaseId !== undefined && current.portable_case_id !== body.portableCaseId) {
          throw new AppError(403, 'CASE_SCOPE_VIOLATION', 'The request case does not own this log.');
        }
        await requireLogEdit(context.client, context.auth, current, 'edit');
        if (current.deleted) throw new AppError(410, 'DELETED', 'A deleted log cannot be edited; explicitly restore it first.');
        const nextDate = body.logDate ?? current.log_date;
        const nextContent = body.content ?? current.content!;
        if (unchanged(current, nextDate, nextContent)) return { changed: false, log: logPayload(current) };
        if (Number(current.current_revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The log has a newer revision; preserve the draft and compare versions.', {
            current: logPayload(current), openedRevision: body.expectedRevision
          });
        }
        const appended = await appendLogVersion({
          context, current, action: 'updated', logDate: nextDate, content: nextContent,
          deleted: false, reason: body.reason, sourceDigest: logVersionDigest(nextDate, nextContent)
        });
        return { changed: true, revision: appended.revision, log: appended.payload };
      }
    });
  });

  app.post('/v1/workspaces/:workspaceId/logs/:logId/delete', async (request) => {
    const body = parseWith(deleteSchema, request.body);
    const params = parseWith(logParamsSchema, request.params);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'delete_log', operationType: 'work_log', targetType: 'work_log', targetId: params.logId,
      eventCount: 1,
      lock: (client) => lockLogs(client, requireAuth(request).workspaceId, [params.logId]),
      handler: async (context) => {
        const current = await getLogForUpdate(context, params.logId);
        if (body.portableCaseId !== undefined && current.portable_case_id !== body.portableCaseId) {
          throw new AppError(403, 'CASE_SCOPE_VIOLATION', 'The request case does not own this log.');
        }
        await requireLogEdit(context.client, context.auth, current, 'delete');
        if (current.deleted) throw new AppError(410, 'DELETED', 'The log is already deleted.');
        if (Number(current.current_revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The log changed after the delete preview.', { current: logPayload(current) });
        }
        await consumeConfirmation({
          context, confirmationId: body.confirmationId, action: 'delete_log', targetType: 'work_log',
          targetId: params.logId, targetOperationId: body.operationId,
          expectedRevision: body.expectedRevision, currentRevision: Number(current.current_revision)
        });
        const appended = await appendLogVersion({
          context, current, action: 'deleted', logDate: current.log_date,
          content: null, deleted: true, reason: body.reason
        });
        return { revision: appended.revision, log: appended.payload };
      }
    });
  });

  app.post('/v1/workspaces/:workspaceId/logs/:logId/restore', async (request) => {
    const body = parseWith(restoreSchema, request.body);
    const params = parseWith(logParamsSchema, request.params);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'restore_log', operationType: 'work_log', targetType: 'work_log', targetId: params.logId,
      lock: (client) => lockLogs(client, requireAuth(request).workspaceId, [params.logId]),
      eventCount: async (client) => {
        const current = await client.query<LogRow>(
          'SELECT * FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
          [requireAuth(request).workspaceId, params.logId]
        );
        const source = await client.query<{ log_date: string; content: string | null }>(`
          SELECT log_date::text AS log_date, content FROM work_log_versions
          WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
        `, [requireAuth(request).workspaceId, params.logId, body.sourceRevision]);
        return current.rows[0] && source.rows[0]?.content !== null && source.rows[0]
          && unchanged(current.rows[0], source.rows[0].log_date, source.rows[0].content) ? 0 : 1;
      },
      handler: async (context) => {
        const current = await getLogForUpdate(context, params.logId);
        await requireLogEdit(context.client, context.auth, current, 'restore');
        await requireLogHistory(context.client, context.auth, params.logId);
        if (Number(current.current_revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The current log changed after the restore preview.', { current: logPayload(current) });
        }
        const sourceResult = await context.client.query<{
          log_date: string; content: string | null; deleted: boolean;
        }>(`
          SELECT log_date::text AS log_date, content, deleted FROM work_log_versions
          WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
        `, [context.auth.workspaceId, params.logId, body.sourceRevision]);
        const source = sourceResult.rows[0];
        if (!source || source.deleted || source.content === null
          || logVersionDigest(source.log_date, source.content) !== body.sourceDigest) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The authoritative source revision or digest is invalid.');
        }
        if (unchanged(current, source.log_date, source.content)) {
          return { changed: false, sourceRevision: body.sourceRevision, log: logPayload(current) };
        }
        if (current.deleted) {
          if (!body.confirmationId) throw new AppError(403, 'CONFIRMATION_REQUIRED', 'Restoring a deleted log requires a new double-check confirmation.');
          await consumeConfirmation({
            context, confirmationId: body.confirmationId, action: 'restore_log', targetType: 'work_log',
            targetId: params.logId, targetOperationId: body.operationId,
            expectedRevision: body.expectedRevision, currentRevision: Number(current.current_revision),
            sourceRevision: body.sourceRevision, sourceDigest: body.sourceDigest
          });
        }
        const appended = await appendLogVersion({
          context, current, action: 'restored', logDate: source.log_date, content: source.content,
          deleted: false, reason: body.reason, sourceRevision: body.sourceRevision, sourceDigest: body.sourceDigest
        });
        return { changed: true, sourceRevision: body.sourceRevision, revision: appended.revision, log: appended.payload };
      }
    });
  });

  app.get('/v1/workspaces/:workspaceId/logs/:logId/versions', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(logParamsSchema, request.params);
    const query = parseWith(z.object({
      portableCaseId: stableIdSchema.optional(),
      pageToken: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50)
    }).strict(), request.query);
    await requireLogHistory(pool, auth, params.logId);
    const limit = query.limit ?? 50;
    const versions = await currentWorkspaceVersion(pool, auth.workspaceId);
    let beforeRevision = Number.MAX_SAFE_INTEGER;
    if (query.pageToken) {
      const token = verifyToken<{
        kind: 'version_page'; workspaceId: string; memberUuid: string; logId: string;
        epoch: number; authzVersion: number; beforeRevision: number;
      }>(config.cursorSecret, query.pageToken, 'version_page');
      if (token.workspaceId !== auth.workspaceId || token.memberUuid !== auth.memberUuid
        || token.logId !== params.logId || token.epoch !== versions.epoch || token.authzVersion !== versions.authzVersion) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The version page token is no longer valid.');
      }
      beforeRevision = token.beforeRevision;
    }
    const current = await getReadableLog(pool, auth.workspaceId, params.logId);
    if (query.portableCaseId !== undefined && current.portable_case_id !== query.portableCaseId) {
      throw new AppError(403, 'CASE_SCOPE_VIOLATION', 'The request case does not own this log history.');
    }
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
    return {
      logId: params.logId,
      currentRevision: Number(current.current_revision),
      currentDeleted: current.deleted,
      versions: page.map((row) => ({
        revision: Number(row.revision), logDate: row.log_date, content: row.content,
        deleted: row.deleted, operatorMemberUuid: row.operator_member_uuid,
        createdAt: row.created_at, sourceRevision: row.source_revision === null ? null : Number(row.source_revision),
        sourceDigest: row.source_digest, reason: row.reason, eventId: row.event_id
      })),
      nextPageToken: rows.rowCount! > limit && last ? signToken(config.cursorSecret, {
        kind: 'version_page', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
        logId: params.logId, ...versions, beforeRevision: Number(last.revision)
      }) : null
    };
  });

  app.get('/v1/workspaces/:workspaceId/logs/deleted', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(z.object({ workspaceId: z.string() }).strict(), request.params);
    const query = parseWith(z.object({
      pageToken: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
      portableCaseId: stableIdSchema.nullable().optional()
    }).strict(), request.query);
    const versions = await currentWorkspaceVersion(pool, auth.workspaceId);
    const limit = query.limit ?? 50;
    let afterId = '';
    if (query.pageToken) {
      const token = verifyToken<{
        kind: 'deleted_page'; workspaceId: string; memberUuid: string; epoch: number; authzVersion: number;
        portableCaseId?: string | null; afterId: string;
      }>(config.cursorSecret, query.pageToken, 'deleted_page');
      if (token.workspaceId !== auth.workspaceId || token.memberUuid !== auth.memberUuid
        || token.epoch !== versions.epoch || token.authzVersion !== versions.authzVersion
        || token.portableCaseId !== query.portableCaseId) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The deleted-log page token is no longer valid.');
      }
      afterId = token.afterId;
    }
    const rows = await pool.query<LogRow>(`
      SELECT * FROM work_logs
      WHERE workspace_id = $1 AND deleted AND log_id > $2
        AND ($3::text IS NULL OR portable_case_id = $3)
      ORDER BY log_id
    `, [params.workspaceId, afterId, query.portableCaseId ?? null]);
    const visible = [];
    for (const row of rows.rows) {
      if (!await canReadResource(pool, auth, {
        portableCaseId: row.portable_case_id, objectType: 'log', objectId: row.log_id
      })) continue;
      try {
        await requireResourceAction(pool, auth, 'view_deleted', {
          portableCaseId: row.portable_case_id, objectType: 'log', objectId: row.log_id
        });
      } catch { continue; }
      visible.push(row);
      if (visible.length > limit) break;
    }
    const page = visible.slice(0, limit);
    const last = page.at(-1);
    return {
      logs: page.map((row) => ({
        logId: row.log_id, portableCaseId: row.portable_case_id, logDate: row.log_date,
        deletionRevision: Number(row.current_revision), deletedAt: row.deleted_at
      })),
      nextPageToken: visible.length > limit && last ? signToken(config.cursorSecret, {
        kind: 'deleted_page', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
        ...versions, portableCaseId: query.portableCaseId, afterId: last.log_id
      }) : null
    };
  });
}

async function getReadableLog(pool: DbPool, workspaceId: string, logId: string): Promise<LogRow> {
  const result = await pool.query<LogRow>('SELECT * FROM work_logs WHERE workspace_id = $1 AND log_id = $2', [workspaceId, logId]);
  if (!result.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Log not found.');
  return result.rows[0];
}
