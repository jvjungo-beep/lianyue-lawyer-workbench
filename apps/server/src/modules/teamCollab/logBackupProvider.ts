import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { digestCollabContent } from '@litigation/shared';
import { getDb } from '../../db.js';
import { ensureCollabLocalSchema } from './localStore.js';
import { readRemoteCollabConfig } from './remoteConfig.js';
import { remoteCollabRequest } from './remoteClient.js';
import type {
  LogBackupLogInput,
  LogBackupSnapshot,
  LogBackupSnapshotProvider,
  LogBackupSnapshotRequest
} from './logBackup.js';

interface PlanRecord {
  planId: string;
  source: 'private' | 'team';
  subjectId: string;
  scope: { caseIds: string[]; unassignedLogIds: string[] };
  snapshotDigest: string;
  expiresAt: string;
}

function readPlan(db: DatabaseSync, planId: string): PlanRecord {
  const row = db.prepare("SELECT plan_json FROM collab_jobs WHERE job_id=? AND kind='log-backup-plan'").get(planId) as
    { plan_json: string } | undefined;
  if (!row) throw new Error('备份预览不存在，请重新预览');
  const plan = JSON.parse(row.plan_json) as PlanRecord;
  if (Date.parse(plan.expiresAt) <= Date.now()) throw new Error('备份预览已过期，请重新核对范围');
  return plan;
}

export function snapshotContentDigest(snapshot: Omit<LogBackupSnapshot, 'snapshotId' | 'snapshotAt' | 'complete'>): string {
  return digestCollabContent({ source: snapshot.source, subjectId: snapshot.subjectId, scope: snapshot.scope, team: snapshot.team, logs: snapshot.logs });
}

interface LogRow {
  id: string;
  case_id: string | null;
  author_name: string | null;
  author_id: string | null;
  created_at: string;
}

function privateSnapshot(db: DatabaseSync, request: LogBackupSnapshotRequest): LogBackupSnapshot {
  ensureCollabLocalSchema(db);
  const plan = readPlan(db, request.planId);
  if (plan.source !== 'private' || plan.subjectId !== request.subjectId || JSON.stringify(plan.scope) !== JSON.stringify(request.scope)) {
    throw new Error('备份范围与预览不一致');
  }
  db.exec('BEGIN');
  try {
    const ids = [...request.scope.caseIds];
    const clauses: string[] = [];
    const params: string[] = [];
    if (ids.length) {
      clauses.push(`l.case_id IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }
    if (request.scope.unassignedLogIds.length) {
      clauses.push(`(l.case_id IS NULL AND l.id IN (${request.scope.unassignedLogIds.map(() => '?').join(',')}))`);
      params.push(...request.scope.unassignedLogIds);
    }
    if (!clauses.length) throw new Error('备份范围不能为空');
    const rows = db.prepare(`SELECT l.* FROM case_logs l WHERE ${clauses.join(' OR ')} ORDER BY l.id`).all(...params) as unknown as LogRow[];
    const expected = request.scope.caseIds.length + request.scope.unassignedLogIds.length;
    const logs: LogBackupLogInput[] = [];
    const exclusions: NonNullable<LogBackupSnapshot['exclusions']> = [];
    for (const row of rows) {
      const versions = db.prepare(`SELECT v.*,l.author_name,l.author_id FROM local_log_versions v
        JOIN case_logs l ON l.id=v.log_id WHERE v.log_id=? ORDER BY v.revision`).all(row.id) as Array<Record<string, unknown>>;
      if (!versions.length) {
        exclusions.push({ kind: 'incomplete', id: row.id, visible: true, reason: '既有日志尚无正式版本基线，未伪造历史' });
        continue;
      }
      logs.push({
        logId: row.id,
        caseId: row.case_id,
        sourceRef: { kind: 'private-sqlite', id: row.id },
        versions: versions.map(version => ({
          revision: Number(version.revision),
          date: String(version.log_date),
          deleted: Boolean(version.deleted),
          content: version.deleted ? null : String(version.content),
          author: String(version.author_name || version.author_id || '未署名'),
          operator: String(version.actor_key),
          createdAt: String(version.created_at),
          ...(version.reason ? { reason: String(version.reason) } : {}),
          sourceRef: {
            kind: 'private-log-version', id: `${row.id}:${Number(version.revision)}`,
            operationId: String(version.operation_id),
            ...(version.source_revision !== null ? { parentId: String(version.source_revision) } : {})
          }
        }))
      });
    }
    if (request.scope.unassignedLogIds.length && rows.length !== expected) {
      for (const id of request.scope.unassignedLogIds) {
        if (!rows.some(row => row.id === id)) exclusions.push({ kind: 'unauthorized', id, visible: true, reason: '未委托日志不存在或不在当前授权范围' });
      }
    }
    const base = {
      source: 'private' as const,
      subjectId: request.subjectId,
      scope: structuredClone(request.scope),
      team: null,
      logs,
      exclusions
    };
    if (plan.snapshotDigest !== 'pending' && snapshotContentDigest(base) !== plan.snapshotDigest) {
      throw new Error('预览后日志或版本已变化，请重新预览');
    }
    return { ...base, snapshotId: randomUUID(), snapshotAt: new Date().toISOString(), complete: true };
  } finally {
    db.exec('COMMIT');
  }
}

async function teamSnapshot(request: LogBackupSnapshotRequest): Promise<LogBackupSnapshot> {
  const config = readRemoteCollabConfig();
  if (!config) throw new Error('尚未配置中央协作身份');
  const db = getDb();
  const plan = readPlan(db, request.planId);
  if (plan.source !== 'team' || plan.subjectId !== request.subjectId) throw new Error('团队备份主体与预览不一致');
  const query = new URLSearchParams({
    purpose: 'log_backup',
    caseIds: request.scope.caseIds.join(','),
    unassignedLogIds: request.scope.unassignedLogIds.join(',')
  });
  const pages: Array<{ snapshotId: string; nextPageToken?: string; watermark: number; epoch: number; authzVersion: number; items: LogBackupLogInput[] }> = [];
  for (let count = 0; count < 1000; count += 1) {
    const page = await remoteCollabRequest<(typeof pages)[number]>(config, {
      method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot?${query.toString()}`
    });
    pages.push(page);
    if (!page.nextPageToken) break;
    query.set('snapshotId', page.snapshotId);
    query.set('pageToken', page.nextPageToken);
  }
  if (!pages.length || pages.some(page => page.snapshotId !== pages[0].snapshotId || page.watermark !== pages[0].watermark)) {
    throw new Error('团队备份快照分页不属于同一水位');
  }
  const first = pages[0];
  const base = {
    source: 'team' as const,
    subjectId: request.subjectId,
    scope: structuredClone(request.scope),
    team: { workspaceId: config.workspaceId, epoch: first.epoch, authzVersion: first.authzVersion, H: first.watermark },
    logs: pages.flatMap(page => page.items),
    exclusions: []
  };
  if (plan.snapshotDigest !== 'pending' && snapshotContentDigest(base) !== plan.snapshotDigest) {
    throw new Error('团队固定范围或版本已变化，请重新预览');
  }
  return { ...base, snapshotId: first.snapshotId, snapshotAt: new Date().toISOString(), complete: true };
}

export const workbenchBackupProvider: LogBackupSnapshotProvider = {
  async acquire(request) {
    return request.source === 'private' ? privateSnapshot(getDb(), request) : teamSnapshot(request);
  },
  async revalidate(snapshot) {
    if (snapshot.source === 'private') return;
    const config = readRemoteCollabConfig();
    if (!config || !snapshot.team || snapshot.team.workspaceId !== config.workspaceId) throw new Error('团队身份已变化');
    await remoteCollabRequest(config, {
      method: 'GET',
      path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot/${encodeURIComponent(snapshot.snapshotId)}/verify`
    });
  }
};
