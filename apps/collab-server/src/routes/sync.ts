import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, type AuthContext } from '../auth.js';
import type { CollabConfig } from '../config.js';
import { manifestDigest, signToken, verifyToken } from '../cursor.js';
import type { DbClient, DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { canReadResource, hasGrant, requireCase } from '../permissions.js';
import { parseWith, stableIdSchema } from '../validation.js';

type Purpose = 'sync' | 'client_report' | 'log_backup';
interface Scope { caseIds: string[] | null; unassignedLogIds: string[] | null }
interface Head { epoch: number; authzVersion: number; watermark: number }
interface Projection {
  objectType: string;
  objectId: string;
  revision: number | null;
  lastSeq: number;
  deleted: boolean;
  payload: Record<string, unknown>;
  versions?: unknown[];
  history?: unknown[];
}
interface EventRow {
  seq: string; event_id: string; transaction_id: string; transaction_index: number;
  transaction_count: number; operation_id: string; object_type: string; object_id: string;
  previous_revision: string | null; new_revision: string | null; action: string;
  actor_member_uuid: string; payload: Record<string, unknown>; committed_at: Date;
}

const workspaceParam = z.object({ workspaceId: z.string() }).strict();
const initialQuerySchema = z.object({
  snapshotId: z.string().uuid().optional(),
  pageToken: z.string().optional(),
  purpose: z.enum(['sync', 'client_report', 'log_backup']).default('sync'),
  caseIds: z.string().optional(),
  unassignedLogIds: z.string().optional(),
  scope: z.string().optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(50)
}).strict();

function ids(value: string | undefined): string[] | null {
  if (value === undefined) return null;
  const parsed = value.length === 0 ? [] : value.split(',');
  if (parsed.some((id) => !id || id.length > 160)) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid ID scope.');
  return [...new Set(parsed)].sort();
}

function parseScope(query: { purpose?: Purpose; caseIds?: string; unassignedLogIds?: string; scope?: string }): Scope {
  let scope: Scope = { caseIds: ids(query.caseIds), unassignedLogIds: ids(query.unassignedLogIds) };
  if (query.scope !== undefined) {
    try {
      const parsed = JSON.parse(query.scope) as { caseIds?: string[]; unassignedLogIds?: string[] };
      scope = {
        caseIds: Array.isArray(parsed.caseIds) ? [...new Set(parsed.caseIds)].sort() : null,
        unassignedLogIds: Array.isArray(parsed.unassignedLogIds) ? [...new Set(parsed.unassignedLogIds)].sort() : null
      };
    } catch {
      throw new AppError(400, 'EXPORT_SCOPE_INVALID', 'scope must be a JSON object containing caseIds or unassignedLogIds.');
    }
  }
  if (query.purpose !== 'sync') {
    const cases = scope.caseIds ?? [];
    const unassigned = scope.unassignedLogIds ?? [];
    if ((cases.length === 0 && unassigned.length === 0) || (cases.length > 0 && unassigned.length > 0)) {
      throw new AppError(400, 'EXPORT_SCOPE_INVALID', 'Exports require an explicit, non-empty caseIds or unassignedLogIds scope.');
    }
    if (query.purpose === 'client_report' && unassigned.length > 0) {
      throw new AppError(400, 'EXPORT_SCOPE_INVALID', 'Unassigned logs are not valid client-report scope.');
    }
  }
  return scope;
}

async function workspaceHead(client: DbPool | DbClient, workspaceId: string): Promise<Head> {
  const result = await client.query<{ epoch: string; authz_version: string; durable_seq: string }>(`
    SELECT w.epoch, w.authz_version, h.durable_seq
    FROM workspaces w JOIN workspace_heads h ON h.workspace_id = w.workspace_id
    WHERE w.workspace_id = $1
  `, [workspaceId]);
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
  return { epoch: Number(row.epoch), authzVersion: Number(row.authz_version), watermark: Number(row.durable_seq) };
}

async function validateExportScope(
  client: DbPool | DbClient,
  auth: AuthContext,
  purpose: Purpose,
  scope: Scope
): Promise<void> {
  if (purpose === 'sync') return;
  for (const caseId of scope.caseIds ?? []) {
    await requireCase(client, auth, caseId, 'read');
    await requireCase(client, auth, caseId, purpose === 'client_report' ? 'client_export' : 'log_backup');
  }
  for (const logId of scope.unassignedLogIds ?? []) {
    const result = await client.query<{ portable_case_id: string | null }>(
      'SELECT portable_case_id FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
      [auth.workspaceId, logId]
    );
    if (!result.rows[0] || result.rows[0].portable_case_id !== null
      || !await hasGrant(client, auth, 'log_backup', { portableCaseId: null, objectType: 'log', objectId: logId })) {
      throw new AppError(403, 'FORBIDDEN', 'An unassigned log is missing or is not authorized for backup.');
    }
  }
}

async function visibleResource(
  client: DbPool | DbClient,
  auth: AuthContext,
  objectType: string,
  objectId: string,
  payload: Record<string, unknown>
): Promise<boolean> {
  const portableCaseId = typeof payload.portableCaseId === 'string' ? payload.portableCaseId : null;
  return canReadResource(client, auth, {
    portableCaseId,
    ...(objectType === 'work_log' ? { objectType: 'log' as const, objectId } : {}),
    ...(objectType === 'team_todo' ? { objectType: 'todo' as const, objectId } : {})
  });
}

async function canBackupLog(
  client: DbPool | DbClient,
  auth: AuthContext,
  logId: string,
  payload: Record<string, unknown>
): Promise<boolean> {
  const portableCaseId = typeof payload.portableCaseId === 'string' ? payload.portableCaseId : null;
  const resource = { portableCaseId, objectType: 'log' as const, objectId: logId };
  for (const action of ['read', 'log_backup', 'history', 'view_deleted'] as const) {
    if (!await hasGrant(client, auth, action, resource)) return false;
  }
  return true;
}

function inScope(entry: Projection, purpose: Purpose, scope: Scope): boolean {
  if (purpose === 'sync') return true;
  if (entry.objectType !== 'work_log') return false;
  const caseId = typeof entry.payload.portableCaseId === 'string' ? entry.payload.portableCaseId : null;
  if (scope.caseIds) return caseId !== null && scope.caseIds.includes(caseId) && (purpose !== 'client_report' || !entry.deleted);
  return scope.unassignedLogIds?.includes(entry.objectId) ?? false;
}

async function loadProjections(
  client: DbPool | DbClient,
  auth: AuthContext,
  head: Head,
  purpose: Purpose,
  scope: Scope
): Promise<Projection[]> {
  await validateExportScope(client, auth, purpose, scope);
  const result = await client.query<EventRow>(`
    SELECT * FROM (
      SELECT e.*, row_number() OVER (PARTITION BY e.object_type, e.object_id ORDER BY e.seq DESC) AS position
      FROM collab_events e
      WHERE e.workspace_id = $1 AND e.seq <= $2
        AND e.object_type IN ('work_log', 'team_todo', 'daily_batch', 'daily_item')
    ) latest WHERE position = 1
    ORDER BY object_type, object_id
  `, [auth.workspaceId, head.watermark]);
  const projections: Projection[] = [];
  for (const row of result.rows) {
    if (purpose === 'log_backup') {
      if (row.object_type !== 'work_log'
        || !await canBackupLog(client, auth, row.object_id, row.payload)) continue;
    } else if (!await visibleResource(client, auth, row.object_type, row.object_id, row.payload)) {
      continue;
    }
    const entry: Projection = {
      objectType: row.object_type,
      objectId: row.object_id,
      revision: row.new_revision === null ? null : Number(row.new_revision),
      lastSeq: Number(row.seq),
      deleted: row.object_type === 'work_log' && row.payload.deleted === true,
      payload: { ...row.payload, lastSeq: Number(row.seq) }
    };
    if (!inScope(entry, purpose, scope)) continue;
    if (purpose === 'client_report') {
      entry.payload = {
        logId: row.object_id,
        logDate: row.payload.logDate,
        content: row.payload.content,
        clientVisible: row.payload.clientVisible !== false
      };
    } else if (purpose === 'log_backup' && row.object_type === 'work_log') {
      const versions = await client.query<{ revision: string; eventId: string }>(`
        SELECT v.revision, v.log_date::text AS "logDate", v.content, v.deleted,
          v.author_member_uuid AS "authorMemberUuid", v.operator_member_uuid AS "operatorMemberUuid",
          v.source_revision AS "sourceRevision", v.source_digest AS "sourceDigest",
          v.reason, v.event_id AS "eventId", e.seq AS "sequence", v.created_at AS "createdAt"
        FROM work_log_versions v
        JOIN collab_events e ON e.workspace_id = v.workspace_id AND e.event_id = v.event_id
        WHERE v.workspace_id = $1 AND v.log_id = $2 AND e.seq <= $3
          AND e.object_type = 'work_log' AND e.object_id = $2
        ORDER BY v.revision
      `, [auth.workspaceId, row.object_id, head.watermark]);
      const chainComplete = entry.revision !== null
        && versions.rows.length === entry.revision
        && versions.rows.every((version, index) => Number(version.revision) === index + 1)
        && versions.rows.at(-1)?.eventId === row.event_id;
      // A backup is all-or-nothing per log. Never emit a partial chain whose
      // missing revisions could be mistaken for a complete authoritative copy.
      if (!chainComplete) continue;
      entry.versions = versions.rows;
    }
    if (purpose === 'sync' && row.object_type === 'team_todo') {
      const history = await client.query(`
        SELECT seq, event_id AS "eventId", operation_id AS "operationId", action,
          payload, actor_member_uuid AS "actorMemberUuid", committed_at AS "committedAt"
        FROM collab_events
        WHERE workspace_id = $1 AND object_type = 'team_todo' AND object_id = $2 AND seq <= $3
        ORDER BY seq
      `, [auth.workspaceId, row.object_id, head.watermark]);
      entry.history = history.rows;
    }
    projections.push(entry);
  }
  return projections;
}

function assertSnapshotIdentity(
  auth: AuthContext,
  head: Head,
  snapshot: { member_uuid: string; epoch: string; authz_version: string; expires_at: Date }
): void {
  if (snapshot.member_uuid !== auth.memberUuid) throw new AppError(403, 'FORBIDDEN', 'Snapshot belongs to another member.');
  if (Number(snapshot.epoch) !== head.epoch || Number(snapshot.authz_version) !== head.authzVersion
    || snapshot.expires_at.getTime() <= Date.now()) {
    throw new AppError(410, 'SNAPSHOT_EXPIRED', 'The snapshot expired or its authorization version changed; rebuild it.');
  }
}

export function registerSyncRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.get('/v1/workspaces/:workspaceId/snapshot', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const query = parseWith(initialQuerySchema, request.query);
    const head = await workspaceHead(pool, auth.workspaceId);
    let snapshotId: string;
    let purpose: Purpose;
    let scope: Scope;
    let manifest: Projection[];
    let digest: string;
    let offset = 0;
    let pageSize = query.pageSize ?? 50;
    if (query.snapshotId || query.pageToken) {
      if (!query.snapshotId || !query.pageToken) throw new AppError(400, 'VALIDATION_ERROR', 'snapshotId and pageToken are required together.');
      snapshotId = query.snapshotId;
      const stored = await pool.query<{
        member_uuid: string; epoch: string; authz_version: string; expires_at: Date;
        purpose: Purpose; scope: Scope; manifest: Projection[]; manifest_digest: string;
      }>(`SELECT member_uuid, epoch, authz_version, expires_at, purpose, scope, manifest, manifest_digest
          FROM sync_snapshots WHERE workspace_id = $1 AND snapshot_id = $2`, [auth.workspaceId, snapshotId]);
      const snapshot = stored.rows[0];
      if (!snapshot) throw new AppError(404, 'NOT_FOUND', 'Snapshot not found.');
      assertSnapshotIdentity(auth, head, snapshot);
      if (Object.hasOwn((request.query as Record<string, unknown>), 'purpose') && query.purpose !== snapshot.purpose) {
        throw new AppError(410, 'SNAPSHOT_EXPIRED', 'A snapshot page cannot be switched to another purpose.');
      }
      if (query.scope !== undefined || query.caseIds !== undefined || query.unassignedLogIds !== undefined) {
        throw new AppError(410, 'SNAPSHOT_EXPIRED', 'A snapshot page cannot change its original scope.');
      }
      const token = verifyToken<{
        kind: 'snapshot_page'; workspaceId: string; memberUuid: string; snapshotId: string;
        epoch: number; authzVersion: number; offset: number; pageSize: number;
      }>(config.cursorSecret, query.pageToken, 'snapshot_page');
      if (token.workspaceId !== auth.workspaceId || token.memberUuid !== auth.memberUuid
        || token.snapshotId !== snapshotId || token.epoch !== head.epoch || token.authzVersion !== head.authzVersion) {
        throw new AppError(410, 'SNAPSHOT_EXPIRED', 'The snapshot page token is invalid for this identity.');
      }
      await validateExportScope(pool, auth, snapshot.purpose, snapshot.scope);
      purpose = snapshot.purpose;
      scope = snapshot.scope;
      manifest = snapshot.manifest;
      digest = snapshot.manifest_digest;
      offset = token.offset;
      pageSize = token.pageSize;
    } else {
      purpose = query.purpose ?? 'sync';
      scope = parseScope(query);
      manifest = await loadProjections(pool, auth, head, purpose, scope);
      digest = manifestDigest(manifest);
      snapshotId = randomUUID();
      await pool.query(`
        INSERT INTO sync_snapshots(
          workspace_id, snapshot_id, member_uuid, epoch, authz_version,
          watermark, purpose, scope, manifest, manifest_digest, expires_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,now() + ($11::text || ' milliseconds')::interval)
      `, [auth.workspaceId, snapshotId, auth.memberUuid, head.epoch, head.authzVersion,
        head.watermark, purpose, JSON.stringify(scope), JSON.stringify(manifest), digest, String(config.snapshotTtlMs)]);
    }
    const items = manifest.slice(offset, offset + pageSize);
    const nextOffset = offset + items.length;
    const nextPageToken = nextOffset < manifest.length ? signToken(config.cursorSecret, {
      kind: 'snapshot_page', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
      snapshotId, epoch: head.epoch, authzVersion: head.authzVersion, offset: nextOffset, pageSize
    }) : null;
    return {
      workspaceId: auth.workspaceId,
      snapshotId, epoch: head.epoch, authzVersion: head.authzVersion,
      watermark: head.watermark, purpose, scope,
      resumeCursor: signToken(config.cursorSecret, {
        kind: 'event_cursor', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
        epoch: head.epoch, authzVersion: head.authzVersion, afterSeq: head.watermark
      }),
      total: manifest.length, manifestDigest: digest,
      counts: {
        total: manifest.length,
        deleted: manifest.filter((entry) => entry.deleted).length,
        logs: manifest.filter((entry) => entry.objectType === 'work_log').length,
        todos: manifest.filter((entry) => entry.objectType === 'team_todo').length
      },
      items, offset, pageSize, nextPageToken
    };
  });

  app.get('/v1/workspaces/:workspaceId/snapshot/:snapshotId/verify', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(workspaceParam.extend({ snapshotId: z.string().uuid() }).strict(), request.params);
    const head = await workspaceHead(pool, auth.workspaceId);
    const stored = await pool.query<{
      member_uuid: string; epoch: string; authz_version: string; expires_at: Date;
      watermark: string; purpose: Purpose; scope: Scope; manifest: Projection[]; manifest_digest: string;
    }>(`SELECT member_uuid, epoch, authz_version, expires_at, watermark, purpose, scope, manifest, manifest_digest
        FROM sync_snapshots WHERE workspace_id = $1 AND snapshot_id = $2`, [auth.workspaceId, params.snapshotId]);
    const snapshot = stored.rows[0];
    if (!snapshot) throw new AppError(404, 'NOT_FOUND', 'Snapshot not found.');
    assertSnapshotIdentity(auth, head, snapshot);
    const fixedHead = { ...head, watermark: Number(snapshot.watermark) };
    const rebuilt = await loadProjections(pool, auth, fixedHead, snapshot.purpose, snapshot.scope);
    const digest = manifestDigest(rebuilt);
    if (digest !== snapshot.manifest_digest || digest !== manifestDigest(snapshot.manifest)) {
      throw new AppError(409, 'SNAPSHOT_INTEGRITY_ERROR', 'Snapshot manifest verification failed; do not publish or apply it.');
    }
    return {
      valid: true, snapshotId: params.snapshotId, purpose: snapshot.purpose, scope: snapshot.scope,
      watermark: fixedHead.watermark, manifestDigest: digest, total: rebuilt.length
    };
  });

  app.get('/v1/workspaces/:workspaceId/events', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const query = parseWith(z.object({
      after: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(200)
    }).strict(), request.query);
    const head = await workspaceHead(pool, auth.workspaceId);
    const limit = query.limit ?? 200;
    let afterSeq = 0;
    if (!query.after) {
      throw new AppError(400, 'CURSOR_REQUIRED',
        'Incremental events require the resumeCursor from an authorized snapshot; initialize with a snapshot first.');
    }
    if (query.after) {
      const cursor = verifyToken<{
        kind: 'event_cursor'; workspaceId: string; memberUuid: string;
        epoch: number; authzVersion: number; afterSeq: number;
      }>(config.cursorSecret, query.after, 'event_cursor');
      if (cursor.workspaceId !== auth.workspaceId || cursor.memberUuid !== auth.memberUuid
        || cursor.epoch !== head.epoch || cursor.authzVersion !== head.authzVersion) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The cursor identity, epoch, or authorization version is stale.');
      }
      afterSeq = cursor.afterSeq;
    }
    if (afterSeq > head.watermark) throw new AppError(410, 'CURSOR_EXPIRED', 'The cursor is beyond the confirmed watermark.');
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
    const events: unknown[] = [];
    let scannedThrough = afterSeq;
    for (const group of groups) {
      const visibleRows: EventRow[] = [];
      for (const row of group) {
        let visible = false;
        if (row.object_type === 'confirmation' || row.object_type === 'daily_confirmation') {
          visible = row.actor_member_uuid === auth.memberUuid;
        } else {
          visible = await visibleResource(pool, auth, row.object_type, row.object_id, row.payload);
        }
        if (visible) visibleRows.push(row);
      }
      // 无权限事务始终可以越过；达到 limit 后遇到下一笔可见事务则停在其前面。
      if (!visibleRows.length) {
        scannedThrough = Number(group.at(-1)!.seq);
        continue;
      }
      if (events.length >= limit || (events.length > 0 && events.length + visibleRows.length > limit)) break;
      // 单笔超大事务允许整笔超过 limit，但绝不拆半笔事务。
      for (const [visibleIndex, row] of visibleRows.entries()) events.push({
        seq: Number(row.seq), eventId: row.event_id, transactionId: row.transaction_id,
        transactionIndex: row.transaction_index, transactionCount: row.transaction_count,
        transactionLastSeq: Number(group.at(-1)!.seq),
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
      fromCursor, nextCursor, afterSeq, nextAfterSeq: scannedThrough,
      watermark: head.watermark, hasMore: scannedThrough < head.watermark, events
    };
  });
}
