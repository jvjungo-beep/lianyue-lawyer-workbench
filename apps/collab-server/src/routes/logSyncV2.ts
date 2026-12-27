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

/**
 * P0-1：快照与 verify 只从 seq <= watermark 的不可变 collab_events / work_log_versions /
 * log_policy_versions 重建，绝不读取可变 work_logs 当前表，避免并发编辑改变历史快照。
 */
async function withSnapshotTransaction<T>(
  pool: DbPool,
  fn: (client: import('pg').PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const value = await fn(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function loadPersonalLogs(
  client: DbPool | DbClient,
  workspaceId: string,
  watermark: number,
  portableCaseId?: string
): Promise<Array<{ log: PolicyLogRow; policy: LogPolicyRow }>> {
  const latestEvents = await client.query<{
    seq: string; event_id: string; object_id: string; new_revision: string | null;
    action: string; committed_at: Date;
  }>(`
    SELECT seq, event_id, object_id, new_revision, action, committed_at FROM (
      SELECT e.seq, e.event_id, e.object_id, e.new_revision, e.action, e.committed_at,
        row_number() OVER (PARTITION BY e.object_id ORDER BY e.seq DESC) AS rn
      FROM collab_events e
      WHERE e.workspace_id = $1 AND e.seq <= $2 AND e.object_type = 'work_log'
    ) latest WHERE rn = 1
  `, [workspaceId, watermark]);
  const result: Array<{ log: PolicyLogRow; policy: LogPolicyRow }> = [];
  for (const event of latestEvents.rows) {
    if (event.new_revision === null) continue;
    const revision = Number(event.new_revision);
    if (!Number.isSafeInteger(revision) || revision < 1) continue;
    const versionRow = await client.query<{
      portable_case_id: string | null; case_name: string | null; case_number: string | null;
      log_date: string; content: string | null; author_member_uuid: string; deleted: boolean;
      source_todo_id: string | null; source_reference: string | null; source_daily_item_id: string | null;
    }>(`
      SELECT portable_case_id, case_name, case_number, log_date::text AS log_date, content,
        author_member_uuid, deleted, source_todo_id, source_reference, source_daily_item_id
      FROM work_log_versions
      WHERE workspace_id = $1 AND log_id = $2 AND revision = $3
    `, [workspaceId, event.object_id, revision]);
    const version = versionRow.rows[0];
    if (!version) continue;
    if (portableCaseId && version.portable_case_id !== portableCaseId) continue;
    const policyRow = await client.query<LogPolicyRow>(
      'SELECT * FROM log_policy_versions WHERE workspace_id = $1 AND log_id = $2 AND revision = $3',
      [workspaceId, event.object_id, revision]
    );
    const policy = policyRow.rows[0];
    if (!policy || policy.audience !== 'personal') continue;
    const log: PolicyLogRow = {
      log_id: event.object_id,
      portable_case_id: version.portable_case_id,
      case_name: version.case_name,
      case_number: version.case_number,
      log_date: version.log_date,
      content: version.deleted ? null : version.content,
      author_member_uuid: version.author_member_uuid,
      current_revision: String(revision),
      deleted: version.deleted,
      source_todo_id: version.source_todo_id ?? null,
      source_reference: version.source_reference ?? null,
      source_daily_item_id: version.source_daily_item_id ?? null,
      last_seq: event.seq,
      client_visible: policy.client_visible,
      audience: policy.audience,
      updated_at: event.committed_at,
      deleted_at: version.deleted ? event.committed_at : null
    };
    result.push({ log, policy });
  }
  result.sort((left, right) => {
    const caseCompare = String(left.log.portable_case_id ?? '').localeCompare(String(right.log.portable_case_id ?? ''));
    if (caseCompare !== 0) return caseCompare;
    const dateCompare = left.log.log_date.localeCompare(right.log.log_date);
    if (dateCompare !== 0) return dateCompare;
    return left.log.log_id.localeCompare(right.log.log_id);
  });
  return result;
}

async function probeSnapshotPermission(input: {
  pool: DbPool | DbClient;
  auth: ReturnType<typeof requireAuth>;
  purpose: WorkLogPurposeV2;
  scope: SnapshotScope;
}): Promise<void> {
  const action = input.purpose === 'client_report' ? 'client_export'
    : input.purpose === 'log_backup' ? 'log_backup' : 'read';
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
  client: DbPool | DbClient,
  auth: ReturnType<typeof requireAuth>,
  purpose: WorkLogPurposeV2,
  scope: SnapshotScope,
  watermark: number
): Promise<WorkLogV2SnapshotItem[]> {
  const rows = await loadPersonalLogs(client, auth.workspaceId, watermark, scope.portableCaseId);
  const items: WorkLogV2SnapshotItem[] = [];
  for (const { log, policy } of rows) {
    const watermarkPinned = { log, policy };
    if (purpose === 'client_report') {
      if (log.deleted) continue;
      const check = await authorizeLog({
        client, auth, action: 'client_export',
        resource: { logId: log.log_id, portableCaseId: log.portable_case_id },
        watermarkPinned
      });
      if (!check.allow) continue;
      // P0-A：必须使用水印版本自身的策略，不得硬编码 clientVisible=true 覆盖历史内部策略。
      if (policy.client_visible !== true) continue;
      items.push({
        objectType: 'work_log', objectId: log.log_id, revision: Number(log.current_revision),
        lastSeq: Number(log.last_seq), deleted: false,
        payload: {
          ...toV2LogPayload(log, policy),
          content: log.content,
          clientVisible: policy.client_visible === true
        }
      });
      continue;
    }
    if (purpose === 'log_backup') {
      const backup = await authorizeLog({ client, auth, action: 'log_backup', resource: { logId: log.log_id, portableCaseId: log.portable_case_id }, watermarkPinned });
      if (!backup.allow) continue;
      const history = await authorizeLog({ client, auth, action: 'history', resource: { logId: log.log_id, portableCaseId: log.portable_case_id }, watermarkPinned });
      if (!history.allow) continue;
      const viewDeleted = await authorizeLog({ client, auth, action: 'view_deleted', resource: { logId: log.log_id, portableCaseId: log.portable_case_id }, watermarkPinned });
      if (!viewDeleted.allow) continue;
      const versions = await client.query<{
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
      const deletedRead = await authorizeLog({ client, auth, action: 'view_deleted', resource: { logId: log.log_id, portableCaseId: log.portable_case_id }, watermarkPinned });
      if (!deletedRead.allow) continue;
    } else {
      const read = await authorizeLog({ client, auth, action: 'read', resource: { logId: log.log_id, portableCaseId: log.portable_case_id }, watermarkPinned });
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
    if (query.snapshotId || query.pageToken) {
      if (!query.snapshotId || !query.pageToken) {
        throw new AppError(400, 'VALIDATION_ERROR', 'snapshotId and pageToken are required together.');
      }
      const snapshotId = query.snapshotId;
      const pageToken = query.pageToken;
      // 续页只读已固定快照与当前身份；每次重新核验权限，失权立即中止。
      return withSnapshotTransaction(pool, async (client) => {
        const head = await workspaceHead(client, auth.workspaceId);
        const stored = await client.query<SnapshotRow>(
          `SELECT * FROM sync_snapshots WHERE workspace_id = $1 AND snapshot_id = $2`,
          [auth.workspaceId, snapshotId]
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
        }>(config.cursorSecret, pageToken, 'snapshot_page');
        if (token.protocolVersion !== 2 || token.workspaceId !== auth.workspaceId
          || token.memberUuid !== auth.memberUuid || token.deviceId !== auth.deviceId
          || token.snapshotId !== row.snapshot_id || token.epoch !== Number(row.epoch)
          || token.authzVersion !== Number(row.authz_version) || token.manifestDigest !== row.manifest_digest) {
          throw new AppError(410, 'SNAPSHOT_EXPIRED', 'The snapshot page token is invalid for this identity or snapshot.');
        }
        await probeSnapshotPermission({ pool: client, auth, purpose: row.purpose, scope: row.scope });
        if (row.purpose === 'client_report') {
          // P2-1：客户版续页返回前复核本页对象的最新策略仍可对客且未删除，撤回立即 410，不返回旧切片。
          const pageItems = row.manifest.slice(token.offset, token.offset + token.pageSize);
          const pageObjectIds = [...new Set(pageItems.map((item) => item.objectId))];
          if (pageObjectIds.length > 0) {
            const eligible = await client.query<{ count: string }>(`
              SELECT count(*)::text AS count
              FROM unnest($2::text[]) AS ids(log_id)
              JOIN work_logs l
                ON l.workspace_id = $1 AND l.log_id = ids.log_id AND l.deleted = false
              JOIN LATERAL (
                SELECT audience, client_visible
                FROM log_policy_versions p
                WHERE p.workspace_id = $1 AND p.log_id = ids.log_id
                ORDER BY p.revision DESC LIMIT 1
              ) p ON true
              WHERE p.audience = 'personal' AND p.client_visible = true
            `, [auth.workspaceId, pageObjectIds]);
            if (Number(eligible.rows[0]?.count ?? 0) !== pageObjectIds.length) {
              throw new AppError(410, 'SNAPSHOT_EXPIRED',
                '客户版快照续页中的日志已被撤回对客标记或删除；请重新生成授权快照。', {
                  reason: 'CLIENT_VISIBLE_RETRACTED'
                });
            }
          }
        }
        return snapshotResponse({ config, auth, row, offset: token.offset, pageSize: token.pageSize });
      });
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
    // P0-1：head 读取、权限探针、不可变事件重建清单与快照落盘全部在同一 REPEATABLE READ 事务中。
    return withSnapshotTransaction(pool, async (client) => {
      const head = await workspaceHead(client, auth.workspaceId);
      await probeSnapshotPermission({ pool: client, auth, purpose, scope });
      const manifest = await buildSnapshot(client, auth, purpose, scope, head.watermark);
      if (purpose === 'client_report' && manifest.length === 0) {
        throw new AppError(403, 'FORBIDDEN', 'No log in scope is approved for client delivery.', {
          reason: 'CLIENT_VISIBLE_REQUIRED'
        });
      }
      const digest = manifestDigest(manifest);
      const snapshotId = randomUUID();
      const resumeCursor = snapshotResumeCursor(config, auth, head.epoch, head.authzVersion, head.watermark);
      const inserted = await client.query<SnapshotRow>(`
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
        client, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
        deviceId: auth.deviceId, channel: 'http', action: 'worklog.snapshot.create', result: 'allow',
        reasonCode: 'OK', purpose, objectType: 'snapshot', objectId: snapshotId,
        visibleCount: manifest.length, policyVersionBefore: head.authzVersion,
        metadata: { counts: { visible: manifest.length, total: manifest.length }, fromSeq: head.watermark }
      });
      return snapshotResponse({
        config, auth, row: inserted.rows[0]!, offset: 0, pageSize: query.pageSize ?? WORK_LOG_SNAPSHOT_PAGE_SIZE
      });
    });
  });

  app.get('/v2/workspaces/:workspaceId/snapshot/:snapshotId/verify', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(z.object({ workspaceId: z.string().min(1).max(120), snapshotId: z.string().uuid() }).strict(), request.params);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    // P0-1：verify 在 REPEATABLE READ 中按快照原 watermark 从不可变事件/版本重建，不受并发编辑影响。
    return withSnapshotTransaction(pool, async (client) => {
      const head = await workspaceHead(client, auth.workspaceId);
      const stored = await client.query<SnapshotRow>(
        'SELECT * FROM sync_snapshots WHERE workspace_id = $1 AND snapshot_id = $2',
        [auth.workspaceId, params.snapshotId]
      );
      const row = stored.rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Snapshot not found.');
      assertSnapshotBound({ row, config, auth, head });
      await probeSnapshotPermission({ pool: client, auth, purpose: row.purpose, scope: row.scope });
      const rebuilt = await buildSnapshot(client, auth, row.purpose, row.scope, Number(row.watermark));
      const digest = manifestDigest(rebuilt);
      if (digest !== row.manifest_digest || digest !== manifestDigest(row.manifest)) {
        throw new AppError(409, 'SNAPSHOT_INTEGRITY_ERROR', 'Snapshot manifest verification failed; do not publish or apply it.');
      }
      await recordAccessAudit({
        client, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
        deviceId: auth.deviceId, channel: 'http', action: 'worklog.snapshot.verify', result: 'allow',
        reasonCode: 'OK', purpose: row.purpose, objectType: 'snapshot', objectId: row.snapshot_id,
        visibleCount: rebuilt.length, policyVersionBefore: Number(row.authz_version)
      });
      return {
        valid: true, snapshotId: params.snapshotId, purpose: row.purpose, scope: row.scope,
        watermark: Number(row.watermark), manifestDigest: digest, totalCount: rebuilt.length
      };
    });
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
    // P1-7：使用工作区级 read 探针，不再借用 audit_read。
    const probe = await authorizeLog({ client: pool, auth, action: 'read', resource: {}, purpose: 'sync' });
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
    let done = scannedThrough >= head.watermark;
    const eventColumns = `seq, event_id, transaction_id, transaction_index, transaction_count,
      operation_id, object_type, object_id, previous_revision, new_revision,
      action, actor_member_uuid, payload, committed_at`;
    const fetchCompleteChunk = async (fromSeq: number): Promise<EventRow[]> => {
      const chunk = await pool.query<EventRow>(`
        SELECT ${eventColumns}
        FROM collab_events
        WHERE workspace_id = $1 AND seq > $2 AND seq <= $3
        ORDER BY seq
        LIMIT 1000
      `, [auth.workspaceId, fromSeq, head.watermark]);
      const rows = [...chunk.rows];
      if (!rows.length) return rows;
      // P1-7：若第 1000 行落在某个多事件事务中间，补齐该事务剩余事件，绝不截断后假报 complete。
      let tail = rows.at(-1)!;
      let guard = 0;
      while (tail.transaction_index < tail.transaction_count) {
        guard += 1;
        if (guard > 100) {
          throw new AppError(410, 'CURSOR_EXPIRED', '单笔事务过大或事件流损坏，必须重建授权快照。', {
            reason: 'OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT'
          });
        }
        const more = await pool.query<EventRow>(`
          SELECT ${eventColumns}
          FROM collab_events
          WHERE workspace_id = $1 AND transaction_id = $2 AND seq > $3 AND seq <= $4
          ORDER BY seq
          LIMIT 1000
        `, [auth.workspaceId, tail.transaction_id, tail.seq, head.watermark]);
        if (!more.rows.length) {
          throw new AppError(410, 'CURSOR_EXPIRED', '事务事件不完整，必须重建授权快照。');
        }
        rows.push(...more.rows);
        tail = rows.at(-1)!;
      }
      return rows;
    };
    const skippedObjects = new Set<string>();
    outer:
    for (let round = 0; round < 500 && !done; round += 1) {
      const chunkRows = await fetchCompleteChunk(scannedThrough);
      if (!chunkRows.length) { done = true; break; }
      const groups: EventRow[][] = [];
      for (const row of chunkRows) {
        const group = groups.at(-1);
        if (!group || group[0]!.transaction_id !== row.transaction_id) groups.push([row]);
        else group.push(row);
      }
      for (const group of groups) {
        // P1-A：首笔完整事务就超过扫描上限时，若直接结束会返回 hasMore=true 但 scannedThrough 未前进，
        // 本机将永久空转；必须 410 要求重建授权快照。
        if (scannedCount + group.length > maxScan) {
          if (events.length === 0 && scannedThrough === cursor.afterSeq) {
            throw new AppError(410, 'CURSOR_EXPIRED',
              '单笔事务超过增量扫描上限，必须重建授权快照。', { reason: 'OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT' });
          }
          done = true;
          break outer;
        }
        scannedCount += group.length;
        // 整笔事务已由 fetchCompleteChunk 补齐；防御性再校验尾部完整性。
        const lastInGroup = group.at(-1)!;
        if (lastInGroup.transaction_index < lastInGroup.transaction_count) {
          throw new AppError(410, 'CURSOR_EXPIRED', '事务尾部不完整，必须重建授权快照。');
        }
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
          if (!check.allow) {
            // P0-2：当前已删除导致历史创建/编辑事件不可见时，本地无法按前序版本连续应用；
            // 按设计 §6.3 返回 410 触发客户端锁定并重建当前快照（含删除标记）。
            if (check.reasonCode === 'DELETED') {
              throw new AppError(410, 'CURSOR_EXPIRED',
                '同一对象的历史事件因当前已删除被跳过；请重建授权快照。', { reason: 'HISTORY_HIDDEN_BY_DELETION' });
            }
            // P1-1：显式拒绝（含案件级 log_denies）必须立即中止增量并触发重建快照，不得跳过或下发正文。
            if (check.reasonCode === 'DENY_RULE') {
              throw new AppError(410, 'CURSOR_EXPIRED',
                '同一对象被显式拒绝，增量必须重建授权快照。', { reason: 'HISTORY_HIDDEN_BY_DENY' });
            }
            skippedObjects.add(row.object_id);
            continue;
          }
          if (skippedObjects.has(row.object_id)) {
            throw new AppError(410, 'CURSOR_EXPIRED',
              '同一对象存在被跳过的前序版本事件；请重建授权快照。', { reason: 'HISTORY_CHAIN_SKIPPED' });
          }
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
      if (scannedThrough >= head.watermark) done = true;
    }
    const hasMore = scannedThrough < head.watermark;
    if (hasMore && scannedThrough <= cursor.afterSeq) {
      throw new AppError(410, 'CURSOR_EXPIRED',
        '增量扫描未取得任何推进，必须重建授权快照。', { reason: 'OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT' });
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
      hasMore,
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
