import type { FastifyInstance, FastifyReply } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import {
  CASE_BUSINESS_CATEGORY_LABELS,
  type CaseBusinessCategory,
  type CaseProfile,
  type CaseWorkStatus,
  type DeadlineEditInput,
  type DeadlineRecord,
  type IncrementalScanConfig
} from '@litigation/shared';
import { expandHome, runtimeConfig } from '../config.js';
import { privateScopeForRequest } from '../modules/system/privateScope.js';
import {
  getCaseRow,
  getDb,
  listCases,
  listDocuments
} from '../db.js';
import {
  caseEvents,
  caseCreateRequestHash,
  createDemoConstructionCase,
  createNewCase,
  openFileInLocalApp,
  reconcileCaseFolders,
  registerExistingCaseFolder,
  relocateCaseFolder,
  updateCaseProfile,
  watchCaseDirectory
} from '../caseManager.js';
import {
  bindings,
  bindLedger,
  sharedNodes,
  addSharedNode,
  changeSharedNode,
  writeSharedCompletion,
  editSharedDeadline,
  deleteSharedDeadline
} from '../sharedLedger.js';
import { discoverBusinessControlSources, importBusinessControlDeadlines } from '../businessControlImport.js';
import { browseFolders, createSubfolder, pickFolderNative } from '../folderPicker.js';
import { isClosedCaseName, scanLocalCasesWithAi } from '../localCaseScanner.js';
import { hasExplicitClosedCaseMarker } from '../caseFolderMarkers.js';
import { applyBusinessCategoryRules, isStandaloneContractReviewMatter } from '../businessCategoryRules.js';
import {
  getIncrementalScanStatus,
  updateIncrementalScanConfig,
  checkIncrementalScan,
  listIncrementalScanCandidates,
  ignoreIncrementalScanCandidates,
  markIncrementalCandidatesRegistered
} from '../incrementalCaseScanner.js';
import { bulkUpdateCaseWorkStatus, updateCaseWorkStatus } from '../caseStatus.js';
import { CaseArchiveError, confirmCaseArchive, getCaseArchiveChecklist, getLatestCaseArchive, previewCaseArchive, reopenCaseArchive } from '../caseArchiveService.js';
import { setCaseExcluded } from '../caseExclusion.js';
import { exportPortableMetadata, rebuildPortableMetadata } from '../portableIndexService.js';
import { discoverNutstoreSyncRoots } from '../nutstoreRoots.js';
import {
  excludeSyncRoot,
  isCaseUnderExcludedSyncRoot,
  isPathInside,
  isScanRootExcluded,
  listExcludedSyncRoots,
  restoreSyncRoot
} from '../excludedSyncRoots.js';
import { cleanupStandaloneContractReviewCases, listStandaloneContractReviewCases } from '../contractReviewCleanup.js';
import {
  auditSuspectCases,
  backfillPortableDismissalMarkers,
  listCaseDismissals,
  previewCaseDismissalImpact,
  removeDismissal,
  restoreDismissal
} from '../caseDismissalService.js';
import {
  changeCaseCategory,
  clearCaseFolderTag,
  previewFolderRenameForCase,
  resolveIdentityConflictCopy,
  scanCasesByFolderTag
} from '../modules/caseManagement/folderTagService.js';
import {
  getAutoReconcileStatus,
  runAutoCaseReconcileOnce
} from '../modules/caseManagement/autoReconcileService.js';
import { syncLedgerFiles } from '../ledgerService.js';
import { recordManualProfileEditsIfChanged } from '../profileManualEdits.js';
import { RetainerProfileSyncError, assertPartyRemovalConfirmed } from '../retainerProfileSync.js';
import { AgentApprovalError, withAgentApproval } from '../agentApprovals.js';
import {
  createDeadline,
  editDeadline,
  getDashboardData,
  listDeadlines,
  rescheduleDeadline,
  setDeadlineStatus,
  type DeadlineInput
} from '../workflowService.js';
import { parseDeadlineCommand, routeCaseCommand } from '../commandRouter.js';
import { completeDeadlineWithReceipt, completeSharedDeadlineWithReceipt, getDeadlineCompletionReceipt } from '../modules/caseManagement/deadlineCompletion.js';
import { isCaseVisible } from '../modules/system/taskAccess.js';
import { consumeDeadlineDeleteConfirmation, createDeadlineDeletePreview, createSharedDeadlineDeletePreview } from '../modules/caseManagement/deadlineDeletePreview.js';
import { getCreateOperationScopeRecord, recordCreateOperationScope } from '../modules/system/privateDrafts.js';

interface CaseCreateOperationRow {
  request_hash: string;
  case_id: string;
}

function readCaseCreateOperation(operationId: string): CaseCreateOperationRow | undefined {
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='case_create_operations'").get()) return undefined;
  return db.prepare('SELECT request_hash,case_id FROM case_create_operations WHERE operation_id=?')
    .get(operationId) as CaseCreateOperationRow | undefined;
}

function frozenCreateOperationMatches(scopeId: string, operationId: string, requestHash: string): boolean {
  const rows = getDb().prepare(`SELECT payload_json FROM ux_private_drafts
    WHERE scope_id=? AND kind='case-intake' AND state IN ('editing','pending_verification')`).all(scopeId) as Array<{ payload_json: string }>;
  return rows.some(row => {
    try {
      const payload = JSON.parse(row.payload_json) as { createAttempt?: { key?: unknown; operationId?: unknown } };
      const attempt = payload.createAttempt;
      if (attempt?.operationId !== operationId || typeof attempt.key !== 'string') return false;
      const request = JSON.parse(attempt.key) as unknown;
      if (!request || typeof request !== 'object' || Array.isArray(request)) return false;
      return caseCreateRequestHash({ ...(request as object), operationId }) === requestHash;
    } catch {
      return false;
    }
  });
}

function canAccessCaseCreateOperation(scopeId: string, operationId: string, row: CaseCreateOperationRow): boolean {
  const scoped = getCreateOperationScopeRecord(scopeId, operationId);
  return scoped ? scoped.caseId === row.case_id : frozenCreateOperationMatches(scopeId, operationId, row.request_hash);
}

/** 模块 2：案件扫描与管理（案件台账 CRUD、跨机元数据、排除同步根、总控同步、排期看板、待办期限与本地/增量扫描）。 */
export function registerCasesAndDashboardRoutes(app: FastifyInstance): void {
  // Cases CRUD
  app.get('/api/cases', async () => ({
    cases: listCases().filter((item) => !isCaseUnderExcludedSyncRoot(item.rootPath))
  }));

  app.post('/api/cases', async (req, reply) => {
    const body = (req.body || {}) as Parameters<typeof createNewCase>[0];
    if (!body.caseName || !body.caseName.trim()) {
      return reply.code(400).send({ error: '案件名称不能为空' });
    }
    const scope = privateScopeForRequest(req);
    const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
    const existing = operationId ? readCaseCreateOperation(operationId) : undefined;
    if (existing && scope && !canAccessCaseCreateOperation(scope.scopeId, operationId, existing)) {
      return reply.code(409).send({ code: 'OPERATION_CONFLICT', error: '同一建案操作号不可用，请核对原请求' });
    }
    if (existing && !scope && getDb().prepare(`SELECT 1 FROM ux_private_drafts
      WHERE kind='case-create-operation' AND operation_id=? LIMIT 1`).get(operationId)) {
      return reply.code(409).send({ code: 'OPERATION_CONFLICT', error: '同一建案操作号不可用，请核对原请求' });
    }
    const created = createNewCase(body);
    if (scope && operationId && created?.profile?.caseId) {
      recordCreateOperationScope(scope.scopeId, operationId, created.profile.caseId);
    }
    syncLedgerFiles();
    return created;
  });

  app.get<{ Params: { operationId: string } }>('/api/cases/create-operations/:operationId', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    const row = readCaseCreateOperation(req.params.operationId);
    if (!row || !canAccessCaseCreateOperation(scope.scopeId, req.params.operationId, row)) return { state: 'unknown' };
    if (!getCaseRow(row.case_id)) return reply.code(409).send({ code: 'CASE_REMOVED', error: '原案件已移出，请核对原始目录' });
    return { state: 'committed', caseId: row.case_id, requestHash: row.request_hash };
  });

  app.post('/api/cases/demo', async () => {
    const created = createDemoConstructionCase();
    syncLedgerFiles();
    return created;
  });

  // 检查案卷目录：只读核对，逐案给出状态、原因与候选；不再删除任何登记。
  app.post('/api/cases/reconcile', async () => {
    const result = await reconcileCaseFolders();
    return {
      ...result,
      cases: listCases().filter((item) => !isCaseUnderExcludedSyncRoot(item.rootPath))
    };
  });

  // 重新定位：先核对可移植标识（无标识时比对案号并要求本人指认），成功后才切换监听。
  app.post<{
    Params: { caseId: string };
    Body: { newPath?: string; expectedKeyVersion?: number; expectedRootPath?: string; acknowledgeManual?: boolean; reason?: string };
  }>('/api/cases/:caseId/relocate', async (req, reply) => {
    const newPath = req.body?.newPath?.trim();
    if (!newPath) return reply.code(400).send({ error: '请选择要重新定位到的新目录' });
    try {
      const result = await relocateCaseFolder(req.params.caseId, {
        newPath,
        expectedKeyVersion: req.body?.expectedKeyVersion,
        expectedRootPath: req.body?.expectedRootPath,
        acknowledgeManual: req.body?.acknowledgeManual === true,
        reason: req.body?.reason
      });
      syncLedgerFiles();
      return result;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status) return reply.code(status).send({ error: (error as Error).message, code: (error as { code?: string }).code });
      throw error;
    }
  });

  // 跨机同步：元数据随案卷文件夹走，索引/数据库仍在本机重建。
  app.post('/api/cases/metadata/export', async (req) => {
    const body = (req.body || {}) as { dryRun?: boolean; caseIds?: unknown };
    const caseIds = Array.isArray(body.caseIds)
      ? body.caseIds.map((value) => String(value)).filter(Boolean)
      : undefined;
    return exportPortableMetadata({ dryRun: body.dryRun === true, caseIds });
  });

  app.post('/api/cases/metadata/rebuild', async (req) => {
    const body = (req.body || {}) as { dryRun?: boolean; roots?: unknown };
    const explicitRoots = Array.isArray(body.roots)
      ? body.roots.map((value) => String(value)).filter(Boolean)
      : [];
    const configuredRoots = getIncrementalScanStatus().config.roots
      .filter((root) => !isScanRootExcluded(root));
    // 未显式指定时自动识别坚果云同步目录：同一账号下可能有二十多个
    // 分散在外置盘/用户目录的同步根，逐个人工添加既慢又容易漏。
    const discoveredRoots = discoverNutstoreSyncRoots({ storageRoot: runtimeConfig.caseStorageRoot })
      .roots.filter((root) => root.available && !isScanRootExcluded(root.path))
      .map((root) => root.path);
    const roots = explicitRoots.length
      ? explicitRoots
      : Array.from(new Set([...configuredRoots, ...discoveredRoots]));
    const result = rebuildPortableMetadata({
      dryRun: body.dryRun === true,
      roots
    });
    if (!result.dryRun && (result.created > 0 || result.pathUpdated > 0)) syncLedgerFiles();
    return result;
  });

  app.get('/api/scan/nutstore-roots', async () => discoverNutstoreSyncRoots({
    storageRoot: runtimeConfig.caseStorageRoot,
    forceRefresh: true
  }));

  app.post('/api/scan/nutstore-roots/apply', async () => {
    const discovery = discoverNutstoreSyncRoots({
      storageRoot: runtimeConfig.caseStorageRoot,
      forceRefresh: true
    });
    const current = getIncrementalScanStatus();
    const usableRoots = current.config.roots.filter((root) => !isScanRootExcluded(root));
    const roots = Array.from(new Set([
      ...usableRoots,
      ...discovery.roots
        .filter((root) => root.available && !isScanRootExcluded(root.path))
        .map((root) => root.path)
    ]));
    const status = updateIncrementalScanConfig({ ...current.config, roots });
    return { ...status, added: roots.length - usableRoots.length, discovery };
  });

  const excludedSyncRootInfos = () => {
    const cases = listCases();
    return listExcludedSyncRoots().map((root) => {
      let available = false;
      try { available = fs.statSync(root.path).isDirectory(); } catch { /* missing */ }
      return {
        ...root,
        caseCount: cases.filter((item) => isPathInside(root.path, item.rootPath)).length,
        available
      };
    });
  };

  app.get('/api/scan/excluded-sync-roots', async () => ({ items: excludedSyncRootInfos() }));

  app.post('/api/scan/sync-roots/exclude', async (req, reply) => {
    const body = (req.body || {}) as { rootPath?: unknown; excluded?: unknown };
    const rawRootPath = String(body.rootPath || '').trim();
    if (!rawRootPath) return reply.code(400).send({ error: '缺少同步文件夹路径' });
    const rootPath = path.resolve(expandHome(rawRootPath));
    const current = getIncrementalScanStatus();
    const affectedCases = listCases().filter((item) => isPathInside(rootPath, item.rootPath)).length;
    const excluded = body.excluded !== false;

    if (excluded) {
      excludeSyncRoot(rootPath);
      const roots = current.config.roots.filter((item) => path.resolve(item) !== rootPath);
      const status = updateIncrementalScanConfig({ ...current.config, roots });
      return { ...status, ok: true, excluded: true, rootPath, affectedCases, excludedRoots: excludedSyncRootInfos() };
    }

    restoreSyncRoot(rootPath);
    const roots = current.config.roots.some((item) => path.resolve(item) === rootPath) || !fs.existsSync(rootPath)
      ? current.config.roots
      : [...current.config.roots, rootPath];
    const status = updateIncrementalScanConfig({ ...current.config, roots });
    return { ...status, ok: true, excluded: false, rootPath, affectedCases, excludedRoots: excludedSyncRootInfos() };
  });

  app.get('/api/cases/contract-review/candidates', async () => ({
    items: listStandaloneContractReviewCases()
  }));

  app.post('/api/cases/contract-review/cleanup', async (req, reply) => {
    const body = (req.body || {}) as {
      dryRun?: boolean;
      confirmed?: boolean;
      confirmations?: Array<{ caseId?: string; impactDigest?: string; confirmed?: boolean }>;
    };
    const dryRun = body.dryRun === true;
    try {
      if (dryRun) return await cleanupStandaloneContractReviewCases({ dryRun: true });
      const directUser = req.headers['x-litigation-direct-user'] === '1';
      let confirmations = Array.isArray(body.confirmations) ? body.confirmations : [];
      // 本机 UI 直连的合同审查移出只清理平台登记、不动任何案卷文件且可恢复：
      // 前端只需一次明确确认；服务端按当前清单生成冻结摘要，不再要求前端防并发拉摘要。
      if (confirmations.length === 0 && directUser && body.confirmed === true) {
        confirmations = listStandaloneContractReviewCases().map((candidate) => ({
          caseId: candidate.caseId,
          impactDigest: previewCaseDismissalImpact(candidate.caseId).digest,
          confirmed: true
        }));
      }
      if (confirmations.length === 0 && listStandaloneContractReviewCases().length > 0) {
        return reply.code(409).send({ error: '合同审查清理需要先确认移出对象', code: 'DISMISS_CONFIRMATION_REQUIRED' });
      }
      return await withAgentApproval({
        tool: 'cleanup_contract_review_cases',
        sessionKind: 'mcp',
        args: { confirmations },
        risk: 'high',
        userDirect: directUser,
        precheck: () => {
          const byId = new Map(confirmations.map((item) => [item.caseId || '', item]));
          for (const candidate of listStandaloneContractReviewCases()) {
            const confirmation = byId.get(candidate.caseId);
            if (!confirmation || confirmation.confirmed !== true || !confirmation.impactDigest) {
              throw Object.assign(new Error('合同审查清理必须逐案查看影响清单并二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
            }
            if (previewCaseDismissalImpact(candidate.caseId).digest !== confirmation.impactDigest) {
              throw Object.assign(new Error(`案件「${candidate.caseName}」影响清单已变化，请重新确认`), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
            }
          }
        }
      });
    } catch (error) {
      if (error instanceof AgentApprovalError) throw error;
      const status = (error as { statusCode?: number }).statusCode || 400;
      const code = (error as { code?: string }).code;
      return reply.code(status).send({ error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) });
    }
  });

  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId', async (req, reply) => {
    const row = getCaseRow(req.params.caseId);
    if (!row) return reply.code(404).send({ error: '案件不存在' });
    watchCaseDirectory(req.params.caseId, row.rootPath);
    return {
      profile: row.profile,
      rootPath: row.rootPath,
      documents: listDocuments(req.params.caseId)
    };
  });

  const PROFILE_PATCH_FIELDS = [
    'caseName', 'caseNumber', 'court', 'causeOfAction', 'stage', 'ourPosition',
    'businessCategory', 'attorney', 'closedDate', 'ourParties', 'opponentParties',
    'thirdParties', 'templateKey', 'autoArchiveThreshold', 'notes'
  ] as const satisfies ReadonlyArray<keyof CaseProfile>;

  app.patch<{ Params: { caseId: string } }>('/api/cases/:caseId/profile', async (req, reply) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const patch = Object.fromEntries(
      PROFILE_PATCH_FIELDS.filter((field) => body[field] !== undefined).map((field) => [field, body[field]])
    ) as Partial<CaseProfile>;
    if (patch.caseName !== undefined && !String(patch.caseName).trim()) {
      return reply.code(400).send({ error: '案件名称不能为空' });
    }
    if (patch.closedDate !== undefined && patch.closedDate !== '') {
      const date = typeof patch.closedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(patch.closedDate)
        ? new Date(`${patch.closedDate}T00:00:00Z`) : null;
      if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== patch.closedDate) {
        return reply.code(400).send({ error: '请填写有效的结案日期' });
      }
    }
    const before = getCaseRow(req.params.caseId);
    if (!before) return reply.code(404).send({ error: '案件不存在' });
    try {
      assertPartyRemovalConfirmed(
        before.profile,
        patch,
        (body as Record<string, unknown>).confirmRemovedParties
      );
    } catch (error) {
      if (error instanceof RetainerProfileSyncError) {
        return reply.code(error.statusCode).send({
          error: error.message,
          code: error.code,
          ...error.details
        });
      }
      throw error;
    }
    if (body.expectedUpdatedAt !== undefined &&
        (typeof body.expectedUpdatedAt !== 'string' || !body.expectedUpdatedAt.trim())) {
      return reply.code(400).send({ code: 'INVALID_PROFILE_CONDITION', error: '资料版本条件无效' });
    }
    if (body.expectedValues !== undefined &&
        (!body.expectedValues || typeof body.expectedValues !== 'object' || Array.isArray(body.expectedValues) ||
          Object.keys(body.expectedValues).some(field =>
            !PROFILE_PATCH_FIELDS.includes(field as typeof PROFILE_PATCH_FIELDS[number]) || patch[field as keyof CaseProfile] === undefined))) {
      return reply.code(400).send({ code: 'INVALID_PROFILE_CONDITION', error: '资料原值条件无效' });
    }
    const expectedValues = Object.fromEntries(
      PROFILE_PATCH_FIELDS.filter((field) => (body.expectedValues as Record<string, unknown> | undefined)?.[field] !== undefined)
        .map((field) => [field, (body.expectedValues as Record<string, unknown>)[field]])
    ) as Partial<CaseProfile>;
    let updated: CaseProfile | null;
    try {
      updated = updateCaseProfile(req.params.caseId, patch, {
        ...(typeof body.expectedUpdatedAt === 'string' ? { expectedUpdatedAt: body.expectedUpdatedAt } : {}),
        ...(Object.keys(expectedValues).length ? { expectedValues } : {})
      });
    } catch (error) {
      const typed = error as { statusCode?: number; code?: string; currentVersion?: string; conflictFields?: string[] };
      if (typed.code === 'PROFILE_CONFLICT') {
        return reply.code(409).send({ code: typed.code, error: error instanceof Error ? error.message : String(error),
          currentVersion: typed.currentVersion, conflictFields: typed.conflictFields });
      }
      throw error;
    }
    if (!updated) return reply.code(404).send({ error: '案件不存在' });
    try {
      recordManualProfileEditsIfChanged(req.params.caseId, before.profile, updated);
    } catch (error) {
      console.warn(
        `[profile] 手填字段登记失败（不阻断资料保存）：${error instanceof Error ? error.message : String(error)}`
      );
    }
    syncLedgerFiles();
    return { profile: updated };
  });

  app.patch<{ Params: { caseId: string }; Body: { workStatus?: CaseWorkStatus } }>('/api/cases/:caseId/status', async (req, reply) => {
    try {
      const updated = updateCaseWorkStatus(req.params.caseId, req.body?.workStatus as CaseWorkStatus);
      if (updated.profile.workStatus !== 'pending_archive') syncLedgerFiles();
      return updated;
    } catch (error) {
      const { statusCode, code } = error as { statusCode?: number; code?: string };
      if (!statusCode) throw error;
      return reply.code(statusCode).send({ error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) });
    }
  });
  // R21：正式归档只读清单 → 预览 → 二次确认 → 按号重开；旧快照只读。
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/formal-archive', async (req, reply) => {
    try {
      return { checklist: getCaseArchiveChecklist(req.params.caseId), latestArchive: getLatestCaseArchive(req.params.caseId) };
    } catch (error) {
      if (error instanceof CaseArchiveError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      throw error;
    }
  });
  app.post<{ Params: { caseId: string }; Body: { checklistDigest?: string } }>('/api/cases/:caseId/formal-archive/preview', async (req, reply) => {
    if (req.headers['x-litigation-direct-user'] !== '1') return reply.code(403).send({ error: '归档预览只能由本机律师操作', code: 'DIRECT_USER_REQUIRED' });
    try {
      return { preview: previewCaseArchive(req.params.caseId, { checklistDigest: typeof req.body?.checklistDigest === 'string' ? req.body.checklistDigest : undefined }) };
    } catch (error) {
      if (error instanceof CaseArchiveError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      throw error;
    }
  });
  app.post<{ Params: { caseId: string }; Body: { previewId?: string; operationId?: string; checklistDigest?: string; confirmed?: boolean } }>(
    '/api/cases/:caseId/formal-archive/confirm',
    async (req, reply) => {
      if (req.headers['x-litigation-direct-user'] !== '1') return reply.code(403).send({ error: '正式归档只能由本机律师操作', code: 'DIRECT_USER_REQUIRED' });
      try {
        const result = confirmCaseArchive(req.params.caseId, req.body || {});
        caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'case_archived' });
        return result;
      } catch (error) {
        if (error instanceof CaseArchiveError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        throw error;
      }
    }
  );
  app.post<{ Params: { caseId: string }; Body: { operationId?: string; archiveNo?: string; reason?: string; confirmed?: boolean } }>(
    '/api/cases/:caseId/formal-archive/reopen',
    async (req, reply) => {
      if (req.headers['x-litigation-direct-user'] !== '1') return reply.code(403).send({ error: '重开案件只能由本机律师操作', code: 'DIRECT_USER_REQUIRED' });
      try {
        const result = reopenCaseArchive(req.params.caseId, req.body || {});
        caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'case_reopened' });
        return result;
      } catch (error) {
        if (error instanceof CaseArchiveError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        throw error;
      }
    }
  );

  app.post<{ Body: { caseIds?: string[]; workStatus?: 'pending_archive' } }>('/api/cases/bulk-status', async (req, reply) => {
    try {
      return bulkUpdateCaseWorkStatus(Array.isArray(req.body?.caseIds) ? req.body.caseIds : [], req.body?.workStatus || 'pending_archive');
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });


  app.post<{ Params: { caseId: string }; Body: { excluded?: boolean } }>('/api/cases/:caseId/exclude', async (req, reply) => {
    try {
      const result = await withAgentApproval({
        tool: 'set_case_excluded',
        sessionKind: 'mcp',
        sessionKey: req.params.caseId,
        args: { caseId: req.params.caseId, excluded: Boolean(req.body?.excluded) },
        risk: 'high',
        userDirect: req.headers['x-litigation-direct-user'] === '1',
        precheck: () => {
          if (!getCaseRow(req.params.caseId)) throw new Error('案件不存在');
        }
      });
      syncLedgerFiles();
      return result;
    } catch (error) {
      if (error instanceof AgentApprovalError) throw error;
      if (error instanceof Error && error.message === '案件不存在') return reply.code(404).send({ error: error.message });
      throw error;
    }
  });


  app.delete<{ Params: { caseId: string }; Body?: { confirmed?: boolean; impactDigest?: string } }>(
    '/api/cases/:caseId',
    async (req, reply) => {
      const directUser = req.headers['x-litigation-direct-user'] === '1';
      try {
        if (req.body?.confirmed !== true) {
          throw Object.assign(new Error('删除案件登记需要二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
        }
        const providedDigest = req.body?.impactDigest?.trim();
        // 本机直连的一次弹窗确认即可；Agent/MCP 非直连仍要求冻结影响摘要。
        const impactDigest = providedDigest || (directUser ? previewCaseDismissalImpact(req.params.caseId).digest : '');
        if (!impactDigest) {
          throw Object.assign(new Error('删除案件登记需要先查看影响清单并二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
        }
        // 影响清单核对：首次建单前先验真摘要；已批准的重放直接返回原结果，不重复删除。
        await withAgentApproval({
          tool: 'delete_case',
          sessionKind: 'mcp',
          sessionKey: req.params.caseId,
          args: { caseId: req.params.caseId, confirmed: true, impactDigest },
          userDirect: directUser,
          precheck: () => {
            const impact = previewCaseDismissalImpact(req.params.caseId);
            if (impact.digest !== impactDigest) {
              throw Object.assign(new Error('影响清单已变化，请重新查看并确认'), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
            }
          }
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof AgentApprovalError) throw error;
        const status = (error as { statusCode?: number }).statusCode || 400;
        const code = (error as { code?: string }).code;
        return reply.code(status).send({ error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) });
      }
    }
  );

  // ─── 平台排除清单：人工确认「这不是案件」，只删登记、物理文件夹零改动 ──────
  // 独立移出入口：先取影响清单，再带同一份摘要二次确认；清单变化即失效。
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/dismiss-impact', async (req, reply) => {
    try {
      return previewCaseDismissalImpact(req.params.caseId);
    } catch (error) {
      if (error instanceof Error && error.message === '案件不存在') {
        return reply.code(404).send({ error: error.message });
      }
      throw error;
    }
  });
  app.post<{ Params: { caseId: string }; Body: { impactDigest?: string; confirmed?: boolean } }>(
    '/api/cases/:caseId/dismiss',
    async (req, reply) => {
      const directUser = req.headers['x-litigation-direct-user'] === '1';
      try {
        if (req.body?.confirmed !== true) {
          throw Object.assign(new Error('移出需要二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
        }
        const providedDigest = req.body?.impactDigest?.trim();
        // 本机 UI 直连：弹窗已确认，由服务端按当前清单生成摘要（不删硬盘文件、可恢复）；
        // 非直连 Agent/MCP 仍必须携带预先查看的冻结摘要。
        const impactDigest = providedDigest || (directUser ? previewCaseDismissalImpact(req.params.caseId).digest : '');
        if (!impactDigest) {
          throw Object.assign(new Error('移出需要先查看影响清单并二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
        }
        return await withAgentApproval({
          tool: 'dismiss_case',
          sessionKind: 'mcp',
          sessionKey: req.params.caseId,
          args: { caseId: req.params.caseId, impactDigest, confirmed: true },
          userDirect: directUser,
          precheck: () => {
            const impact = previewCaseDismissalImpact(req.params.caseId);
            if (impact.digest !== impactDigest) {
              throw Object.assign(new Error('影响清单已变化，请重新查看并确认'), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
            }
          }
        });
      } catch (error) {
        if (error instanceof AgentApprovalError) throw error;
        if (error instanceof Error && error.message === '案件不存在') {
          return reply.code(404).send({ error: error.message });
        }
        const status = (error as { statusCode?: number }).statusCode || 400;
        const code = (error as { code?: string }).code;
        return reply.code(status).send({ error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) });
      }
    }
  );
  app.get('/api/case-dismissals', async () => listCaseDismissals());
  app.post<{ Body: { dryRun?: boolean } }>('/api/case-dismissals/write-portable-markers', async (req) =>
    backfillPortableDismissalMarkers({ dryRun: req.body?.dryRun === true }));
  app.post<{ Body: { id?: string; addFolderTag?: boolean; confirmed?: boolean } }>('/api/case-dismissals/restore', async (req, reply) => {
    if (!req.body?.id) return reply.code(400).send({ error: '缺少排除记录 id' });
    if (req.body?.confirmed !== true) {
      return reply.code(409).send({ error: '恢复登记需要本人二次确认', code: 'CONFIRMATION_REQUIRED' });
    }
    try {
      return await withAgentApproval({
        tool: 'restore_case_dismissal',
        sessionKind: 'mcp',
        sessionKey: req.body.id,
        args: { id: req.body.id, addFolderTag: req.body.addFolderTag === true, confirmed: true },
        risk: 'high',
        userDirect: req.headers['x-litigation-direct-user'] === '1'
      });
    } catch (error) {
      if (error instanceof AgentApprovalError) throw error;
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // ─── 文件夹类型标记与唯一标识（五类规范标记 + 安全反向改名 + 冲突解决） ──────
  app.post<{
    Params: { caseId: string };
    Body: { action?: 'dismiss_strip' | 'clear_tag' | 'change_category' | 'restore_add_tag'; targetCategory?: CaseBusinessCategory };
  }>('/api/cases/:caseId/folder-tag/preview', async (req, reply) => {
    const action = req.body?.action || 'dismiss_strip';
    try {
      return previewFolderRenameForCase(req.params.caseId, action, { targetCategory: req.body?.targetCategory });
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode || 400;
      return reply.code(status).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { caseId: string }; Body: { confirmed?: boolean; operationId?: string } }>(
    '/api/cases/:caseId/folder-tag/clear',
    async (req, reply) => {
      if (!req.body?.confirmed) {
        return reply.code(400).send({ error: '清除文件夹类型标记必须先经用户二次确认' });
      }
      try {
        return await clearCaseFolderTag(req.params.caseId, { operationId: req.body.operationId });
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode || 400;
        const code = (error as { code?: string }).code;
        return reply.code(status).send({ error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) });
      }
    }
  );

  app.patch<{
    Params: { caseId: string };
    Body: {
      businessCategory?: CaseBusinessCategory;
      syncFolderTag?: boolean;
      overrideContractReviewRule?: boolean;
      operationId?: string;
    };
  }>('/api/cases/:caseId/category', async (req, reply) => {
    const targetCategory = req.body?.businessCategory;
    if (!targetCategory || !Object.prototype.hasOwnProperty.call(CASE_BUSINESS_CATEGORY_LABELS, targetCategory)) {
      return reply.code(400).send({ error: '不支持的案件业务分类' });
    }
    try {
      const updated = await changeCaseCategory(req.params.caseId, targetCategory, {
        syncFolderTag: req.body?.syncFolderTag !== false,
        overrideContractReviewRule: req.body?.overrideContractReviewRule === true,
        operationId: req.body?.operationId
      });
      syncLedgerFiles();
      return updated;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode || 400;
      const code = (error as { code?: string }).code;
      return reply.code(status).send({ error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) });
    }
  });

  app.post<{
    Body: {
      caseId?: string;
      targetPath?: string;
      resolution?: 'reissue_new' | 'relocate_existing';
      confirmed?: boolean;
      expectedKeyVersion?: number;
      expectedRootPath?: string;
    };
  }>('/api/cases/identity/resolve-duplicate', async (req, reply) => {
    if (!req.body?.targetPath || !req.body?.resolution) {
      return reply.code(400).send({ error: '缺少 targetPath 或 resolution' });
    }
    try {
      if (req.body.confirmed !== true) {
        return reply.code(400).send({ error: '解决重复案件 ID 必须先经过二次确认' });
      }
      const res = await withAgentApproval({
        tool: 'resolve_duplicate_case_identity',
        sessionKind: 'mcp',
        sessionKey: req.body.caseId || '',
        args: {
          caseId: req.body.caseId,
          targetPath: req.body.targetPath,
          resolution: req.body.resolution,
          confirmed: true,
          expectedKeyVersion: req.body.expectedKeyVersion,
          expectedRootPath: req.body.expectedRootPath
        },
        risk: 'high',
        userDirect: req.headers['x-litigation-direct-user'] === '1',
        precheck: () => {
          if (!fs.existsSync(req.body.targetPath!) || !fs.statSync(req.body.targetPath!).isDirectory()) {
            throw Object.assign(new Error(`目标文件夹不存在：${req.body.targetPath}`), { statusCode: 404 });
          }
        }
      });
      syncLedgerFiles();
      return res;
    } catch (error) {
      if (error instanceof AgentApprovalError) throw error;
      const status = (error as { statusCode?: number }).statusCode || 400;
      const code = (error as { code?: string }).code;
      return reply.code(status).send({ error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) });
    }
  });

  app.post<{
    Params: { caseId: string };
    Body: { keepFileName?: string; confirmed?: boolean };
  }>('/api/cases/:caseId/identity/resolve-conflict-copy', async (req, reply) => {
    if (!req.body?.keepFileName) {
      return reply.code(400).send({ error: '缺少 keepFileName' });
    }
    try {
      return resolveIdentityConflictCopy(req.params.caseId, {
        keepFileName: req.body.keepFileName,
        confirmed: req.body.confirmed === true
      });
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode || 400;
      return reply.code(status).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Body: { roots?: string[]; maxDepth?: number; maxDirs?: number } }>('/api/scan/tags', async (req) => {
    const explicitRoots = Array.isArray(req.body?.roots)
      ? req.body.roots.map((value) => String(value)).filter(Boolean)
      : [];
    const configuredRoots = getIncrementalScanStatus().config.roots.filter((root) => !isScanRootExcluded(root));
    const discoveredRoots = discoverNutstoreSyncRoots({ storageRoot: runtimeConfig.caseStorageRoot })
      .roots.filter((root) => root.available && !isScanRootExcluded(root.path))
      .map((root) => root.path);
    const roots = explicitRoots.length
      ? explicitRoots
      : Array.from(new Set([...configuredRoots, ...discoveredRoots]));
    return scanCasesByFolderTag({
      roots,
      maxDepth: req.body?.maxDepth,
      maxDirs: req.body?.maxDirs
    });
  });
  // 疑似误扫批量核查：只读审计 + 批量移出（与单案同一套「只删登记、物理文件夹零改动」逻辑）
  app.get('/api/case-audit/suspects', async () => auditSuspectCases());
  app.post<{
    Body: { caseIds?: string[]; confirmed?: boolean; confirmations?: Array<{ caseId?: string; impactDigest?: string; confirmed?: boolean }> };
  }>('/api/case-audit/bulk-dismiss', async (req, reply) => {
    const caseIds = Array.isArray(req.body?.caseIds) ? req.body.caseIds : [];
    if (caseIds.length === 0) return reply.code(400).send({ error: '没有要移出的案件' });
    const directUser = req.headers['x-litigation-direct-user'] === '1';
    let confirmations = Array.isArray(req.body?.confirmations) ? req.body.confirmations : [];
    try {
      // 本机 UI 一次弹窗确认后由服务端按当前清单生成摘要；Agent/MCP 仍必须逐案携带冻结摘要。
      if (confirmations.length === 0 && directUser && req.body?.confirmed === true) {
        confirmations = caseIds.map((caseId) => ({
          caseId,
          impactDigest: previewCaseDismissalImpact(caseId).digest,
          confirmed: true
        }));
      }
      const byId = new Map(confirmations.map((item) => [item.caseId || '', item]));
      return await withAgentApproval({
        tool: 'bulk_dismiss_cases',
        sessionKind: 'mcp',
        args: { caseIds, confirmations },
        userDirect: directUser,
        precheck: () => {
          for (const caseId of caseIds) {
            const confirmation = byId.get(caseId);
            if (!confirmation || confirmation.confirmed !== true || !confirmation.impactDigest) {
              throw Object.assign(new Error('批量移出必须逐案查看影响清单并二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
            }
            if (previewCaseDismissalImpact(caseId).digest !== confirmation.impactDigest) {
              throw Object.assign(new Error('影响清单已变化，请重新查看并确认'), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
            }
          }
        }
      });
    } catch (error) {
      if (error instanceof AgentApprovalError) throw error;
      const status = (error as { statusCode?: number }).statusCode || 400;
      return reply.code(status).send({ error: error instanceof Error ? error.message : String(error), ...((error as { code?: string }).code ? { code: (error as { code?: string }).code } : {}) });
    }
  });
  app.post<{ Body: { id?: string; confirmed?: boolean } }>('/api/case-dismissals/remove', async (req, reply) => {
    if (!req.body?.id) return reply.code(400).send({ error: '缺少排除记录 id' });
    if (req.body?.confirmed !== true) {
      return reply.code(409).send({ error: '解除排除需要本人二次确认', code: 'CONFIRMATION_REQUIRED' });
    }
    try {
      return await withAgentApproval({
        tool: 'remove_case_dismissal',
        sessionKind: 'mcp',
        sessionKey: req.body.id,
        args: { id: req.body.id, confirmed: true },
        risk: 'high',
        userDirect: req.headers['x-litigation-direct-user'] === '1'
      });
    } catch (error) {
      if (error instanceof AgentApprovalError) throw error;
      return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });


  // Matter workflow: deadlines, result closure, task runs and the global decision dashboard.
  app.get('/api/dashboard', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const bound = bindings();
      const scopeId = privateScopeForRequest(req)?.scopeId;
      if (!bound.length) return getDashboardData([], { scopeId, sharedState: 'not_configured' });
      let shared: DeadlineRecord[];
      try {
        shared = await sharedNodes(req, bound);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 401 || status === 403) {
          return getDashboardData([], { scopeId, sharedState: 'forbidden', sharedCode: 'SHARED_AUTH_REQUIRED',
            sharedWarning: '共享台账当前未授权或登录已过期，请在本机案件总控核对后重试' });
        }
        if (status !== 502) throw error;
        return getDashboardData([], { scopeId, sharedState: 'error', sharedCode: 'SHARED_SOURCE_UNAVAILABLE',
          sharedWarning: '共享台账暂时不可用，以下仅包含已读取的本地安排' });
      }
      return getDashboardData(shared, { scopeId, sharedState: 'ready' });
    } catch {
      return reply.code(503).send({ code: 'DASHBOARD_UNAVAILABLE', error: '本机日程暂时无法读取，请重试' });
    }
  });

  app.get('/api/sync/business-control/sources', async () => ({
    sources: discoverBusinessControlSources()
  }));

  app.post('/api/sync/business-control/preview', async (req, reply) => {
    const body = (req.body || {}) as {
      sourcePath?: string;
      caseOverrides?: Record<string, string>;
      includePast?: boolean;
    };
    const raw = String(body.sourcePath || '').trim();
    if (!raw) return reply.code(400).send({ error: '请选择或输入总控排期文件路径' });
    try {
      return await importBusinessControlDeadlines(path.resolve(expandHome(raw)), {
        apply: false,
        caseOverrides: body.caseOverrides,
        includePast: Boolean(body.includePast)
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/sync/business-control/apply', async (req, reply) => {
    const body = (req.body || {}) as {
      sourcePath?: string;
      caseOverrides?: Record<string, string>;
      includePast?: boolean;
      previewFingerprint?: string;
    };
    const raw = String(body.sourcePath || '').trim();
    if (!raw) return reply.code(400).send({ error: '请选择或输入总控排期文件路径' });
    if (!body.previewFingerprint) return reply.code(409).send({ error: '缺少有效的预演指纹，请先重新预演核对' });
    try {
      const result = await importBusinessControlDeadlines(path.resolve(expandHome(raw)), {
        apply: true,
        caseOverrides: body.caseOverrides,
        includePast: Boolean(body.includePast),
        previewFingerprint: body.previewFingerprint
      });
      caseEvents.emit('case_update', { caseId: '*', type: 'deadline_created' });
      return result;
    } catch (err) {
      const typed = err as Error & { statusCode?: number; code?: string };
      return reply.code(typed.statusCode || 400).send({
        error: typed.message || String(err),
        ...(typed.code ? { code: typed.code } : {})
      });
    }
  });
  app.post<{Params:{caseId:string}}>('/api/cases/:caseId/bind-ledger', async req => bindLedger(req,req.params.caseId));

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/route-command', async (req, reply) => {
    const row = getCaseRow(req.params.caseId);
    if (!row) return reply.code(404).send({ error: '案件不存在' });
    const body = (req.body || {}) as { command?: string };
    const command = typeof body.command === 'string' ? body.command.trim() : '';
    if (!command) return reply.code(400).send({ error: '请输入需要办理的事项' });
    if (command.length > 20_000) return reply.code(400).send({ error: '指令超过长度限制，请分段发送' });
    return routeCaseCommand(command, `【本案业务类型】${row.profile.businessCategory || '未分类'}`);
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/deadlines/parse', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const body = (req.body || {}) as { command?: string };
    const command = String(body.command || '').trim();
    if (!command) return reply.code(400).send({ error: '请输入节点内容' });
    return parseDeadlineCommand(command);
  });

  app.get<{ Querystring: { caseId?: string; includeClosed?: string } }>('/api/deadlines', async req => {
    const { caseId, includeClosed } = req.query;
    const bound = bindings().filter(item => !caseId || item.case_id === caseId);
    const boundIds = new Set(bound.map(item => item.case_id));
    const local = listDeadlines(caseId, includeClosed === 'true').filter(item => !boundIds.has(item.caseId));
    const shared = await sharedNodes(req, bound);
    return { shared: Boolean(bound.length), deadlines: [...local, ...shared].filter(node =>
      (includeClosed === 'true' || node.status === 'pending') && isCaseVisible(node.caseId)) };
  });

  app.get<{ Params: { caseId: string }; Querystring: { includeClosed?: string } }>(
    '/api/cases/:caseId/deadlines',
    async (req) => {
      const match = bindings().filter(b => b.case_id===req.params.caseId);
      const nodes = match.length ? await sharedNodes(req,match) : listDeadlines(req.params.caseId);
      return {shared:!!match.length, deadlines:nodes.filter(d => req.query.includeClosed !== 'false' || d.status==='pending')};
    }
  );

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/deadlines', async (req) => {
    const body = (req.body || {}) as Partial<DeadlineInput>;
    const input = { ...body, caseId: req.params.caseId } as DeadlineInput;
    const match = bindings().find(b=>b.case_id===input.caseId);
    const deadline = match ? await addSharedNode(req,match,input) : createDeadline(input);
    caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'deadline_created', deadlineId: deadline.id });
    return { deadline };
  });

  app.post<{Params: {deadlineId: string}; Body:{date:string;time?:string;expected:string}}>('/api/deadlines/:deadlineId/reschedule', async (req, reply) => {
    if (req.params.deadlineId.startsWith('shared-')) {
      return runDeadlineMutation(reply, async () => {
        const node = (await sharedNodes(req)).find(n => n.id === req.params.deadlineId);
        if (!node) throw Object.assign(new Error('共享节点不存在'), { statusCode: 404 });
        if (req.body?.expected && req.body.expected !== node.updatedAt) {
          throw Object.assign(new Error('节点版本已变化，请刷新后核对'), { statusCode: 409, code: 'DEADLINE_CHANGED' });
        }
        throw Object.assign(new Error('共享节点请在案件总控改期'), { statusCode: 409, code: 'SHARED_SCHEDULE_READ_ONLY' });
      });
    }
    const deadline = rescheduleDeadline(req.params.deadlineId, req.body.date, req.body.time || '', req.body.expected);
    caseEvents.emit('case_update', {caseId: deadline.caseId, type: 'deadline_updated', deadlineId: deadline.id});
    return {deadline};
  });

  app.patch<{ Params: { deadlineId: string } }>('/api/deadlines/:deadlineId', async (req, reply) => {
    const body = (req.body || {}) as { status?: 'pending' | 'done' | 'cancelled'; result?: string; expectedUpdatedAt?: string };
    if (!body.status || !['pending', 'done', 'cancelled'].includes(body.status)) return reply.code(400).send({ error: '缺少或非法节点状态' });
    if (!body.expectedUpdatedAt) return reply.code(400).send({ error: '缺少节点版本 expectedUpdatedAt，请刷新后重试' });
    try {
      if (req.params.deadlineId.startsWith('shared-')) {
        if (body.status === 'pending') {
          return reply.code(409).send({ code: 'SHARED_RESTORE_READ_ONLY', error: '请到案件总控核实并恢复该节点' });
        }
        if (body.status === 'done') {
          return reply.code(409).send({ code: 'COMPLETION_REQUIRED', error: '共享节点请通过办结入口核对并提交' });
        }
        return { deadline: await changeSharedNode(req, req.params.deadlineId, 'node', { status: body.status, result: body.result }, body.expectedUpdatedAt) };
      }
      const deadline = setDeadlineStatus(req.params.deadlineId, body.status, body.result, body.expectedUpdatedAt);
      caseEvents.emit('case_update', { caseId: deadline.caseId, type: 'deadline_updated', deadlineId: deadline.id });
      return { deadline };
    } catch (error) {
      const typed = error as Error & { statusCode?: number };
      return reply.code(typed.statusCode || 400).send({ error: typed.message });
    }
  });

  const runDeadlineMutation = async (reply: FastifyReply, action: () => unknown) => {
    try { return await action(); }
    catch (err) {
      const error = err as Error & { statusCode?: number; code?: string };
      return reply.code(error.statusCode || 400).send({
        error: error.message,
        ...(error.statusCode === 404 ? { code: 'DEADLINE_NOT_FOUND' } :
          error.code && ['SHARED_SCHEDULE_READ_ONLY', 'DEADLINE_CHANGED', 'TARGET_CHANGED', 'CONFIRMATION_REQUIRED', 'APPROVAL_EXPIRED'].includes(error.code)
            ? { code: error.code } : {})
      });
    }
  };

  app.patch<{ Params: { deadlineId: string }; Body: DeadlineEditInput }>('/api/deadlines/:deadlineId/details', async (req, reply) => {
    return runDeadlineMutation(reply, async () => ({ deadline: req.params.deadlineId.startsWith('shared-')
      ? await editSharedDeadline(req, req.params.deadlineId, req.body)
      : editDeadline(req.params.deadlineId, req.body) }));
  });

  app.post<{ Params: { deadlineId: string }; Body: { expectedUpdatedAt: string } }>('/api/deadlines/:deadlineId/delete-preview', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    try {
      if (req.params.deadlineId.startsWith('shared-')) {
        const node = (await sharedNodes(req, bindings())).find((item) => item.id === req.params.deadlineId);
        return createSharedDeadlineDeletePreview(node, req.body?.expectedUpdatedAt, scope.scopeId);
      }
      return createDeadlineDeletePreview(req.params.deadlineId, req.body?.expectedUpdatedAt, scope.scopeId);
    } catch (error) {
      const typed = error as { statusCode?: number; code?: string };
      return reply.code(typed.statusCode || 400).send({ code: typed.code, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete<{ Params: { deadlineId: string }; Body: { expectedUpdatedAt: string; confirmed?: boolean; targetDigest?: string; confirmationToken?: string } }>('/api/deadlines/:deadlineId', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    if (req.params.deadlineId.startsWith('shared-')) {
      return runDeadlineMutation(reply, async () => {
        const node = (await sharedNodes(req, bindings())).find((item) => item.id === req.params.deadlineId);
        if (!node) throw Object.assign(new Error('共享待办不存在或已隐藏，请刷新后重试'), { statusCode: 404 });
        consumeDeadlineDeleteConfirmation({
          deadlineId: node.id, expectedUpdatedAt: req.body?.expectedUpdatedAt, scopeId: scope.scopeId,
          targetDigest: req.body?.targetDigest || '', confirmationToken: req.body?.confirmationToken || '',
          confirmed: req.body?.confirmed, kind: 'shared', currentTargets: [node]
        });
        return deleteSharedDeadline(req, req.params.deadlineId, req.body?.expectedUpdatedAt);
      });
    }
    // 本地节点：agent 通道先过高危审批（审批错误由全局 setErrorHandler 映射为 409/403），
    // 其余错误沿用原 runDeadlineMutation 的状态码语义。
    try {
      if (req.headers['x-litigation-direct-user'] === '1') {
        consumeDeadlineDeleteConfirmation({
          deadlineId: req.params.deadlineId, expectedUpdatedAt: req.body.expectedUpdatedAt, scopeId: scope.scopeId,
          targetDigest: req.body.targetDigest || '', confirmationToken: req.body.confirmationToken || '', confirmed: req.body.confirmed
        });
      }
      return await withAgentApproval({
        tool: 'delete_deadline',
        sessionKind: 'mcp',
        args: { deadlineId: req.params.deadlineId, expectedUpdatedAt: req.body?.expectedUpdatedAt },
        userDirect: req.headers['x-litigation-direct-user'] === '1'
      });
    } catch (err) {
      if (err instanceof AgentApprovalError) throw err;
      const error = err as Error & { statusCode?: number };
      return reply.code(error.statusCode || 400).send({
        error: error.message,
        ...(error.statusCode === 404 ? { code: 'DEADLINE_NOT_FOUND' } : {})
      });
    }
  });

  app.get<{ Params: { deadlineId: string; operationId: string } }>('/api/deadlines/:deadlineId/completions/:operationId', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    reply.header('Cache-Control', 'no-store');
    const receipt = getDeadlineCompletionReceipt(req.params.deadlineId, req.params.operationId, scope.scopeId);
    if (!receipt) return reply.code(404).send({ code: 'OPERATION_NOT_FOUND', error: '未找到办结回执' });
    return receipt;
  });

  app.post<{ Params: { deadlineId: string } }>('/api/deadlines/:deadlineId/complete', async (req, reply) => {
    const body = (req.body || {}) as { result?: string; next?: Omit<DeadlineInput, 'caseId'>; expectedUpdatedAt?: string; operationId?: string };
    const expectedUpdatedAt = body.expectedUpdatedAt;
    if (!expectedUpdatedAt) return reply.code(400).send({ error: '缺少节点版本 expectedUpdatedAt，请刷新后重试' });
    const scopeId = privateScopeForRequest(req)?.scopeId;
    const input = { result: body.result, next: body.next, expectedUpdatedAt, operationId: body.operationId };
    try {
      if (req.params.deadlineId.startsWith('shared-')) {
        const node = (await sharedNodes(req)).find(item => item.id === req.params.deadlineId);
        if (!node || !isCaseVisible(node.caseId)) return reply.code(404).send({ code: 'DEADLINE_NOT_FOUND', error: '节点不可用' });
        return await completeSharedDeadlineWithReceipt({
          deadlineId: node.id, caseId: node.caseId, current: node, scopeId, body: input,
          performWrite: next => writeSharedCompletion(req, node, body.result?.trim() || '', next)
        });
      }
      const result = completeDeadlineWithReceipt(req.params.deadlineId, input, scopeId);
      if (result.completed && !result.replayed) {
        try { caseEvents.emit('case_update', { caseId: result.completed.caseId, type: 'deadline_completed', deadlineId: result.completed.id }); }
        catch { /* 提交后通知失败不覆盖回执 */ }
      }
      return result;
    } catch (error) {
      const typed = error as Error & { statusCode?: number; code?: string; field?: string; operationId?: string; state?: string };
      if (!typed.statusCode) return reply.code(503).send({ code: 'COMPLETION_UNAVAILABLE', error: '无法核实办结结果，请回查原操作' });
      return reply.code(typed.statusCode).send({
        error: typed.message, code: typed.code, field: typed.field, operationId: typed.operationId, state: typed.state
      });
    }
  });

  // AI One-Click Local Case Scanner
  const isLocalFolderRequest = (req: { headers: Record<string, string | string[] | undefined>; hostname: string }) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    return (
      ['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname) &&
      req.headers['sec-fetch-site'] !== 'cross-site' &&
      (!origin || new URL(origin).host === req.headers.host)
    );
  };

  app.post('/api/scan/folders', async (req, reply) => {
    if (!isLocalFolderRequest(req)) {
      return reply.code(403).send({ error: '请从本机工作台选择目录' });
    }
    try {
      return await browseFolders((req.body as { directory?: string })?.directory);
    } catch {
      return reply.code(400).send({ error: '无法读取此目录，请检查目录权限或选择其他位置' });
    }
  });

  app.post('/api/scan/folders/create', async (req, reply) => {
    if (!isLocalFolderRequest(req)) {
      return reply.code(403).send({ error: '请从本机工作台创建目录' });
    }
    const body = (req.body || {}) as { directory?: string; name?: string };
    try {
      const folder = await createSubfolder(String(body.directory || ''), String(body.name || ''));
      return { folder };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/scan/pick-folder', async (_req, reply) => {
    if (process.platform !== 'darwin') {
      return reply.code(400).send({ error: '当前系统不支持弹窗选目录，请直接粘贴文件夹路径' });
    }
    const result = await pickFolderNative();
    if (result.error) {
      return reply.code(500).send({ error: `打开访达目录选择器失败：${result.error}` });
    }
    return { path: result.path, cancelled: result.cancelled };
  });

  app.get('/api/scan/incremental/status', async (req, reply) => {
    if (!isLocalFolderRequest(req)) return reply.code(403).send({ error: '请从本机工作台管理扫描目录' });
    return getIncrementalScanStatus();
  });
  app.patch('/api/scan/incremental/config', async (req, reply) => {
    if (!isLocalFolderRequest(req)) return reply.code(403).send({ error: '请从本机工作台管理扫描目录' });
    try { return updateIncrementalScanConfig((req.body || {}) as Partial<IncrementalScanConfig>); }
    catch (err) { return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) }); }
  });
  app.post('/api/scan/incremental/check', async (req, reply) => {
    if (!isLocalFolderRequest(req)) return reply.code(403).send({ error: '请从本机工作台启动扫描' });
    try { return checkIncrementalScan(); }
    catch (err) { return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) }); }
  });
  app.get('/api/scan/incremental/candidates', async (req, reply) => {
    if (!isLocalFolderRequest(req)) return reply.code(403).send({ error: '请从本机工作台查看扫描候选' });
    return listIncrementalScanCandidates();
  });
  app.post('/api/scan/incremental/ignore', async (req, reply) => {
    if (!isLocalFolderRequest(req)) return reply.code(403).send({ error: '请从本机工作台管理扫描候选' });
    return ignoreIncrementalScanCandidates(Array.isArray((req.body as { ids?: unknown })?.ids) ? (req.body as { ids: string[] }).ids : []);
  });

  // 自动案卷梳理：后台定期检测已登记案卷的目录改名/移动，并按文件夹标识同步分类与阶段。
  app.get('/api/scan/auto-reconcile/status', async (req, reply) => {
    if (!isLocalFolderRequest(req)) return reply.code(403).send({ error: '请从本机工作台查看自动梳理状态' });
    return getAutoReconcileStatus();
  });
  app.post('/api/scan/auto-reconcile/run', async (req, reply) => {
    if (!isLocalFolderRequest(req)) return reply.code(403).send({ error: '请从本机工作台启动自动梳理' });
    try {
      await runAutoCaseReconcileOnce();
      return getAutoReconcileStatus();
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/scan/local-cases', async (req, reply) => {
    const body = (req.body || {}) as { rootPath?: string; maxDepth?: number; fullDisk?: boolean; extraRoots?: string[] };
    const fullDisk = Boolean(body.fullDisk);
    const rawRoot = fullDisk ? '' : (body.rootPath || runtimeConfig.caseStorageRoot || '').trim();
    const targetRoot = rawRoot ? path.resolve(expandHome(rawRoot)) : '';
    if (!fullDisk && (!fs.existsSync(targetRoot) || !fs.statSync(targetRoot).isDirectory())) {
      return reply.code(400).send({ error: `待扫描目录不存在或不可访问：${targetRoot}` });
    }
    const extraRoots = Array.isArray(body.extraRoots)
      ? body.extraRoots.filter((p): p is string => typeof p === 'string' && Boolean(p.trim())).map((p) => path.resolve(expandHome(p.trim())))
      : [];

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });
    const sendSse = (event: string, data: unknown) => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    const abortController = new AbortController();
    reply.raw.on('close', () => abortController.abort());

    try {
      await scanLocalCasesWithAi({
        rootPath: targetRoot,
        fullDisk,
        extraRoots,
        maxDepth: typeof body.maxDepth === 'number' ? body.maxDepth : 5,
        signal: abortController.signal,
        onProgress: (ev) => {
          if (ev.type === 'status') {
            sendSse('status', ev);
          } else if (ev.type === 'batch_result') {
            sendSse('batch_result', ev);
          } else if (ev.type === 'done') {
            sendSse('done', { summary: ev.summary });
          } else if (ev.type === 'error') {
            sendSse('error', { message: ev.message });
          }
        }
      });
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        sendSse('error', { message: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });

  app.post('/api/scan/reveal-path', async (req, reply) => {
    const body = (req.body || {}) as { targetPath?: string };
    const raw = String(body.targetPath || '').trim();
    if (!raw) return reply.code(400).send({ error: '缺少目标路径' });
    const resolved = path.resolve(expandHome(raw));
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return reply.code(404).send({ error: `目标目录不存在：${resolved}` });
    }
    try {
      await openFileInLocalApp(resolved, false);
      return { ok: true, path: resolved };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err), path: resolved });
    }
  });

  app.post('/api/scan/register', async (req, reply) => {
    const body = (req.body || {}) as {
      items?: Array<{
        absPath: string;
        caseName: string;
        category: CaseBusinessCategory;
        caseNumber?: string;
        court?: string;
        parentProject?: string;
        reason?: string;
        closed?: boolean;
        /** 手动勾选登记：覆盖历史排除标记。 */
        manualOverride?: boolean;
        /** 按五类标记或云端接入登记时同步生成 _案件标识.md。 */
        ensureIdentityMarker?: boolean;
      }>;
    };
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) {
      return reply.code(400).send({ error: '请至少勾选 1 个案件' });
    }

    let registeredCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const results: Array<{ absPath: string; caseId: string; caseName: string; existed: boolean; status: 'registered' | 'existing' | 'failed'; error?: string; overrodeExclusion?: boolean }> = [];
    const postCommitWatchers: Array<{ caseId: string; rootPath: string }> = [];
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        db.exec('SAVEPOINT scan_reg_item');
        try {
          const requested: CaseBusinessCategory =
            item.category && Object.prototype.hasOwnProperty.call(CASE_BUSINESS_CATEGORY_LABELS, item.category)
              ? item.category
              : 'civil';
          const labelTexts = [String(item.caseName || ''), path.basename(String(item.absPath || ''))];
          if (isStandaloneContractReviewMatter(labelTexts)) {
            throw new Error('合同审查、合同审核或协议审查不是独立案件，请归入常年顾问项目后再登记');
          }
          const cat = applyBusinessCategoryRules(requested, labelTexts);
          const closed = item.closed === true || isClosedCaseName(path.resolve(String(item.absPath || ''))) || hasExplicitClosedCaseMarker(path.resolve(String(item.absPath || '')));
          const res = registerExistingCaseFolder({
            rootPath: item.absPath,
            caseName: item.caseName,
            businessCategory: cat,
            caseNumber: item.caseNumber,
            court: item.court,
            parentProject: item.parentProject,
            stage: closed ? '已结案' : undefined,
            notes: [item.reason ? `${item.manualOverride ? '手动勾选登记' : 'AI 扫描识别'}：${item.reason}` : '', closed ? '来源目录名含"结案"，自动归类为已结案' : '']
              .filter(Boolean).join(' | '),
            manualOverride: item.manualOverride === true
          }, { watch: false, ensureIdentityMarker: item.ensureIdentityMarker === true });
          db.exec('RELEASE SAVEPOINT scan_reg_item');
          if (res.existed) skippedCount += 1;
          else {
            registeredCount += 1;
            postCommitWatchers.push({ caseId: res.profile.caseId, rootPath: res.rootPath });
          }
          results.push({ absPath: res.rootPath, caseId: res.profile.caseId, caseName: res.profile.caseName,
            existed: res.existed, status: res.existed ? 'existing' : 'registered',
            overrodeExclusion: res.overrodeExclusion === true });
        } catch (error) {
          db.exec('ROLLBACK TO SAVEPOINT scan_reg_item');
          db.exec('RELEASE SAVEPOINT scan_reg_item');
          failedCount += 1;
          results.push({ absPath: path.resolve(String(item.absPath || '')), caseId: '', caseName: String(item.caseName || ''),
            existed: false, status: 'failed', error: error instanceof Error ? error.message : String(error) });
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    for (const item of postCommitWatchers) watchCaseDirectory(item.caseId, item.rootPath);
    const successful = results.filter(result => result.status !== 'failed');
    let warning: string | undefined;
    try { await markIncrementalCandidatesRegistered(successful.map(result => result.absPath)); }
    catch (error) { warning = `案件已登记，但扫描候选状态刷新失败：${error instanceof Error ? error.message : String(error)}`; }
    try { syncLedgerFiles(); }
    catch (error) { warning = `${warning ? `${warning}；` : ''}台账刷新失败：${error instanceof Error ? error.message : String(error)}`; }
    return { registeredCount, skippedCount, failedCount, results, warning };
  });

}
