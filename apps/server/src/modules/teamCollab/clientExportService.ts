import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { CaseLogEntry, CaseWorkLogExportResult, CollabScope, LogExportPreview } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { getCaseRow, getDb } from '../../db.js';
import { listCaseLogs } from '../../caseLogService.js';
import { exportCaseWorkLogs } from '../../caseLogExporter.js';
import { collabMode, readRemoteCollabConfig } from './remoteConfig.js';
import { RemoteCollabError, remoteCollabRequest } from './remoteClient.js';
import { portableCase } from './cases.js';
import { createCollabJob, ensureCollabLocalSchema } from './localStore.js';

interface ClientPlan {
  planId: string;
  caseId: string;
  caseName: string;
  caseNumber?: string;
  rootPath: string;
  realRootPath: string;
  scope: CollabScope;
  destinationId: string;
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
    // 续页只发快照身份与游标，不重复原始案件范围或用途。
    const query = pageToken
      ? new URLSearchParams({ snapshotId, pageToken })
      : new URLSearchParams({ purpose: 'client_report', caseIds: portable });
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
    planId, caseId: input.caseId, caseName: local.profile.caseName, caseNumber: local.profile.caseNumber || '',
    rootPath: local.rootPath, realRootPath, scope: input.scope, destinationId: input.destinationId, logs,
    capturedAt, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    ...(team ? { snapshotId: team.snapshotId, watermark: team.watermark } : {}),
    manifestDigest: team?.manifestDigest || digestCollabContent(logs)
  };
  db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?, 'verified',?,?)`)
    .run(planId, `plan:${planId}`, team ? readRemoteCollabConfig()!.memberUuid : 'local:default',
      'client-export-plan', JSON.stringify(plan), plan.manifestDigest, capturedAt, capturedAt);
  const ordered = [...logs].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const dates = ordered.map((log) => log.date).filter(Boolean).sort();
  const duplicateGroups = new Map<string, CaseLogEntry[]>();
  for (const log of ordered) {
    const key = log.sourceDeadlineId ? `deadline:${log.sourceDeadlineId}` : `content:${log.date}:${log.content.trim().replace(/\s+/g, ' ')}`;
    const group = duplicateGroups.get(key) || [];
    group.push(log);
    duplicateGroups.set(key, group);
  }
  const suspectedDuplicates = Array.from(duplicateGroups.values())
    .filter((group) => group.length > 1)
    .map((group) => ({
      date: group[0].date,
      logIds: group.map((log) => log.id),
      message: `疑似同源或同内容重复 ${group.length} 条，请人工核对后再对客导出`
    }));
  return {
    planId, scope: input.scope, purpose: 'client_report', caseIds: [input.caseId],
    destinationId: input.destinationId, destinationLabel: local.rootPath,
    ...(team ? { snapshotId: team.snapshotId, watermark: team.watermark } : {}),
    capturedAt, expiresAt: plan.expiresAt, entryCount: logs.length,
    estimatedBytes: logs.reduce((sum, log) => sum + Buffer.byteLength(log.content), 0) + 32 * 1024,
    exclusions: input.scope === 'private' ? [{ code: 'private_scope', count: 1, message: '本文件仅含本机私有日志，不包含团队只读副本' }] : [],
    manifestDigest: plan.manifestDigest,
    caseName: local.profile.caseName,
    caseNumber: local.profile.caseNumber || '',
    source: input.scope === 'team' ? 'remote' : 'local',
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    formats: ['docx', 'jpg'],
    shareScopeLabel: input.scope === 'team' ? '团队中央授权快照（仅生成文件，不自动发送）' : '本机私有（仅本机，不自动发送）',
    entries: ordered.map((log) => ({ logId: log.id, date: log.date, content: log.content })),
    suspectedDuplicates
  };
}

function enrichExportResult(
  result: CaseWorkLogExportResult,
  planId: string,
  operationId: string
): CaseWorkLogExportResult {
  const wordOk = Boolean(result.wordDocument);
  const jpgOk = Boolean(result.timelineDocument);
  return {
    ...result,
    planId,
    operationId,
    state: wordOk && jpgOk ? 'committed' : 'partial',
    steps: {
      preview: { state: 'committed', planId },
      word: { state: wordOk ? 'committed' : 'not_applied', ...(result.wordDocument ? { docId: result.wordDocument.id } : {}) },
      jpg: {
        state: jpgOk ? 'committed' : 'not_applied',
        ...(result.timelineDocument ? { docId: result.timelineDocument.id } : {}),
        ...(result.warning ? { message: result.warning } : {})
      },
      registration: {
        state: wordOk ? (jpgOk ? 'committed' : 'partial') : 'not_applied',
        docIds: [result.wordDocument?.id, result.timelineDocument?.id].filter(Boolean) as string[]
      }
    }
  };
}

export async function executeClientExport(input: {
  caseId: string; planId: string; operationId: string;
  confirmedManifestDigest?: string;
  timelineRenderer?: Parameters<typeof exportCaseWorkLogs>[0]['timelineRenderer'];
}): Promise<CaseWorkLogExportResult> {
  const db = getDb();
  if (!input.confirmedManifestDigest) {
    throw new RemoteCollabError('生成客户版前必须确认已预览的实际清单', 400, 'EXPORT_MANIFEST_REQUIRED');
  }
  const plan = readPlan(input.planId);
  if (plan.caseId !== input.caseId) throw new RemoteCollabError('客户版计划与当前案件不一致', 409, 'EXPORT_SCOPE_CHANGED');
  if (input.confirmedManifestDigest !== plan.manifestDigest) {
    throw new RemoteCollabError('已确认的清单与计划不一致，请重新预览', 409, 'EXPORT_MANIFEST_CHANGED');
  }
  let currentRoot = '';
  try { currentRoot = fs.realpathSync.native(plan.rootPath); } catch { currentRoot = ''; }
  if (currentRoot !== plan.realRootPath) {
    throw new RemoteCollabError('案件目录或挂载点已变化，请重新预览', 409, 'EXPORT_DESTINATION_CHANGED');
  }
  if (plan.scope !== 'team') {
    // 本机私有同样复核当前日志版本：预览后正文变化即停止，不混用新版。
    const currentDigest = digestCollabContent(listCaseLogs(plan.caseId));
    if (currentDigest !== plan.manifestDigest) {
      throw new RemoteCollabError('客户版预览后日志内容已变化，请重新预览后再生成', 409, 'EXPORT_SNAPSHOT_CHANGED');
    }
  }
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
  if (existing?.state === 'verified' && existing.result_json) {
    return enrichExportResult(JSON.parse(existing.result_json) as CaseWorkLogExportResult, input.planId, input.operationId);
  }
  db.prepare('UPDATE collab_jobs SET state=?,error=NULL,updated_at=? WHERE job_id=?')
    .run('running', new Date().toISOString(), task.jobId);
  try {
    const rawResult = await exportCaseWorkLogs({
      caseId: plan.caseId, caseName: plan.caseName, rootPath: plan.rootPath,
      now: new Date(plan.capturedAt), logs: plan.logs, operationId: input.operationId,
      ...(input.timelineRenderer ? { timelineRenderer: input.timelineRenderer } : {})
    });
    const result = enrichExportResult(rawResult, plan.planId, input.operationId);
    db.prepare('UPDATE collab_jobs SET state=?,result_json=?,updated_at=? WHERE job_id=?')
      .run('verified', JSON.stringify(result), new Date().toISOString(), task.jobId);
    return result;
  } catch (error) {
    db.prepare('UPDATE collab_jobs SET state=?,error=?,updated_at=? WHERE job_id=?')
      .run('failed', error instanceof Error ? error.message : String(error), new Date().toISOString(), task.jobId);
    throw error;
  }
}


/**
 * 单独补生成时间轴：复用原计划快照与原 Word 文件，只补 JPG，不生成第二份 Word。
 * 原计划过期、案件目录变化或日志版本变化时停止。
 */
export async function retryClientExportTimeline(input: {
  caseId: string; planId: string; operationId: string;
  timelineRenderer?: Parameters<typeof exportCaseWorkLogs>[0]['timelineRenderer'];
}): Promise<CaseWorkLogExportResult> {
  const db = getDb();
  const plan = readPlan(input.planId);
  if (plan.caseId !== input.caseId) throw new RemoteCollabError('客户版计划与当前案件不一致', 409, 'EXPORT_SCOPE_CHANGED');
  let currentRoot = '';
  try { currentRoot = fs.realpathSync.native(plan.rootPath); } catch { currentRoot = ''; }
  if (currentRoot !== plan.realRootPath) {
    throw new RemoteCollabError('案件目录或挂载点已变化，请重新预览', 409, 'EXPORT_DESTINATION_CHANGED');
  }
  const job = db.prepare("SELECT job_id,plan_json,state,result_json FROM collab_jobs WHERE operation_id=? AND kind='client-export'")
    .get(input.operationId) as { job_id: string; plan_json: string; state: string; result_json: string | null } | undefined;
  if (!job) throw new RemoteCollabError('没有找到该导出操作号的记录', 404, 'EXPORT_OPERATION_NOT_FOUND');
  if (JSON.parse(job.plan_json).planId !== input.planId) {
    throw new RemoteCollabError('补图请求与原导出计划不一致', 409, 'EXPORT_PLAN_MISMATCH');
  }
  const previous = job.result_json ? JSON.parse(job.result_json) as CaseWorkLogExportResult : null;
  if (previous?.timelineDocument) return previous;
  if (plan.scope === 'team' && plan.snapshotId) {
    const config = readRemoteCollabConfig();
    if (!config) throw new RemoteCollabError('中央身份已变化', 401, 'REMOTE_NOT_CONFIGURED');
    await remoteCollabRequest(config, {
      method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot/${encodeURIComponent(plan.snapshotId)}/verify`
    });
  }
  const rawResult = await exportCaseWorkLogs({
    caseId: plan.caseId, caseName: plan.caseName, rootPath: plan.rootPath,
    now: new Date(plan.capturedAt), logs: plan.logs, operationId: input.operationId,
    ...(input.timelineRenderer ? { timelineRenderer: input.timelineRenderer } : {})
  });
  const result = enrichExportResult(rawResult, plan.planId, input.operationId);
  db.prepare('UPDATE collab_jobs SET state=?,result_json=?,updated_at=? WHERE job_id=?')
    .run('verified', JSON.stringify(result), new Date().toISOString(), job.job_id);
  return result;
}
