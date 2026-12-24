import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { CaseLogEntry, CaseWorkLogExportResult, CollabScope, LogExportPreview } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { getCaseRow, getDb } from '../../db.js';
import { listCaseLogs } from '../../caseLogService.js';
import { exportCaseWorkLogs } from '../../caseLogExporter.js';
import { collabMode, readRemoteCollabConfig } from './remoteConfig.js';
import { remoteCollabRequest } from './remoteClient.js';
import { portableCase } from './cases.js';
import { createCollabJob, ensureCollabLocalSchema } from './localStore.js';

interface ClientPlan {
  planId: string;
  caseId: string;
  caseName: string;
  rootPath: string;
  realRootPath: string;
  scope: CollabScope;
  logs: CaseLogEntry[];
  capturedAt: string;
  expiresAt: string;
  snapshotId?: string;
  watermark?: number;
  manifestDigest: string;
}

function readPlan(planId: string): ClientPlan {
  const row = getDb().prepare("SELECT plan_json FROM collab_jobs WHERE job_id=? AND kind='client-export-plan'").get(planId) as
    { plan_json: string } | undefined;
  if (!row) throw new Error('客户版导出计划不存在');
  const plan = JSON.parse(row.plan_json) as ClientPlan;
  if (Date.parse(plan.expiresAt) <= Date.now()) throw new Error('客户版导出计划已过期，请重新预览');
  return plan;
}

async function teamClientLogs(caseId: string): Promise<{ logs: CaseLogEntry[]; snapshotId: string; watermark: number; manifestDigest: string }> {
  const config = readRemoteCollabConfig();
  const local = getCaseRow(caseId);
  if (!config || !local) throw new Error('团队身份或案件不存在');
  const portable = portableCase(caseId);
  const items: Array<Record<string, unknown>> = [];
  let snapshotId = '';
  let pageToken = '';
  let watermark = 0;
  let manifestDigest = '';
  for (let count = 0; count < 1000; count += 1) {
    const query = new URLSearchParams({ purpose: 'client_report', caseIds: portable });
    if (pageToken) {
      query.set('snapshotId', snapshotId);
      query.set('pageToken', pageToken);
    }
    const page = await remoteCollabRequest<{
      snapshotId: string; watermark: number; manifestDigest: string; nextPageToken?: string | null;
      items: Array<Record<string, unknown>>;
    }>(config, { method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot?${query}` });
    if (!snapshotId) snapshotId = page.snapshotId;
    if (snapshotId !== page.snapshotId || (watermark && watermark !== page.watermark)) throw new Error('客户版快照分页不一致');
    watermark = page.watermark;
    manifestDigest = page.manifestDigest;
    items.push(...page.items);
    pageToken = page.nextPageToken || '';
    if (!pageToken) break;
  }
  await remoteCollabRequest(config, {
    method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot/${encodeURIComponent(snapshotId)}/verify`
  });
  const logs = items.map(item => {
    const payload = item.payload as Record<string, unknown>;
    return {
      id: String(item.objectId || payload.logId), caseId, caseName: local.profile.caseName,
      date: String(payload.logDate), content: String(payload.content), source: 'manual' as const,
      authorId: null, authorName: null, createdAt: '', teamReadOnly: true,
      ...(item.revision ? { revision: Number(item.revision) } : {})
    };
  });
  return { logs, snapshotId, watermark, manifestDigest };
}

export async function createClientExportPlan(input: {
  caseId: string; scope: CollabScope; destinationId: string;
}): Promise<LogExportPreview> {
  const local = getCaseRow(input.caseId);
  if (!local) throw new Error('案件不存在');
  if (collabMode() !== 'remote' && input.scope === 'team') throw new Error('本机模式没有中央团队事实源');
  if (collabMode() === 'remote' && input.scope !== 'team') throw new Error('团队日志不能通过改参数降级成私有导出');
  const db = getDb();
  ensureCollabLocalSchema(db);
  const planId = randomUUID();
  const capturedAt = new Date().toISOString();
  const team = input.scope === 'team' ? await teamClientLogs(input.caseId) : null;
  const logs = team?.logs || listCaseLogs(input.caseId);
  const realRootPath = fs.realpathSync.native(local.rootPath);
  const plan: ClientPlan = {
    planId, caseId: input.caseId, caseName: local.profile.caseName, rootPath: local.rootPath, realRootPath,
    scope: input.scope, logs, capturedAt, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    ...(team ? { snapshotId: team.snapshotId, watermark: team.watermark } : {}),
    manifestDigest: team?.manifestDigest || digestCollabContent(logs)
  };
  db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?, 'verified',?,?)`)
    .run(planId, `plan:${planId}`, team ? readRemoteCollabConfig()!.memberUuid : 'local:default',
      'client-export-plan', JSON.stringify(plan), plan.manifestDigest, capturedAt, capturedAt);
  return {
    planId, scope: input.scope, purpose: 'client_report', caseIds: [input.caseId],
    destinationId: input.destinationId, destinationLabel: local.rootPath,
    ...(team ? { snapshotId: team.snapshotId, watermark: team.watermark } : {}),
    capturedAt, expiresAt: plan.expiresAt, entryCount: logs.length,
    estimatedBytes: logs.reduce((sum, log) => sum + Buffer.byteLength(log.content), 0) + 32 * 1024,
    exclusions: input.scope === 'private' ? [{ code: 'private_scope', count: 1, message: '本文件仅含本机私有日志，不包含团队只读副本' }] : [],
    manifestDigest: plan.manifestDigest
  };
}

export async function executeClientExport(input: {
  caseId: string; planId: string; operationId: string;
  timelineRenderer?: Parameters<typeof exportCaseWorkLogs>[0]['timelineRenderer'];
}): Promise<CaseWorkLogExportResult> {
  const db = getDb();
  const plan = readPlan(input.planId);
  if (plan.caseId !== input.caseId) throw new Error('客户版计划与当前案件不一致');
  if (fs.realpathSync.native(plan.rootPath) !== plan.realRootPath) throw new Error('案件目录或挂载点已变化，请重新预览');
  if (plan.scope === 'team') {
    const config = readRemoteCollabConfig();
    if (!config || !plan.snapshotId) throw new Error('中央身份已变化');
    await remoteCollabRequest(config, {
      method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot/${encodeURIComponent(plan.snapshotId)}/verify`
    });
  }
  const task = createCollabJob(db, {
    operationId: input.operationId,
    ownerKey: plan.scope === 'team' ? readRemoteCollabConfig()!.memberUuid : 'local:default',
    kind: 'client-export',
    plan: { planId: plan.planId, caseId: plan.caseId, manifestDigest: plan.manifestDigest }
  });
  const existing = db.prepare('SELECT * FROM collab_jobs WHERE job_id=?').get(task.jobId) as
    { state: string; result_json: string | null } | undefined;
  if (existing?.state === 'verified' && existing.result_json) return JSON.parse(existing.result_json);
  db.prepare('UPDATE collab_jobs SET state=?,error=NULL,updated_at=? WHERE job_id=?')
    .run('running', new Date().toISOString(), task.jobId);
  try {
    const result = await exportCaseWorkLogs({
      caseId: plan.caseId, caseName: plan.caseName, rootPath: plan.rootPath,
      now: new Date(plan.capturedAt), logs: plan.logs, operationId: input.operationId,
      ...(input.timelineRenderer ? { timelineRenderer: input.timelineRenderer } : {})
    });
    db.prepare('UPDATE collab_jobs SET state=?,result_json=?,updated_at=? WHERE job_id=?')
      .run('verified', JSON.stringify(result), new Date().toISOString(), task.jobId);
    return result;
  } catch (error) {
    db.prepare('UPDATE collab_jobs SET state=?,error=?,updated_at=? WHERE job_id=?')
      .run('failed', error instanceof Error ? error.message : String(error), new Date().toISOString(), task.jobId);
    throw error;
  }
}
