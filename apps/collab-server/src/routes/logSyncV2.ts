import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { WorkLogV2Event, WorkLogV2SnapshotItem, WorkLogPurposeV2 } from '@litigation/shared';
import {
  WORK_LOG_PROTOCOL_VERSION_V2, WORK_LOG_SNAPSHOT_MAX_PAGE_SIZE, WORK_LOG_SNAPSHOT_PAGE_SIZE
} from '@litigation/shared';
import { requireAuth } from '../auth.js';
import type { CollabConfig } from '../config.js';
import { manifestDigest, signToken, verifyToken } from '../cursor.js';
import type { DbClient, DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { requireFeatureFlag } from '../features.js';
import { logVersionDigest } from '../fingerprint.js';
import { authorizeLog, type LogPolicyRow, type PolicyLogRow } from '../logPolicy.js';
import { toV2LogPayload } from '../logProjectionV2.js';
import { recordAccessAudit } from '../accessAudit.js';
import { parseWith, sha256Schema, stableIdSchema } from '../validation.js';

const workspaceParam = z.object({ workspaceId: z.string().min(1).max(120) }).strict();

const snapshotQuerySchema = z.object({
  purpose: z.enum(['sync', 'client_report', 'log_backup']).default('sync'),
  portableCaseId: stableIdSchema.optional(),
  snapshotId: z.string().uuid().optional(),
  pageToken: z.string().optional(),
  pageSize: z.coerce.number().int().min(1).max(WORK_LOG_SNAPSHOT_MAX_PAGE_SIZE).default(WORK_LOG_SNAPSHOT_PAGE_SIZE)
}).strict();

interface SnapshotScope {
  kind: 'personal_sync' | 'client_report' | 'log_backup';
  deviceId: string;
  portableCaseId?: string;
}

interface SnapshotRow {
  workspace_id: string;
  snapshot_id: string;
  member_uuid: string;
  epoch: string;
  authz_version: string;
  watermark: string;
  purpose: WorkLogPurposeV2;
  scope: SnapshotScope;
  manifest: WorkLogV2SnapshotItem[];
  manifest_digest: string;
  expires_at: Date;
  device_id: string | null;
  server_instance_id: string | null;
  scope_digest: string | null;
  resume_cursor: string | null;
  protocol_version: number;
}

interface EventRow {
  seq: string; event_id: string; transaction_id: string; transaction_index: number;
  transaction_count: number; operation_id: string; object_type: string; object_id: string;
  previous_revision: string | null; new_revision: string | null; action: string;
  actor_member_uuid: string; payload: Record<string, unknown>; committed_at: Date;
}

async function workspaceHead(client: DbPool | DbClient, workspaceId: string): Promise<{
  epoch: number; authzVersion: number; watermark: number; headSeq: number;
}> {
  const result = await client.query<{ epoch: string; authz_version: string; head_seq: string; durable_seq: string }>(`
    SELECT w.epoch, w.authz_version, h.head_seq, h.durable_seq
    FROM workspaces w JOIN workspace_heads h ON h.workspace_id = w.workspace_id
    WHERE w.workspace_id = $1
  `, [workspaceId]);
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
  return {
    epoch: Number(row.epoch), authzVersion: Number(row.authz_version),
    watermark: Number(row.durable_seq), headSeq: Number(row.head_seq)
  };
}

async function loadPersonalLogs(
  client: DbPool | DbClient,
  workspaceId: string,
  watermark: number,
  portableCaseId?: string
): Promise<Array<{ log: PolicyLogRow; policy: LogPolicyRow }>> {
  const logs = await client.query<PolicyLogRow>(`
    SELECT l.* FROM work_logs l
    JOIN LATERAL (
      SELECT audience FROM log_policy_versions p
      WHERE p.workspace_id = l.workspace_id AND p.log_id = l.log_id
      ORDER BY p.revision DESC LIMIT 1
    ) p ON true
    WHERE l.workspace_id = $1 AND l.last_seq <= $2 AND p.audience = 'personal'
      AND ($3::text IS NULL OR l.portable_case_id = $3)
    ORDER BY l.portable_case_id NULLS FIRST, l.log_date, l.log_id
  `, [workspaceId, watermark, portableCaseId ?? null]);
  const result: Array<{ log: PolicyLogRow; policy: LogPolicyRow }> = [];
  for (const log of logs.rows) {
    const policyRow = await client.query<LogPolicyRow>(`
      SELECT * FROM log_policy_versions
      WHERE workspace_id = $1 AND log_id = $2 AND revision <= $3
      ORDER BY revision DESC LIMIT 1
    `, [workspaceId, log.log_id, Number(log.current_revision)]);
    if (policyRow.rows[0]) result.push({ log, policy: policyRow.rows[0] });
  }
  return result;
}

async function probeSnapshotPermission(input: {
  pool: DbPool;
  auth: ReturnType<typeof requireAuth>;
  purpose: WorkLogPurposeV2;
  scope: SnapshotScope;
}): Promise<void> {
  const action = input.purpose === 'client_report' ? 'client_export'
    : input.purpose === 'log_backup' ? 'log_backup' : 'audit_read';
  const result = await authorizeLog({
    client: input.pool, auth: input.auth, action,
    resource: { portableCaseId: input.scope.portableCaseId ?? null }, purpose: input.purpose
  });
  if (!result.allow) {
    const status = result.reasonCode === 'FEATURE_DISABLED' ? 403 : 410;
    throw new AppError(status,
      result.reasonCode === 'FEATURE_DISABLED' ? 'FEATURE_DISABLED'
        : result.reasonCode === 'SCOPE_REQUIRED' ? 'EXPORT_SCOPE_INVALID' : 'SNAPSHOT_EXPIRED',
      'The current session or authorization no longer allows this snapshot.', { reason: result.reasonCode });
  }
}

async function buildSnapshot(
  pool: DbPool,
  auth: ReturnType<typeof requireAuth>,
  purpose: WorkLogPurposeV2,
  scope: SnapshotScope,
  watermark: number
): Promise<WorkLogV2SnapshotItem[]> {
  const rows = await loadPersonalLogs(pool, auth.workspaceId, watermark, scope.portableCaseId);
  const items: WorkLogV2SnapshotItem[] = [];
  for (const { log, policy } of rows) {
    if (purpose === 'client_report') {
      if (log.deleted) continue;
      const check = await authorizeLog({ client: pool, auth, action: 'client_export', resource: { logId: log.log_id, portableCaseId: log.portable_case_id } });
      if (!check.allow) continue;
      items.push({
        objectType: 'work_log', objectId: log.log_id, revision: Number(log.current_revision),
        lastSeq: Number(log.last_seq), deleted: false,
        payload: {
          ...toV2LogPayload(log, policy),
          content: log.content,
          clientVisible: true
        }
      });
      continue;
    }
    if (purpose === 'log_backup') {
      const backup = await authorizeLog({ client: pool, auth, action: 'log_backup', resource: { logId: log.log_id, portableCaseId: log.portable_case_id } });
      if (!backup.allow) continue;
      const history = await authorizeLog({ client: pool, auth, action: 'history', resource: { logId: log.log_id, portableCaseId: log.portable_case_id } });
      if (!history.allow) continue;
      const viewDeleted = await authorizeLog({ client: pool, auth, action: 'view_deleted', resource: { logId: log.log_id, portableCaseId: log.portable_case_id } });
      if (!viewDeleted.allow) continue;
      const versions = await pool.query<{
        revision: string; log_date: string; content: string | null; deleted: boolean;
        author_member_uuid: string; operator_member_uuid: string; source_revision: string | null;
        source_digest: string | null; reason: string | null; event_id: string; created_at: Date;
      }>(`
        SELECT v.revision, v.log_date::text AS log_date, v.content, v.deleted,
          v.author_member_uuid, v.operator_member_uuid, v.source_revision, v.source_digest, v.reason, v.event_id, v.created_at
        FROM work_log_versions v
        JOIN collab_events e ON e.workspace_id = v.workspace_id AND e.event_id = v.event_id
        WHERE v.workspace_id = $1 AND v.log_id = $2 AND e.seq <= $3
        ORDER BY v.revision
      `, [auth.workspaceId, log.log_id, watermark]);
      const chainComplete = versions.rows.length === Number(log.current_revision)
        && versions.rows.every((version, index) => Number(version.revision) === index + 1);
      if (!chainComplete) continue;
      items.push({
        objectType: 'work_log', objectId: log.log_id, revision: Number(log.current_revision),
        lastSeq: Number(log.last_seq), deleted: log.deleted,
        payload: toV2LogPayload(log, policy),
        versions: versions.rows.map((v) => ({
          revision: Number(v.revision), logDate: v.log_date, content: v.deleted ? null : v.content,
          deleted: v.deleted, authorMemberUuid: v.author_member_uuid,
          operatorMemberUuid: v.operator_member_uuid,
          sourceRevision: v.source_revision === null ? null : Number(v.source_revision),
          sourceDigest: v.source_digest, reason: v.reason, eventId: v.event_id, createdAt: v.created_at,
          ...(v.deleted ? {} : { digest: logVersionDigest(v.log_date, v.content ?? '') })
        }))
      });
      continue;
    }
    // sync：当前投影（含删除标记，绝不含被删正文）
    if (log.deleted) {
      const deletedRead = await authorizeLog({ client: pool, auth, action: 'view_deleted', resource: { logId: log.log_id, portableCaseId: log.portable_case_id } });
      if (!deletedRead.allow) continue;
    } else {
      const read = await authorizeLog({ client: pool, auth, action: 'read', resource: { logId: log.log_id, portableCaseId: log.portable_case_id } });
      if (!read.allow) continue;
    }
    items.push({
      objectType: 'work_log', objectId: log.log_id, revision: Number(log.current_revision),
      lastSeq: Number(log.last_seq), deleted: log.deleted,
      payload: toV2LogPayload(log, policy)
    });
  }
  return items;
}

function snapshotResumeCursor(config: CollabConfig, auth: ReturnType<typeof requireAuth>, epoch: number, authzVersion: number, afterSeq: number) {
  return signToken(config.cursorSecret, {
    kind: 'event_cursor', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
    deviceId: auth.deviceId ?? '', serverInstanceId: config.serverInstanceId,
    epoch, authzVersion, afterSeq, protocolVersion: 2
  });
}

function assertSnapshotBound(input: {
  row: SnapshotRow;
  config: CollabConfig;
  auth: ReturnType<typeof requireAuth>;
  head: { epoch: number; authzVersion: number };
}): void {
  const { row, config, auth, head } = input;
  if (row.member_uuid !== auth.memberUuid || row.device_id !== auth.deviceId) {
    throw new AppError(403, 'FORBIDDEN', 'Snapshot belongs to another member or device.');
  }
  if (row.protocol_version !== 2 || row.server_instance_id !== config.serverInstanceId) {
    throw new AppError(410, 'SNAPSHOT_EXPIRED', 'The snapshot belongs to another protocol or server instance; rebuild it.');
  }
  if (Number(row.epoch) !== head.epoch || Number(row.authz_version) !== head.authzVersion
    || row.expires_at.getTime() <= Date.now()) {
    throw new AppError(410, 'SNAPSHOT_EXPIRED', 'The snapshot expired or its authorization version changed; rebuild it.');
  }
}

function snapshotResponse(
  input: { config: CollabConfig; auth: ReturnType<typeof requireAuth>; row: SnapshotRow; offset: number; pageSize: number }
) {
  const { config, auth, row, offset, pageSize } = input;
  const manifest = row.manifest;
  const items = manifest.slice(offset, offset + pageSize);
  const nextOffset = offset + items.length;
  const nextPageToken = nextOffset < manifest.length ? signToken(config.cursorSecret, {
    kind: 'snapshot_page', protocolVersion: 2, workspaceId: auth.workspaceId,
    memberUuid: auth.memberUuid, deviceId: auth.deviceId ?? '', snapshotId: row.snapshot_id,
    epoch: Number(row.epoch), authzVersion: Number(row.authz_version), offset: nextOffset,
    pageSize, manifestDigest: row.manifest_digest
  }) : null;
  return {
    workspaceId: auth.workspaceId,
    serverInstanceId: config.serverInstanceId,
    protocolVersion: 2,
    snapshotId: row.snapshot_id,
    purpose: row.purpose,
    epoch: Number(row.epoch),
    authzVersion: Number(row.authz_version),
    watermark: Number(row.watermark),
    manifestDigest: row.manifest_digest,
    totalCount: manifest.length,
    resumeCursor: row.resume_cursor ?? snapshotResumeCursor(config, auth, Number(row.epoch), Number(row.authz_version), Number(row.watermark)),
    offset, pageSize,
    items,
    nextPageToken
  };
}

function eventPayloadFor(row: EventRow, policy: LogPolicyRow | undefined, seq: number) {
  const payload = row.payload as Record<string, unknown>;
  const deleted = row.action === 'deleted';
  return {
    logId: row.object_id,
    portableCaseId: typeof payload.portableCaseId === 'string' ? payload.portableCaseId : '',
    caseName: typeof payload.caseName === 'string' ? payload.caseName : null,
    caseNumber: typeof payload.caseNumber === 'string' ? payload.caseNumber : null,
    logDate: typeof payload.logDate === 'string' ? payload.logDate : '',
    content: deleted ? null : (typeof payload.content === 'string' ? payload.content : null),
    authorMemberUuid: typeof payload.authorMemberUuid === 'string' ? payload.authorMemberUuid : row.actor_member_uuid,
    revision: Number(row.new_revision ?? 0),
    deleted,
    audience: (policy?.audience ?? 'personal') as 'personal' | 'team' | 'channel',
    clientVisible: policy?.client_visible === true,
    lastSeq: seq
  };
}

export function registerLogSyncRoutesV2(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.get('/v2/workspaces/:workspaceId/snapshot', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const query = parseWith(snapshotQuerySchema, request.query);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const head = await workspaceHead(pool, auth.workspaceId);
    if (query.snapshotId || query.pageToken) {
      if (!query.snapshotId || !query.pageToken) {
        throw new AppError(400, 'VALIDATION_ERROR', 'snapshotId and pageToken are required together.');
      }
      const stored = await pool.query<SnapshotRow>(
        `SELECT * FROM sync_snapshots WHERE workspace_id = $1 AND snapshot_id = $2`,
        [auth.workspaceId, query.snapshotId]
      );
      const row = stored.rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Snapshot not found.');
      assertSnapshotBound({ row, config, auth, head });
      if (query.purpose !== row.purpose) {
        throw new AppError(410, 'SNAPSHOT_EXPIRED', 'A snapshot page cannot be switched to another purpose.');
      }
      const token = verifyToken<{
        kind: 'snapshot_page'; protocolVersion: number; workspaceId: string; memberUuid: string;
        deviceId: string; snapshotId: string; epoch: number; authzVersion: number;
        offset: number; pageSize: number; manifestDigest: string;
      }>(config.cursorSecret, query.pageToken, 'snapshot_page');
      if (token.protocolVersion !== 2 || token.workspaceId !== auth.workspaceId
        || token.memberUuid !== auth.memberUuid || token.deviceId !== auth.deviceId
        || token.snapshotId !== row.snapshot_id || token.epoch !== Number(row.epoch)
        || token.authzVersion !== Number(row.authz_version) || token.manifestDigest !== row.manifest_digest) {
        throw new AppError(410, 'SNAPSHOT_EXPIRED', 'The snapshot page token is invalid for this identity or snapshot.');
      }
      // 每一页都重新核验当前权限；失权立即中止且不返回残余条目。
      await probeSnapshotPermission({ pool, auth, purpose: row.purpose, scope: row.scope });
      return snapshotResponse({ config, auth, row, offset: token.offset, pageSize: token.pageSize });
    }

    const purpose: WorkLogPurposeV2 = query.purpose ?? 'sync';
    if (purpose !== 'sync') {
      if (!query.portableCaseId) {
        throw new AppError(400, 'EXPORT_SCOPE_INVALID', 'A single verified portableCaseId is required for this snapshot purpose.');
      }
    }
    const scope: SnapshotScope = {
      kind: purpose === 'sync' ? 'personal_sync' : purpose === 'client_report' ? 'client_report' : 'log_backup',
      deviceId: auth.deviceId ?? '',
      ...(query.portableCaseId ? { portableCaseId: query.portableCaseId } : {})
    };
    await probeSnapshotPermission({ pool, auth, purpose, scope });
    // 一致性读视图：快照固定在 H（durable_seq）。
    const manifest = await buildSnapshot(pool, auth, purpose, scope, head.watermark);
    if (purpose === 'client_report' && manifest.length === 0) {
      throw new AppError(403, 'FORBIDDEN', 'No log in scope is approved for client delivery.', {
        reason: 'CLIENT_VISIBLE_REQUIRED'
      });
    }
    const digest = manifestDigest(manifest);
    const snapshotId = randomUUID();
    const resumeCursor = snapshotResumeCursor(config, auth, head.epoch, head.authzVersion, head.watermark);
    const inserted = await pool.query<SnapshotRow>(`
      INSERT INTO sync_snapshots(
        workspace_id, snapshot_id, member_uuid, epoch, authz_version, watermark, purpose, scope,
        manifest, manifest_digest, expires_at, device_id, server_instance_id, scope_digest,
        resume_cursor, protocol_version
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,now() + ($11::text || ' milliseconds')::interval,
        $12,$13,$14,$15,2)
      RETURNING *
    `, [
      auth.workspaceId, snapshotId, auth.memberUuid, head.epoch, head.authzVersion, head.watermark,
      purpose, JSON.stringify(scope), JSON.stringify(manifest), digest, String(config.snapshotTtlMs),
      auth.deviceId ?? '', config.serverInstanceId, digest, resumeCursor
    ]);
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.snapshot.create', result: 'allow',
      reasonCode: 'OK', purpose, objectType: 'snapshot', objectId: snapshotId,
      visibleCount: manifest.length, policyVersionBefore: head.authzVersion,
      metadata: { counts: { visible: manifest.length, total: manifest.length }, fromSeq: head.watermark }
    });
    return snapshotResponse({
      config, auth, row: inserted.rows[0]!, offset: 0, pageSize: query.pageSize ?? WORK_LOG_SNAPSHOT_PAGE_SIZE
    });
  });

  app.get('/v2/workspaces/:workspaceId/snapshot/:snapshotId/verify', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(z.object({ workspaceId: z.string().min(1).max(120), snapshotId: z.string().uuid() }).strict(), request.params);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const head = await workspaceHead(pool, auth.workspaceId);
    const stored = await pool.query<SnapshotRow>(
      'SELECT * FROM sync_snapshots WHERE workspace_id = $1 AND snapshot_id = $2',
      [auth.workspaceId, params.snapshotId]
    );
    const row = stored.rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Snapshot not found.');
    assertSnapshotBound({ row, config, auth, head });
    await probeSnapshotPermission({ pool, auth, purpose: row.purpose, scope: row.scope });
    const fixed = await workspaceHead(pool, auth.workspaceId);
    const rebuilt = await buildSnapshot(pool, auth, row.purpose, row.scope, Number(row.watermark));
    const digest = manifestDigest(rebuilt);
    if (digest !== row.manifest_digest || digest !== manifestDigest(row.manifest)) {
      throw new AppError(409, 'SNAPSHOT_INTEGRITY_ERROR', 'Snapshot manifest verification failed; do not publish or apply it.');
    }
    void fixed;
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.snapshot.verify', result: 'allow',
      reasonCode: 'OK', purpose: row.purpose, objectType: 'snapshot', objectId: row.snapshot_id,
      visibleCount: rebuilt.length, policyVersionBefore: Number(row.authz_version)
    });
    return {
      valid: true, snapshotId: params.snapshotId, purpose: row.purpose, scope: row.scope,
      watermark: Number(row.watermark), manifestDigest: digest, totalCount: rebuilt.length
    };
  });

  app.get('/v2/workspaces/:workspaceId/events', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const query = parseWith(z.object({
      after: z.string().min(1),
      limit: z.coerce.number().int().min(1).max(500).default(200)
    }).strict(), request.query);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const head = await workspaceHead(pool, auth.workspaceId);
    const cursor = verifyToken<{
      kind: 'event_cursor'; protocolVersion: number; workspaceId: string; memberUuid: string;
      deviceId: string; serverInstanceId: string; epoch: number; authzVersion: number; afterSeq: number;
    }>(config.cursorSecret, query.after, 'event_cursor');
    if (cursor.protocolVersion !== 2 || cursor.workspaceId !== auth.workspaceId
      || cursor.memberUuid !== auth.memberUuid || cursor.deviceId !== auth.deviceId
      || cursor.serverInstanceId !== config.serverInstanceId
      || cursor.epoch !== head.epoch || cursor.authzVersion !== head.authzVersion) {
      throw new AppError(410, 'CURSOR_EXPIRED', 'The cursor identity, device, epoch, or authorization version is stale.');
    }
    if (cursor.afterSeq > head.watermark) {
      throw new AppError(410, 'CURSOR_EXPIRED', 'The cursor is beyond the confirmed watermark.');
    }
    const probe = await authorizeLog({ client: pool, auth, action: 'audit_read', resource: {}, purpose: 'sync' });
    if (!probe.allow) {
      const code = probe.reasonCode === 'FEATURE_DISABLED' ? 'FEATURE_DISABLED' : 'CURSOR_EXPIRED';
      throw new AppError(probe.reasonCode === 'FEATURE_DISABLED' ? 403 : 410, code,
        'The current session no longer authorizes incremental sync.', { reason: probe.reasonCode });
    }
    const limit = query.limit ?? 200;
    const maxScan = Math.max(limit * 8, 2000);
    const events: WorkLogV2Event[] = [];
    let scannedThrough = cursor.afterSeq;
    let scannedCount = 0;
    let done = false;
    outer:
    for (let round = 0; round < 200 && !done; round += 1) {
      const chunk = await pool.query<EventRow>(`
        SELECT seq, event_id, transaction_id, transaction_index, transaction_count,
          operation_id, object_type, object_id, previous_revision, new_revision,
          action, actor_member_uuid, payload, committed_at
        FROM collab_events
        WHERE workspace_id = $1 AND seq > $2 AND seq <= $3
        ORDER BY seq
        LIMIT 1000
      `, [auth.workspaceId, scannedThrough, head.watermark]);
      if (!chunk.rows.length) { done = true; break; }
      const groups: EventRow[][] = [];
      for (const row of chunk.rows) {
        const group = groups.at(-1);
        if (!group || group[0]!.transaction_id !== row.transaction_id) groups.push([row]);
        else group.push(row);
      }
      for (const group of groups) {
        scannedCount += group.length;
        if (scannedCount > maxScan) { done = true; break outer; }
        const visibleRows: EventRow[] = [];
        for (const row of group) {
          if (row.object_type !== 'work_log') continue;
          const policyRow = await pool.query<LogPolicyRow>(`
            SELECT * FROM log_policy_versions
            WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
          `, [auth.workspaceId, row.object_id, Number(row.new_revision ?? 0)]);
          const policy = policyRow.rows[0];
          if (!policy || policy.audience !== 'personal') continue;
          const check = await authorizeLog({
            client: pool, auth,
            action: row.action === 'deleted' ? 'view_deleted' : 'read',
            resource: { logId: row.object_id, portableCaseId: null }
          });
          if (!check.allow) continue;
          visibleRows.push(row);
        }
        if (!visibleRows.length) {
          scannedThrough = Number(group.at(-1)!.seq);
          continue;
        }
        if (events.length >= limit || (events.length > 0 && events.length + visibleRows.length > limit)) {
          done = true;
          break outer;
        }
        for (const [index, row] of visibleRows.entries()) {
          const policyRow = await pool.query<LogPolicyRow>(`
            SELECT * FROM log_policy_versions
            WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
          `, [auth.workspaceId, row.object_id, Number(row.new_revision ?? 0)]);
          events.push({
            seq: Number(row.seq),
            eventId: row.event_id,
            transactionId: row.transaction_id,
            transactionIndex: row.transaction_index,
            transactionCount: row.transaction_count,
            transactionLastSeq: Number(group.at(-1)!.seq),
            visibleTransactionIndex: index + 1,
            visibleTransactionCount: visibleRows.length,
            visibleTransactionFirstSeq: Number(visibleRows[0]!.seq),
            visibleTransactionLastSeq: Number(visibleRows.at(-1)!.seq),
            visibleTransactionComplete: true,
            operationId: row.operation_id,
            objectType: 'work_log',
            objectId: row.object_id,
            previousRevision: row.previous_revision === null ? null : Number(row.previous_revision),
            newRevision: row.new_revision === null ? null : Number(row.new_revision),
            action: row.action as WorkLogV2Event['action'],
            actorMemberUuid: row.actor_member_uuid,
            payload: eventPayloadFor(row, policyRow.rows[0], Number(row.seq)),
            committedAt: new Date(row.committed_at).toISOString()
          });
        }
        scannedThrough = Number(group.at(-1)!.seq);
      }
      if (chunk.rows.length < 1000) done = true;
    }
    const fromCursor = snapshotResumeCursor(config, auth, head.epoch, head.authzVersion, cursor.afterSeq);
    const nextCursor = snapshotResumeCursor(config, auth, head.epoch, head.authzVersion, scannedThrough);
    const session = await pool.query<{ expires_at: Date }>(
      'SELECT expires_at FROM device_sessions WHERE workspace_id = $1 AND session_id = $2',
      [auth.workspaceId, auth.sessionId ?? '']
    );
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'worklog.sync.events', result: 'allow',
      reasonCode: 'OK', purpose: 'sync', objectType: 'event_page', objectId: String(scannedThrough),
      visibleCount: events.length, policyVersionBefore: head.authzVersion,
      metadata: { fromSeq: cursor.afterSeq, toSeq: scannedThrough, counts: { visible: events.length } }
    });
    return {
      workspaceId: auth.workspaceId,
      serverInstanceId: config.serverInstanceId,
      protocolVersion: 2,
      epoch: head.epoch,
      authzVersion: head.authzVersion,
      fromCursor,
      nextCursor,
      scannedThrough,
      watermark: head.watermark,
      hasMore: scannedThrough < head.watermark,
      validUntil: session.rows[0]?.expires_at ?? null,
      events
    };
  });

  app.post('/v2/workspaces/:workspaceId/sync/ack', async (request) => {
    const auth = requireAuth(request);
    parseWith(workspaceParam, request.params);
    const body = parseWith(z.object({
      protocolVersion: z.literal(2),
      cursor: z.string().min(1),
      projectionDigest: sha256Schema
    }).strict(), request.body);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const head = await workspaceHead(pool, auth.workspaceId);
    const token = verifyToken<{
      kind: 'event_cursor'; protocolVersion: number; workspaceId: string; memberUuid: string;
      deviceId: string; serverInstanceId: string; epoch: number; authzVersion: number; afterSeq: number;
    }>(config.cursorSecret, body.cursor, 'event_cursor');
    if (token.protocolVersion !== 2 || token.workspaceId !== auth.workspaceId
      || token.memberUuid !== auth.memberUuid || token.deviceId !== auth.deviceId
      || token.serverInstanceId !== config.serverInstanceId
      || token.epoch !== head.epoch || token.authzVersion !== head.authzVersion) {
      throw new AppError(410, 'CURSOR_EXPIRED', 'The device cursor is not valid for this session or epoch.');
    }
    if (token.afterSeq > head.watermark) {
      throw new AppError(410, 'CURSOR_EXPIRED', 'The cursor is beyond the confirmed watermark.');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{
        watermark: string; applied_cursor: string; epoch: string; authz_version: string;
      }>(`
        SELECT watermark, applied_cursor, epoch, authz_version FROM device_checkpoints
        WHERE workspace_id = $1 AND device_id = $2 AND member_uuid = $3 FOR UPDATE
      `, [auth.workspaceId, auth.deviceId ?? '', auth.memberUuid]);
      const row = existing.rows[0];
      const monotonic = !row
        || token.afterSeq > Number(row.watermark)
        || (token.afterSeq === Number(row.watermark) && body.cursor === row.applied_cursor);
      if (!row) {
        await client.query(`
          INSERT INTO device_checkpoints(
            workspace_id, device_id, member_uuid, epoch, authz_version,
            applied_cursor, watermark, projection_digest, acked_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
        `, [auth.workspaceId, auth.deviceId ?? '', auth.memberUuid, token.epoch, token.authzVersion,
          body.cursor, token.afterSeq, body.projectionDigest]);
      } else if (monotonic && token.afterSeq !== Number(row.watermark)) {
        await client.query(`
          UPDATE device_checkpoints SET epoch = $4, authz_version = $5, applied_cursor = $6,
            watermark = $7, projection_digest = $8, acked_at = now()
          WHERE workspace_id = $1 AND device_id = $2 AND member_uuid = $3
        `, [auth.workspaceId, auth.deviceId ?? '', auth.memberUuid, token.epoch, token.authzVersion,
          body.cursor, token.afterSeq, body.projectionDigest]);
      }
      await recordAccessAudit({
        client, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
        deviceId: auth.deviceId, channel: 'http', action: 'worklog.sync.ack', result: 'allow',
        reasonCode: 'OK', purpose: 'ack', objectType: 'device_checkpoint', objectId: auth.deviceId ?? '',
        policyVersionBefore: head.authzVersion, metadata: { toSeq: token.afterSeq }
      });
      await client.query('COMMIT');
      const current = await pool.query<{ watermark: string; applied_cursor: string; acked_at: Date }>(`
        SELECT watermark, applied_cursor, acked_at FROM device_checkpoints
        WHERE workspace_id = $1 AND device_id = $2 AND member_uuid = $3
      `, [auth.workspaceId, auth.deviceId ?? '', auth.memberUuid]);
      return {
        acknowledged: true,
        workspaceId: auth.workspaceId,
        deviceId: auth.deviceId,
        watermark: Number(current.rows[0]?.watermark ?? token.afterSeq),
        cursor: current.rows[0]?.applied_cursor ?? body.cursor,
        ackedAt: current.rows[0]?.acked_at ?? new Date()
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });
}
