import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import {
  localDateString,
  digestCollabContent,
  canonicalizeCollabJson,
  type TeamLogAction,
  type CaseLogUpdateInput,
  type CaseTodosLogsBatchOperation,
  type CaseTodosLogsDeleteInput,
  type ConvertDeadlineToLogInput,
  type CreateTeamTodoInput,
  type AddTeamTodoEventInput,
  type TeamTodoConfigPatch
} from '@litigation/shared';
import { monitorTeamLogs } from '../modules/teamCollab/watch.js';
import { teamLogs } from '../modules/teamCollab/logSync.js';
import { getCaseRow, getDb } from '../db.js';
import { isWorkbenchSessionRequest, verifyWorkbenchSessionRequest } from '../workbenchSession.js';
import { caseEvents } from '../caseManager.js';
import { bindings, sharedNodes } from '../sharedLedger.js';
import {
  addCaseLog,
  assignDailyCaseLog,
  CaseLogError,
  convertDeadlineToLog,
  getCaseLog,
  listCaseLogs,
  listUnassignedCaseLogs,
  listPendingDailyCaseLogs,
  recordDailyCaseLog,
  updateCaseLog
} from '../caseLogService.js';
import { applyCaseTodosLogsBatch, getCaseTodosAndLogsSnapshot, normalizedDeleteRequest, validateAndBuildDeleteSummary } from '../caseTodosLogsBatchService.js';
import { exportCaseWorkLogs } from '../caseLogExporter.js';
import { AgentApprovalError, withAgentApproval } from '../agentApprovals.js';
import { safeApprovalText } from '../modules/system/approvalTargets.js';
import { privateScopeForRequest } from '../modules/system/privateScope.js';
import { stableOperationUuid } from '../modules/teamCollab/operationIds.js';
import {
  addTeamTodoEvent,
  bindWechatUser,
  createTeamTodo,
  getTeamTodoConfig,
  getTeamTodoOverview,
  syncTeamTodos,
  updateTeamTodoConfig
} from '../teamTodoService.js';
import {
  collabMode,
  deleteRemoteCollabConfig,
  getCollabSyncStatus,
  getPublicRemoteCollabConfig,
  readRemoteCollabConfig,
  writeRemoteCollabConfig
} from '../modules/teamCollab/remoteConfig.js';
import {
  generateCaseShareKey,
  rotateCaseIdentityMarkerKey
} from '../caseIdentityMarker.js';
import { getOrEnsureCaseIdentityMarker, upsertCaseIdentityCache } from '../modules/caseManagement/folderTagService.js';
import {
  createRemoteCaseLog,
  deleteRemoteCaseLog,
  listRemoteDeletedLogs,
  listRemoteLogVersions,
  updateRemoteCaseLog
} from '../modules/teamCollab/remoteTeamLogService.js';
import { RemoteCollabError, queryRemoteOperation, remoteCollabRequest } from '../modules/teamCollab/remoteClient.js';
import { LocalLogVersionError, listDeletedLocalLogs, listLocalLogVersions, currentLocalLogRevision } from '../modules/teamCollab/localLogVersions.js';
import {
  discardSubmittedLocalLogDraft,
  LocalDraftError,
  ensureCollabLocalSchema,
  saveLocalPendingIntent,
  listLocalPendingIntents,
  clearLocalPendingIntent,
  getLocalLogDraft,
  listLocalLogDrafts,
  listRemotePendingOperations,
  saveLocalLogDraft
} from '../modules/teamCollab/localStore.js';
import {
  confirmLogRestore,
  createLogRestorePreview,
  restoreLogVersion
} from '../modules/teamCollab/logRestoreService.js';
import { LogBackupError } from '../modules/teamCollab/logBackup.js';
import {
  createLogBackupPlan,
  createV2LogBackupPlan,
  getLogBackupInventory,
  getLogBackupJob,
  listVerifiedBackupSources,
  selectLogBackup,
  startLogBackup,
  verifyLogBackupWithSelection,
  verifySelectedLogBackup
} from '../modules/teamCollab/logBackupRuntime.js';
import { convertDeadlineToRemoteLog, reconcileRemoteJournalLog } from '../modules/teamCollab/crossSystemService.js';
import { confirmLogDeletion } from '../modules/teamCollab/logDeleteService.js';
import { createClientExportPlan, executeClientExport, retryClientExportTimeline, createV2ClientExportPlan, executeV2ClientExport, retryV2ClientExportTimeline } from '../modules/teamCollab/clientExportService.js';
import { assignRemoteDailyCaseLog } from '../modules/teamCollab/remoteDailyService.js';
import { establishLocalLogBaseline } from '../modules/teamCollab/localBaselineService.js';
import {
  WorkLogV2Error, ensureLogLocalSchemaV2, getProfilePublicV2, getSyncStateV2,
  getDraftV2, listDraftsV2, saveDraftV2, discardDraftV2, discardSubmittedDraftV2,
  upsertCaseLinkV2, createWorkbenchV2Preview, consumeWorkbenchV2Preview, lockAndClearCursorV2
} from '../modules/teamCollab/logLocalStoreV2.js';
import {
  bindWorkLogProfileFromCentral, getWorkLogProfileStatusV2, syncWorkLogProfileV2
} from '../modules/teamCollab/logSyncV2.js';
import {
  listUnifiedWorkLogsV2, findProjectedLogV2, listProjectedDeletedLogsV2,
  projectedActions, resolveCaseMappingForProfile, assertLocalCaseLogWritableV2,
  assertLocalLogNotTakenOverV2
} from '../modules/teamCollab/logQuery.js';
import {
  createWorkLogDeleteConfirmationV2, createWorkLogRestoreConfirmationV2,
  enqueueWorkLogCreateV2, enqueueWorkLogUpdateV2, enqueueWorkLogDeleteV2, enqueueWorkLogRestoreV2,
  listWorkLogOutboxV2, reconcileWorkLogOperationV2
} from '../modules/teamCollab/logOutboxV2.js';
import { getProfileCredential, getProfileKey, listWorkLogProfiles, requireWorkLogProfileRow } from '../modules/teamCollab/logProfiles.js';
import { assertCaseNotTakenOverByV2 } from '../modules/teamCollab/logAuthorityV2.js';
import { workLogV2Request } from '../modules/teamCollab/logRemoteV2Client.js';
import {
  addFolderCollabTodoEvent,
  createFolderCollabLog,
  createFolderCollabTodo,
  FolderCollabError,
  getFolderCollabSnapshot
} from '../modules/teamCollab/folderCollab.js';

/** 模块 3：团队办案日志与多用户任务管理（单案日志、待办转日志、双栏批量事务、客户日志导出、每日日志与团队待办）。 */
function requestWorkbenchSessionId(req: { headers: Record<string, unknown> }): string | undefined {
  const verified = verifyWorkbenchSessionRequest(req as any);
  return verified.ok ? verified.sessionId : undefined;
}

export function registerTeamCollabRoutes(app: FastifyInstance): void {
  async function writeCaseLogs<T>(reply: FastifyReply, action: () => T | Promise<T>) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof CaseLogError || error instanceof RemoteCollabError || error instanceof LocalLogVersionError || error instanceof LogBackupError || error instanceof LocalDraftError || error instanceof WorkLogV2Error) {
        return reply.code(error.statusCode).send({
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
          ...(error instanceof RemoteCollabError ? { details: error.details } : {})
        });
      }
      throw error;
    }
  }
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/logs', async (req) => ({
    logs: listCaseLogs(req.params.caseId)
  }));
  // R10c：未委托日志（case_id IS NULL）独立入口，禁止与 caseIds 混传、禁止对客；逐条校验归属。
  function normalizeUnassignedIds(raw: unknown, optional = false): string[] | null {
    if (raw === undefined && optional) return null;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new RemoteCollabError('必须提供 1 至 100 条未委托日志 ID', 400, 'UNASSIGNED_LOG_IDS_REQUIRED');
    }
    if (raw.length > 100) {
      throw new RemoteCollabError('单次最多核对 100 条未委托日志', 400, 'UNASSIGNED_LOG_LIMIT_EXCEEDED');
    }
    const ids = raw.map((item) => (typeof item === 'string' ? item.trim() : ''));
    if (ids.some((id) => !id)) throw new RemoteCollabError('未委托日志 ID 不能为空', 400, 'UNASSIGNED_LOG_ID_INVALID');
    if (new Set(ids).size !== ids.length) throw new RemoteCollabError('未委托日志 ID 不得重复', 400, 'UNASSIGNED_LOG_ID_DUPLICATE');
    return ids;
  }
  function assertNoMixedCaseIds(body: Record<string, unknown>): void {
    const caseIds = body.caseIds;
    if (caseIds !== undefined && (!Array.isArray(caseIds) || caseIds.length > 0)) {
      throw new RemoteCollabError('未委托日志接口不得混传 caseIds，必须与案件范围分开', 400, 'MIXED_SCOPE_FORBIDDEN');
    }
  }
  function assertLocalUnassignedMode(): void {
    if (collabMode() === 'remote') {
      throw new RemoteCollabError('未委托日志只保存在本机私有库，当前远程团队模式不提供中央回退', 409, 'UNASSIGNED_LOCAL_ONLY');
    }
  }
  function requireUnassignedLogRow(logId: string): { id: string; case_id: string | null; local_deleted_revision: number | null } {
    const row = getDb().prepare('SELECT id,case_id,local_deleted_revision FROM case_logs WHERE id=?')
      .get(logId) as { id: string; case_id: string | null; local_deleted_revision: number | null } | undefined;
    if (!row) throw new RemoteCollabError('未找到该未委托日志', 404, 'NOT_FOUND');
    if (row.case_id !== null) {
      throw new RemoteCollabError('禁止把有案日志当作未委托日志访问', 403, 'CASE_SCOPE_VIOLATION');
    }
    return row;
  }
  function readUnassignedRestorePreview(previewId: string): { preview: { caseId: string | null; logId: string; previewId: string }; ownerKey: string } {
    const row = getDb().prepare("SELECT plan_json FROM collab_jobs WHERE job_id=? AND kind='log-restore-preview'")
      .get(previewId) as { plan_json: string } | undefined;
    if (!row) throw new RemoteCollabError('回退预览不存在或已过期', 404, 'PREVIEW_NOT_FOUND');
    const plan = JSON.parse(row.plan_json) as { preview?: { caseId?: string | null; logId?: string; previewId?: string } };
    if (!plan.preview || plan.preview.previewId !== previewId) {
      throw new RemoteCollabError('回退预览绑定异常', 409, 'PREVIEW_INVALID');
    }
    if (plan.preview.caseId !== null) {
      throw new RemoteCollabError('该回退预览不属于未委托日志', 403, 'CASE_SCOPE_VIOLATION');
    }
    return plan as { preview: { caseId: string | null; logId: string; previewId: string }; ownerKey: string };
  }
  function wrapRestorePreviewError(error: unknown): never {
    if (error instanceof RemoteCollabError || error instanceof LocalLogVersionError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    const statusCode = /不存在|不一致|已变化|已过期|不包含|禁止|不得|来源|缺少|无效|已使用/.test(detail) ? 409 : 400;
    throw new RemoteCollabError(`回退操作被拒绝：${detail}`, statusCode, 'RESTORE_PREVIEW_REJECTED');
  }

  app.get('/api/team-collab/unassigned-logs', async (_req, reply) => writeCaseLogs(reply, async () => {
    assertLocalUnassignedMode();
    return { logs: listUnassignedCaseLogs() };
  }));
  app.get('/api/team-collab/unassigned-logs/deleted', async (_req, reply) => writeCaseLogs(reply, async () => {
    assertLocalUnassignedMode();
    return { logs: listDeletedLocalLogs(getDb(), null) };
  }));
  app.post<{ Body: { unassignedLogIds?: unknown; caseIds?: unknown } }>(
    '/api/team-collab/unassigned-logs/versions',
    async (req, reply) => writeCaseLogs(reply, async () => {
      assertLocalUnassignedMode();
      const body = (req.body || {}) as Record<string, unknown>;
      assertNoMixedCaseIds(body);
      const ids = normalizeUnassignedIds(body.unassignedLogIds)!;
      const items = ids.map((logId) => {
        requireUnassignedLogRow(logId);
        return { logId, versions: listLocalLogVersions(getDb(), null, logId) };
      });
      return { items };
    })
  );
  app.post<{ Body: { unassignedLogIds?: unknown; caseIds?: unknown } }>(
    '/api/team-collab/unassigned-logs/deleted',
    async (req, reply) => writeCaseLogs(reply, async () => {
      assertLocalUnassignedMode();
      const body = (req.body || {}) as Record<string, unknown>;
      assertNoMixedCaseIds(body);
      const ids = normalizeUnassignedIds(body.unassignedLogIds, true);
      if (ids) for (const logId of ids) requireUnassignedLogRow(logId);
      const all = listDeletedLocalLogs(getDb(), null);
      return { logs: ids ? all.filter((log) => ids.includes(log.logId)) : all };
    })
  );
  app.post<{ Params: { logId: string } }>('/api/team-collab/unassigned-logs/:logId/baseline', async (req, reply) => writeCaseLogs(reply, async () => {
    assertLocalUnassignedMode();
    requireUnassignedLogRow(req.params.logId);
    try {
      return establishLocalLogBaseline(null, req.params.logId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new RemoteCollabError(detail, /不存在|不属于|共享/.test(detail) ? 409 : 400, 'BASELINE_FAILED');
    }
  }));
  app.post<{ Body: {
    logId?: unknown; sourceRevision?: unknown; expectedRevision?: unknown; backupId?: unknown; caseIds?: unknown;
  } }>('/api/team-collab/unassigned-logs/restore-preview', async (req, reply) => writeCaseLogs(reply, async () => {
    assertLocalUnassignedMode();
    const body = (req.body || {}) as Record<string, unknown>;
    assertNoMixedCaseIds(body);
    const logId = typeof body.logId === 'string' ? body.logId.trim() : '';
    if (!logId) throw new RemoteCollabError('缺少未委托日志 ID', 400, 'UNASSIGNED_LOG_ID_REQUIRED');
    requireUnassignedLogRow(logId);
    const sourceRevision = Number(body.sourceRevision);
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(sourceRevision) || sourceRevision < 1 || !Number.isInteger(expectedRevision) || expectedRevision < 1) {
      throw new RemoteCollabError('来源版本与所见版本必须是正整数', 400, 'REVISION_INVALID');
    }
    const backupId = typeof body.backupId === 'string' && body.backupId.trim() ? body.backupId.trim() : undefined;
    try {
      const preview = await createLogRestorePreview(getDb(), {
        caseId: null, logId, sourceRevision, expectedRevision, ...(backupId ? { backupId } : {})
      });
      if (preview.caseId !== null) throw new RemoteCollabError('回退预览范围不是未委托日志', 403, 'CASE_SCOPE_VIOLATION');
      return { preview };
    } catch (error) {
      wrapRestorePreviewError(error);
    }
  }));
  app.post<{ Body: { previewId?: unknown; operationId?: unknown; reason?: unknown; userConfirmed?: unknown } }>(
    '/api/team-collab/unassigned-logs/confirm',
    async (req, reply) => writeCaseLogs(reply, async () => {
      assertLocalUnassignedMode();
      const body = (req.body || {}) as Record<string, unknown>;
      const previewId = typeof body.previewId === 'string' ? body.previewId.trim() : '';
      const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!previewId || !operationId || !reason) throw new RemoteCollabError('确认必须携带 previewId、操作号和理由', 400, 'CONFIRMATION_FIELDS_REQUIRED');
      const { preview } = readUnassignedRestorePreview(previewId);
      requireUnassignedLogRow(preview.logId);
      try {
        return {
          confirmation: await confirmLogRestore(getDb(), {
            previewId, operationId, reason, userConfirmed: body.userConfirmed === true
          })
        };
      } catch (error) {
        wrapRestorePreviewError(error);
      }
    })
  );
  app.post<{ Body: {
    previewId?: unknown; logId?: unknown; operationId?: unknown; sourceRevision?: unknown; expectedRevision?: unknown;
    reason?: unknown; confirmationId?: unknown; caseIds?: unknown;
  } }>('/api/team-collab/unassigned-logs/restore', async (req, reply) => writeCaseLogs(reply, async () => {
    assertLocalUnassignedMode();
    const body = (req.body || {}) as Record<string, unknown>;
    assertNoMixedCaseIds(body);
    const previewId = typeof body.previewId === 'string' ? body.previewId.trim() : '';
    const logId = typeof body.logId === 'string' ? body.logId.trim() : '';
    const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!previewId || !logId || !operationId || !reason) throw new RemoteCollabError('执行回退必须携带预览、日志、操作号和理由', 400, 'RESTORE_FIELDS_REQUIRED');
    const { preview } = readUnassignedRestorePreview(previewId);
    if (preview.logId !== logId) throw new RemoteCollabError('回退预览与日志不一致', 403, 'PREVIEW_SCOPE_VIOLATION');
    requireUnassignedLogRow(logId);
    const sourceRevision = Number(body.sourceRevision);
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(sourceRevision) || !Number.isInteger(expectedRevision)) {
      throw new RemoteCollabError('来源版本与所见版本无效', 400, 'REVISION_INVALID');
    }
    try {
      const result = await restoreLogVersion(getDb(), {
        previewId, logId, operationId, sourceRevision, expectedRevision, reason,
        ...(typeof body.confirmationId === 'string' && body.confirmationId.trim() ? { confirmationId: body.confirmationId.trim() } : {})
      });
      return result;
    } catch (error) {
      wrapRestorePreviewError(error);
    }
  }));
  app.post<{ Params: { caseId: string }; Body: Parameters<typeof addCaseLog>[1] }>('/api/cases/:caseId/logs', async (req, reply) =>
    writeCaseLogs(reply, async () => {
      const log = collabMode() === 'remote'
        ? await createRemoteCaseLog(req.params.caseId, req.body)
        : addCaseLog(req.params.caseId, req.body);
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
      return log;
    }));
  app.patch<{ Params: { caseId: string; logId: string }; Body: CaseLogUpdateInput }>('/api/cases/:caseId/logs/:logId', async (req, reply) =>
    writeCaseLogs(reply, async () => {
      if (collabMode() === 'remote') {
        await updateRemoteCaseLog(req.params.caseId, req.params.logId, req.body);
        caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
        return { operationId: req.body.operationId, state: 'committed', scope: 'team' };
      }
      const log = updateCaseLog(req.params.caseId, req.params.logId, req.body);
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
      return { log };
    }));
  app.delete<{
    Params: { caseId: string; logId: string };
    Body: { expectedRevision?: number; operationId?: string; confirmationId?: string; reason?: string };
  }>('/api/cases/:caseId/logs/:logId', async (req, reply) => {
    const rawBody = (req.body || {}) as { expectedRevision?: number; operationId?: string; confirmationId?: string; reason?: string };
    const body: { expectedRevision?: number; operationId?: string; confirmationId?: string; reason?: string } = {
      ...(rawBody.expectedRevision !== undefined ? { expectedRevision: rawBody.expectedRevision } : {}),
      ...(rawBody.operationId ? { operationId: rawBody.operationId } : {}),
      ...(rawBody.confirmationId ? { confirmationId: rawBody.confirmationId } : {}),
      ...(rawBody.reason ? { reason: rawBody.reason } : {})
    };
    const userDirect = req.headers['x-litigation-direct-user'] === '1';
    if (collabMode() === 'remote') {
      if (body.expectedRevision === undefined || !body.operationId || !body.confirmationId) {
        return reply.code(400).send({ code: 'VERSION_AND_CONFIRMATION_REQUIRED', error: '远程删除必须携带所见版本、操作号和一次性确认' });
      }
    } else {
      // 已由个人空间同步接管的案件/日志：旧删除入口统一返回 426，不得因本机缺行而误报 404。
      assertLocalCaseLogWritableV2(getDb(), req.params.caseId);
      assertLocalLogNotTakenOverV2(getDb(), req.params.logId);
      const existing = getCaseLog(req.params.logId);
      if (!existing) return reply.code(404).send({ error: '未找到该工作日志' });
      if (existing.caseId !== req.params.caseId) {
        return reply.code(403).send({ code: 'CASE_SCOPE_VIOLATION', error: '禁止跨案删除其他案件的日志' });
      }
      // 所见版本、操作号与主体/对象/版本绑定的一次性确认缺一不可；直连标识不能替代确认。
      if (body.expectedRevision === undefined || !body.operationId) {
        return reply.code(426).send({ code: 'VERSION_AND_OPERATION_REQUIRED', error: '删除必须携带所见版本和固定操作号，请刷新日志后重试' });
      }
      if (currentLocalLogRevision(getDb(), req.params.logId) === 0) establishLocalLogBaseline(req.params.caseId, req.params.logId);
    }
    const result = await withAgentApproval({
      tool: 'delete_case_log',
      sessionKind: 'mcp',
      sessionKey: req.params.caseId,
      args: { caseId: req.params.caseId, logId: req.params.logId, ...body },
      userDirect
    });
    caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
    return result;
  });
  app.post<{ Params: { caseId: string; deadlineId: string }; Body: ConvertDeadlineToLogInput }>(
    '/api/cases/:caseId/deadlines/:deadlineId/to-log',
    async (req, reply) =>
      writeCaseLogs(reply, async () => {
        const { caseId, deadlineId } = req.params;
        const body = (req.body || {}) as ConvertDeadlineToLogInput;
        let sharedDeadline;
        if (deadlineId.startsWith('shared-')) {
          const match = bindings().filter((b) => b.case_id === caseId);
          const nodes = match.length ? await sharedNodes(req, match) : [];
          sharedDeadline = nodes.find((item) => item.id === deadlineId);
          if (!sharedDeadline) throw new CaseLogError('未找到该总控待办事项', 404);
        }
        const result = collabMode() === 'remote'
          ? await convertDeadlineToRemoteLog(caseId, deadlineId, body, sharedDeadline)
          : convertDeadlineToLog(caseId, deadlineId, body, sharedDeadline);
        if (collabMode() !== 'remote' && sharedDeadline && body.completeDeadline !== false && sharedDeadline.status === 'pending') {
          result.completed = false;
          result.completionWarning = '日志已保存；共享总控缺少同写条件校验、幂等回执和权威回查，原待办请人工核对，未发出覆盖写请求';
        }
        caseEvents.emit('case_update', { caseId, type: 'todos_logs_updated' });
        return result;
      })
  );
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/todos-logs/snapshot', async (req, reply) =>
    writeCaseLogs(reply, async () => {
      const match = bindings().filter((b) => b.case_id === req.params.caseId);
      const shared = match.length ? await sharedNodes(req, match) : undefined;
      return getCaseTodosAndLogsSnapshot(req.params.caseId, shared);
    }));
  app.post<{
    Params: { caseId: string };
    Body: { operations?: CaseTodosLogsBatchOperation[]; defaultAuthorId?: string | null };
  }>('/api/cases/:caseId/todos-logs/batch', async (req, reply) =>
    writeCaseLogs(reply, () => {
      if (collabMode() === 'remote') {
        throw new CaseLogError('远程模式禁止旧批量本机写入口，请使用中央日志批次协议', 426, 'CLIENT_UPGRADE_REQUIRED');
      }
      const result = applyCaseTodosLogsBatch(req.params.caseId, req.body?.operations || [], {
        defaultAuthorId: req.body?.defaultAuthorId ?? null
      });
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'todos_logs_updated' });
      return result;
    }));
  app.post<{ Params: { caseId: string }; Body: CaseTodosLogsDeleteInput }>(
    '/api/cases/:caseId/todos-logs/delete',
    async (req, reply) => {
      if (collabMode() === 'remote') return reply.code(426).send({ code: 'CLIENT_UPGRADE_REQUIRED', error: '远程模式禁止旧批量删除本机写入口' });
      const userDirect = req.headers['x-litigation-direct-user'] === '1';
      const body = (req.body || {}) as CaseTodosLogsDeleteInput;
      const scope = userDirect ? privateScopeForRequest(req) : null;
      if (userDirect && !scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
      if (body.operationId != null && (typeof body.operationId !== 'string' || !body.operationId.trim() || body.operationId.length > 200)) {
        return reply.code(400).send({ code: 'INVALID_OPERATION_ID', error: '批次操作号无效' });
      }
      const caseId = req.params.caseId;
      const db = getDb();
      assertLocalCaseLogWritableV2(db, caseId);
      const { deadlineIds, logIds } = normalizedDeleteRequest(caseId, body);
      const supplied = body.deadlineTargets || [];
      let logTargets = body.logTargets || [];
      let operationId = body.operationId?.trim();
      for (const id of logIds) assertLocalLogNotTakenOverV2(db, id);
      // 先绑定原请求，不能因待办已经删除而丢失回执，或以同一批次号另建审批。
      const intent = createHash('sha256').update(JSON.stringify({
        caseId, deadlineIds, logIds, reason: body.reason,
        deadlines: supplied.map(t => [t.deadlineId, t.expectedUpdatedAt]).sort(),
        logs: logTargets.map(t => [t.logId, t.expectedRevision]).sort()
      })).digest('hex');
      if (!userDirect) {
        const prior = db.prepare(`SELECT args_json FROM agent_approvals WHERE tool='delete_case_todos_logs'
          AND session_key=? AND session_kind='mcp' AND json_valid(args_json)
          AND ((? IS NOT NULL AND json_extract(args_json,'$.operationId')=?)
            OR (? IS NULL AND json_extract(args_json,'$.derived')=1 AND json_extract(args_json,'$.intent')=? AND status='approved'))
          ORDER BY created_at DESC LIMIT 1`).get(caseId, operationId ?? null, operationId ?? null, operationId ?? null, intent);
        if (prior) {
          const args = JSON.parse(String(prior.args_json));
          if (args.intent !== intent) return reply.code(409).send({ code: 'OPERATION_CONFLICT', error: '批次操作号已绑定其他目标或版本' });
          try {
            return await withAgentApproval({ tool: 'delete_case_todos_logs', sessionKind: 'mcp', sessionKey: caseId, args });
          } catch (error) {
            if (!(error instanceof AgentApprovalError) || error.code !== 'APPROVAL_REQUIRED') throw error;
            return reply.code(409).send({ code: error.code, approvalId: error.approvalId, risk: error.risk, error: error.message, items: args.items });
          }
        }
      }
      const summary = validateAndBuildDeleteSummary(caseId, body);
      const deadlineTargets = summary.deadlineTargets;
      const items = summary.items.map(item => ({ ...item, title: safeApprovalText(item.title, 48) }));
      if (userDirect) {
        if (supplied.length !== deadlineIds.length || (deadlineIds.length && body.confirmed !== true)
          || supplied.some(t => !t.targetDigest || !t.confirmationToken || !t.expectedUpdatedAt)) {
          return reply.code(409).send({ code: 'CONFIRMATION_REQUIRED', error: '批量删除待办必须逐项核对影响清单并二次确认' });
        }
        if (logTargets.length !== logIds.length || logTargets.some(t => !t.expectedRevision || !t.operationId || !t.confirmationId)) {
          return reply.code(426).send({ code: 'VERSION_AND_CONFIRMATION_REQUIRED', error: '批量日志删除必须逐条绑定版本、操作号和一次性确认' });
        }
      } else {
        const revisions = logIds.map(logId => {
          if (currentLocalLogRevision(db, logId) === 0) establishLocalLogBaseline(caseId, logId);
          return { logId, expectedRevision: currentLocalLogRevision(db, logId) };
        });
        if (logTargets.some(t => t.expectedRevision !== revisions.find(item => item.logId === t.logId)?.expectedRevision)) {
          return reply.code(409).send({ code: 'REVISION_CONFLICT', error: '日志版本已变化，请重新核对' });
        }
        operationId ??= 'batch-del:' + createHash('sha256').update(JSON.stringify({ caseId, deadlineIds, deadlineTargets, revisions })).digest('hex');
        logTargets = revisions.map(t => ({ ...t, operationId: stableOperationUuid(JSON.stringify([caseId, operationId, t.logId])) }));
      }
      try {
        const result = await withAgentApproval({
          tool: 'delete_case_todos_logs',
          sessionKind: 'mcp',
          sessionKey: req.params.caseId,
          args: { caseId, deadlineIds, deadlineTargets, logIds, logTargets, items, operationId, intent, derived: !body.operationId,
            ...(scope ? { directConfirmation: { scopeId: scope.scopeId, confirmed: body.confirmed === true, targets: supplied } } : {}),
            reason: body.reason
          },
          userDirect
        });
        if (userDirect) {
          try { caseEvents.emit('case_update', { caseId, type: 'todos_logs_updated' }); } catch { /* 已提交 */ }
        }
        return result;
      } catch (error) {
        if (error instanceof AgentApprovalError && error.code === 'APPROVAL_REQUIRED') {
          return reply.code(409).send({
            code: error.code,
            approvalId: error.approvalId,
            risk: error.risk,
            error: error.message,
            items
          });
        }
        throw error;
      }
    }
  );
  app.post<{
    Params: { caseId: string };
    Body: { operationId?: string; planId?: string; confirmedManifestDigest?: string; confirmedEntries?: unknown };
  }>(
    '/api/cases/:caseId/logs/export',
    async (req, reply) => {
      const caseRow = getCaseRow(req.params.caseId);
      if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
      return writeCaseLogs(reply, async () => {
        // 任何模式都必须先预览并按已确认清单生成；旧的无计划直出路径一律拒绝。
        if (!req.body?.operationId || !req.body?.planId || !req.body?.confirmedManifestDigest) {
          throw new RemoteCollabError('客户版导出必须先预览实际清单，并携带 operationId、planId 与已确认清单', 400, 'EXPORT_PLAN_REQUIRED');
        }
        const result = await executeClientExport({
          caseId: req.params.caseId,
          operationId: req.body.operationId,
          planId: req.body.planId,
          confirmedManifestDigest: req.body.confirmedManifestDigest,
          confirmedEntries: req.body.confirmedEntries as never
        });
        for (const document of [result.wordDocument, result.timelineDocument]) {
          if (document) caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created', docId: document.id });
        }
        return result;
      });
    }
  );
  // 单独补生成时间轴：只补 JPG，不重新生成第二份 Word；原计划过期或内容变化即停止。
  app.post<{ Params: { caseId: string }; Body: { operationId?: string; planId?: string } }>(
    '/api/cases/:caseId/logs/export/timeline',
    async (req, reply) => {
      const caseRow = getCaseRow(req.params.caseId);
      if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
      return writeCaseLogs(reply, async () => {
        if (!req.body?.operationId || !req.body?.planId) {
          throw new RemoteCollabError('补生成时间轴必须携带原 operationId 与 planId', 400, 'EXPORT_PLAN_REQUIRED');
        }
        const result = await retryClientExportTimeline({
          caseId: req.params.caseId,
          operationId: req.body.operationId,
          planId: req.body.planId
        });
        if (result.timelineDocument) {
          caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created', docId: result.timelineDocument.id });
        }
        return result;
      });
    }
  );
  app.post<{ Params: { caseId: string; logId: string } }>(
    '/api/cases/:caseId/logs/:logId/baseline',
    async (req, reply) => writeCaseLogs(reply, async () => {
      if (collabMode() === 'remote') throw new RemoteCollabError('远程日志由中央保存正式历史，无需本机基线', 409, 'SCOPE_MISMATCH');
      return establishLocalLogBaseline(req.params.caseId, req.params.logId);
    })
  );

  app.post<{ Params: { caseId: string; logId: string }; Body: { sourceRevision: number; expectedRevision: number; backupId?: string } }>(
    '/api/cases/:caseId/logs/:logId/restore-preview',
    async (req, reply) => writeCaseLogs(reply, async () => ({
      preview: await createLogRestorePreview(getDb(), {
        caseId: req.params.caseId, logId: req.params.logId,
        sourceRevision: req.body.sourceRevision, expectedRevision: req.body.expectedRevision,
        ...(req.body.backupId ? { backupId: req.body.backupId } : {})
      })
    }))
  );
  app.post<{ Body: {
    previewId?: string; operationId: string; reason: string; userConfirmed: boolean;
    action?: 'delete' | 'cancel' | 'restore_deleted' | 'restore_version';
    targetIds?: string[]; expectedRevisions?: number[];
  } }>(
    '/api/team-collab/confirmations',
    async (req, reply) => writeCaseLogs(reply, async () => {
      if (req.body.action === 'delete') {
        const logId = req.body.targetIds?.[0];
        const expectedRevision = req.body.expectedRevisions?.[0];
        if (!logId || req.body.targetIds?.length !== 1 || expectedRevision === undefined) {
          throw new RemoteCollabError('删除确认必须固定一条日志和所见版本', 400, 'CONFIRMATION_TARGET_REQUIRED');
        }
        const local = getCaseLog(logId);
        return { confirmation: await confirmLogDeletion(getDb(), {
          caseId: local?.caseId || '', logId, expectedRevision,
          operationId: req.body.operationId, reason: req.body.reason, userConfirmed: req.body.userConfirmed
        }) };
      }
      if (!req.body.previewId) throw new RemoteCollabError('恢复确认缺少 previewId', 400, 'PREVIEW_REQUIRED');
      return { confirmation: await confirmLogRestore(getDb(), {
        previewId: req.body.previewId, operationId: req.body.operationId,
        reason: req.body.reason, userConfirmed: req.body.userConfirmed
      }) };
    })
  );
  app.post<{ Params: { caseId: string; logId: string }; Body: {
    previewId: string; operationId: string; sourceRevision: number; expectedRevision: number;
    reason: string; confirmationId?: string;
  } }>(
    '/api/cases/:caseId/logs/:logId/restore',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const previewRow = getDb().prepare('SELECT plan_json FROM collab_jobs WHERE job_id=?').get(req.body.previewId) as { plan_json: string } | undefined;
      const preview = previewRow ? JSON.parse(previewRow.plan_json).preview : undefined;
      if (!preview || preview.logId !== req.params.logId || preview.caseId !== req.params.caseId) {
        throw new RemoteCollabError('恢复预览与案件或日志不一致', 403, 'PREVIEW_SCOPE_VIOLATION');
      }
      const result = await restoreLogVersion(getDb(), { ...req.body, logId: req.params.logId });
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
      return result;
    })
  );
  app.get<{ Params: { operationId: string } }>('/api/team-collab/operations/:operationId', async (req, reply) =>
    writeCaseLogs(reply, async () => {
      // 待办转日志等跨系统父操作先查本地两步回执：普通日志回执只能证明写日志。
      const db = getDb();
      ensureCollabLocalSchema(db);
      const parent = db.prepare('SELECT state,request_json,owner_key FROM collab_cross_system_operations WHERE batch_operation_id=?')
        .get(req.params.operationId) as { state: string; request_json: string; owner_key: string } | undefined;
      if (parent) {
        // 回执验权：换工作区/换成员/切换本机与中央模式时不得读取原主体业务内容。
        const remoteConfig = collabMode() === 'remote' ? readRemoteCollabConfig() : null;
        const ownerAllowed = collabMode() === 'remote'
          ? Boolean(remoteConfig) && parent.owner_key === `remote:${remoteConfig!.workspaceId}:${remoteConfig!.memberUuid}`
          : parent.owner_key.startsWith('local:') || parent.owner_key.startsWith('lawyer:');
        if (!ownerAllowed) return { operationId: req.params.operationId, state: 'not_found' };
        const readStep = (key: 'log' | 'deadline') => db.prepare(
          'SELECT state,receipt_json,error FROM collab_cross_system_receipts WHERE batch_operation_id=? AND step_key=?'
        ).get(req.params.operationId, key) as { state: string; receipt_json: string | null; error: string | null } | undefined;
        let logStep = readStep('log');
        let remoteLogState: string | undefined;
        // 远程转日志断回包后不能只读本地 pending：按原操作号向中央权威回查并回写本地步骤。
        if (collabMode() === 'remote' && logStep?.state !== 'committed') {
          const remoteResult = await reconcileRemoteJournalLog(req.params.operationId);
          remoteLogState = remoteResult.state;
          logStep = readStep('log');
        }
        const deadlineStep = readStep('deadline');
        let log: unknown;
        let deadline: unknown;
        try { log = logStep?.receipt_json ? JSON.parse(logStep.receipt_json) : undefined; } catch { log = undefined; }
        try { deadline = deadlineStep?.receipt_json ? JSON.parse(deadlineStep.receipt_json) : undefined; } catch { deadline = undefined; }
        let request: Record<string, unknown> = {};
        try { request = JSON.parse(parent.request_json) as Record<string, unknown>; } catch { request = {}; }
        const logCommitted = logStep?.state === 'committed';
        const authoritativeNotApplied = !logCommitted && remoteLogState === 'not_found';
        return {
          operationId: req.params.operationId,
          state: logCommitted ? 'committed' : authoritativeNotApplied ? 'not_found' : 'unknown',
          ...(authoritativeNotApplied ? { canRetry: true, authoritativeNotFound: true } : {}),
          partial: parent.state === 'partial',
          log,
          deadline,
          completed: deadlineStep?.state === 'committed',
          completionWarning: deadlineStep?.error || undefined,
          steps: {
            log: {
              operationId: `${req.params.operationId}:log`,
              state: logCommitted ? 'committed' : authoritativeNotApplied ? 'not_applied' : 'unknown',
              ...(log && typeof log === 'object' && 'id' in log ? { referenceId: String((log as { id: unknown }).id) } : {})
            },
            deadline: {
              operationId: `${req.params.operationId}:deadline`,
              state: deadlineStep?.state || 'unknown',
              ...(deadlineStep?.error ? { message: deadlineStep.error } : {})
            }
          },
          request: {
            caseId: request.caseId,
            deadlineId: request.deadlineId,
            date: request.date,
            content: request.content
          }
        };
      }
      if (collabMode() === 'remote') return queryRemoteOperation(db, req.params.operationId);
      const receipt = db.prepare('SELECT receipt_json FROM local_log_receipts WHERE operation_id=?')
        .get(req.params.operationId) as { receipt_json: string } | undefined;
      if (receipt) return JSON.parse(receipt.receipt_json);
      // 本机模式不得回查残留的远程待决表，避免旧配置污染本机回执。
      return { operationId: req.params.operationId, state: 'not_found' };
    })
  );

  app.get<{ Params: { caseId: string; logId: string }; Querystring: { scope?: 'private' | 'team' } }>(
    '/api/cases/:caseId/logs/:logId/versions',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const remote = collabMode() === 'remote';
      if (req.query.scope && (remote ? req.query.scope !== 'team' : req.query.scope !== 'private')) {
        throw new RemoteCollabError('请求范围与日志实际存储不一致', 409, 'SCOPE_MISMATCH');
      }
      const versions = remote
        ? await listRemoteLogVersions(req.params.caseId, req.params.logId)
        : listLocalLogVersions(getDb(), req.params.caseId, req.params.logId);
      return { versions, scope: remote ? 'team' : 'private' };
    })
  );
  app.get<{ Params: { caseId: string }; Querystring: { scope?: 'private' | 'team' } }>(
    '/api/cases/:caseId/logs/deleted',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const remote = collabMode() === 'remote';
      if (req.query.scope && (remote ? req.query.scope !== 'team' : req.query.scope !== 'private')) {
        throw new RemoteCollabError('请求范围与日志实际存储不一致', 409, 'SCOPE_MISMATCH');
      }
      const logs = remote ? await listRemoteDeletedLogs(req.params.caseId) : listDeletedLocalLogs(getDb(), req.params.caseId);
      return { logs, scope: remote ? 'team' : 'private' };
    })
  );

  app.post<{ Body: { scope: 'private' | 'team'; purpose: 'client_report' | 'log_backup'; caseIds?: string[]; unassignedLogIds?: string[]; destinationId?: string } }>(
    '/api/team-collab/log-export-preview',
    async (req, reply) => writeCaseLogs(reply, async () => {
      if (req.body.purpose === 'client_report') {
        if (req.body.caseIds?.length !== 1 || !req.body.destinationId) {
          throw new RemoteCollabError('客户版预览必须明确一个案件和目标位置', 400, 'EXPORT_SCOPE_REQUIRED');
        }
        return { plan: await createClientExportPlan({
          caseId: req.body.caseIds[0], scope: req.body.scope, destinationId: req.body.destinationId
        }) };
      }
      if (req.body.purpose !== 'log_backup') throw new RemoteCollabError('未知导出用途', 400, 'EXPORT_PURPOSE_REQUIRED');
      return { plan: await createLogBackupPlan(req.body) };
    })
  );
  app.post<{ Body: {
    operationId: string; planId: string; scope: 'private' | 'team'; caseIds?: string[];
    unassignedLogIds?: string[]; destinationId: string; password: string;
  } }>('/api/team-collab/log-backups', async (req, reply) => writeCaseLogs(reply, async () => {
    const job = await startLogBackup(req.body);
    return reply.code(202).send({ job });
  }));
  app.get('/api/team-collab/log-backups/verified-sources', async () => ({ sources: listVerifiedBackupSources() }));
  app.get('/api/team-collab/log-backups/inventory', async (_req, reply) => writeCaseLogs(reply, async () => ({
    inventory: await getLogBackupInventory()
  })));
  app.post<{ Body: { candidateId?: unknown; sourceBackupId?: unknown; listOnly?: unknown; filePath?: unknown } }>(
    '/api/team-collab/log-backups/select',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const body = (req.body || {}) as Record<string, unknown>;
      if (body.filePath !== undefined) {
        throw new LogBackupError('选包必须由本机服务从审批目录候选或既有验包记录取得，不能只提交手填路径', 'BACKUP_SELECTION_REQUIRED', 400);
      }
      return selectLogBackup({
        ...(typeof body.candidateId === 'string' && body.candidateId.trim() ? { candidateId: body.candidateId.trim() } : {}),
        ...(typeof body.sourceBackupId === 'string' && body.sourceBackupId.trim() ? { sourceBackupId: body.sourceBackupId.trim() } : {}),
        ...(body.listOnly === true ? { listOnly: true } : {})
      });
    })
  );
  app.get<{ Params: { jobId: string } }>('/api/team-collab/log-backups/:jobId', async (req, reply) =>
    writeCaseLogs(reply, async () => {
      const job = await getLogBackupJob(req.params.jobId);
      if (!job) return reply.code(404).send({ code: 'BACKUP_JOB_NOT_FOUND', error: '未找到该备份任务，请按原操作号回查' });
      return { job };
    })
  );
  app.post<{ Body: { selectionId?: unknown; password?: unknown; filePath?: unknown; approved?: unknown } }>(
    '/api/team-collab/log-backups/verify',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const body = (req.body || {}) as Record<string, unknown>;
      if (typeof body.selectionId !== 'string' || !body.selectionId.trim()) {
        throw new LogBackupError('验包必须使用本机选包产生的一次性 selectionId，拒绝只传路径和布尔值', 'BACKUP_SELECTION_REQUIRED', 400);
      }
      if (typeof body.password !== 'string' || !body.password) {
        throw new LogBackupError('请输入本次独立恢复凭据', 'BACKUP_PASSWORD_REQUIRED', 400);
      }
      return { backup: await verifyLogBackupWithSelection({ selectionId: body.selectionId.trim(), password: body.password }) };
    })
  );

  app.get('/api/team-collab/status', async () => getCollabSyncStatus(getDb()));

  // ─── 云端协作个人连接配置（Token 仅写本机 0600 私有文件，绝不回传明文） ──────────
  app.get('/api/team-collab/config', async () => getPublicRemoteCollabConfig());

  app.put<{
    Body: { baseUrl?: string; workspaceId?: string; token?: string };
  }>('/api/team-collab/config', async (req, reply) => writeCaseLogs(reply, async () => {
    const baseUrl = String(req.body?.baseUrl || '').trim().replace(/\/+$/, '');
    const workspaceId = String(req.body?.workspaceId || '').trim();
    const token = String(req.body?.token || '').trim();
    if (!baseUrl || !workspaceId || !token) {
      return reply.code(400).send({ error: '请填写服务器地址、工作区 ID 和个人 Key' });
    }
    let parsedUrl: URL;
    try { parsedUrl = new URL(baseUrl); } catch {
      return reply.code(400).send({ error: '服务器地址格式无效' });
    }
    const loopback = ['127.0.0.1', 'localhost', '::1'].includes(parsedUrl.hostname);
    if (parsedUrl.protocol !== 'https:' && !(loopback && parsedUrl.protocol === 'http:')) {
      return reply.code(400).send({ error: '云端协作仅允许 HTTPS（本机回环测试允许 HTTP）' });
    }
    if (token.length < 32 || /[\r\n]/.test(token)) {
      return reply.code(400).send({ error: '个人 Key 格式无效（至少 32 位且不含换行）' });
    }
    const probe = await remoteCollabRequest<{
      workspaceId: string;
      workspaceName: string;
      memberUuid: string;
      displayName: string;
      role: string;
      epoch: number;
      authzVersion: number;
    }>({ baseUrl, workspaceId, memberUuid: 'pending', token }, {
      method: 'GET',
      path: `/v1/workspaces/${encodeURIComponent(workspaceId)}/whoami`
    });
    writeRemoteCollabConfig({
      baseUrl,
      workspaceId: probe.workspaceId,
      memberUuid: probe.memberUuid,
      token
    });
    return {
      ok: true,
      config: getPublicRemoteCollabConfig(),
      member: {
        memberUuid: probe.memberUuid,
        displayName: probe.displayName,
        role: probe.role,
        workspaceName: probe.workspaceName
      }
    };
  }));

  app.delete<{ Body: { confirmed?: boolean } }>('/api/team-collab/config', async (req, reply) => {
    if (req.body?.confirmed !== true) {
      return reply.code(400).send({ error: '解除本机云端协作绑定须经用户二次确认' });
    }
    deleteRemoteCollabConfig();
    return { ok: true, config: getPublicRemoteCollabConfig() };
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/collab/register', async (req, reply) =>
    writeCaseLogs(reply, async () => {
      const config = readRemoteCollabConfig();
      if (!config) throw new RemoteCollabError('尚未配置本机云端协作身份', 503, 'REMOTE_NOT_CONFIGURED');
      const row = getCaseRow(req.params.caseId);
      if (!row) return reply.code(404).send({ error: '案件不存在' });
      const ensured = getOrEnsureCaseIdentityMarker(req.params.caseId, { createIfMissing: true });
      if (!('marker' in ensured) || !ensured.marker) {
        throw new RemoteCollabError('无法生成或读取 _案件标识.md', 409, 'IDENTITY_MARKER_MISSING');
      }
      const res = await remoteCollabRequest<{
        status: 'registered' | 'verified';
        portableCaseId: string;
        accessMode: string;
        keyVersion: number;
      }>(config, {
        method: 'POST',
        path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/cases/register-by-folder`,
        caseShareKey: ensured.marker.caseShareKey,
        body: {
          portableCaseId: ensured.marker.portableCaseId,
          caseName: row.profile.caseName,
          caseNumber: row.profile.caseNumber || null,
          businessCategory: row.profile.businessCategory || null
        }
      });
      upsertCaseIdentityCache(req.params.caseId, {
        portableCaseId: ensured.marker.portableCaseId,
        keyVersion: res.keyVersion,
        syncState: 'ok'
      });
      return res;
    })
  );

  app.post<{ Params: { caseId: string }; Body: { expectedKeyVersion?: number; confirmed?: boolean } }>(
    '/api/cases/:caseId/collab/rotate-key',
    async (req, reply) => writeCaseLogs(reply, async () => {
      if (req.body?.confirmed !== true) {
        return reply.code(400).send({ error: '重置本案云端协作码必须先经用户二次确认' });
      }
      const config = readRemoteCollabConfig();
      if (!config) throw new RemoteCollabError('尚未配置本机云端协作身份', 503, 'REMOTE_NOT_CONFIGURED');
      const row = getCaseRow(req.params.caseId);
      if (!row) return reply.code(404).send({ error: '案件不存在' });
      const current = getOrEnsureCaseIdentityMarker(req.params.caseId, { createIfMissing: false });
      if (!('marker' in current) || !current.marker) {
        throw new RemoteCollabError('案卷缺少有效 _案件标识.md，无法重置协作码', 409, 'IDENTITY_MARKER_MISSING');
      }
      const expectedKeyVersion = req.body.expectedKeyVersion ?? current.marker.keyVersion;
      const nextShareKey = generateCaseShareKey();
      const res = await remoteCollabRequest<{
        ok: true;
        portableCaseId: string;
        previousKeyVersion: number;
        keyVersion: number;
      }>(config, {
        method: 'POST',
        path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/cases/${encodeURIComponent(current.marker.portableCaseId)}/rotate-key`,
        caseShareKey: current.marker.caseShareKey,
        body: { expectedKeyVersion, newShareKey: nextShareKey }
      });
      rotateCaseIdentityMarkerKey(row.rootPath, expectedKeyVersion, {
        nextShareKey,
        nextKeyVersion: res.keyVersion
      });
      upsertCaseIdentityCache(req.params.caseId, {
        portableCaseId: current.marker.portableCaseId,
        keyVersion: res.keyVersion,
        syncState: 'ok'
      });
      return res;
    })
  );

  // R04：本机私有未决意图清单（按主体、模式、工作区代次、案件、来源、意图与操作号隔离）。
  app.get<{ Querystring: { ownerKey?: string; caseId?: string; sourceKind?: string; sourceId?: string } }>(
    '/api/team-collab/pending-intents',
    async (req) => {
      const ownerKey = readRemoteCollabConfig()?.memberUuid || req.query.ownerKey || 'local:default';
      return {
        intents: listLocalPendingIntents(getDb(), ownerKey, {
          ...(req.query.caseId ? { caseId: req.query.caseId } : {}),
          ...(req.query.sourceKind ? { sourceKind: req.query.sourceKind } : {}),
          ...(req.query.sourceId ? { sourceId: req.query.sourceId } : {})
        })
      };
    }
  );
  app.post<{ Body: {
    operationId?: string; ownerKey?: string; scope?: 'private' | 'team'; workspaceId?: string; epoch?: number;
    caseId?: string; sourceKind?: string; sourceId?: string; intent?: string;
    request?: unknown; state?: 'processing' | 'unknown';
  } }>('/api/team-collab/pending-intents', async (req, reply) => writeCaseLogs(reply, async () => {
    const config = readRemoteCollabConfig();
    const ownerKey = config?.memberUuid || req.body?.ownerKey || 'local:default';
    const operationId = String(req.body?.operationId || '').trim();
    const caseId = String(req.body?.caseId || '').trim();
    const sourceKind = String(req.body?.sourceKind || '').trim();
    const sourceId = String(req.body?.sourceId || '').trim();
    const intent = String(req.body?.intent || '').trim();
    if (!operationId || !caseId || !sourceKind || !sourceId || !intent || req.body?.request === undefined) {
      return reply.code(400).send({ error: '未决意图缺少操作号、案件、来源或请求内容', code: 'PENDING_INTENT_INVALID' });
    }
    const scope: 'private' | 'team' = req.body?.scope === 'team' ? 'team' : 'private';
    const workspaceId = config?.workspaceId || String(req.body?.workspaceId || 'local');
    const epoch = Number.isSafeInteger(Number(req.body?.epoch)) ? Number(req.body?.epoch) : 0;
    const requestJson = JSON.stringify(req.body.request);
    const requestFingerprint = digestCollabContent({
      ownerKey, scope, workspaceId, epoch, caseId, sourceKind, sourceId, intent, request: req.body.request
    });
    const saved = saveLocalPendingIntent(getDb(), {
      operationId, ownerKey, scope, workspaceId, epoch, caseId, sourceKind, sourceId, intent,
      requestJson, requestFingerprint, state: req.body?.state === 'unknown' ? 'unknown' : 'processing'
    });
    return { intent: saved };
  }));
  app.delete<{ Params: { operationId: string }; Body?: { ownerKey?: string } }>(
    '/api/team-collab/pending-intents/:operationId',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const ownerKey = readRemoteCollabConfig()?.memberUuid || req.body?.ownerKey || 'local:default';
      const cleared = clearLocalPendingIntent(getDb(), req.params.operationId, ownerKey);
      if (!cleared) return reply.code(404).send({ code: 'PENDING_INTENT_NOT_FOUND', error: '未找到该主体可清理的未决意图' });
      return { ok: true };
    })
  );

  app.get<{ Querystring: { ownerKey?: string; caseId?: string } }>('/api/team-collab/drafts', async (req) => {
    const ownerKey = readRemoteCollabConfig()?.memberUuid || req.query.ownerKey || 'local:default';
    return { drafts: listLocalLogDrafts(getDb(), ownerKey, req.query.caseId) };
  });
  app.get<{ Params: { draftId: string }; Querystring: { ownerKey?: string } }>('/api/team-collab/drafts/:draftId', async (req, reply) => {
    const ownerKey = readRemoteCollabConfig()?.memberUuid || req.query.ownerKey || 'local:default';
    const draft = getLocalLogDraft(getDb(), req.params.draftId, ownerKey);
    if (!draft) return reply.code(404).send({ code: 'DRAFT_NOT_FOUND', error: '未找到该本机草稿' });
    return { draft };
  });
  app.put<{ Params: { draftId: string }; Body: {
    ownerKey?: string; scope: 'private' | 'team'; caseId: string | null; logId?: string;
    baseRevision?: number; date: string; content: string; expectedVersion?: number;
    clientVisible?: boolean; operationId?: string;
  } }>('/api/team-collab/drafts/:draftId', async (req, reply) => writeCaseLogs(reply, async () => {
    const ownerKey = readRemoteCollabConfig()?.memberUuid || req.body.ownerKey || 'local:default';
    const draft = saveLocalLogDraft(getDb(), {
      draftId: req.params.draftId, ownerKey, scope: req.body.scope, caseId: req.body.caseId,
      ...(req.body.logId ? { logId: req.body.logId } : {}),
      ...(req.body.baseRevision !== undefined ? { baseRevision: req.body.baseRevision } : {}),
      date: req.body.date, content: req.body.content,
      ...(req.body.clientVisible === false ? { clientVisible: false } : {}),
      ...(req.body.operationId ? { operationId: req.body.operationId } : {}),
      ...(req.body.expectedVersion !== undefined ? { expectedVersion: req.body.expectedVersion } : {})
    });
    return { draft };
  }));

  app.delete<{ Params: { draftId: string }; Body: { ownerKey?: string; expectedVersion: number; operationId?: string } }>(
    '/api/team-collab/drafts/:draftId',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const ownerKey = readRemoteCollabConfig()?.memberUuid || req.body.ownerKey || 'local:default';
      if (!req.body.operationId) return reply.code(403).send({ code: 'CONFIRMATION_REQUIRED', error: '草稿清理必须绑定原提交操作号及一致回执' });
      const ok = discardSubmittedLocalLogDraft(getDb(), req.params.draftId, ownerKey, req.body.expectedVersion, req.body.operationId);
      if (!ok) return reply.code(409).send({ code: 'DRAFT_VERSION_CONFLICT', error: '草稿已变化或不属于当前成员，未删除' });
      return { ok: true };
    })
  );

  app.get<{ Querystring: { date?: string } }>('/api/case-logs/daily', async (req, reply) => {
    try {
      return {
        logs: listCaseLogs(undefined, req.query?.date || localDateString()), pending: listPendingDailyCaseLogs()
      };
    } catch (error) {
      if (error instanceof CaseLogError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });
  app.post<{ Body: Parameters<typeof recordDailyCaseLog>[0] }>('/api/case-logs/daily', async (req, reply) =>
    writeCaseLogs(reply, () => recordDailyCaseLog(req.body)));
  app.post<{ Body: { batchId: string; itemId: string; caseId?: string; unengaged?: boolean; operationId?: string } }>(
    '/api/case-logs/daily/assign',
    async (req, reply) => writeCaseLogs(reply, () => collabMode() === 'remote'
      ? assignRemoteDailyCaseLog(req.body)
      : assignDailyCaseLog(req.body))
  );
  app.delete<{ Params: { batchId: string; itemId: string } }>('/api/case-logs/daily/:batchId/items/:itemId', async (req, reply) =>
    writeCaseLogs(reply, () => withAgentApproval({
      tool: 'delete_daily_case_log_item',
      sessionKind: 'workbench',
      sessionKey: 'daily-case-log',
      args: { batchId: req.params.batchId, itemId: req.params.itemId },
      userDirect: req.headers['x-litigation-direct-user'] === '1'
    })));

  // Team todos: local/private configuration + append-only shared item/event records
  async function teamTodoRoute(reply: FastifyReply, action: () => unknown | Promise<unknown>) {
    try {
      return await action();
    } catch (error) {
      const typed = error as Error & { statusCode?: number; code?: string; cause?: { code?: string } };
      const systemCode = typed.code || typed.cause?.code;
      const offline = new Set(['ENOENT', 'EACCES', 'EPERM', 'EIO', 'ENOTDIR', 'ENXIO', 'ENODEV', 'ESTALE', 'EBUSY', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'])
        .has(systemCode || '');
      const bindingConflict = /绑定.*冲突|冲突.*绑定/.test(typed.message || '');
      const statusCode = typed.statusCode || (offline ? 503 : bindingConflict ? 409 : 500);
      return reply.code(statusCode).send({
        error: typed.message || String(error),
        ...(statusCode === 409 ? { code: 'TEAM_TODO_CONFLICT' } : {})
      });
    }
  }
  monitorTeamLogs(app);
  // ─── 案件物理文件夹协作（单案、按案目录，与旧全局目录并存） ───────────────
  async function folderCollabRoute(reply: FastifyReply, action: () => unknown | Promise<unknown>) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof FolderCollabError) {
        return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      }
      if (error instanceof WorkLogV2Error) {
        return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      }
      const typed = error as Error & { statusCode?: number; code?: string; cause?: { code?: string } };
      if (typed?.statusCode && typed.statusCode >= 400 && typed.statusCode < 500) {
        return reply.code(typed.statusCode).send({ error: typed.message || '请求被拒绝', ...(typed.code ? { code: typed.code } : {}) });
      }
      const systemCode = typed?.code || typed?.cause?.code;
      const offline = new Set(['ENOENT', 'EACCES', 'EPERM', 'EIO', 'ENOTDIR', 'ENXIO', 'ENODEV', 'ESTALE', 'EBUSY', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EROFS'])
        .has(systemCode || '');
      if (offline) {
        return reply.code(503).send({ error: '案件文件夹暂不可用或未挂载', code: 'DIRECTORY_UNAVAILABLE' });
      }
      throw error;
    }
  }
  function assertFolderCollabAccess(req: { headers: Record<string, unknown> }, caseId: string): void {
    if (!isWorkbenchSessionRequest(req as any)) {
      throw new FolderCollabError('需要持有工作台会话 Cookie 与 CSRF 令牌', 403, 'WORKBENCH_SESSION_REQUIRED');
    }
    if (collabMode() !== 'local') {
      throw new FolderCollabError('案件文件夹协作仅支持本机模式', 426, 'LOCAL_MODE_REQUIRED');
    }
    assertCaseNotTakenOverByV2(getDb(), caseId);
  }
  function assertFolderCollabDirectUser(req: { headers: Record<string, unknown> }): void {
    if (req.headers['x-litigation-direct-user'] !== '1') {
      throw new FolderCollabError('案件文件夹协作写入须由本机用户直接操作', 403, 'DIRECT_USER_REQUIRED');
    }
  }
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/folder-collab', async (req, reply) => folderCollabRoute(reply, () => {
    assertFolderCollabAccess(req, req.params.caseId);
    return getFolderCollabSnapshot(req.params.caseId);
  }));
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/folder-collab/logs', async (req, reply) => folderCollabRoute(reply, () => {
    assertFolderCollabAccess(req, req.params.caseId);
    assertFolderCollabDirectUser(req);
    return createFolderCollabLog(req.params.caseId, req.body);
  }));
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/folder-collab/todos', async (req, reply) => folderCollabRoute(reply, () => {
    assertFolderCollabAccess(req, req.params.caseId);
    assertFolderCollabDirectUser(req);
    return createFolderCollabTodo(req.params.caseId, req.body);
  }));
  app.post<{ Params: { caseId: string; todoId: string } }>('/api/cases/:caseId/folder-collab/todos/:todoId/events', async (req, reply) => folderCollabRoute(reply, () => {
    assertFolderCollabAccess(req, req.params.caseId);
    assertFolderCollabDirectUser(req);
    return addFolderCollabTodoEvent(req.params.caseId, req.params.todoId, req.body);
  }));
  app.post<{ Params: { caseId: string }; Body: TeamLogAction }>('/api/cases/:caseId/team-logs', async (req, reply) => {
    if (req.headers['x-litigation-direct-user'] !== '1') return reply.code(403).send({ error: '团队日志共享须由本机用户操作' });
    return teamTodoRoute(reply, async () => {
      const { logs, status, shared } = await teamLogs(req.params.caseId, req.body);
      return { logs, status, shared: [...shared] };
    });
  });
  app.get('/api/team-todos', async (_req, reply) => teamTodoRoute(reply, getTeamTodoOverview));
  app.post('/api/team-todos/sync', async (_req, reply) => teamTodoRoute(reply, syncTeamTodos));
  app.get('/api/team-todos/config', async (_req, reply) => teamTodoRoute(reply, getTeamTodoConfig));
  app.patch<{ Body: TeamTodoConfigPatch }>('/api/team-todos/config', async (req, reply) => teamTodoRoute(reply, () => updateTeamTodoConfig(req.body || {})));
  app.post('/api/team-todos/bindings', async (req, reply) => teamTodoRoute(reply, async () => {
    const body = (req.body || {}) as { fromUserId?: string; personKey?: string };
    return bindWechatUser(String(body.fromUserId || ''), String(body.personKey || ''));
  }));
  app.post<{ Body: CreateTeamTodoInput }>('/api/team-todos', async (req, reply) => teamTodoRoute(reply, () => createTeamTodo(req.body || {})));
  app.post<{ Params: { todoId: string }; Body: AddTeamTodoEventInput }>('/api/team-todos/:todoId/events', async (req, reply) =>
    teamTodoRoute(reply, () => addTeamTodoEvent(req.params.todoId, req.body || {})));


  // ─── V2 个人工作日志本机适配层（仅接受 profileId；K、角色、作者均由服务端解析） ───
  function assertV2Keys(body: unknown, allowed: readonly string[]): Record<string, unknown> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkLogV2Error('请求体必须是 JSON 对象', 400, 'VALIDATION_ERROR');
    }
    const unknownKeys = Object.keys(body as Record<string, unknown>).filter((key) => !allowed.includes(key));
    if (unknownKeys.length > 0) {
      throw new WorkLogV2Error('V2 请求包含未允许字段（禁止自报作者、角色、ownerKey 或服务地址）', 400, 'VALIDATION_ERROR', {
        unknownKeys
      });
    }
    return body as Record<string, unknown>;
  }
  function requireV2String(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 2000 || value.includes('\0')) {
      throw new WorkLogV2Error(`字段 ${key} 无效`, 400, 'VALIDATION_ERROR');
    }
    return value;
  }
  function optionalV2String(body: Record<string, unknown>, key: string): string | undefined {
    const value = body[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string' || value.length > 2000 || value.includes('\0')) {
      throw new WorkLogV2Error(`字段 ${key} 无效`, 400, 'VALIDATION_ERROR');
    }
    return value;
  }
  function validateV2LogDate(date: string): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new WorkLogV2Error('日志日期必须是有效的 YYYY-MM-DD', 400, 'VALIDATION_ERROR');
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new WorkLogV2Error('日志日期必须是有效的 YYYY-MM-DD', 400, 'VALIDATION_ERROR');
    }
  }
  function validateV2Content(content: string): void {
    if (typeof content !== 'string' || content.includes('\0')) throw new WorkLogV2Error('日志正文无效', 400, 'VALIDATION_ERROR');
    if (!content.trim()) throw new WorkLogV2Error('日志正文不能为空', 400, 'VALIDATION_ERROR');
    if (Array.from(content).length > 20_000) throw new WorkLogV2Error('日志正文超过 20000 个 Unicode 码点', 413, 'BODY_TOO_LARGE');
  }
  function requireV2PreviewToken(body: Record<string, unknown>): string {
    const token = body.previewToken;
    if (typeof token !== 'string' || token.length < 20) {
      throw new WorkLogV2Error('必须绑定工作台交互预览凭证，请先在界面打开对象预览并确认', 403, 'PREVIEW_REQUIRED');
    }
    return token;
  }
  function requireV2ProfileId(body: Record<string, unknown>): string {
    const profileId = requireV2String(body, 'profileId');
    requireWorkLogProfileRow(getDb(), profileId);
    return profileId;
  }

  app.get('/api/team-collab/v2/profiles', async () => ({ profiles: listWorkLogProfiles(getDb()) }));

  app.post('/api/team-collab/v2/profiles/bind', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['baseUrl', 'workspaceId', 'token', 'deviceId']);
    const bound = await bindWorkLogProfileFromCentral(getDb(), {
      baseUrl: requireV2String(body, 'baseUrl'),
      workspaceId: requireV2String(body, 'workspaceId'),
      token: requireV2String(body, 'token'),
      deviceId: requireV2String(body, 'deviceId')
    });
    return bound;
  }));

  app.post<{ Params: { profileId: string } }>('/api/team-collab/v2/profiles/:profileId/case-links', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['localCaseId', 'portableCaseId', 'confirmed']);
    if (body.confirmed !== true) {
      throw new WorkLogV2Error('案件跨机映射必须由用户核对确认后才生效', 400, 'CONFIRMATION_REQUIRED');
    }
    requireWorkLogProfileRow(getDb(), req.params.profileId);
    const localCaseId = requireV2String(body, 'localCaseId');
    const portableCaseId = requireV2String(body, 'portableCaseId');
    upsertCaseLinkV2(getDb(), { profileId: req.params.profileId, localCaseId, portableCaseId, confirmed: true });
    return { ok: true, localCaseId, portableCaseId };
  }));

  app.get<{ Querystring: { profileId?: string } }>('/api/team-collab/v2/status', async (req, reply) => writeCaseLogs(reply, async () => {
    const profileId = String(req.query.profileId || '').trim();
    if (!profileId) throw new WorkLogV2Error('缺少 profileId', 400, 'VALIDATION_ERROR');
    return { status: getWorkLogProfileStatusV2(getDb(), profileId) };
  }));

  app.post('/api/team-collab/v2/sync', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId']);
    const profileId = requireV2ProfileId(body);
    return syncWorkLogProfileV2(getDb(), profileId);
  }));

  app.get<{ Querystring: { profileId?: string; localCaseId?: string; portableCaseId?: string; date?: string } }>(
    '/api/team-collab/v2/logs',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const profileId = String(req.query.profileId || '').trim();
      if (!profileId) throw new WorkLogV2Error('缺少 profileId', 400, 'VALIDATION_ERROR');
      const result = listUnifiedWorkLogsV2(getDb(), {
        profileId,
        ...(req.query.localCaseId ? { localCaseId: req.query.localCaseId } : {}),
        ...(req.query.portableCaseId ? { portableCaseId: req.query.portableCaseId } : {}),
        ...(req.query.date ? { date: req.query.date } : {})
      });
      return result;
    })
  );

  app.get<{ Querystring: { profileId?: string; portableCaseId?: string } }>('/api/team-collab/v2/logs/deleted', async (req, reply) => writeCaseLogs(reply, async () => {
    const profileId = String(req.query.profileId || '').trim();
    const portableCaseId = String(req.query.portableCaseId || '').trim();
    if (!profileId || !portableCaseId) throw new WorkLogV2Error('缺少 profileId 或案件范围', 400, 'SCOPE_REQUIRED');
    return { logs: listProjectedDeletedLogsV2(getDb(), profileId, portableCaseId) };
  }));

  app.get<{ Params: { logId: string }; Querystring: { profileId?: string; pageToken?: string; limit?: string } }>(
    '/api/team-collab/v2/logs/:logId/versions',
    async (req, reply) => writeCaseLogs(reply, async () => {
      const profileId = String(req.query.profileId || '').trim();
      if (!profileId) throw new WorkLogV2Error('缺少 profileId', 400, 'VALIDATION_ERROR');
      const profile = getProfilePublicV2(getDb(), profileId);
      if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
      const logId = req.params.logId;
      if (!/^[A-Za-z0-9._:-]{1,160}$/.test(logId)) throw new WorkLogV2Error('日志标识无效', 400, 'VALIDATION_ERROR');
      const query = new URLSearchParams();
      if (req.query.pageToken) query.set('pageToken', req.query.pageToken);
      if (req.query.limit) query.set('limit', req.query.limit);
      const suffix = query.toString() ? `?${query.toString()}` : '';
      const result = await workLogV2Request<Record<string, unknown> & { versions?: Array<Record<string, unknown>> }>(profileId, {
        method: 'GET',
        path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/logs/${encodeURIComponent(logId)}/versions${suffix}`
      });
      // P1-C：本机历史版本统一映射 logDate -> date（保留 logDate 兼容），前端版本列表日期不再空白。
      const versions = Array.isArray(result.versions)
        ? result.versions.map((version) => ({
          ...version,
          date: typeof version.date === 'string' && version.date
            ? version.date
            : (typeof version.logDate === 'string' ? version.logDate : ''),
          logDate: typeof version.logDate === 'string'
            ? version.logDate
            : (typeof version.date === 'string' ? version.date : '')
        }))
        : result.versions;
      return { ...result, ...(versions !== undefined ? { versions } : {}) };
    })
  );

  app.get<{ Params: { logId: string }; Querystring: { profileId?: string } }>('/api/team-collab/v2/logs/:logId', async (req, reply) => writeCaseLogs(reply, async () => {
    const profileId = String(req.query.profileId || '').trim();
    if (!profileId) throw new WorkLogV2Error('缺少 profileId', 400, 'VALIDATION_ERROR');
    const found = findProjectedLogV2(getDb(), profileId, req.params.logId);
    if (!found) throw new WorkLogV2Error('未找到该个人空间日志', 404, 'NOT_FOUND');
    const profile = getProfilePublicV2(getDb(), profileId)!;
    const payload = found.payload;
    const logDate = typeof payload.logDate === 'string'
      ? payload.logDate
      : typeof payload.date === 'string'
        ? payload.date
        : (found.row.log_date ?? '');
    const content = typeof payload.content === 'string' ? payload.content : '';
    const logId = typeof payload.logId === 'string' ? payload.logId : found.row.log_id;
    // 统一响应为前端 WorkLogV2ClientLog 契约：logDate -> date，并保留 revision/deleted 等字段。
    const clientLog = {
      id: logId,
      logId,
      caseId: null,
      portableCaseId: typeof payload.portableCaseId === 'string' ? payload.portableCaseId : found.row.portable_case_id,
      caseName: typeof payload.caseName === 'string' ? payload.caseName : '',
      date: logDate,
      content,
      authorId: null,
      authorName: null,
      ...(typeof payload.authorMemberUuid === 'string' ? { authorMemberUuid: payload.authorMemberUuid } : {}),
      revision: Number(payload.revision ?? found.row.revision),
      deleted: payload.deleted === true || found.row.deleted === 1,
      audience: 'personal' as const,
      clientVisible: payload.clientVisible === true,
      source: 'personal_sync' as const,
      lastSeq: Number(payload.lastSeq ?? found.row.last_seq)
    };
    return { log: clientLog, allowedActions: projectedActions(profile.featureFlags) };
  }));

  app.post('/api/team-collab/v2/logs', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, [
      'profileId', 'localCaseId', 'portableCaseId', 'logId', 'operationId', 'logDate',
      'content', 'clientVisible', 'sourceReference', 'offline'
    ]);
    const profileId = requireV2ProfileId(body);
    const db = getDb();
    ensureLogLocalSchemaV2(db);
    const logDate = requireV2String(body, 'logDate');
    validateV2LogDate(logDate);
    const content = requireV2String(body, 'content');
    validateV2Content(content);
    const mapping = resolveCaseMappingForProfile(db, profileId, {
      ...(typeof body.localCaseId === 'string' ? { localCaseId: body.localCaseId } : {}),
      ...(typeof body.portableCaseId === 'string' ? { portableCaseId: body.portableCaseId } : {})
    });
    if (mapping.ambiguous || !mapping.portableCaseId) {
      throw new WorkLogV2Error(mapping.ambiguous ? '案件映射存在多个候选，需人工核对' : '必须提供已核验的案件范围', 409, mapping.ambiguous ? 'CASE_MAPPING_PENDING' : 'SCOPE_REQUIRED');
    }
    const record = await enqueueWorkLogCreateV2(db, profileId, {
      portableCaseId: mapping.portableCaseId,
      logDate, content,
      ...(typeof body.logId === 'string' && body.logId ? { logId: body.logId } : {}),
      ...(typeof body.operationId === 'string' && body.operationId ? { operationId: body.operationId } : {}),
      ...(body.clientVisible === true ? { clientVisible: true } : {}),
      ...(typeof body.sourceReference === 'string' ? { sourceReference: body.sourceReference } : {}),
      ...(body.offline === true ? { offline: true } : {})
    });
    caseEvents.emit('case_update', { caseId: mapping.localCaseId ?? '', type: 'log_updated' });
    return { outbox: record, profile: getProfilePublicV2(db, profileId) };
  }));

  app.patch<{ Params: { logId: string } }>('/api/team-collab/v2/logs/:logId', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'expectedRevision', 'logDate', 'content', 'clientVisible', 'reason', 'operationId', 'offline']);
    const profileId = requireV2ProfileId(body);
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new WorkLogV2Error('必须携带所见版本 expectedRevision', 400, 'VERSION_REQUIRED');
    if (body.logDate !== undefined) validateV2LogDate(requireV2String(body, 'logDate'));
    if (body.content !== undefined) validateV2Content(requireV2String(body, 'content'));
    const record = await enqueueWorkLogUpdateV2(getDb(), profileId, {
      logId: req.params.logId,
      expectedRevision,
      ...(typeof body.logDate === 'string' ? { logDate: body.logDate } : {}),
      ...(typeof body.content === 'string' ? { content: body.content } : {}),
      ...(typeof body.clientVisible === 'boolean' ? { clientVisible: body.clientVisible } : {}),
      ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
      ...(typeof body.operationId === 'string' && body.operationId ? { operationId: body.operationId } : {}),
      ...(body.offline === true ? { offline: true } : {})
    });
    return { outbox: record };
  }));

  app.post<{ Params: { logId: string } }>('/api/team-collab/v2/logs/:logId/restore-preview', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'expectedRevision', 'sourceRevision']);
    const profileId = requireV2ProfileId(body);
    const profile = getProfilePublicV2(getDb(), profileId)!;
    const expectedRevision = Number(body.expectedRevision);
    const sourceRevision = Number(body.sourceRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1 || !Number.isInteger(sourceRevision) || sourceRevision < 1) {
      throw new WorkLogV2Error('预览必须携带正整数所见版本与来源版本', 400, 'VERSION_REQUIRED');
    }
    const logId = req.params.logId;
    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(logId)) throw new WorkLogV2Error('日志标识无效', 400, 'VALIDATION_ERROR');
    const central = await workLogV2Request<{ preview: Record<string, unknown> }>(profileId, {
      method: 'POST',
      path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/logs/${encodeURIComponent(logId)}/restore-preview`,
      body: { protocolVersion: 2, expectedRevision, sourceRevision }
    });
    const preview = central.preview;
    const token = createWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), action: 'restore_log', targetId: logId, expectedRevision,
      payload: {
        sourceRevision, sourceDigest: preview.sourceDigest, expectedRevision,
        currentDeleted: preview.currentDeleted === true
      }
    });
    return { preview, previewToken: token.previewToken, previewExpiresAt: token.expiresAt };
  }));

  app.post<{ Params: { logId: string } }>('/api/team-collab/v2/logs/:logId/delete-preview', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'expectedRevision']);
    const profileId = requireV2ProfileId(body);
    const profile = getProfilePublicV2(getDb(), profileId)!;
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new WorkLogV2Error('缺少所见版本', 400, 'VERSION_REQUIRED');
    const logId = req.params.logId;
    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(logId)) throw new WorkLogV2Error('日志标识无效', 400, 'VALIDATION_ERROR');
    const central = await workLogV2Request<{ log: Record<string, unknown> }>(profileId, {
      method: 'GET',
      path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/logs/${encodeURIComponent(logId)}`
    });
    const log = central.log;
    if (Number(log.revision) !== expectedRevision) {
      throw new WorkLogV2Error('日志版本已变化，请刷新后重新预览删除', 409, 'REVISION_CONFLICT', { current: log });
    }
    const preview = {
      logId, date: log.logDate, content: log.content, revision: Number(log.revision),
      clientVisible: log.clientVisible === true, caseName: log.caseName ?? null,
      portableCaseId: log.portableCaseId ?? null
    };
    const token = createWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), action: 'delete_log', targetId: logId, expectedRevision, payload: { logId, expectedRevision }
    });
    return { preview, previewToken: token.previewToken, previewExpiresAt: token.expiresAt };
  }));

  app.post<{ Params: { logId: string } }>('/api/team-collab/v2/logs/:logId/delete', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'expectedRevision', 'reason', 'operationId', 'previewToken']);
    const profileId = requireV2ProfileId(body);
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new WorkLogV2Error('缺少所见版本', 400, 'VERSION_REQUIRED');
    const reason = requireV2String(body, 'reason');
    const operationId = typeof body.operationId === 'string' && body.operationId.trim() ? body.operationId.trim() : randomUUID();
    // 必须绑定工作台交互预览凭证（一次性）；仅凭 JSON 布尔值不能代签中央确认。
    consumeWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), previewToken: requireV2PreviewToken(body),
      action: 'delete_log', targetId: req.params.logId, expectedRevision
    });
    const confirmation = await createWorkLogDeleteConfirmationV2(getDb(), profileId, {
      targetOperationId: operationId, logId: req.params.logId, expectedRevision, reason
    });
    const record = await enqueueWorkLogDeleteV2(getDb(), profileId, {
      logId: req.params.logId, expectedRevision, confirmationId: confirmation.confirmationId,
      operationId, reason
    });
    return { outbox: record, confirmation: { expiresAt: confirmation.expiresAt } };
  }));

  app.post<{ Params: { logId: string } }>('/api/team-collab/v2/logs/:logId/restore', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, [
      'profileId', 'expectedRevision', 'sourceRevision', 'sourceDigest', 'reason',
      'operationId', 'previewToken'
    ]);
    const profileId = requireV2ProfileId(body);
    const expectedRevision = Number(body.expectedRevision);
    const sourceRevision = Number(body.sourceRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1 || !Number.isInteger(sourceRevision) || sourceRevision < 1) {
      throw new WorkLogV2Error('恢复必须携带正整数所见版本与来源版本', 400, 'VERSION_REQUIRED');
    }
    const sourceDigest = requireV2String(body, 'sourceDigest');
    if (!/^[a-f0-9]{64}$/.test(sourceDigest)) throw new WorkLogV2Error('来源摘要无效', 400, 'VALIDATION_ERROR');
    const reason = requireV2String(body, 'reason');
    const operationId = typeof body.operationId === 'string' && body.operationId.trim() ? body.operationId.trim() : randomUUID();
    const previewPayload = consumeWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), previewToken: requireV2PreviewToken(body),
      action: 'restore_log', targetId: req.params.logId, expectedRevision
    });
    if (Number(previewPayload.sourceRevision) !== sourceRevision
      || previewPayload.sourceDigest !== sourceDigest) {
      throw new WorkLogV2Error('恢复来源与工作台预览凭证不一致，请重新预览', 409, 'PREVIEW_STALE');
    }
    let confirmationId: string | undefined;
    if (previewPayload.currentDeleted === true) {
      const confirmation = await createWorkLogRestoreConfirmationV2(getDb(), profileId, {
        targetOperationId: operationId, logId: req.params.logId, expectedRevision,
        sourceRevision, sourceDigest, reason
      });
      confirmationId = confirmation.confirmationId;
    }
    const record = await enqueueWorkLogRestoreV2(getDb(), profileId, {
      logId: req.params.logId, expectedRevision, sourceRevision, sourceDigest, reason,
      operationId, ...(confirmationId ? { confirmationId } : {})
    });
    return { outbox: record };
  }));

  app.get<{ Querystring: { profileId?: string } }>('/api/team-collab/v2/outbox', async (req, reply) => writeCaseLogs(reply, async () => {
    const profileId = String(req.query.profileId || '').trim();
    if (!profileId) throw new WorkLogV2Error('缺少 profileId', 400, 'VALIDATION_ERROR');
    requireWorkLogProfileRow(getDb(), profileId);
    return { outbox: listWorkLogOutboxV2(getDb(), profileId) };
  }));

  app.post<{ Params: { operationId: string } }>('/api/team-collab/v2/outbox/:operationId/reconcile', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'resend']);
    const profileId = requireV2ProfileId(body);
    const record = await reconcileWorkLogOperationV2(getDb(), profileId, req.params.operationId, {
      resend: body.resend === true
    });
    return { outbox: record };
  }));

  app.get<{ Querystring: { profileId?: string; caseId?: string } }>('/api/team-collab/v2/drafts', async (req, reply) => writeCaseLogs(reply, async () => {
    const profileId = String(req.query.profileId || '').trim();
    if (!profileId) throw new WorkLogV2Error('缺少 profileId', 400, 'VALIDATION_ERROR');
    const key = getProfileKey(profileId);
    return { drafts: listDraftsV2(getDb(), key, profileId, req.query.caseId) };
  }));

  app.put<{ Params: { draftId: string } }>('/api/team-collab/v2/drafts/:draftId', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, [
      'profileId', 'caseId', 'portableCaseId', 'logId', 'baseRevision', 'date', 'content',
      'clientVisible', 'operationId', 'expectedVersion'
    ]);
    const profileId = requireV2ProfileId(body);
    const date = requireV2String(body, 'date');
    validateV2LogDate(date);
    const content = requireV2String(body, 'content');
    validateV2Content(content);
    const key = getProfileKey(profileId);
    const draft = saveDraftV2(getDb(), key, {
      profileId, draftId: req.params.draftId,
      ...(typeof body.caseId === 'string' || body.caseId === null ? { caseId: body.caseId as string | null } : {}),
      ...(typeof body.portableCaseId === 'string' || body.portableCaseId === null ? { portableCaseId: body.portableCaseId as string | null } : {}),
      ...(typeof body.logId === 'string' || body.logId === null ? { logId: body.logId as string | null } : {}),
      ...(Number.isInteger(body.baseRevision) ? { baseRevision: Number(body.baseRevision) } : {}),
      date, content,
      audience: 'personal',
      clientVisible: body.clientVisible === true,
      ...(typeof body.operationId === 'string' ? { operationId: body.operationId } : {}),
      ...(Number.isInteger(body.expectedVersion) ? { expectedVersion: Number(body.expectedVersion) } : {})
    });
    return { draft };
  }));

  app.get<{ Params: { draftId: string }; Querystring: { profileId?: string } }>('/api/team-collab/v2/drafts/:draftId', async (req, reply) => writeCaseLogs(reply, async () => {
    const profileId = String(req.query.profileId || '').trim();
    if (!profileId) throw new WorkLogV2Error('缺少 profileId', 400, 'VALIDATION_ERROR');
    const key = getProfileKey(profileId);
    const draft = getDraftV2(getDb(), key, profileId, req.params.draftId);
    if (!draft) throw new WorkLogV2Error('未找到该本机草稿', 404, 'DRAFT_NOT_FOUND');
    return { draft };
  }));

  app.post<{ Params: { draftId: string } }>('/api/team-collab/v2/drafts/:draftId/clear-preview', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId']);
    const profileId = requireV2ProfileId(body);
    const key = getProfileKey(profileId);
    const draft = getDraftV2(getDb(), key, profileId, req.params.draftId);
    if (!draft) throw new WorkLogV2Error('未找到该本机草稿', 404, 'DRAFT_NOT_FOUND');
    const token = createWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), action: 'draft_clear', targetId: req.params.draftId, expectedRevision: draft.version,
      payload: { draftId: draft.draftId, version: draft.version, date: draft.date, operationId: draft.operationId ?? null }
    });
    return {
      preview: { draftId: draft.draftId, version: draft.version, date: draft.date, content: draft.content, updatedAt: draft.updatedAt },
      previewToken: token.previewToken, previewExpiresAt: token.expiresAt
    };
  }));

  app.delete<{ Params: { draftId: string } }>('/api/team-collab/v2/drafts/:draftId', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'expectedVersion', 'operationId', 'previewToken']);
    const profileId = requireV2ProfileId(body);
    const expectedVersion = Number(body.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new WorkLogV2Error('缺少草稿所见版本', 400, 'VERSION_REQUIRED');
    const key = getProfileKey(profileId);
    consumeWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), previewToken: requireV2PreviewToken(body),
      action: 'draft_clear', targetId: req.params.draftId, expectedRevision: expectedVersion
    });
    if (typeof body.operationId === 'string' && body.operationId) {
      const cleared = discardSubmittedDraftV2(getDb(), key, profileId, req.params.draftId, expectedVersion, body.operationId);
      if (!cleared) throw new WorkLogV2Error('草稿已变化或不属于当前分区，未删除', 409, 'DRAFT_VERSION_CONFLICT');
      return { ok: true };
    }
    const cleared = discardDraftV2(getDb(), profileId, req.params.draftId, expectedVersion);
    if (!cleared) throw new WorkLogV2Error('草稿已变化或不属于当前分区，未删除', 409, 'DRAFT_VERSION_CONFLICT');
    return { ok: true };
  }));



  app.post('/api/team-collab/v2/log-export-preview', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'caseId', 'localCaseId', 'portableCaseId', 'destinationId', 'purpose']);
    const profileId = requireV2ProfileId(body);
    const purpose = requireV2String(body, 'purpose');
    const destinationId = requireV2String(body, 'destinationId');
    if (purpose === 'client_report') {
      return {
        plan: await createV2ClientExportPlan({
          profileId, destinationId,
          ...(typeof body.caseId === 'string' ? { caseId: body.caseId } : {}),
          ...(typeof body.localCaseId === 'string' ? { localCaseId: body.localCaseId } : {}),
          ...(typeof body.portableCaseId === 'string' ? { portableCaseId: body.portableCaseId } : {})
        })
      };
    }
    if (purpose === 'log_backup') {
      return {
        plan: await createV2LogBackupPlan({
          profileId, destinationId,
          ...(typeof body.caseId === 'string' ? { caseId: body.caseId } : {}),
          ...(typeof body.localCaseId === 'string' ? { localCaseId: body.localCaseId } : {}),
          ...(typeof body.portableCaseId === 'string' ? { portableCaseId: body.portableCaseId } : {})
        })
      };
    }
    throw new WorkLogV2Error('未知导出用途，仅支持 client_report 或 log_backup', 400, 'EXPORT_PURPOSE_REQUIRED');
  }));

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/logs/export-v2', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'operationId', 'planId', 'confirmedManifestDigest', 'confirmedEntries']);
    const profileId = requireV2ProfileId(body);
    const result = await executeV2ClientExport({
      profileId, caseId: req.params.caseId,
      operationId: requireV2String(body, 'operationId'), planId: requireV2String(body, 'planId'),
      confirmedManifestDigest: requireV2String(body, 'confirmedManifestDigest'),
      confirmedEntries: body.confirmedEntries as never
    });
    for (const document of [result.wordDocument, result.timelineDocument]) {
      if (document) caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created', docId: document.id });
    }
    return result;
  }));

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/logs/export-v2/timeline', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['profileId', 'operationId', 'planId']);
    const profileId = requireV2ProfileId(body);
    const result = await retryV2ClientExportTimeline({
      profileId, caseId: req.params.caseId,
      operationId: requireV2String(body, 'operationId'), planId: requireV2String(body, 'planId')
    });
    if (result.timelineDocument) {
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created', docId: result.timelineDocument.id });
    }
    return result;
  }));



  // ─── P0-3 V2 设备列表与真实客户端吊销（工作台会话 + 预览凭证 + 会话令牌签名） ──
  app.get<{ Params: { profileId: string } }>('/api/team-collab/v2/profiles/:profileId/devices', async (req, reply) => writeCaseLogs(reply, async () => {
    requireWorkLogProfileRow(getDb(), req.params.profileId);
    const profile = getProfilePublicV2(getDb(), req.params.profileId)!;
    return workLogV2Request(req.params.profileId, {
      method: 'GET',
      path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/devices`
    });
  }));

  app.post<{ Params: { profileId: string; deviceId: string } }>('/api/team-collab/v2/profiles/:profileId/devices/:deviceId/revoke-preview', async (req, reply) => writeCaseLogs(reply, async () => {
    const profileId = req.params.profileId;
    requireWorkLogProfileRow(getDb(), profileId);
    const profile = getProfilePublicV2(getDb(), profileId)!;
    const list = await workLogV2Request<{ devices: Array<Record<string, unknown>> }>(profileId, {
      method: 'GET',
      path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/devices`
    });
    const device = list.devices.find((item) => item.deviceId === req.params.deviceId);
    if (!device) throw new WorkLogV2Error('设备会话不存在', 404, 'NOT_FOUND');
    if (device.revokedAt) throw new WorkLogV2Error('该设备会话已被吊销', 409, 'STATUS_CONFLICT');
    const sessionRevision = Number(device.sessionRevision);
    if (!Number.isInteger(sessionRevision) || sessionRevision < 1) {
      throw new WorkLogV2Error('设备会话版本无效', 409, 'REVISION_CONFLICT');
    }
    const preview = {
      deviceId: req.params.deviceId, deviceLabel: device.deviceLabel ?? null,
      sessionRevision, issuedAt: device.issuedAt ?? null, expiresAt: device.expiresAt ?? null,
      isCurrent: device.current === true, revokedAt: device.revokedAt ?? null
    };
    const token = createWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), action: 'revoke_device', targetId: req.params.deviceId,
      expectedRevision: sessionRevision, payload: preview
    });
    return { preview, previewToken: token.previewToken, previewExpiresAt: token.expiresAt };
  }));

  app.post<{ Params: { profileId: string; deviceId: string } }>('/api/team-collab/v2/profiles/:profileId/devices/:deviceId/revoke', async (req, reply) => writeCaseLogs(reply, async () => {
    const body = assertV2Keys(req.body, ['expectedRevision', 'reason', 'previewToken', 'operationId']);
    const profileId = req.params.profileId;
    requireWorkLogProfileRow(getDb(), profileId);
    const profile = getProfilePublicV2(getDb(), profileId)!;
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new WorkLogV2Error('缺少设备会话版本', 400, 'VERSION_REQUIRED');
    consumeWorkbenchV2Preview(getDb(), {
      profileId, sessionId: requestWorkbenchSessionId(req), previewToken: requireV2PreviewToken(body),
      action: 'revoke_device', targetId: req.params.deviceId, expectedRevision
    });
    const credential = getProfileCredential(profileId);
    const tokenHash = createHash('sha256').update(credential.token, 'utf8').digest('hex');
    const confirmedAt = new Date().toISOString();
    const acknowledgement = 'CONFIRM';
    const kind = 'member_session_double_check' as const;
    // P2-C 边界说明：中央 revoke 验签字段目前不含 operationId（幂等键），故本次不将 operationId 纳入 proof；
    // 后续中央协议升级时再把 operationId 加入签名载荷，并在此同步扩展。
    const proof = createHmac('sha256', tokenHash).update(canonicalizeCollabJson({
      confirmationProofVersion: 2, action: 'revoke_device', kind,
      workspaceId: profile.workspaceId, memberUuid: profile.memberUuid,
      deviceId: req.params.deviceId, expectedRevision, confirmedAt, acknowledgement
    }), 'utf8').digest('hex');
    const operationId = typeof body.operationId === 'string' && body.operationId.trim()
      ? body.operationId.trim() : `revoke-${randomUUID()}`;
    const result = await workLogV2Request<Record<string, unknown>>(profileId, {
      method: 'POST',
      path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/devices/${encodeURIComponent(req.params.deviceId)}/revoke`,
      operationId,
      body: { operationId, expectedRevision, confirmation: { kind, acknowledgement, confirmedAt, proof } }
    });
    if (req.params.deviceId === profile.deviceId) {
      // 吊销当前设备后中央立即拒绝旧凭据；本机同时锁定并清空游标，避免继续用旧凭据同步或读取投影。
      lockAndClearCursorV2(getDb(), profileId, 'DEVICE_REVOKED_SELF');
    }
    return { revoked: true, result };
  }));


}
