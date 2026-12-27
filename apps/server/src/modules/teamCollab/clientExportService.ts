import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { CaseDocument, CaseLogEntry, CaseWorkLogExportResult, CollabScope, LogExportPreview } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { getCaseRow, getDb } from '../../db.js';
import { resolveSafeCasePath } from '../../caseManager.js';
import { listCaseLogs } from '../../caseLogService.js';
import { exportCaseWorkLogs, exportTimelineOnly, WORK_LOG_EXPORT_FOLDER } from '../../caseLogExporter.js';
import { collabMode, readRemoteCollabConfig } from './remoteConfig.js';
import { isInsideNutstoreSyncRoot } from '../../nutstoreGuard.js';
import { RemoteCollabError, remoteCollabRequest } from './remoteClient.js';
import { portableCase } from './cases.js';
import { createCollabJob, ensureCollabLocalSchema } from './localStore.js';
import {
  WorkLogV2Error, decryptProjectionRowV2, ensureLogLocalSchemaV2, getProfilePublicV2, listProjectionRowsV2
} from './logLocalStoreV2.js';
import { getProfileKey } from './logProfiles.js';
import { assertWorkLogProfileReadableV2 } from './logSyncV2.js';
import { workLogV2Request } from './logRemoteV2Client.js';
import { assertCaseNotV2LegacyExport, resolveCaseMappingForProfile } from './logQuery.js';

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

function expectedOwnerKey(scope: CollabScope): string {
  const remote = collabMode() === 'remote';
  if ((scope === 'team') !== remote) {
    throw new RemoteCollabError('当前协作模式与客户版计划范围不一致，请重新预览', 409, 'EXPORT_SCOPE_CHANGED');
  }
  if (remote) {
    const config = readRemoteCollabConfig();
    if (!config) throw new RemoteCollabError('尚未配置中央协作身份', 401, 'REMOTE_NOT_CONFIGURED');
    return config.memberUuid;
  }
  return 'local:default';
}

function readPlan(planId: string): ClientPlan {
  const row = getDb().prepare("SELECT plan_json,owner_key FROM collab_jobs WHERE job_id=? AND kind='client-export-plan'").get(planId) as
    { plan_json: string; owner_key: string } | undefined;
  if (!row) throw new RemoteCollabError('客户版导出计划不存在', 404, 'EXPORT_PLAN_NOT_FOUND');
  let plan: ClientPlan;
  try { plan = JSON.parse(row.plan_json) as ClientPlan; }
  catch { throw new RemoteCollabError('客户版导出计划记录已损坏，请重新预览', 409, 'EXPORT_PLAN_INVALID'); }
  if (Date.parse(plan.expiresAt) <= Date.now()) throw new RemoteCollabError('客户版导出计划已过期，请重新预览', 409, 'EXPORT_PLAN_EXPIRED');
  if (row.owner_key !== expectedOwnerKey(plan.scope)) {
    throw new RemoteCollabError('客户版导出计划不属于当前成员或工作区', 403, 'EXPORT_PLAN_FORBIDDEN');
  }
  return plan;
}

/** 每次执行都重查当前案件目录：重定位后不得继续向旧目录写客户成品。 */
function currentCaseRootForPlan(plan: ClientPlan): string {
  const row = getCaseRow(plan.caseId);
  if (!row) throw new RemoteCollabError('案件不存在或已移出平台', 404, 'CASE_NOT_FOUND');
  let real = '';
  try { real = fs.realpathSync.native(row.rootPath); } catch { real = ''; }
  if (!real || real !== plan.realRootPath) {
    throw new RemoteCollabError('案件目录或挂载点已变化，请重新预览', 409, 'EXPORT_DESTINATION_CHANGED');
  }
  return row.rootPath;
}

function fileSha256(absPath: string): string {
  return createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function assertWordCredentialValid(plan: ClientPlan, rootPath: string, word: CaseDocument): void {
  const dir = resolveSafeCasePath(rootPath, WORK_LOG_EXPORT_FOLDER);
  const wordAbs = path.join(dir, word.fileName);
  if (!fs.existsSync(wordAbs)) {
    throw new RemoteCollabError('原 Word 文件已被移走或删除，已停止补生成时间轴，不会重新生成 Word', 409, 'WORD_CREDENTIAL_MISSING');
  }
  if (fileSha256(wordAbs) !== word.sha256) {
    throw new RemoteCollabError('原 Word 文件摘要已变化，已停止补生成时间轴，不会覆盖 Word', 409, 'WORD_CREDENTIAL_CHANGED');
  }
}

async function teamClientLogs(caseId: string): Promise<{ logs: CaseLogEntry[]; snapshotId: string; watermark: number; manifestDigest: string }> {
  const config = readRemoteCollabConfig();
  const local = getCaseRow(caseId);
  if (!config || !local) throw new RemoteCollabError('团队身份或案件不存在', 409, 'TEAM_IDENTITY_REQUIRED');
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
    if (snapshotId !== page.snapshotId || (watermark && watermark !== page.watermark)) {
      throw new RemoteCollabError('客户版快照分页不一致，已停止导出', 409, 'EXPORT_SNAPSHOT_CHANGED');
    }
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
      ...(payload.clientVisible === false ? { clientVisible: false } : {}),
      ...(item.revision ? { revision: Number(item.revision) } : {})
    };
  });
  return { logs, snapshotId, watermark, manifestDigest };
}

const CLIENT_REVIEW_PATTERN = /内部(判断|意见|策略|备注|底稿|讨论)|不对外|仅供内部|策略调整/;

function clientDuplicateLogIds(logs: CaseLogEntry[]): Set<string> {
  const groups = new Map<string, string[]>();
  for (const log of logs) {
    const key = log.sourceDeadlineId ? `deadline:${log.sourceDeadlineId}` : `content:${log.date}:${log.content.trim().replace(/\s+/g, ' ')}`;
    const list = groups.get(key) || [];
    list.push(log.id);
    groups.set(key, list);
  }
  const ids = new Set<string>();
  for (const list of groups.values()) {
    if (list.length > 1) for (const id of list) ids.add(id);
  }
  return ids;
}

export async function createClientExportPlan(input: {
  caseId: string; scope: CollabScope; destinationId: string;
}): Promise<LogExportPreview> {
  const local = getCaseRow(input.caseId);
  if (!local) throw new RemoteCollabError('案件不存在', 404, 'CASE_NOT_FOUND');
  // 已由个人空间同步接管的案件：旧导出/Agent/MCP 入口拒绝，必须走桌面端 V2 清单。
  assertCaseNotV2LegacyExport(getDb(), input.caseId);
  if (collabMode() !== 'remote' && input.scope === 'team') {
    throw new RemoteCollabError('本机模式没有中央团队事实源', 409, 'EXPORT_SCOPE_CHANGED');
  }
  if (collabMode() === 'remote' && input.scope !== 'team') {
    throw new RemoteCollabError('团队日志不能通过改参数降级成私有导出', 409, 'EXPORT_SCOPE_CHANGED');
  }
  const ownerKey = expectedOwnerKey(input.scope);
  const db = getDb();
  ensureCollabLocalSchema(db);
  const planId = randomUUID();
  const capturedAt = new Date().toISOString();
  const team = input.scope === 'team' ? await teamClientLogs(input.caseId) : null;
  const logs = team?.logs || listCaseLogs(input.caseId);
  let realRootPath = '';
  try { realRootPath = fs.realpathSync.native(local.rootPath); }
  catch { throw new RemoteCollabError('案件目录当前不可访问，无法预览客户版导出', 409, 'EXPORT_DESTINATION_CHANGED'); }
  const plan: ClientPlan = {
    planId, caseId: input.caseId, caseName: local.profile.caseName, caseNumber: local.profile.caseNumber || '',
    rootPath: local.rootPath, realRootPath, scope: input.scope, destinationId: input.destinationId, logs,
    capturedAt, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    ...(team ? { snapshotId: team.snapshotId, watermark: team.watermark } : {}),
    manifestDigest: team?.manifestDigest || digestCollabContent(logs)
  };
  db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?, 'verified',?,?)`)
    .run(planId, `plan:${planId}`, ownerKey,
      'client-export-plan', JSON.stringify(plan), plan.manifestDigest, capturedAt, capturedAt);
  const ordered = [...logs].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  // 内部记录绝不进入客户版；其余逐条列出，疑似重复或含内部表述的默认不选并标注待核实。
  const visibleLogs = ordered.filter((log) => log.clientVisible !== false);
  const hiddenLogs = ordered.filter((log) => log.clientVisible === false);
  const duplicateIds = clientDuplicateLogIds(visibleLogs);
  const dates = visibleLogs.map((log) => log.date).filter(Boolean).sort();
  const duplicateGroups = new Map<string, CaseLogEntry[]>();
  for (const log of visibleLogs) {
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
      message: `疑似同源或同内容重复 ${group.length} 条，请逐条确认是否纳入客户版`
    }));
  const exclusions: LogExportPreview['exclusions'] = [];
  if (input.scope === 'private') exclusions.push({ code: 'private_scope', count: 1, message: '本文件仅含本机私有日志，不包含团队只读副本' });
  if (hiddenLogs.length > 0) exclusions.push({ code: 'internal_logs', count: hiddenLogs.length, message: '内部记录默认不进入客户版，已从清单排除' });
  return {
    planId, scope: input.scope, purpose: 'client_report', caseIds: [input.caseId],
    destinationId: input.destinationId, destinationLabel: local.rootPath,
    ...(team ? { snapshotId: team.snapshotId, watermark: team.watermark } : {}),
    capturedAt, expiresAt: plan.expiresAt, entryCount: visibleLogs.length,
    estimatedBytes: visibleLogs.reduce((sum, log) => sum + Buffer.byteLength(log.content), 0) + 32 * 1024,
    exclusions,
    manifestDigest: plan.manifestDigest,
    caseName: local.profile.caseName,
    caseNumber: local.profile.caseNumber || '',
    source: input.scope === 'team' ? 'remote' : 'local',
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    formats: ['docx', 'jpg'],
    shareScopeLabel: input.scope === 'team' ? '团队中央授权快照（仅生成文件，不自动发送）' : '本机私有（仅本机，不自动发送）',
    entries: visibleLogs.map((log) => ({
      logId: log.id,
      date: log.date,
      content: log.content,
      needsReview: duplicateIds.has(log.id) || CLIENT_REVIEW_PATTERN.test(log.content)
    })),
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

export interface ClientExportConfirmedEntry {
  logId: string;
  included: boolean;
  /** 用户可独立编辑对客文本；缺省沿用原日志正文。 */
  clientContent?: string;
}

function resolveConfirmedClientLogs(plan: ClientPlan, confirmedEntries: unknown): CaseLogEntry[] {
  if (!Array.isArray(confirmedEntries) || confirmedEntries.length === 0) {
    throw new RemoteCollabError('生成客户版前必须逐条确认实际对客清单', 400, 'EXPORT_CONFIRMATION_REQUIRED');
  }
  const hiddenIds = new Set(plan.logs.filter((log) => log.clientVisible === false).map((log) => log.id));
  const byId = new Map(plan.logs.map((log) => [log.id, log]));
  const seen = new Set<string>();
  const selected: CaseLogEntry[] = [];
  for (const raw of confirmedEntries) {
    const item = raw as Partial<ClientExportConfirmedEntry>;
    if (!item || typeof item.logId !== 'string' || typeof item.included !== 'boolean') {
      throw new RemoteCollabError('已确认清单格式无效', 400, 'EXPORT_CONFIRMATION_INVALID');
    }
    if (seen.has(item.logId)) {
      throw new RemoteCollabError('已确认清单存在重复条目', 400, 'EXPORT_CONFIRMATION_INVALID');
    }
    seen.add(item.logId);
    const original = byId.get(item.logId);
    if (!original) {
      throw new RemoteCollabError('已确认清单包含计划外条目，请重新预览', 409, 'EXPORT_MANIFEST_CHANGED');
    }
    if (!item.included) continue;
    if (hiddenIds.has(item.logId)) {
      throw new RemoteCollabError('内部记录不能进入客户版', 409, 'EXPORT_INTERNAL_CONTENT_BLOCKED');
    }
    const content = (typeof item.clientContent === 'string' ? item.clientContent : original.content).trim();
    if (!content) throw new RemoteCollabError('选中的对客文本不能为空', 400, 'EXPORT_CONFIRMATION_INVALID');
    if (Array.from(content).length > 20_000) throw new RemoteCollabError('对客文本超过长度上限', 413, 'TEXT_TOO_LONG');
    selected.push({ ...original, content });
  }
  for (const log of plan.logs) {
    if (hiddenIds.has(log.id)) continue;
    if (!seen.has(log.id)) {
      throw new RemoteCollabError('已确认清单必须覆盖全部可对客日志（逐条选择纳入或排除）', 400, 'EXPORT_CONFIRMATION_INCOMPLETE');
    }
  }
  return selected
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export async function executeClientExport(input: {
  caseId: string; planId: string; operationId: string;
  confirmedManifestDigest?: string;
  confirmedEntries?: ClientExportConfirmedEntry[];
  timelineRenderer?: Parameters<typeof exportCaseWorkLogs>[0]['timelineRenderer'];
}): Promise<CaseWorkLogExportResult> {
  const db = getDb();
  assertCaseNotV2LegacyExport(db, input.caseId);
  if (!input.confirmedManifestDigest) {
    throw new RemoteCollabError('生成客户版前必须确认已预览的实际清单', 400, 'EXPORT_MANIFEST_REQUIRED');
  }
  const plan = readPlan(input.planId);
  if (plan.caseId !== input.caseId) throw new RemoteCollabError('客户版计划与当前案件不一致', 409, 'EXPORT_SCOPE_CHANGED');
  if (input.confirmedManifestDigest !== plan.manifestDigest) {
    throw new RemoteCollabError('已确认的清单与计划不一致，请重新预览', 409, 'EXPORT_MANIFEST_CHANGED');
  }
  const currentRoot = currentCaseRootForPlan(plan);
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
  const selectedLogs = resolveConfirmedClientLogs(plan, input.confirmedEntries);
  let task: ReturnType<typeof createCollabJob>;
  try {
    task = createCollabJob(db, {
      operationId: input.operationId,
      ownerKey: expectedOwnerKey(plan.scope),
      kind: 'client-export',
      plan: { planId: plan.planId, caseId: plan.caseId, manifestDigest: plan.manifestDigest, selectedLogs }
    });
  } catch (error) {
    throw new RemoteCollabError(error instanceof Error ? error.message : String(error), 409, 'EXPORT_OPERATION_CONFLICT');
  }
  const existing = db.prepare('SELECT * FROM collab_jobs WHERE job_id=?').get(task.jobId) as
    { state: string; result_json: string | null } | undefined;
  if (existing?.state === 'verified' && existing.result_json) {
    return enrichExportResult(JSON.parse(existing.result_json) as CaseWorkLogExportResult, input.planId, input.operationId);
  }
  db.prepare('UPDATE collab_jobs SET state=?,error=NULL,updated_at=? WHERE job_id=?')
    .run('running', new Date().toISOString(), task.jobId);
  try {
    const rawResult = await exportCaseWorkLogs({
      caseId: plan.caseId, caseName: plan.caseName, rootPath: currentRoot,
      now: new Date(plan.capturedAt), logs: selectedLogs, operationId: input.operationId,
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
  assertCaseNotV2LegacyExport(db, input.caseId);
  const plan = readPlan(input.planId);
  if (plan.caseId !== input.caseId) throw new RemoteCollabError('客户版计划与当前案件不一致', 409, 'EXPORT_SCOPE_CHANGED');
  const currentRoot = currentCaseRootForPlan(plan);
  const job = db.prepare("SELECT job_id,plan_json,state,result_json,owner_key FROM collab_jobs WHERE operation_id=? AND kind='client-export'")
    .get(input.operationId) as { job_id: string; plan_json: string; state: string; result_json: string | null; owner_key: string } | undefined;
  if (!job) throw new RemoteCollabError('没有找到该导出操作号的记录', 404, 'EXPORT_OPERATION_NOT_FOUND');
  if (job.owner_key !== expectedOwnerKey(plan.scope)) {
    throw new RemoteCollabError('该导出操作不属于当前成员或工作区', 403, 'EXPORT_OPERATION_FORBIDDEN');
  }
  const jobPlan = JSON.parse(job.plan_json) as { planId: string; selectedLogs?: CaseLogEntry[] };
  if (jobPlan.planId !== input.planId) {
    throw new RemoteCollabError('补图请求与原导出计划不一致', 409, 'EXPORT_PLAN_MISMATCH');
  }
  // 历史任务缺 selectedLogs 时 fail-closed：绝不回退到未筛选的 plan.logs（可能含内部记录）。
  if (!Array.isArray(jobPlan.selectedLogs) || jobPlan.selectedLogs.length === 0) {
    throw new RemoteCollabError('原导出任务缺少已确认的对客日志清单，请重新预览并生成', 409, 'EXPORT_MANIFEST_MISSING');
  }
  if (plan.scope !== 'team') {
    const currentDigest = digestCollabContent(listCaseLogs(plan.caseId));
    if (currentDigest !== plan.manifestDigest) {
      throw new RemoteCollabError('原计划快照已过期（日志内容已变化），请重新预览后再生成', 409, 'EXPORT_SNAPSHOT_CHANGED');
    }
  } else {
    const config = readRemoteCollabConfig();
    if (!config) throw new RemoteCollabError('中央身份已变化', 401, 'REMOTE_NOT_CONFIGURED');
    if (!plan.snapshotId) throw new RemoteCollabError('原计划缺少中央快照凭据，请重新预览', 409, 'EXPORT_SNAPSHOT_CHANGED');
    // 撤权/快照过期校验必须先于任何“已有 JPG 直接返回”的快捷路径。
    await remoteCollabRequest(config, {
      method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot/${encodeURIComponent(plan.snapshotId)}/verify`
    });
  }
  const previous = job.result_json ? JSON.parse(job.result_json) as CaseWorkLogExportResult : null;
  if (!previous?.wordDocument) {
    throw new RemoteCollabError('尚未生成原 Word 文件，不能单独补生成时间轴', 409, 'WORD_CREDENTIAL_MISSING');
  }
  // 旧 JPG 复用前先认证原 Word 仍存在且摘要未变。
  assertWordCredentialValid(plan, currentRoot, previous.wordDocument);
  if (previous.timelineDocument) {
    // 已有 JPG：核对磁盘凭据仍有效才直接返回；缺失/变化时重新补图。
    try {
      const dir = resolveSafeCasePath(currentRoot, WORK_LOG_EXPORT_FOLDER);
      const timelineAbs = path.join(dir, previous.timelineDocument.fileName);
      if (fs.existsSync(timelineAbs)) {
        const stat = fs.statSync(timelineAbs);
        if (stat.isFile() && fileSha256(timelineAbs) === previous.timelineDocument.sha256) return previous;
      }
    } catch { /* 凭据失效则继续校验 Word 并补图 */ }
  }
  const rawResult = await exportTimelineOnly({
    caseId: plan.caseId, caseName: plan.caseName, rootPath: currentRoot,
    now: new Date(plan.capturedAt), logs: jobPlan.selectedLogs,
    operationId: input.operationId, existingWordDocument: previous.wordDocument,
    ...(input.timelineRenderer ? { timelineRenderer: input.timelineRenderer } : {})
  });
  const result = enrichExportResult(rawResult, plan.planId, input.operationId);
  db.prepare('UPDATE collab_jobs SET state=?,result_json=?,updated_at=? WHERE job_id=?')
    .run('verified', JSON.stringify(result), new Date().toISOString(), job.job_id);
  return result;
}


// ─── M2.4 个人空间 V2 客户版导出：中央先过滤、清单绑定版本与对客许可 ───────────────
/** P2-3：首版客户版成品仅允许写入非同步本机目录，禁止直接落入坚果云等同步根。 */
export function assertV2ExportDestinationSafe(rootPath: string): void {
  const check = isInsideNutstoreSyncRoot(rootPath);
  if (check.inside) {
    throw new RemoteCollabError(
      '客户版导出落点位于坚果云/同步目录（首版仅允许非同步本机目录），请改用本机私有落点后重新预览',
      409, 'EXPORT_DESTINATION_SYNCED_CONFLICT', { matchedRoot: check.matchedRoot }
    );
  }
}
interface ClientPlanV2 {
  planId: string;
  profileId: string;
  caseId: string;
  portableCaseId: string;
  caseName: string;
  caseNumber: string;
  rootPath: string;
  realRootPath: string;
  destinationId: string;
  logs: CaseLogEntry[];
  capturedAt: string;
  expiresAt: string;
  snapshotId: string;
  watermark: number;
  snapshotManifestDigest: string;
  manifestDigest: string;
}

function requireV2ExportProfile(profileId: string): void {
  const db = getDb();
  ensureLogLocalSchemaV2(db);
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new RemoteCollabError('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  if (profile.spaceKind !== 'personal' || !profile.featureFlags.personalSync) {
    throw new RemoteCollabError('该工作区个人日志同步开关未开启', 403, 'FEATURE_DISABLED');
  }
  assertWorkLogProfileReadableV2(db, profileId);
}

async function fetchV2ClientReportSnapshot(
  profile: { profileId: string; workspaceId: string },
  portableCaseId: string
): Promise<{
  items: Array<{ logId: string; logDate: string; content: string; clientVisible: boolean }>;
  snapshotId: string; watermark: number; snapshotManifestDigest: string;
}> {
  const pages: Array<{
    protocolVersion?: number; snapshotId: string; watermark: number; epoch: number; authzVersion: number;
    manifestDigest: string; totalCount: number; items: Array<Record<string, unknown>>;
    nextPageToken?: string | null;
  }> = [];
  let snapshotId = '';
  let pageToken = '';
  for (let index = 0; index < 1000; index += 1) {
    const query = pageToken
      ? `purpose=client_report&snapshotId=${encodeURIComponent(snapshotId)}&pageToken=${encodeURIComponent(pageToken)}&pageSize=100`
      : `purpose=client_report&portableCaseId=${encodeURIComponent(portableCaseId)}&pageSize=100`;
    const raw = await workLogV2Request<typeof pages[number]>(profile.profileId, {
      method: 'GET', path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/snapshot?${query}`
    });
    if (!raw || (raw.protocolVersion !== undefined && raw.protocolVersion !== 2)) {
      throw new RemoteCollabError('客户版快照协议无效', 409, 'EXPORT_SNAPSHOT_CHANGED');
    }
    if (!snapshotId) snapshotId = raw.snapshotId;
    const first = pages[0];
    if (!first) pages.push(raw);
    else {
      if (raw.snapshotId !== first.snapshotId || raw.watermark !== first.watermark
        || raw.manifestDigest !== first.manifestDigest || raw.totalCount !== first.totalCount
        || raw.items.length === 0 && raw.nextPageToken) {
        throw new RemoteCollabError('客户版快照分页不一致，已停止导出', 409, 'EXPORT_SNAPSHOT_CHANGED');
      }
      pages.push(raw);
    }
    pageToken = raw.nextPageToken || '';
    if (!pageToken) break;
  }
  const first = pages[0];
  if (!first) throw new RemoteCollabError('客户版快照为空', 409, 'EXPORT_NO_ELIGIBLE_LOGS');
  const rawItems = pages.flatMap((page) => page.items);
  if (rawItems.length !== first.totalCount) {
    throw new RemoteCollabError('客户版快照分页不完整，已停止导出', 409, 'EXPORT_SNAPSHOT_CHANGED');
  }
  const verified = await workLogV2Request<{
    valid?: boolean; snapshotId?: string; watermark?: number; manifestDigest?: string; totalCount?: number;
  }>(profile.profileId, {
    method: 'GET',
    path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/snapshot/${encodeURIComponent(first.snapshotId)}/verify`
  });
  if (verified.valid !== true || verified.snapshotId !== first.snapshotId
    || Number(verified.watermark) !== first.watermark || verified.manifestDigest !== first.manifestDigest
    || Number(verified.totalCount) !== first.totalCount) {
    throw new RemoteCollabError('中央客户版快照校验未通过，已停止导出', 409, 'EXPORT_SNAPSHOT_CHANGED');
  }
  const items = rawItems.map((item) => {
    const payload = item.payload as Record<string, unknown>;
    if (payload.clientVisible !== true || payload.deleted === true || typeof payload.content !== 'string') {
      throw new RemoteCollabError('中央快照包含未获准对客的正文，已停止导出', 409, 'EXPORT_INTERNAL_CONTENT_BLOCKED');
    }
    return {
      logId: String(item.objectId || payload.logId), logDate: String(payload.logDate),
      content: String(payload.content), clientVisible: true
    };
  });
  return {
    items, snapshotId: first.snapshotId, watermark: Number(first.watermark),
    snapshotManifestDigest: first.manifestDigest
  };
}

function countKnownInternalLogs(profileId: string, portableCaseId: string, visibleCount: number): number {
  try {
    const db = getDb();
    ensureLogLocalSchemaV2(db);
    const key = getProfileKey(profileId);
    const rows = listProjectionRowsV2(db, profileId).filter((row) => row.portable_case_id === portableCaseId && row.deleted === 0);
    let hidden = 0;
    for (const row of rows) {
      const payload = decryptProjectionRowV2(key, row);
      if (payload.audience !== 'personal' || payload.clientVisible !== true) hidden += 1;
    }
    return Math.max(0, hidden, rows.length - visibleCount);
  } catch { return 0; }
}

export async function createV2ClientExportPlan(input: {
  profileId: string; caseId?: string; localCaseId?: string; portableCaseId?: string; destinationId: string;
}): Promise<LogExportPreview> {
  requireV2ExportProfile(input.profileId);
  const db = getDb();
  ensureLogLocalSchemaV2(db);
  const profile = getProfilePublicV2Safe(input.profileId);
  const mapping = resolveCaseMappingForProfile(db, input.profileId, {
    ...(input.caseId || input.localCaseId ? { localCaseId: input.caseId || input.localCaseId } : {}),
    ...(input.portableCaseId ? { portableCaseId: input.portableCaseId } : {})
  });
  if (mapping.ambiguous) throw new RemoteCollabError('案件映射待匹配，不能导出', 409, 'CASE_MAPPING_PENDING');
  if (!mapping.portableCaseId) throw new RemoteCollabError('必须明确已核验的跨机案件范围', 409, 'EXPORT_SCOPE_REQUIRED');
  const localCaseId = mapping.localCaseId;
  const local = localCaseId ? getCaseRow(localCaseId) : null;
  if (!localCaseId || !local) {
    if (localCaseId) throw new RemoteCollabError('案件不存在', 404, 'CASE_NOT_FOUND');
    throw new RemoteCollabError('跨机案件尚未关联本机卷宗与落点，需先核对映射', 409, 'CASE_MAPPING_REQUIRED');
  }
  const mappedCaseId: string = localCaseId;

  let snapshot;
  try {
    snapshot = await fetchV2ClientReportSnapshot(profile, mapping.portableCaseId);
  } catch (error) {
    if (error instanceof RemoteCollabError && error.statusCode === 403 && error.code === 'FORBIDDEN'
      && String((error.details as { reason?: string } | undefined)?.reason ?? '') === 'CLIENT_VISIBLE_REQUIRED') {
      throw new RemoteCollabError('本案没有已获准对客的日志，不生成空文件', 409, 'EXPORT_NO_ELIGIBLE_LOGS');
    }
    throw error;
  }
  if (snapshot.items.length === 0) {
    throw new RemoteCollabError('本案没有已获准对客的日志，不生成空文件', 409, 'EXPORT_NO_ELIGIBLE_LOGS');
  }
  const logs: CaseLogEntry[] = snapshot.items.map((item) => ({
    id: item.logId, caseId: mappedCaseId, caseName: String(local.profile.caseName || ''), date: item.logDate,
    content: item.content, source: 'manual' as const, authorId: null, authorName: null, createdAt: '',
    teamReadOnly: true, clientVisible: true
  })).sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id));
  const manifestDigest = digestCollabContent(logs);
  assertV2ExportDestinationSafe(local.rootPath);
  let realRootPath = '';
  try { realRootPath = fs.realpathSync.native(local.rootPath); }
  catch { throw new RemoteCollabError('案件目录当前不可访问，无法预览客户版导出', 409, 'EXPORT_DESTINATION_CHANGED'); }
  const planId = randomUUID();
  const capturedAt = new Date().toISOString();
  const plan: ClientPlanV2 = {
    planId, profileId: input.profileId, caseId: mappedCaseId, portableCaseId: mapping.portableCaseId,
    caseName: String(local.profile.caseName || ''), caseNumber: local.profile.caseNumber || '',
    rootPath: local.rootPath, realRootPath, destinationId: input.destinationId, logs,
    capturedAt, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    snapshotId: snapshot.snapshotId, watermark: snapshot.watermark,
    snapshotManifestDigest: snapshot.snapshotManifestDigest, manifestDigest
  };
  db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?, 'verified',?,?)`)
    .run(planId, `plan-v2:${planId}`, `v2:${input.profileId}`, 'client-export-plan-v2',
      JSON.stringify(plan), manifestDigest, capturedAt, capturedAt);
  const ordered = logs;
  const hiddenCount = countKnownInternalLogs(input.profileId, mapping.portableCaseId, logs.length);
  const duplicateIds = clientDuplicateLogIds(ordered);
  const dates = ordered.map((log) => log.date).filter(Boolean).sort();
  const duplicateGroups = new Map<string, CaseLogEntry[]>();
  for (const log of ordered) {
    const key = log.sourceDeadlineId ? `deadline:${log.sourceDeadlineId}` : `content:${log.date}:${log.content.trim().replace(/\s+/g, ' ')}`;
    const group = duplicateGroups.get(key) || [];
    group.push(log);
    duplicateGroups.set(key, group);
  }
  const suspectedDuplicates = Array.from(duplicateGroups.values()).filter((group) => group.length > 1).map((group) => ({
    date: group[0]!.date, logIds: group.map((log) => log.id),
    message: `疑似同源或同内容重复 ${group.length} 条，请逐条确认是否纳入客户版`
  }));
  const exclusions: LogExportPreview['exclusions'] = [];
  if (hiddenCount > 0) exclusions.push({ code: 'internal_logs', count: hiddenCount, message: '内部或未获准对客记录已由中央排除，不进入清单' });
  return {
    planId, scope: 'private', purpose: 'client_report', caseIds: [mappedCaseId],
    destinationId: input.destinationId, destinationLabel: local.rootPath,
    snapshotId: snapshot.snapshotId, watermark: snapshot.watermark,
    capturedAt, expiresAt: plan.expiresAt, entryCount: ordered.length,
    estimatedBytes: ordered.reduce((sum, log) => sum + Buffer.byteLength(log.content), 0) + 32 * 1024,
    exclusions, manifestDigest, caseName: String(local.profile.caseName || ''),
    caseNumber: local.profile.caseNumber || '', source: 'local',
    dateRange: dates.length ? { from: dates[0]!, to: dates[dates.length - 1]! } : null,
    formats: ['docx', 'jpg'],
    shareScopeLabel: '个人空间（仅生成文件，不自动发送）',
    entries: ordered.map((log) => ({
      logId: log.id, date: log.date, content: log.content,
      needsReview: duplicateIds.has(log.id) || CLIENT_REVIEW_PATTERN.test(log.content)
    })),
    suspectedDuplicates
  };
}

function getProfilePublicV2Safe(profileId: string) {
  const db = getDb();
  ensureLogLocalSchemaV2(db);
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new RemoteCollabError('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  return { profileId, workspaceId: profile.workspaceId, memberUuid: profile.memberUuid };
}

function readPlanV2(planId: string, profileId?: string): ClientPlanV2 {
  const db = getDb();
  ensureLogLocalSchemaV2(db);
  const row = db.prepare("SELECT plan_json,owner_key,state,result_json FROM collab_jobs WHERE job_id=? AND kind='client-export-plan-v2'")
    .get(planId) as { plan_json: string; owner_key: string } | undefined;
  if (!row) throw new RemoteCollabError('客户版导出计划不存在', 404, 'EXPORT_PLAN_NOT_FOUND');
  const plan = JSON.parse(row.plan_json) as ClientPlanV2;
  if (profileId && plan.profileId !== profileId) throw new RemoteCollabError('导出计划不属于当前同步分区', 403, 'EXPORT_PLAN_FORBIDDEN');
  if (row.owner_key !== `v2:${plan.profileId}`) throw new RemoteCollabError('导出计划不属于当前同步分区', 403, 'EXPORT_PLAN_FORBIDDEN');
  if (Date.parse(plan.expiresAt) <= Date.now()) throw new RemoteCollabError('客户版导出计划已过期，请重新预览', 409, 'EXPORT_PLAN_EXPIRED');
  return plan;
}

async function revalidateV2PlanLogs(plan: ClientPlanV2): Promise<void> {
  requireV2ExportProfile(plan.profileId);
  const profile = getProfilePublicV2Safe(plan.profileId);
  const fresh = await fetchV2ClientReportSnapshot(profile, plan.portableCaseId).catch((error) => {
    if (error instanceof RemoteCollabError && error.statusCode === 403) {
      throw new RemoteCollabError('日志已改为不可对客或授权已收回，旧计划失效', 409, 'EXPORT_INTERNAL_CONTENT_BLOCKED');
    }
    throw error;
  });
  const freshLogs: CaseLogEntry[] = fresh.items.map((item) => ({
    id: item.logId, caseId: plan.caseId, caseName: plan.caseName, date: item.logDate,
    content: item.content, source: 'manual' as const, authorId: null, authorName: null, createdAt: '',
    teamReadOnly: true, clientVisible: true
  })).sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id));
  const freshDigest = digestCollabContent(freshLogs);
  if (freshDigest !== plan.manifestDigest) {
    const planIds = new Set(plan.logs.map((log) => log.id));
    const freshIds = new Set(freshLogs.map((log) => log.id));
    const missing = [...planIds].some((id) => !freshIds.has(id));
    throw new RemoteCollabError(
      missing ? '部分日志已改为不可对客、被删除或授权失效，旧计划失效' : '日志内容在预览后已变化，请重新预览',
      409, missing ? 'EXPORT_INTERNAL_CONTENT_BLOCKED' : 'EXPORT_SNAPSHOT_CHANGED'
    );
  }
}

export async function executeV2ClientExport(input: {
  profileId: string; caseId: string; planId: string; operationId: string;
  confirmedManifestDigest?: string;
  confirmedEntries?: ClientExportConfirmedEntry[];
  timelineRenderer?: Parameters<typeof exportCaseWorkLogs>[0]['timelineRenderer'];
}): Promise<CaseWorkLogExportResult> {
  const db = getDb();
  if (!input.confirmedManifestDigest) {
    throw new RemoteCollabError('生成客户版前必须确认已预览的实际清单', 400, 'EXPORT_MANIFEST_REQUIRED');
  }
  const plan = readPlanV2(input.planId, input.profileId);
  if (plan.caseId !== input.caseId) throw new RemoteCollabError('客户版计划与当前案件不一致', 409, 'EXPORT_SCOPE_CHANGED');
  if (input.confirmedManifestDigest !== plan.manifestDigest) {
    throw new RemoteCollabError('已确认的清单与计划不一致，请重新预览', 409, 'EXPORT_MANIFEST_CHANGED');
  }
  const local = getCaseRow(plan.caseId);
  if (!local) throw new RemoteCollabError('案件不存在或已移出平台', 404, 'CASE_NOT_FOUND');
  assertV2ExportDestinationSafe(local.rootPath);
  let real = '';
  try { real = fs.realpathSync.native(local.rootPath); } catch { real = ''; }
  if (!real || real !== plan.realRootPath) {
    throw new RemoteCollabError('案件目录或挂载点已变化，请重新预览', 409, 'EXPORT_DESTINATION_CHANGED');
  }
  await revalidateV2PlanLogs(plan);
  const pseudoPlan: ClientPlan = {
    planId: plan.planId, caseId: plan.caseId, caseName: plan.caseName, caseNumber: plan.caseNumber,
    rootPath: plan.rootPath, realRootPath: plan.realRootPath, scope: 'private',
    destinationId: plan.destinationId, logs: plan.logs, capturedAt: plan.capturedAt,
    expiresAt: plan.expiresAt, manifestDigest: plan.manifestDigest
  };
  const selectedLogs = resolveConfirmedClientLogs(pseudoPlan, input.confirmedEntries);
  let task: ReturnType<typeof createCollabJob>;
  try {
    task = createCollabJob(db, {
      operationId: input.operationId, ownerKey: `v2:${plan.profileId}`, kind: 'client-export-v2',
      plan: { planId: plan.planId, caseId: plan.caseId, manifestDigest: plan.manifestDigest, selectedLogs }
    });
  } catch (error) {
    throw new RemoteCollabError(error instanceof Error ? error.message : String(error), 409, 'EXPORT_OPERATION_CONFLICT');
  }
  const existing = db.prepare('SELECT state,result_json FROM collab_jobs WHERE job_id=?').get(task.jobId) as
    { state: string; result_json: string | null } | undefined;
  if (existing?.state === 'verified' && existing.result_json) {
    return enrichExportResult(JSON.parse(existing.result_json) as CaseWorkLogExportResult, input.planId, input.operationId);
  }
  db.prepare('UPDATE collab_jobs SET state=?,error=NULL,updated_at=? WHERE job_id=?')
    .run('running', new Date().toISOString(), task.jobId);
  try {
    const rawResult = await exportCaseWorkLogs({
      caseId: plan.caseId, caseName: plan.caseName, rootPath: local.rootPath,
      now: new Date(plan.capturedAt), logs: selectedLogs, operationId: input.operationId,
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

export async function retryV2ClientExportTimeline(input: {
  profileId: string; caseId: string; planId: string; operationId: string;
  timelineRenderer?: Parameters<typeof exportCaseWorkLogs>[0]['timelineRenderer'];
}): Promise<CaseWorkLogExportResult> {
  const db = getDb();
  const plan = readPlanV2(input.planId, input.profileId);
  if (plan.caseId !== input.caseId) throw new RemoteCollabError('客户版计划与当前案件不一致', 409, 'EXPORT_SCOPE_CHANGED');
  const local = getCaseRow(plan.caseId);
  if (!local) throw new RemoteCollabError('案件不存在或已移出平台', 404, 'CASE_NOT_FOUND');
  // P2-A：补图与预览/生成一致，落点若处于坚果云同步根必须拒绝。
  assertV2ExportDestinationSafe(local.rootPath);
  let real = '';
  try { real = fs.realpathSync.native(local.rootPath); } catch { real = ''; }
  if (!real || real !== plan.realRootPath) {
    throw new RemoteCollabError('案件目录或挂载点已变化，请重新预览', 409, 'EXPORT_DESTINATION_CHANGED');
  }
  // 撤权/对客标记变化/快照过期必须先于任何“已有 JPG 直接返回”的快捷路径。
  await revalidateV2PlanLogs(plan);
  const job = db.prepare("SELECT job_id,plan_json,owner_key FROM collab_jobs WHERE operation_id=? AND kind='client-export-v2'")
    .get(input.operationId) as { job_id: string; plan_json: string; owner_key: string } | undefined;
  if (!job) throw new RemoteCollabError('没有找到该导出操作号的记录', 404, 'EXPORT_OPERATION_NOT_FOUND');
  if (job.owner_key !== `v2:${plan.profileId}`) throw new RemoteCollabError('该导出操作不属于当前同步分区', 403, 'EXPORT_OPERATION_FORBIDDEN');
  const jobPlan = JSON.parse(job.plan_json) as { planId: string; selectedLogs?: CaseLogEntry[] };
  if (jobPlan.planId !== input.planId) throw new RemoteCollabError('补图请求与原导出计划不一致', 409, 'EXPORT_PLAN_MISMATCH');
  if (!Array.isArray(jobPlan.selectedLogs) || jobPlan.selectedLogs.length === 0) {
    throw new RemoteCollabError('原导出任务缺少已确认的对客日志清单，请重新预览并生成', 409, 'EXPORT_MANIFEST_MISSING');
  }
  const previousRow = await db.prepare('SELECT result_json FROM collab_jobs WHERE job_id=?').get(job.job_id) as
    { result_json: string | null } | undefined;
  const previous = previousRow?.result_json ? JSON.parse(previousRow.result_json) as CaseWorkLogExportResult : null;
  if (!previous?.wordDocument) {
    throw new RemoteCollabError('尚未生成原 Word 文件，不能单独补生成时间轴', 409, 'WORD_CREDENTIAL_MISSING');
  }
  const pseudoPlan: ClientPlan = {
    planId: plan.planId, caseId: plan.caseId, caseName: plan.caseName, caseNumber: plan.caseNumber,
    rootPath: plan.rootPath, realRootPath: plan.realRootPath, scope: 'private',
    destinationId: plan.destinationId, logs: plan.logs, capturedAt: plan.capturedAt,
    expiresAt: plan.expiresAt, manifestDigest: plan.manifestDigest
  };
  assertWordCredentialValid(pseudoPlan, local.rootPath, previous.wordDocument);
  if (previous.timelineDocument) {
    try {
      const dir = resolveSafeCasePath(local.rootPath, WORK_LOG_EXPORT_FOLDER);
      const timelineAbs = path.join(dir, previous.timelineDocument.fileName);
      if (fs.existsSync(timelineAbs)) {
        const stat = fs.statSync(timelineAbs);
        if (stat.isFile() && fileSha256(timelineAbs) === previous.timelineDocument.sha256) return previous;
      }
    } catch { /* continue to regenerate jpg */ }
  }
  const rawResult = await exportTimelineOnly({
    caseId: plan.caseId, caseName: plan.caseName, rootPath: local.rootPath,
    now: new Date(plan.capturedAt), logs: jobPlan.selectedLogs,
    operationId: input.operationId, existingWordDocument: previous.wordDocument,
    ...(input.timelineRenderer ? { timelineRenderer: input.timelineRenderer } : {})
  });
  const result = enrichExportResult(rawResult, plan.planId, input.operationId);
  db.prepare('UPDATE collab_jobs SET state=?,result_json=?,updated_at=? WHERE job_id=?')
    .run('verified', JSON.stringify(result), new Date().toISOString(), job.job_id);
  return result;
}
