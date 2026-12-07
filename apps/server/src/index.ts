import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import {
  CASE_BUSINESS_CATEGORY_LABELS,
  INBOX_FOLDER_PATH,
  LITIGATION_TEMPLATES,
  localDateString,
  type ArchiveProposalItem,
  type CaseBusinessCategory,
  type CaseDocument,
  type CaseLogUpdateInput,
  type CaseProfile,
  type CaseTodosLogsBatchOperation,
  type CaseTodosLogsDeleteInput,
  type CaseWorkStatus,
  type ChatMessageChannel,
  type ChatMessageRecord,
  type ChatPendingApprovalSummary,
  type ConvertDeadlineToLogInput,
  type DeadlineEditInput,
  type IncrementalScanConfig,
  type FilingDraft,
  type KinglexFilingStep,
  type LitigationTemplateKey,
  type WechatChannelConfig,
  type CreateTeamTodoInput,
  type AddTeamTodoEventInput,
  type TeamTodoConfigPatch,
  FilingInputError
} from '@litigation/shared';
import {
  acquireStorageRootLock,
  ensureStorageRoot,
  expandHome,
  getPublicSettings,
  releaseAllStorageRootLocks,
  runtimeConfig,
  updateRuntimeSettings,
  WORKSPACE_ROOT
} from './config.js';
import {
  clearChatMessages,
  closeDb,
  deleteCaseRow,
  getArchiveBatchHistory,
  getCaseRow,
  getDb,
  getDocument,
  getDocumentPages,
  insertChatMessage,
  listCases,
  listChatMessages,
  listDocuments,
  saveDocumentPages,
  searchEvidence,
  setSkillOverride,
  updateChatMessageMetadata,
  updateSinglePageText,
  upsertDocument,
  withDocumentTransaction
} from './db.js';
import {
  caseEvents,
  closeAllCaseWatchers,
  closeCaseWatcher,
  computeSha256,
  assertValidTargetFolder,
  createDemoConstructionCase,
  createNewCase,
  deleteDocument,
  openFileInLocalApp,
  reconcileCaseFolders,
  registerExistingCaseFolder,
  resolveSafeCasePath,
  updateCaseProfile,
  watchCaseDirectory
} from './caseManager.js';
import {bindings, bindLedger, sharedNodes, addSharedNode, changeSharedNode, editSharedDeadline, deleteSharedDeadline} from './sharedLedger.js';
import { discoverBusinessControlSources, importBusinessControlDeadlines } from './businessControlImport.js';
import { browseFolders, createSubfolder, pickFolderNative } from './folderPicker.js';
import { isClosedCaseName, scanLocalCasesWithAi } from './localCaseScanner.js';
import { applyBusinessCategoryRules, isStandaloneContractReviewMatter } from './businessCategoryRules.js';
import {
  getIncrementalScanStatus,
  updateIncrementalScanConfig,
  checkIncrementalScan,
  listIncrementalScanCandidates,
  ignoreIncrementalScanCandidates,
  markIncrementalCandidatesRegistered,
  startIncrementalCaseScanner,
  stopIncrementalCaseScanner
} from './incrementalCaseScanner.js';
import { ensureDocxPreviewFile, parseDocumentFile } from './docParser.js';
import { createCaseSubfolder, findDuplicateDocumentOnDisk, getUniqueCaseFilePath, listCaseFileTree, moveCaseDocumentSafely, openCaseFileLocally, openSafeCaseReadStream } from './caseFiles.js';
import { getCaseOcrStatus, runCaseIncrementalOcr } from './caseOcrService.js';
import {
  addCaseLog,
  assignDailyCaseLog,
  CaseLogError,
  convertDeadlineToLog,
  getCaseLog,
  listCaseLogs,
  listPendingDailyCaseLogs,
  recordDailyCaseLog,
  updateCaseLog
} from './caseLogService.js';
import {
  applyCaseTodosLogsBatch,
  getCaseTodosAndLogsSnapshot,
  validateAndBuildDeleteSummary
} from './caseTodosLogsBatchService.js';
import { exportCaseWorkLogs } from './caseLogExporter.js';
import { bulkUpdateCaseWorkStatus, updateCaseWorkStatus } from './caseStatus.js';
import { setCaseExcluded } from './caseExclusion.js';
import { exportPortableMetadata, rebuildPortableMetadata } from './portableIndexService.js';
import { discoverNutstoreSyncRoots } from './nutstoreRoots.js';
import {
  excludeSyncRoot,
  isCaseUnderExcludedSyncRoot,
  isPathInside,
  isScanRootExcluded,
  listExcludedSyncRoots,
  restoreSyncRoot
} from './excludedSyncRoots.js';
import { cleanupStandaloneContractReviewCases, listStandaloneContractReviewCases } from './contractReviewCleanup.js';
import {
  auditSuspectCases,
  backfillPortableDismissalMarkers,
  bulkDismissCases,
  dismissCase,
  listCaseDismissals,
  removeDismissal,
  restoreDismissal
} from './caseDismissalService.js';
import { getLedgerStatus, initializeLedger, syncLedgerFiles } from './ledgerService.js';
import { flushLedgerRefresh } from './workflowService.js';
import { readWordContent, registerCaseFile, saveWordContent } from './wordEditor.js';
import { readTextContent, saveTextContent } from './textEditor.js';
import { saveSuperDocFile, serveSuperDocFile } from './superdocEditor.js';
import { classifyAndArchiveDocument } from './archiveEngine.js';
import { analyzeIntakeFiles, applyIntakeGuidance, clearIntakeItems, commitIntakeAssignments, commitIntakeTodoOnly, discardIntakeItem, getStagedIntakeItem, listStagedIntakeItems, openStagedIntakeOriginal, processSmsIntake, type IntakeCommitAssignment } from './intakeEngine.js';
import { completeStandaloneTodo, createStandaloneTodo, getStandaloneTodo, listStandaloneTodos } from './standaloneTodoService.js';
import { findWechatCourtSource } from './wechatChannel/courtSources.js';
import { archiveStandaloneWechatTodo, recommendWechatCourtArchive } from './wechatChannel/courtArchive.js';
import { listWechatConversations } from './wechatChannel/conversation.js';
import { testMineruConnection } from './mineruClient.js';
import { isInternalSkillId, listPublicSkills } from './skillLoader.js';
import { closeAllDshHarnesses, closeCaseRuntime, runAgentTurn } from './dshBridge.js';
import { AgentRunControlError, cancelAgentRun, getAgentRunControlError, listActiveAgentRunIds } from './agentRunRegistry.js';
import {
  AgentApprovalError,
  approveAgentApproval,
  countPendingAgentApprovals,
  getAgentApproval,
  listAgentApprovals,
  rejectAgentApproval,
  withAgentApproval,
  type AgentApprovalStatus
} from './agentApprovals.js';
import { registerAllAgentExecutors } from './agentApprovalExecutors.js';
import QRCode from 'qrcode';
import {
  getWechatStatus,
  requestWechatBind,
  startWechatChannel,
  stopWechatChannel,
  submitWechatVerifyCode,
  testWechat,
  unbindWechat,
  updateWechatConfig
} from './wechatChannel/service.js';
import {
  previewWechatFile,
  saveWechatFileToCase,
  sendFileSummaryToWechat,
  type SaveWechatFileResult
} from './wechatChannel/fileDelivery.js';
import { generateEvidenceListDocx, type EvidenceListEntry } from './docxExporter.js';
import { createLawyer, deleteLawyer, listLawyers, updateLawyer } from './lawyerService.js';
import { generateAgentRetainerDocuments, generateRetainerDocuments, RetainerInputError } from './retainerService.js';
import {
  approveFiling,
  beginStep,
  executeFilingStep,
  confirmFinalForm,
  latestFiling,
  prepareFiling,
  reconcileAbsent,
  recordStep
} from './kinglexService.js';
import {
  closeSession,
  getSessionStatus,
  hasCredentials,
  openFilingForm,
  openSession,
  runConflictCheck,
  runDuplicateCheck,
  saveCredentials
} from './kinglexBrowser.js';
import { isWorkbenchOrigin, registerLocalApiGuard } from './localApiGuard.js';
import {
  completeDeadlineWithNext,
  createDeadline,
  editDeadline,
  deleteDeadline,
  createTaskRun,
  finishTaskRun,
  getDashboardData,
  listDeadlines,
  listTasks,
  reconcileInterruptedTaskRuns,
  rescheduleDeadline,
  setDeadlineStatus,
  type DeadlineInput
} from './workflowService.js';
import { describeActualModel, resolveChatModel } from './modelProvider.js';
import { parseDeadlineCommand, routeCaseCommand } from './commandRouter.js';
import { extractCaseProfileFromMaterials } from './caseProfileExtractor.js';
import {
  addTeamTodoEvent,
  bindWechatUser,
  createTeamTodo,
  getTeamTodoConfig,
  getTeamTodoOverview,
  syncTeamTodos,
  updateTeamTodoConfig
} from './teamTodoService.js';
import {
  closeCriminalReviewService,
  handleCriminalReviewCancel,
  handleCriminalReviewAbandon,
  handleCriminalReviewOcr,
  handleCriminalReviewPreflight,
  handleCriminalReviewResume,
  handleCriminalReviewStart,
  handleCriminalReviewStatus
} from './criminalReviewService.js';

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function intakePreviewMime(fileName: string): string | undefined {
  const mime = MIME_BY_EXT[path.extname(fileName).toLowerCase()];
  return mime === 'application/pdf' || mime?.startsWith('image/') ? mime : undefined;
}

function sendIntakeOriginal(reply: FastifyReply, original: { fileName: string; stream: fs.ReadStream }, download = false) {
  const mime = download ? undefined : intakePreviewMime(original.fileName);
  const encoded = encodeURIComponent(original.fileName).replace(/['()*]/g, char =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return reply.type(mime || 'application/octet-stream')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', 'no-store')
    .header('Content-Disposition', `${mime ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`)
    .send(original.stream);
}

export async function createApp() {
  ensureStorageRoot();
  getDb();
  reconcileInterruptedTaskRuns(listActiveAgentRunIds());
  syncLedgerFiles();

  const app = Fastify({ logger: false, bodyLimit: 100 * 1024 * 1024 });
  registerAllAgentExecutors();
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AgentApprovalError) {
      const statusCode = error.code === 'APPROVAL_REQUIRED' ? 409 : 403;
      return reply.code(statusCode).send({
        code: error.code,
        approvalId: error.approvalId,
        risk: error.risk,
        error: error.message
      });
    }
    reply.send(error);
  });
  app.addContentTypeParser('application/vnd.openxmlformats-officedocument.wordprocessingml.document', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
  app.addHook('onClose', async () => {
    try {
      await closeAllDshHarnesses();
      await closeCriminalReviewService();
      await stopIncrementalCaseScanner();
      await closeAllCaseWatchers();
      stopWechatChannel();
      await flushLedgerRefresh().catch(() => undefined);
      closeDb();
    } finally {
      releaseAllStorageRootLocks();
    }
  });

  registerLocalApiGuard(app);
  app.addHook('onRequest', async (req, reply) => {
    const requestPath = req.url.split('?', 1)[0];
    if (!runtimeConfig.kinglexEnabled && (requestPath === '/api/kinglex' || requestPath.startsWith('/api/kinglex/'))) {
      return reply.code(503).send({ code: 'KINGLEX_DISABLED', error: '金助理立案功能已临时停用；本地建案与委托手续不受影响' });
    }
  });
  await app.register(cors, {
    delegator: (req, callback) => callback(null, {
      origin: Boolean(req.headers.origin && isWorkbenchOrigin(req.headers.origin, req.headers.host)),
      allowedHeaders: ['Content-Type', 'X-Litigation-Workbench', 'X-Source-Sha'],
      exposedHeaders: ['X-Source-Sha']
    })
  });
  await app.register(multipart, {
    limits: {
      fileSize: 80 * 1024 * 1024,
      files: 40
    }
  });

  // Health & Settings
  app.get('/api/health', async () => ({
    ok: true,
    storageRoot: runtimeConfig.caseStorageRoot,
    engine: runtimeConfig.agentEngine,
    model: runtimeConfig.chatModel
  }));

  app.get('/api/ledger/status', async () => getLedgerStatus());
  app.post<{ Body: { rootPath?: string } }>('/api/ledger/initialize', async (req) => {
    await stopIncrementalCaseScanner();
    try {
      return await initializeLedger(req.body?.rootPath);
    } finally {
      startIncrementalCaseScanner();
    }
  });

  app.get('/api/settings', async () => getPublicSettings());

  app.patch('/api/settings', async (req, reply) => {
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.caseStorageRoot === 'string' && body.caseStorageRoot.trim() &&
        path.resolve(expandHome(body.caseStorageRoot.trim())) !== path.resolve(runtimeConfig.caseStorageRoot)) {
      return reply.code(400).send({ error: '请通过台账初始化或迁移入口更改案卷存储根' });
    }
    return updateRuntimeSettings(body as Parameters<typeof updateRuntimeSettings>[0]);
  });

  app.post('/api/settings/test-mineru', async () => testMineruConnection());

  // 微信助理（微信 ClawBot / iLink 出站长轮询）。二维码图片同源生成，内容不出本机。
  app.get('/api/wechat/status', async () => getWechatStatus());
  app.get<{ Querystring: { before?: string; q?: string } }>('/api/wechat/conversations', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const before = Number(req.query.before ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) return reply.code(400).send({ error: '无效的历史记录游标' });
    const { state, detail, lastHeartbeatAt } = getWechatStatus();
    return { ...listWechatConversations(before, String(req.query.q || '').trim().slice(0, 150)),
      channel: { state, detail, lastHeartbeatAt } };
  });
  app.get('/api/wechat/qrcode.png', async (_req, reply) => {
    const status = getWechatStatus();
    // 官方协议：qrcode 只是 get_qrcode_status 的轮询 token，展示给用户扫的是
    // qrcode_img_content（微信 liteapp 链接）。把 token 画成码只会扫出一串字符。
    const content = status.qrcodeImgContent || status.qrcode;
    if (!content) {
      reply.code(404).send({ error: '当前没有待扫描的二维码' });
      return;
    }
    const buffer = await QRCode.toBuffer(content, { width: 240, margin: 1 });
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    reply.type('image/png').send(buffer);
  });
  app.post('/api/wechat/qrcode', async () => requestWechatBind());
  app.post('/api/wechat/unbind', async () => unbindWechat());
  app.patch<{ Body: Partial<WechatChannelConfig> }>('/api/wechat/config', async (req) =>
    updateWechatConfig(req.body || {})
  );
  app.post<{ Body: { code?: string } }>('/api/wechat/verify-code', async (req) =>
    submitWechatVerifyCode(req.body?.code || '')
  );
  app.post('/api/wechat/test', async () => testWechat());
  // 微信下载文件：同源内联预览 + 另存到案件收件箱并登记台账。
  app.get<{ Params: { id: string } }>('/api/wechat/files/:id/preview', async (req, reply) => {
    try {
      const { buffer, fileName, mimeType } = previewWechatFile(req.params.id);
      reply.header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      reply.header('Cache-Control', 'no-store');
      return reply.type(mimeType).send(buffer);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.post<{ Params: { id: string } }>(
    '/api/wechat/files/:id/summary',
    async (req, reply): Promise<{ ok: boolean; message: string; summary?: string }> => {
      try {
        return await sendFileSummaryToWechat(req.params.id);
      } catch (err) {
        reply.code(400);
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );
  app.post<{ Params: { id: string }; Body: { caseId?: string } }>(
    '/api/wechat/files/:id/save',
    async (req, reply): Promise<SaveWechatFileResult | { error: string }> => {
      const caseId = req.body?.caseId?.trim();
      if (!caseId) {
        reply.code(400);
        return { error: '请选择要归档的案件' };
      }
      try {
        return await saveWechatFileToCase(req.params.id, caseId);
      } catch (err) {
        reply.code(400);
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  app.get('/api/templates', async () => ({ templates: LITIGATION_TEMPLATES }));

  // Cases CRUD
  app.get('/api/cases', async () => ({
    cases: listCases().filter((item) => !isCaseUnderExcludedSyncRoot(item.rootPath))
  }));

  app.post('/api/cases', async (req, reply) => {
    const body = (req.body || {}) as Parameters<typeof createNewCase>[0];
    if (!body.caseName || !body.caseName.trim()) {
      return reply.code(400).send({ error: '案件名称不能为空' });
    }
    const created = createNewCase(body);
    syncLedgerFiles();
    return created;
  });

  app.post('/api/cases/demo', async () => {
    const created = createDemoConstructionCase();
    syncLedgerFiles();
    return created;
  });

  app.post('/api/cases/reconcile', async () => {
    const result = await reconcileCaseFolders();
    if (result.removed.length > 0) syncLedgerFiles();
    return {
      ...result,
      cases: listCases().filter((item) => !isCaseUnderExcludedSyncRoot(item.rootPath))
    };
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

  app.post('/api/cases/contract-review/cleanup', async (req) => {
    const body = (req.body || {}) as { dryRun?: boolean };
    return cleanupStandaloneContractReviewCases({ dryRun: body.dryRun === true });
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
    const updated = updateCaseProfile(req.params.caseId, patch);
    if (!updated) return reply.code(404).send({ error: '案件不存在' });
    syncLedgerFiles();
    return { profile: updated };
  });

  app.patch<{ Params: { caseId: string }; Body: { workStatus?: CaseWorkStatus } }>('/api/cases/:caseId/status', async (req) => {
    const updated = updateCaseWorkStatus(req.params.caseId, req.body?.workStatus as CaseWorkStatus);
    if (updated.profile.workStatus !== 'pending_archive') syncLedgerFiles();
    return updated;
  });
  app.post<{ Body: { caseIds?: string[]; workStatus?: 'pending_archive' } }>('/api/cases/bulk-status', async (req, reply) => {
    try {
      return bulkUpdateCaseWorkStatus(Array.isArray(req.body?.caseIds) ? req.body.caseIds : [], req.body?.workStatus || 'pending_archive');
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // ─── 律师名册与委托手续生成 ───────────────────────────
  app.get('/api/lawyers', async () => listLawyers());
  app.post<{ Body: { name?: string; phone?: string; title?: string; isDefault?: boolean } }>('/api/lawyers', async (req) => {
    return createLawyer({ name: String(req.body?.name || ''), phone: req.body?.phone, title: req.body?.title, isDefault: Boolean(req.body?.isDefault) });
  });
  app.patch<{ Params: { id: string }; Body: { name?: string; phone?: string; title?: string; isDefault?: boolean; sortOrder?: number } }>('/api/lawyers/:id', async (req) => {
    return updateLawyer(req.params.id, req.body || {});
  });
  app.delete<{ Params: { id: string } }>('/api/lawyers/:id', async (req) => {
    deleteLawyer(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { caseId: string }; Body: Record<string, unknown> }>('/api/cases/:caseId/retainer/generate', async (req, reply) => {
    try {
      return await generateRetainerDocuments({ ...(req.body || {}), caseId: req.params.caseId } as Parameters<typeof generateRetainerDocuments>[0]);
    } catch (error) {
      // 输入校验错误返回 400，生成器/磁盘等系统错误仍按 500 抛出
      if (error instanceof RetainerInputError || error instanceof FilingInputError) {
        return reply.code(400).send({ message: error.message });
      }
      throw error;
    }
  });

  app.post<{ Params: { caseId: string }; Body: Parameters<typeof generateAgentRetainerDocuments>[1] }>('/api/cases/:caseId/retainer/generate-for-agent', async (req, reply) => {
    try {
      return await generateAgentRetainerDocuments(req.params.caseId, req.body);
    } catch (error) {
      if (error instanceof RetainerInputError || error instanceof FilingInputError) {
        return reply.code(400).send({ message: error.message });
      }
      throw error;
    }
  });

  // ─── 金助理立案：同一案件恢复、结构化准备单与线上操作台账 ───────────
  app.post<{ Body: { caseId?: string; draft?: FilingDraft } }>('/api/kinglex/filing/prepare', async (req) => {
    if (!req.body?.caseId || !req.body.draft) throw new Error('缺少案件或结构化立案内容');
    return prepareFiling({ caseId: req.body.caseId, draft: req.body.draft });
  });
  app.get<{ Querystring: { caseId?: string } }>('/api/kinglex/filing/latest', async (req) => {
    if (!req.query.caseId) throw new Error('缺少 caseId');
    return latestFiling(req.query.caseId);
  });
  app.post<{ Body: { caseId?: string } }>('/api/kinglex/filing/open-form', async (req) => {
    if (!req.body?.caseId) throw new Error('缺少 caseId');
    return openFilingForm(req.body.caseId);
  });
  app.post<{ Body: { caseId?: string; fingerprint?: string } }>('/api/kinglex/filing/approve', async (req) => {
    if (!req.body?.caseId || !req.body.fingerprint) throw new Error('缺少案件或指纹');
    return approveFiling(req.body.caseId, req.body.fingerprint);
  });
  app.post<{ Body: { caseId?: string; evidence?: string } }>('/api/kinglex/filing/confirm-final-form', async (req) => {
    if (!req.body?.caseId) throw new Error('缺少 caseId');
    return confirmFinalForm(req.body.caseId, req.body.evidence || '');
  });
  app.post<{ Body: { caseId?: string; summary?: string } }>('/api/kinglex/filing/confirm-route', async (_req, reply) => {
    return reply.code(400).send({ error: '审批链不能手工提交；请通过 open-form 在真实申请页唯选默认审批人并回读完整审批链' });
  });
  app.post<{ Body: { caseId?: string; step?: KinglexFilingStep; fingerprint?: string; runId?: string } }>('/api/kinglex/filing/begin', async (req) => {
    if (!req.body?.caseId || !req.body?.step || !req.body?.fingerprint || !req.body?.runId) throw new Error('缺少案件、步骤或刚观察的 fingerprint/runId');
    return beginStep(req.body.caseId, req.body.step, { fingerprint: req.body.fingerprint, runId: req.body.runId });
  });
  app.post<{ Body: { caseId?: string; step?: KinglexFilingStep; fingerprint?: string; runId?: string } }>('/api/kinglex/filing/execute', async (req) => {
    if (!req.body?.caseId || !req.body?.step || !req.body?.fingerprint || !req.body?.runId) throw new Error('缺少案件、步骤或刚观察的 fingerprint/runId');
    if (req.body.step === 'verify') throw new Error('独立回查不需要自动写入');
    return executeFilingStep(req.body.caseId, req.body.step, { fingerprint: req.body.fingerprint, runId: req.body.runId });
  });
  app.post<{ Body: { caseId?: string; evidence?: string } }>('/api/kinglex/filing/reconcile-absent', async (req) => {
    if (!req.body?.caseId) throw new Error('缺少 caseId');
    return reconcileAbsent(req.body.caseId, req.body.evidence || '');
  });
  app.post<{ Body: { caseId?: string; step?: KinglexFilingStep; id?: string; status?: string; relatedId?: string; evidence?: string; fingerprint?: string; runId?: string } }>('/api/kinglex/filing/record', async (req) => {
    if (!req.body?.caseId || !req.body.step || !req.body.id || !req.body.status || !req.body.fingerprint || !req.body.runId) throw new Error('缺少案件、步骤、编号、状态或刚观察的 fingerprint/runId');
    return recordStep({
      caseId: req.body.caseId, step: req.body.step, id: req.body.id,
      status: req.body.status, relatedId: req.body.relatedId, evidence: req.body.evidence,
      fingerprint: req.body.fingerprint, runId: req.body.runId
    });
  });
  app.post('/api/kinglex/session/open', async () => openSession());
  app.get('/api/kinglex/session/status', async () => getSessionStatus());
  app.post('/api/kinglex/session/close', async () => { await closeSession(); return { ok: true }; });
  app.post<{ Body: { account?: string; password?: string } }>('/api/kinglex/session/credentials', async (req) => {
    const account = String(req.body?.account || '').trim();
    const password = String(req.body?.password || '');
    if (!account || !password) throw new Error('账号与密码不能为空');
    await saveCredentials(account, password);
    return { ok: true, message: '凭据已保存到本机私有目录（0600），自动登录前校验 HTTPS 官方站点' };
  });
  app.get('/api/kinglex/session/credentials-status', async () => ({ credentialsStored: hasCredentials() }));
  app.post<{ Body: { parties?: string[] } }>('/api/kinglex/session/conflict-check', async (req) => {
    return runConflictCheck(Array.isArray(req.body?.parties) ? req.body.parties : []);
  });
  app.post<{ Body: { caseName?: string } }>('/api/kinglex/session/duplicate-check', async (req) => {
    return runDuplicateCheck(String(req.body?.caseName || ''));
  });

  app.post<{ Params: { caseId: string }; Body: { excluded?: boolean } }>('/api/cases/:caseId/exclude', async (req, reply) => {
    try {
      const profile = setCaseExcluded(req.params.caseId, Boolean(req.body?.excluded));
      syncLedgerFiles();
      return { profile };
    } catch (error) {
      if (error instanceof Error && error.message === '案件不存在') return reply.code(404).send({ error: error.message });
      throw error;
    }
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/extract-profile', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    return extractCaseProfileFromMaterials(req.params.caseId);
  });

  app.delete<{ Params: { caseId: string } }>('/api/cases/:caseId', async (req) => {
    await withAgentApproval({
      tool: 'delete_case',
      sessionKind: 'mcp',
      sessionKey: req.params.caseId,
      args: { caseId: req.params.caseId },
      userDirect: req.headers['x-litigation-direct-user'] === '1'
    });
    return { ok: true };
  });

  // ─── 平台排除清单：人工确认「这不是案件」，只删登记、物理文件夹零改动 ──────
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/dismiss', async (req, reply) => {
    try {
      return await withAgentApproval({
        tool: 'dismiss_case',
        sessionKind: 'mcp',
        sessionKey: req.params.caseId,
        args: { caseId: req.params.caseId },
        userDirect: req.headers['x-litigation-direct-user'] === '1'
      });
    } catch (error) {
      if (error instanceof Error && error.message === '案件不存在') {
        return reply.code(404).send({ error: error.message });
      }
      throw error;
    }
  });
  app.get('/api/case-dismissals', async () => listCaseDismissals());
  app.post<{ Body: { dryRun?: boolean } }>('/api/case-dismissals/write-portable-markers', async (req) =>
    backfillPortableDismissalMarkers({ dryRun: req.body?.dryRun === true }));
  app.post<{ Body: { id?: string } }>('/api/case-dismissals/restore', async (req, reply) => {
    if (!req.body?.id) return reply.code(400).send({ error: '缺少排除记录 id' });
    try {
      return restoreDismissal(req.body.id);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  // 疑似误扫批量核查：只读审计 + 批量移出（与单案同一套「只删登记、物理文件夹零改动」逻辑）
  app.get('/api/case-audit/suspects', async () => auditSuspectCases());
  app.post<{ Body: { caseIds?: string[] } }>('/api/case-audit/bulk-dismiss', async (req, reply) => {
    try {
      return await withAgentApproval({
        tool: 'bulk_dismiss_cases',
        sessionKind: 'mcp',
        args: { caseIds: Array.isArray(req.body?.caseIds) ? req.body.caseIds : [] },
        userDirect: req.headers['x-litigation-direct-user'] === '1'
      });
    } catch (error) {
      if (error instanceof AgentApprovalError) throw error;
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  app.post<{ Body: { id?: string } }>('/api/case-dismissals/remove', async (req, reply) => {
    if (!req.body?.id) return reply.code(400).send({ error: '缺少排除记录 id' });
    try {
      return { ok: true, removed: removeDismissal(req.body.id) };
    } catch (error) {
      return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/reveal', async (req, reply) => {
    const row = getCaseRow(req.params.caseId);
    if (!row) return reply.code(404).send({ error: '案件不存在' });
    try {
      await openFileInLocalApp(row.rootPath, false);
      return { ok: true, path: row.rootPath };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
        path: row.rootPath
      });
    }
  });

  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/files', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    try {
      return { files: listCaseFileTree(req.params.caseId) };
    } catch (error) {
      return reply.code(409).send({ code: 'CASE_FILE_TREE_INCOMPLETE', error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { caseId: string }; Body: { parentRelPath?: string; name?: string } }>('/api/cases/:caseId/folders', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    try {
      const folder = createCaseSubfolder(req.params.caseId, String(req.body?.parentRelPath || ''), String(req.body?.name || ''));
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created' });
      return { folder };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { caseId: string }; Body: { relPath?: string; previewOnly?: boolean } }>('/api/cases/:caseId/register-file', async (req, reply) => {
    const relPath = String(req.body?.relPath || '').trim();
    if (!relPath) return reply.code(400).send({ error: '缺少文件相对路径' });
    return registerCaseFile(req.params.caseId, relPath, { previewOnly: true });
  });

  app.post<{ Params: { caseId: string }; Body: { relPath?: string; reveal?: boolean } }>('/api/cases/:caseId/open-file', async (req, reply) => {
    const relPath = String(req.body?.relPath || '').trim();
    if (!relPath) return reply.code(400).send({ error: '缺少文件相对路径' });
    try {
      await openCaseFileLocally(req.params.caseId, relPath, Boolean(req.body?.reveal));
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Incremental PDF -> Markdown via Pro 4000 MinerU OCR (strictly queued & logged)
  app.get<{ Params: { caseId: string }; Querystring: { folderRelPath?: string } }>('/api/cases/:caseId/ocr/status', async (req, reply) => {
    const { folderRelPath } = req.query;
    if (typeof folderRelPath !== 'string' || !folderRelPath.trim()) {
      return reply.code(400).send({ error: '请先选择要识别的文件夹' });
    }
    try {
      return getCaseOcrStatus(req.params.caseId, folderRelPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(msg === '案件不存在' ? 404 : 400).send({ error: msg });
    }
  });

  app.post<{ Params: { caseId: string }; Body: { folderRelPath?: string; selectedPaths?: string[]; retryFailed?: boolean } }>('/api/cases/:caseId/ocr/run', async (req, reply) => {
    const { folderRelPath, selectedPaths, retryFailed } = req.body || {};
    if (typeof folderRelPath !== 'string' || !folderRelPath.trim()) {
      return reply.code(400).send({ error: '请先选择要识别的文件夹' });
    }
    if (!Array.isArray(selectedPaths) || !selectedPaths.length || selectedPaths.some(item => typeof item !== 'string' || !item.trim())) {
      return reply.code(400).send({ error: '请至少勾选一份 PDF' });
    }
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });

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

    try {
      await runCaseIncrementalOcr(req.params.caseId, {
        folderRelPath, selectedPaths, retryFailed: retryFailed === true,
        onStatus: (d) => sendSse('status', d),
        onFileStart: (d) => sendSse('file_start', d),
        onFileProgress: (d) => sendSse('file_progress', d),
        onFileDone: (d) => sendSse('file_done', d),
        onFileError: (d) => sendSse('file_error', d),
        onDone: (d) => sendSse('done', d),
        onError: (message) => sendSse('error', { error: message })
      });
    } catch (err) {
      sendSse('error', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });

  // Real-time SSE events per case (file watcher & archive notifications)
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/events', async (req, reply) => {
    const row = getCaseRow(req.params.caseId);
    if (row) watchCaseDirectory(req.params.caseId, row.rootPath);
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });
    const send = (ev: string, data: unknown) => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    send('connected', { caseId: req.params.caseId });

    const listener = (payload: { caseId: string; type: string; [k: string]: unknown }) => {
      if (payload.caseId === req.params.caseId) {
        send('case_update', payload);
      }
    };
    caseEvents.on('case_update', listener);
    const heartbeat = setInterval(() => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(': keepalive\n\n');
    }, 20_000);
    heartbeat.unref();

    reply.raw.on('close', () => {
      clearInterval(heartbeat);
      caseEvents.off('case_update', listener);
    });
  });

  // Documents & Search
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/documents', async (req) => ({
    documents: listDocuments(req.params.caseId)
  }));

  app.get<{ Params: { caseId: string }; Querystring: { q?: string; limit?: string } }>(
    '/api/cases/:caseId/search',
    async (req) => {
      const q = req.query.q || '';
      const rawLimit = Number(req.query.limit);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 12;
      return { hits: searchEvidence(req.params.caseId, q, limit) };
    }
  );

  // Drag-and-drop Upload -> Parse (Word / PDF / Pro 4000 MinerU / Vision) -> Subject-Aware Auto-Archive
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/upload', async (req, reply) => {
    const caseId = req.params.caseId;
    const caseRow = getCaseRow(caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });

    const batchId = `batch_${crypto.randomUUID().slice(0, 8)}`;
    const uploadedFiles: Array<{ filename: string; mimetype: string; buffer: Buffer }> = [];
    let autoApply = true;
    let forceMineru = false;
    let targetFolderPath = '';

    const parts = req.parts();
    for await (const part of parts) {
      if (part.type === 'file') {
        const buffer = await part.toBuffer();
        uploadedFiles.push({
          filename: part.filename || `材料_${Date.now()}`,
          mimetype: part.mimetype || 'application/octet-stream',
          buffer
        });
      } else if (part.fieldname === 'autoApply') {
        autoApply = String(part.value) !== 'false';
      } else if (part.fieldname === 'forceMineru') {
        forceMineru = String(part.value) === 'true';
      } else if (part.fieldname === 'targetFolderPath') {
        targetFolderPath = String(part.value || '').trim();
      }
    }

    if (uploadedFiles.length === 0) {
      return reply.code(400).send({ error: '未收到上传文件' });
    }
    if (targetFolderPath) assertValidTargetFolder(caseId, targetFolderPath);

    const proposals: ArchiveProposalItem[] = [];
    const inboxDirAbs = resolveSafeCasePath(caseRow.rootPath, INBOX_FOLDER_PATH);
    fs.mkdirSync(inboxDirAbs, { recursive: true });
    const cacheDir = resolveSafeCasePath(caseRow.rootPath, '.litigation_index');

    for (const file of uploadedFiles) {
      const sha256 = computeSha256(file.buffer);
      const dup = findDuplicateDocumentOnDisk(caseId, caseRow.rootPath, sha256);
      if (dup) {
        proposals.push({
          docId: dup.id,
          originalFileName: file.filename,
          suggestedFileName: dup.fileName,
          currentFolderPath: dup.folderPath,
          targetFolderPath: dup.folderPath,
          docType: dup.docType || '重复材料',
          partyRole: dup.partyRole || 'unknown',
          docDate: dup.docDate || '',
          summary: `与已有文件「${dup.fileName}」内容完全一致，已跳过重复入库`,
          confidence: 1,
          reason: `SHA-256 哈希去重命中，原件位于 ${dup.folderPath}`,
          autoApplied: false,
          needsReview: false,
          status: 'duplicate',
          duplicateOfDocId: dup.id
        });
        continue;
      }

      const ext = path.extname(file.filename).toLowerCase();
      const { absPath, fileName: savedName } = getUniqueCaseFilePath(caseId, caseRow.rootPath, INBOX_FOLDER_PATH, file.filename);
      fs.writeFileSync(absPath, file.buffer, { flag: 'wx' });

      const now = new Date().toISOString();
      const docId = `doc_${crypto.randomUUID().slice(0, 8)}`;
      const relPath = path.posix.join(INBOX_FOLDER_PATH, savedName);

      const initialDoc: CaseDocument = {
        id: docId,
        caseId,
        folderPath: INBOX_FOLDER_PATH,
        fileName: savedName,
        originalFileName: file.filename,
        relPath,
        ext,
        mimeType: MIME_BY_EXT[ext] || file.mimetype,
        sizeBytes: file.buffer.length,
        sha256,
        pageCount: 1,
        parseStatus: 'parsing',
        isArchived: false,
        needsReview: true,
        createdAt: now,
        updatedAt: now
      };
      upsertDocument(initialDoc);

      try {
        const parsed = await parseDocumentFile({
          absPath,
          fileName: file.filename,
          ext,
          mimeType: initialDoc.mimeType,
          cacheDir,
          forceMineru,
          onProgress: (message) => {
            caseEvents.emit('case_update', {
              caseId,
              type: 'parse_progress',
              docId,
              fileName: file.filename,
              message
            });
          }
        });

        const parsedDoc: CaseDocument = {
          ...initialDoc,
          pageCount: parsed.pageCount,
          parseStatus: parsed.parseStatus || 'ready',
          parseMethod: parsed.parseMethod,
          parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
          visualNotes: parsed.visualNotes,
          updatedAt: new Date().toISOString()
        };
        withDocumentTransaction(() => {
          upsertDocument(parsedDoc);
          saveDocumentPages(caseId, docId, parsed.pages);
        });

        const proposal = await classifyAndArchiveDocument({
          batchId,
          profile: caseRow.profile,
          doc: parsedDoc,
          pages: parsed.pages,
          autoApply,
          forcedTargetFolderPath: targetFolderPath || undefined
        });
        proposals.push(proposal);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        upsertDocument({
          ...initialDoc,
          parseStatus: 'failed',
          parseError: errMsg,
          needsReview: true,
          updatedAt: new Date().toISOString()
        });
        proposals.push({
          docId,
          originalFileName: file.filename,
          suggestedFileName: savedName,
          currentFolderPath: INBOX_FOLDER_PATH,
          targetFolderPath: INBOX_FOLDER_PATH,
          docType: '解析失败',
          partyRole: 'unknown',
          docDate: '',
          summary: `文件已安全保留在待确认收件箱，但解析失败：${errMsg}`,
          confidence: 0,
          reason: errMsg,
          autoApplied: false,
          needsReview: true,
          status: 'error',
          errorMessage: errMsg
        });
      }
    }

    // Persist an archive confirmation card message in the chat stream
    const confirmedCount = proposals.filter((p) => p.status === 'confirmed').length;
    const pendingCount = proposals.filter((p) => p.status === 'pending').length;
    const dupCount = proposals.filter((p) => p.status === 'duplicate').length;

    const msgId = `msg_${crypto.randomUUID().slice(0, 8)}`;
    const summaryLine = `已处理 ${proposals.length} 份材料：自动归档 ${confirmedCount} 份，待复核 ${pendingCount} 份${dupCount ? `，去重跳过 ${dupCount} 份` : ''}。`;
    const cardMsg: ChatMessageRecord = {
      id: msgId,
      caseId,
      role: 'assistant',
      skillId: 'case-archive',
      content: summaryLine,
      metadata: {
        type: 'archive_batch',
        batchId,
        proposals
      },
      createdAt: new Date().toISOString()
    };
    insertChatMessage(cardMsg);
    caseEvents.emit('case_update', { caseId, type: 'batch_uploaded', batchId, count: proposals.length });

    return { batchId, messageId: msgId, proposals };
  });

  // Confirm / adjust individual archive item from confirmation card
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/archive/confirm', async (req, reply) => {
    const body = (req.body || {}) as {
      messageId?: string;
      batchId?: string;
      docId: string;
      targetFolderPath: string;
      newFileName?: string;
    };
    if (!body.docId || !body.targetFolderPath || !body.messageId) {
      return reply.code(400).send({ error: '缺少 docId、messageId 或 targetFolderPath' });
    }
    const caseId = req.params.caseId;
    const doc = getDocument(body.docId);
    const targetMsg = listChatMessages(caseId).find((m) => m.id === body.messageId);
    const batchId = targetMsg?.metadata?.type === 'archive_batch' ? targetMsg.metadata.batchId : undefined;
    const proposal = targetMsg?.metadata?.proposals?.find(item => item.docId === body.docId);
    if (!doc || doc.caseId !== caseId || !targetMsg || targetMsg.caseId !== caseId || !batchId ||
        (body.batchId !== undefined && body.batchId !== batchId) || !proposal) {
      return reply.code(409).send({ error: '案件、材料、确认卡与归档批次不一致，请刷新后重试' });
    }

    try {
      const moved = moveCaseDocumentSafely(body.docId, body.targetFolderPath, body.newFileName, { needsReview: false });
      const updatedProposals = targetMsg.metadata!.proposals!.map((p) =>
        p.docId === body.docId
          ? { ...p, currentFolderPath: moved.folderPath, targetFolderPath: moved.folderPath,
              suggestedFileName: moved.fileName, needsReview: false, status: 'confirmed' as const }
          : p
      );
      updateChatMessageMetadata(targetMsg.id, { ...targetMsg.metadata, proposals: updatedProposals });
      return { ok: true, document: moved };
    } catch (error) {
      const typed = error as Error & { statusCode?: number };
      return reply.code(typed.statusCode || 409).send({ error: typed.message });
    }
  });

  // Revert each auto-archive row independently: one missing source must never
  // make the whole batch appear reverted.
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/archive/revert', async (req, reply) => {
    const body = (req.body || {}) as { batchId: string; messageId?: string };
    const caseId = req.params.caseId;
    if (!body.batchId || !body.messageId) return reply.code(400).send({ error: '缺少 batchId 或 messageId' });
    const targetMsg = listChatMessages(caseId).find((m) => m.id === body.messageId);
    if (!targetMsg || targetMsg.caseId !== caseId || targetMsg.metadata?.type !== 'archive_batch' ||
        targetMsg.metadata.batchId !== body.batchId) {
      return reply.code(409).send({ error: '案件、确认卡与归档批次不一致，请刷新后重试' });
    }
    const proposals = targetMsg.metadata.proposals || [];
    const allowed = new Map(proposals.map(item => [item.docId, item]));
    const entries = getArchiveBatchHistory(body.batchId);
    const validated: Array<{ entry: ReturnType<typeof getArchiveBatchHistory>[number]; doc: CaseDocument }> = [];
    for (const entry of entries) {
      const doc = getDocument(entry.doc_id);
      const cardItem = allowed.get(entry.doc_id);
      if (entry.case_id !== caseId || !doc || doc.caseId !== caseId || !cardItem?.autoApplied) {
        return reply.code(409).send({ error: '归档历史包含跨案件、跨卡片或非自动归档材料，已停止撤销' });
      }
      validated.push({ entry, doc });
    }

    let revertedCount = 0;
    const revertedIds = new Set<string>();
    const failed: Array<{ docId: string; error: string }> = [];
    for (const { entry } of validated) {
      try {
        moveCaseDocumentSafely(entry.doc_id, entry.from_folder, entry.from_file_name, { needsReview: true });
        getDb().prepare("UPDATE archive_history SET status='reverted' WHERE id=? AND batch_id=? AND case_id=? AND status='applied'")
          .run(entry.id, body.batchId, caseId);
        revertedIds.add(entry.doc_id);
        revertedCount += 1;
      } catch (error) {
        failed.push({ docId: entry.doc_id, error: error instanceof Error ? error.message : String(error) });
      }
    }

    if (revertedIds.size > 0) {
      const updatedProposals = proposals.map((p) => revertedIds.has(p.docId)
        ? { ...p, status: 'reverted' as const, currentFolderPath: INBOX_FOLDER_PATH, needsReview: true }
        : p);
      updateChatMessageMetadata(targetMsg.id, { ...targetMsg.metadata, proposals: updatedProposals });
    }
    const payload = { ok: failed.length === 0, revertedCount, failed };
    return failed.length ? reply.code(409).send(payload) : payload;
  });

  // Full rollback of an ingest batch: move the copied files to the on-disk
  // trash, drop their ledger rows/pages and mark the card as removed.
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/archive/dismiss', async (req, reply) => {
    const caseId = req.params.caseId;
    const body = (req.body || {}) as { docIds?: string[]; messageId?: string };
    const docIds = Array.from(new Set((body.docIds || []).filter(Boolean)));
    if (docIds.length === 0) return reply.code(400).send({ error: '没有需要撤销的材料' });

    const targetMsg = body.messageId
      ? listChatMessages(caseId).find((m) => m.id === body.messageId)
      : undefined;
    const proposals = targetMsg?.metadata?.type === 'archive_batch'
      ? targetMsg.metadata.proposals || []
      : [];
    // Never allow deleting an arbitrary document: it must belong to this case
    // and to this very confirmation card.
    const allowedDocIds = new Set(proposals.map((p) => p.docId));

    const actuallyRemoved = new Set<string>();
    for (const docId of docIds) {
      const doc = getDocument(docId);
      if (!doc || doc.caseId !== caseId || !allowedDocIds.has(docId)) continue;
      deleteDocument(docId);
      actuallyRemoved.add(docId);
    }

    if (targetMsg?.metadata?.proposals && actuallyRemoved.size > 0) {
      updateChatMessageMetadata(targetMsg.id, {
        ...targetMsg.metadata,
        proposals: targetMsg.metadata.proposals.map((p) =>
          actuallyRemoved.has(p.docId)
            ? { ...p, status: 'removed' as const, needsReview: false }
            : p
        )
      });
    }

    return { ok: true, removedCount: actuallyRemoved.size };
  });

  // Single Document Operations & Preview
  app.get<{ Params: { docId: string }; Querystring: { startPage?: string; endPage?: string } }>(
    '/api/documents/:docId/pages',
    async (req, reply) => {
      const doc = getDocument(req.params.docId);
      if (!doc) return reply.code(404).send({ error: '文档不存在' });
      let pages = getDocumentPages(doc.id);
      const sp = req.query.startPage ? Number(req.query.startPage) : null;
      const ep = req.query.endPage ? Number(req.query.endPage) : null;
      if (sp || ep) {
        pages = pages.filter((p) => (sp ? p.pageNumber >= sp : true) && (ep ? p.pageNumber <= ep : true));
      }
      return { document: doc, pages };
    }
  );

  app.patch<{ Params: { docId: string; pageNumber: string } }>(
    '/api/documents/:docId/pages/:pageNumber',
    async (req, reply) => {
      const doc = getDocument(req.params.docId);
      if (!doc) return reply.code(404).send({ error: '文档不存在' });
      const body = (req.body || {}) as { text?: string };
      updateSinglePageText(doc.id, Number(req.params.pageNumber), String(body.text || ''));
      return { ok: true };
    }
  );

  app.post<{ Params: { docId: string } }>('/api/documents/:docId/move', async (req) => {
    const body = (req.body || {}) as {
      targetFolderPath: string;
      newFileName?: string;
      docType?: string;
      summary?: string;
      archiveReason?: string;
      needsReview?: boolean;
    };
    const doc = moveCaseDocumentSafely(req.params.docId, body.targetFolderPath, body.newFileName, {
      docType: body.docType,
      summary: body.summary,
      archiveReason: body.archiveReason,
      needsReview: body.needsReview
    });
    return { document: doc };
  });

  app.post<{ Params: { docId: string } }>('/api/documents/:docId/reparse', async (req, reply) => {
    const doc = getDocument(req.params.docId);
    if (!doc) return reply.code(404).send({ error: '文档不存在' });
    const caseRow = getCaseRow(doc.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });

    const absPath = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
    const cacheDir = resolveSafeCasePath(caseRow.rootPath, '.litigation_index');
    const parsed = await parseDocumentFile({
      absPath,
      fileName: doc.fileName,
      ext: doc.ext,
      mimeType: doc.mimeType,
      cacheDir,
      skipVision: true,
      forceMineru: false
    });

    const updated: CaseDocument = {
      ...doc,
      pageCount: parsed.pageCount,
      parseStatus: parsed.parseStatus || 'ready',
      parseMethod: parsed.parseMethod,
      parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
      visualNotes: parsed.visualNotes,
      updatedAt: new Date().toISOString()
    };
    withDocumentTransaction(() => {
      upsertDocument(updated);
      saveDocumentPages(doc.caseId, doc.id, parsed.pages);
    });
    return { document: updated, pages: parsed.pages };
  });

  app.delete<{ Params: { docId: string } }>('/api/documents/:docId', async (req) => {
    const doc = getDocument(req.params.docId);
    await withAgentApproval({
      tool: 'delete_document',
      sessionKind: 'mcp',
      sessionKey: doc?.caseId || '',
      args: { docId: req.params.docId },
      userDirect: req.headers['x-litigation-direct-user'] === '1'
    });
    return { ok: true };
  });

  app.post<{ Params: { docId: string } }>('/api/documents/:docId/open-local', async (req, reply) => {
    const doc = getDocument(req.params.docId);
    if (!doc) return reply.code(404).send({ error: '文档不存在' });
    const caseRow = getCaseRow(doc.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    const body = (req.body || {}) as { reveal?: boolean };
    try {
      const absPath = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
      await openFileInLocalApp(absPath, Boolean(body.reveal));
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get<{ Params: { docId: string }; Querystring: { download?: string } }>('/api/documents/:docId/raw', async (req, reply) => {
    const doc = getDocument(req.params.docId);
    if (!doc) return reply.code(404).send({ error: '文档不存在' });
    const caseRow = getCaseRow(doc.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    const absPath = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
    if (!fs.existsSync(absPath)) return reply.code(404).send({ error: '磁盘原件不存在' });

    const mime = MIME_BY_EXT[doc.ext.toLowerCase()] || doc.mimeType || 'application/octet-stream';
    reply.header('Content-Type', mime);
    reply.header('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`);
    return reply.send(openSafeCaseReadStream(caseRow.rootPath, doc.relPath));
  });

  app.get<{ Params: { docId: string } }>('/api/documents/:docId/docx-preview', async (req, reply) => {
    const doc = getDocument(req.params.docId);
    if (!doc) return reply.code(404).send({ error: '文档不存在' });
    const caseRow = getCaseRow(doc.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    const absPath = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
    const cacheDir = resolveSafeCasePath(caseRow.rootPath, '.litigation_index');
    const previewPath = await ensureDocxPreviewFile(absPath, doc.ext, cacheDir);
    if (!previewPath || !fs.existsSync(previewPath)) {
      return reply.code(404).send({ error: '无法生成 Word 预览文件' });
    }
    const previewRel = path.relative(path.resolve(caseRow.rootPath), path.resolve(previewPath)).split(path.sep).join('/');
    reply.header('Content-Type', MIME_BY_EXT['.docx']);
    return reply.send(openSafeCaseReadStream(caseRow.rootPath, previewRel));
  });

  app.get<{ Params: { docId: string } }>('/api/documents/:docId/word-content', async (req) => {
    return readWordContent(req.params.docId);
  });

  app.put<{ Params: { docId: string }; Body: { text?: string; expectedSha?: string } }>('/api/documents/:docId/word-content', async (req, reply) => {
    if (typeof req.body?.text !== 'string') return reply.code(400).send({ error: '缺少 Word 正文' });
    return saveWordContent(req.params.docId, req.body.text, req.body.expectedSha ?? '');
  });

  app.get<{ Params: { docId: string } }>('/api/documents/:docId/text-content', async (req) => {
    return readTextContent(req.params.docId);
  });

  app.put<{ Params: { docId: string }; Body: { text?: string; expectedSha?: string } }>('/api/documents/:docId/text-content', async (req, reply) => {
    if (typeof req.body?.text !== 'string') return reply.code(400).send({ error: '缺少文本内容' });
    return saveTextContent(req.params.docId, req.body.text, req.body.expectedSha ?? '');
  });

  app.get<{ Params: { docId: string } }>('/api/documents/:docId/superdoc-file', async (req, reply) => {
    const { buffer, sourceSha } = await serveSuperDocFile(req.params.docId);
    reply.header('Content-Type', MIME_BY_EXT['.docx']);
    reply.header('Content-Disposition', 'inline');
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Source-Sha', sourceSha);
    return reply.send(buffer);
  });

  app.put<{ Params: { docId: string } }>('/api/documents/:docId/superdoc-file', async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: '请求正文必须是 DOCX 文件' });
    const sourceSha = req.headers['x-source-sha'];
    return saveSuperDocFile(req.params.docId, req.body, typeof sourceSha === 'string' ? sourceSha : '');
  });

  // Export 《证据清单》 .docx
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/export/evidence-list', async (req, reply) => {
    const caseRow = getCaseRow(req.params.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    const body = (req.body || {}) as { title?: string; entries?: EvidenceListEntry[]; documentIds?: string[] };
    const caseDocs = listDocuments(req.params.caseId);
    const selected = body.documentIds ? [...new Set(body.documentIds)].map(id=>caseDocs.find(d=>d.id===id)) : null;
    if (selected?.some(d=>!d)) return reply.code(400).send({error:'所选材料与当前案件不匹配'});
    const entries =
      body.entries && body.entries.length > 0
        ? body.entries
        : (selected ? selected.filter((d): d is CaseDocument => !!d) : caseDocs.filter((d) => d.folderPath.startsWith('02_我方提交材料/02_我方证据材料')))
            .map((d, i) => ({
              indexLabel: `证据${i + 1}`,
              name: d.fileName,
              sourceForm: d.ext === '.pdf' ? '复印件（核对原件）' : '电子文档打印件',
              pageCount: d.pageCount || 1,
              purpose: d.summary || '待填写证明目的'
            }));
    if (entries.length === 0) {
      return reply.code(400).send({ error: '本案尚无我方证据材料，请先加入并核对证据后再生成清单' });
    }

    const created = await generateEvidenceListDocx({
      caseId: req.params.caseId,
      rootPath: caseRow.rootPath,
      profile: caseRow.profile,
      title: body.title,
      entries
    });
    caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created', docId: created.id });
    return { document: created };
  });

  // Global Cross-Case Intake: Upload -> Parse -> Match Case Number & Parties -> Commit to Target Cases
  app.get('/api/intake/staged', async () => {
    const items = listStagedIntakeItems();
    const ids = new Set(items.map((item) => item.intakeId));
    const todoAddedIds = new Set<string>();
    if (ids.size > 0) {
      for (const todo of listStandaloneTodos('all')) {
        if (todo.source === 'intake' && todo.sourceIntakeId && ids.has(todo.sourceIntakeId)) {
          todoAddedIds.add(todo.sourceIntakeId);
        }
      }
    }
    return { items, todoAddedIds: [...todoAddedIds] };
  });

  app.get<{ Params: { intakeId: string } }>('/api/intake/:intakeId/raw', async (req, reply) => {
    const original = openStagedIntakeOriginal(req.params.intakeId);
    if (!original) return reply.code(404).send({ error: '原件已不在收件箱' });
    return sendIntakeOriginal(reply, original, true);
  });
  app.get<{ Params: { intakeId: string } }>('/api/intake/:intakeId/preview', async (req, reply) => {
    const original = openStagedIntakeOriginal(req.params.intakeId);
    if (!original) return reply.code(404).send({ error: '原件已不在收件箱' });
    return sendIntakeOriginal(reply, original);
  });

  app.post('/api/intake/analyze', async (req, reply) => {
    const uploadedFiles: Array<{ filename: string; mimetype: string; buffer: Buffer }> = [];
    let mode: 'auto' | 'manual' = 'auto';
    let manualCaseId = '';
    let forceMineru = false;

    const parts = req.parts();
    for await (const part of parts) {
      if (part.type === 'file') {
        const buffer = await part.toBuffer();
        uploadedFiles.push({
          filename: part.filename || `材料_${Date.now()}`,
          mimetype: part.mimetype || 'application/octet-stream',
          buffer
        });
      } else if (part.fieldname === 'mode') {
        mode = String(part.value) === 'manual' ? 'manual' : 'auto';
      } else if (part.fieldname === 'manualCaseId') {
        manualCaseId = String(part.value || '').trim();
      } else if (part.fieldname === 'forceMineru') {
        forceMineru = String(part.value) === 'true';
      }
    }

    if (uploadedFiles.length === 0) {
      return reply.code(400).send({ error: '请至少拖入或选择 1 份材料' });
    }

    const items = await analyzeIntakeFiles({
      files: uploadedFiles,
      mode,
      manualCaseId: manualCaseId || undefined,
      forceMineru
    });
    return { items };
  });

  app.post('/api/intake/commit', async (req, reply) => {
    const body = (req.body || {}) as { assignments?: IntakeCommitAssignment[] };
    if (!body.assignments || body.assignments.length === 0) {
      return reply.code(400).send({ error: '缺少待提交的归档分配清单' });
    }
    return commitIntakeAssignments(body.assignments, async input => {
      const match = bindings().find(b=>b.case_id===input.caseId);
      if (match) await addSharedNode(req,match,input);
      else createDeadline(input);
    });
  });

  app.post('/api/intake/guidance', async (req, reply) => {
    const body = (req.body || {}) as { message?: string; history?: unknown; intakeIds?: unknown };
    if (!body.message || !String(body.message).trim()) {
      return reply.code(400).send({ error: '请输入对收件箱 AI 的指导内容' });
    }
    return applyIntakeGuidance({
      message: String(body.message),
      history: Array.isArray(body.history) ? body.history : [],
      intakeIds: Array.isArray(body.intakeIds) ? body.intakeIds.map(String) : []
    });
  });

  app.post('/api/intake/sms', async (req, reply) => {
    const body = (req.body || {}) as { text?: string };
    if (!body.text || !String(body.text).trim()) {
      return reply.code(400).send({ error: '请粘贴法院短信或送达链接' });
    }
    return processSmsIntake(String(body.text), async (input) => {
      const match = bindings().find((b) => b.case_id === input.caseId);
      if (match) await addSharedNode(req, match, input);
      else createDeadline(input);
    });
  });

  // 未内部立项：文书可只登记“未立项待办”，原件继续留在收件箱暂存。
  app.post<{ Params: { intakeId: string } }>('/api/intake/:intakeId/todo', async (req) =>
    commitIntakeTodoOnly(req.params.intakeId));

  app.get('/api/standalone-todos', async () => ({ items: listStandaloneTodos('pending') }));

  app.get<{ Params: { id: string }; Querystring: { caseId?: string } }>('/api/standalone-todos/:id/document', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const todo = getStandaloneTodo(req.params.id);
    if (!todo?.sourceIntakeId) return reply.code(404).send({ error: '这条待办没有关联原件' });
    const staged = getStagedIntakeItem(todo.sourceIntakeId);
    if (staged) {
      return { kind: 'intake', fileName: staged.originalFileName, previewable: Boolean(intakePreviewMime(staged.originalFileName)),
        docType: staged.docType, caseNumber: staged.extractedCaseNumber, summary: staged.summary };
    }
    const item = findWechatCourtSource(todo);
    if (!item) return reply.code(404).send({ error: '未找到此待办关联的原件。若原件保存在其他设备，请在该设备打开或将原件重新加入收件箱。' });
    try {
      const archive = req.query.caseId ? recommendWechatCourtArchive(item, req.query.caseId) : undefined;
      return { kind: 'wechat', fileName: item.fileName, previewable: Boolean(intakePreviewMime(item.fileName)),
        docType: item.docType, caseNumber: item.caseNumber, summary: item.summary,
        matchedCaseId: item.archivedCaseId || item.matchedCaseId, archive };
    } catch (error) {
      return reply.code(400).send({ error: (error as Error).message });
    }
  });
  app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/api/standalone-todos/:id/original', async (req, reply) => {
    const todo = getStandaloneTodo(req.params.id);
    if (!todo?.sourceIntakeId) return reply.code(404).send({ error: '这条待办没有关联原件' });
    const staged = openStagedIntakeOriginal(todo.sourceIntakeId);
    if (staged) return sendIntakeOriginal(reply, staged, req.query.download === '1');
    const item = findWechatCourtSource(todo);
    if (!item) return reply.code(404).send({ error: '原件已不在本机暂存区' });
    const fd = fs.openSync(item.filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    return sendIntakeOriginal(reply, { fileName: item.fileName, stream: fs.createReadStream(item.filePath, { fd }) }, req.query.download === '1');
  });
  app.post<{ Params: { id: string }; Body: { caseId?: string; folderPath?: string } }>('/api/standalone-todos/:id/archive', async (req, reply) => {
    const todo = getStandaloneTodo(req.params.id);
    const { caseId, folderPath } = req.body || {};
    if (!todo) return reply.code(404).send({ error: '待办不存在' });
    if (typeof caseId !== 'string' || typeof folderPath !== 'string' || !caseId || !folderPath) {
      return reply.code(400).send({ error: '请选择案件并确认归档目录' });
    }
    try {
      return await archiveStandaloneWechatTodo(todo, caseId, folderPath, async input => {
        const match = bindings().find(binding => binding.case_id === input.caseId);
        if (match) await addSharedNode(req, match, input);
        else createDeadline(input);
      });
    } catch (error) {
      return reply.code(409).send({ error: (error as Error).message });
    }
  });

  app.post('/api/standalone-todos', async (req) => {
    const body = (req.body || {}) as Parameters<typeof createStandaloneTodo>[0];
    return { todo: createStandaloneTodo(body) };
  });

  // ─── Agent 高危操作审批中心：列表/批准/拒绝，仅工作台 UI 使用（不注册到任何 agent 工具面）
  app.get('/api/agent-approvals', async (req) => {
    const status = (req.query as { status?: string }).status;
    const allowed: AgentApprovalStatus[] = ['pending', 'approved', 'rejected', 'expired'];
    const filter = allowed.includes(status as AgentApprovalStatus) ? (status as AgentApprovalStatus) : undefined;
    return { approvals: listAgentApprovals(filter), pendingCount: countPendingAgentApprovals() };
  });
  app.post<{ Params: { id: string }; Body: { decidedBy?: string } }>('/api/agent-approvals/:id/approve', async (req) => {
    const row = getAgentApproval(req.params.id);
    const result = await approveAgentApproval(req.params.id, (req.body?.decidedBy || '律师').slice(0, 40));
    if (row?.session_key && ['delete_case_todos_logs', 'delete_case_log', 'delete_deadline'].includes(row.tool)) {
      caseEvents.emit('case_update', { caseId: row.session_key, type: 'todos_logs_updated' });
    }
    return { result };
  });
  app.post<{ Params: { id: string }; Body: { decidedBy?: string; reason?: string } }>('/api/agent-approvals/:id/reject', async (req) => {
    rejectAgentApproval(req.params.id, (req.body?.decidedBy || '律师').slice(0, 40), (req.body?.reason || '').slice(0, 200));
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/standalone-todos/:id/complete', async (req) => ({
    todo: completeStandaloneTodo(req.params.id)
  }));

  app.delete('/api/intake', async () => clearIntakeItems());

  app.delete<{ Params: { intakeId: string } }>('/api/intake/:intakeId', async (req) => {
    discardIntakeItem(req.params.intakeId);
    return { ok: true };
  });

  // Skills management (Built-in + Local ~/.claude/skills & ~/.agents/skills)
  app.get('/api/skills', async () => ({ skills: listPublicSkills() }));

  app.patch<{ Params: { skillId: string } }>('/api/skills/:skillId', async (req, reply) => {
    const skillId = req.params.skillId;
    if (isInternalSkillId(skillId)) {
      return reply.code(400).send({ error: `内置流程技能 ${skillId} 不支持禁用或通过此接口修改` });
    }
    const body = (req.body || {}) as { enabled?: boolean };
    setSkillOverride(skillId, Boolean(body.enabled));
    return { skills: listPublicSkills() };
  });

  // 刑事阅卷：精确 PDF 快照、只读预检、后台批次与续阅
  app.post('/api/cases/:caseId/criminal-review/preflight', handleCriminalReviewPreflight);
  app.post('/api/cases/:caseId/criminal-review/start', handleCriminalReviewStart);
  app.get('/api/cases/:caseId/criminal-review/status', handleCriminalReviewStatus);
  app.post('/api/cases/:caseId/criminal-review/cancel', handleCriminalReviewCancel);
  app.post('/api/cases/:caseId/criminal-review/resume', handleCriminalReviewResume);
  app.post('/api/cases/:caseId/criminal-review/abandon', handleCriminalReviewAbandon);
  app.post('/api/cases/:caseId/criminal-review/ocr', handleCriminalReviewOcr);

  // Chat Messages & Streaming Agent Turn (DeepSeek Harness + Legal MCP)
  app.get<{ Params: { caseId: string }; Querystring: { channel?: string } }>('/api/cases/:caseId/messages', async (req) => {
    const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    return { messages: listChatMessages(req.params.caseId, channel) };
  });

  app.delete<{ Params: { caseId: string }; Querystring: { channel?: string } }>('/api/cases/:caseId/messages', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    await closeCaseRuntime(req.params.caseId, '用户清空本案对话', { channel });
    clearChatMessages(req.params.caseId, channel);
    return { ok: true };
  });

  app.post<{ Params: { taskId: string } }>('/api/tasks/:taskId/cancel', async (req, reply) => {
    const transition = cancelAgentRun(req.params.taskId, { reason: '用户停止本次处理' });
    if (!transition.record) return reply.code(404).send({ error: '任务不存在或尚未开始运行' });
    return {
      ok: true,
      status: transition.record.status,
      message: transition.alreadyTerminal ? '任务已经结束' : '已请求停止，正在关闭办案引擎'
    };
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/chat', async (req, reply) => {
    const caseId = req.params.caseId;
    const caseRow = getCaseRow(caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });

    const body = (req.body || {}) as {
      message?: string;
      channel?: ChatMessageChannel;
      defaultAuthorId?: string | null;
      skillId?: string;
      referencedDocIds?: string[];
      externalReferences?: string[];
    };
    const userText = (body.message || '').trim();
    if (!userText) return reply.code(400).send({ error: '消息不能为空' });
    const channel: ChatMessageChannel = body.channel === 'todos_logs' ? 'todos_logs' : 'assistant';

    const userMsg: ChatMessageRecord = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      caseId,
      channel,
      role: 'user',
      skillId: body.skillId,
      content: userText,
      createdAt: new Date().toISOString()
    };
    insertChatMessage(userMsg);

    const existingPendingIds = channel === 'todos_logs'
      ? new Set(
          listAgentApprovals('pending')
            .filter((item) => item.session_key === caseId)
            .map((item) => item.id)
        )
      : new Set<string>();

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });
    const sendSse = (event: string, data: unknown) => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    let actualModelLabel = '未识别模型';
    try {
      actualModelLabel = describeActualModel(resolveChatModel());
    } catch (err) {
      actualModelLabel = err instanceof Error && err.message.includes('隐私模式')
        ? '已被隐私模式拦截'
        : '模型配置待完善';
    }
    const taskRun = createTaskRun({
      caseId,
      title: userText.slice(0, 80),
      skillId: body.skillId,
      inputSummary: userText.slice(0, 500),
      modelLabel: actualModelLabel
    });
    const disconnectController = new AbortController();
    reply.raw.once('close', () => {
      if (reply.raw.writableEnded) return;
      cancelAgentRun(taskRun.id, { reason: '处理连接已断开', code: 'AGENT_RUN_DISCONNECTED' });
      disconnectController.abort(new AgentRunControlError('AGENT_RUN_DISCONNECTED', '处理连接已断开'));
    });
    sendSse('start', { taskId: taskRun.id, caseId, channel });

    try {
      const address = app.server.address();
      const result = await runAgentTurn({
        taskId: taskRun.id,
        caseId,
        channel,
        defaultAuthorId: body.defaultAuthorId ?? null,
        requireDsh: true,
        apiBase: typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : undefined,
        signal: disconnectController.signal,
        userMessage: userText,
        skillId: body.skillId,
        referencedDocIds: body.referencedDocIds,
        externalReferences: body.externalReferences,
        callbacks: {
          onStatus: (message) => sendSse('status', { message }),
          onHeartbeat: (heartbeat) => sendSse('heartbeat', heartbeat),
          onTool: (tool) => sendSse('tool', tool),
          onDelta: (text) => sendSse('delta', { text })
        }
      });

      const pendingApprovals: ChatPendingApprovalSummary[] = [];
      if (channel === 'todos_logs') {
        const matchedApprovals = listAgentApprovals('pending').filter((item) => {
          if (item.session_key !== caseId) return false;
          if (!['delete_case_todos_logs', 'delete_case_log'].includes(item.tool)) return false;
          return !existingPendingIds.has(item.id) || (result.finalText || '').includes(item.id);
        });
        for (const item of matchedApprovals) {
          try {
            const args = JSON.parse(item.args_json) as {
              items?: ChatPendingApprovalSummary['items'];
              reason?: string;
            };
            const items = Array.isArray(args.items) ? args.items : [];
            pendingApprovals.push({
              approvalId: item.id,
              tool: item.tool,
              summary: args.reason || `共 ${items.length || 1} 项待删除`,
              items
            });
          } catch {
            pendingApprovals.push({
              approvalId: item.id,
              tool: item.tool,
              summary: '待确认删除本案待办或日志',
              items: []
            });
          }
        }
      }

      const assistantMsg: ChatMessageRecord = {
        id: `msg_${crypto.randomUUID().slice(0, 8)}`,
        caseId,
        channel,
        role: 'assistant',
        skillId: body.skillId,
        content: result.finalText || '（已完成处理）',
        metadata: {
          type: 'normal',
          toolTrace: result.toolTrace,
          engineUsed: result.engineUsed,
          modelLabel: result.modelLabel,
          ...(pendingApprovals.length ? { pendingApprovals } : {})
        },
        createdAt: new Date().toISOString()
      };
      insertChatMessage(assistantMsg);
      finishTaskRun(taskRun.id, 'done', { outputSummary: assistantMsg.content.slice(0, 1000) });
      sendSse('done', { message: assistantMsg, taskId: taskRun.id });
    } catch (err) {
      const controlError = getAgentRunControlError(err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (controlError?.terminalStatus === 'cancelled') {
        try { finishTaskRun(taskRun.id, 'cancelled', { errorMessage }); } catch { /* case may already be deleted */ }
        sendSse('cancelled', { taskId: taskRun.id, message: errorMessage || '已停止本次处理' });
      } else {
        try { finishTaskRun(taskRun.id, 'failed', { errorMessage }); } catch { /* case may already be deleted */ }
        sendSse('error', { error: errorMessage, taskId: taskRun.id });
      }
    } finally {
      reply.raw.end();
    }
  });

  async function writeCaseLogs<T>(reply: FastifyReply, action: () => T | Promise<T>) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof CaseLogError) {
        return reply.code(error.statusCode).send({
          error: error.message,
          ...(error.code ? { code: error.code } : {})
        });
      }
      throw error;
    }
  }
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/logs', async (req) => ({
    logs: listCaseLogs(req.params.caseId)
  }));
  app.post<{ Params: { caseId: string }; Body: Parameters<typeof addCaseLog>[1] }>('/api/cases/:caseId/logs', async (req, reply) =>
    writeCaseLogs(reply, () => {
      const log = addCaseLog(req.params.caseId, req.body);
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
      return log;
    }));
  app.patch<{ Params: { caseId: string; logId: string }; Body: CaseLogUpdateInput }>('/api/cases/:caseId/logs/:logId', async (req, reply) =>
    writeCaseLogs(reply, () => {
      const log = updateCaseLog(req.params.caseId, req.params.logId, req.body);
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
      return { log };
    }));
  app.delete<{ Params: { caseId: string; logId: string } }>('/api/cases/:caseId/logs/:logId', async (req, reply) => {
    const existing = getCaseLog(req.params.logId);
    if (!existing) return reply.code(404).send({ error: '未找到该工作日志' });
    if (existing.caseId !== req.params.caseId) {
      return reply.code(403).send({ code: 'CASE_SCOPE_VIOLATION', error: '禁止跨案删除其他案件的日志' });
    }
    const result = await withAgentApproval({
      tool: 'delete_case_log',
      sessionKind: 'mcp',
      sessionKey: req.params.caseId,
      args: { caseId: req.params.caseId, logId: req.params.logId },
      userDirect: req.headers['x-litigation-direct-user'] === '1'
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
        const result = convertDeadlineToLog(caseId, deadlineId, body, sharedDeadline);
        if (sharedDeadline && body.completeDeadline !== false && sharedDeadline.status === 'pending') {
          try {
            const updatedShared = await changeSharedNode(
              req,
              deadlineId,
              'result',
              { result: result.log.content },
              body.expectedUpdatedAt || sharedDeadline.updatedAt
            );
            result.deadline = updatedShared;
            result.completed = updatedShared.status === 'done';
          } catch {
            // 共享总控若受权限或版本限制未能同步办结，保留已落库的本地工作日志。
          }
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
      const result = applyCaseTodosLogsBatch(req.params.caseId, req.body?.operations || [], {
        defaultAuthorId: req.body?.defaultAuthorId ?? null
      });
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'todos_logs_updated' });
      return result;
    }));
  app.post<{ Params: { caseId: string }; Body: CaseTodosLogsDeleteInput }>(
    '/api/cases/:caseId/todos-logs/delete',
    async (req, reply) => {
      let summary: ReturnType<typeof validateAndBuildDeleteSummary>;
      try {
        summary = validateAndBuildDeleteSummary(req.params.caseId, req.body || {});
      } catch (error) {
        if (error instanceof CaseLogError) {
          return reply.code(error.statusCode).send({
            error: error.message,
            ...(error.code ? { code: error.code } : {})
          });
        }
        throw error;
      }
      try {
        const result = await withAgentApproval({
          tool: 'delete_case_todos_logs',
          sessionKind: 'mcp',
          sessionKey: req.params.caseId,
          args: {
            caseId: req.params.caseId,
            deadlineIds: summary.deadlineIds,
            logIds: summary.logIds,
            items: summary.items,
            reason: req.body?.reason
          },
          userDirect: req.headers['x-litigation-direct-user'] === '1'
        });
        caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'todos_logs_updated' });
        return result;
      } catch (error) {
        if (error instanceof AgentApprovalError && error.code === 'APPROVAL_REQUIRED') {
          return reply.code(409).send({
            code: error.code,
            approvalId: error.approvalId,
            risk: error.risk,
            error: error.message,
            items: summary.items
          });
        }
        throw error;
      }
    }
  );
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/logs/export', async (req, reply) => {
    const caseRow = getCaseRow(req.params.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    return writeCaseLogs(reply, async () => {
      const result = await exportCaseWorkLogs({
        caseId: req.params.caseId,
        caseName: caseRow.profile.caseName,
        rootPath: caseRow.rootPath
      });
      for (const document of [result.wordDocument, result.timelineDocument]) {
        if (document) caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created', docId: document.id });
      }
      return result;
    });
  });
  app.get('/api/case-logs/daily', async () => ({
    logs: listCaseLogs(undefined, localDateString()), pending: listPendingDailyCaseLogs()
  }));
  app.post<{ Body: Parameters<typeof recordDailyCaseLog>[0] }>('/api/case-logs/daily', async (req, reply) =>
    writeCaseLogs(reply, () => recordDailyCaseLog(req.body)));
  app.post<{ Body: Parameters<typeof assignDailyCaseLog>[0] }>('/api/case-logs/daily/assign', async (req, reply) =>
    writeCaseLogs(reply, () => assignDailyCaseLog(req.body)));

  // Team todos: local/private configuration + append-only shared item/event records
  async function teamTodoRoute(reply: FastifyReply, action: () => unknown | Promise<unknown>) {
    try {
      return await action();
    } catch (error) {
      const typed = error as Error & { statusCode?: number };
      const statusCode = typed.statusCode || 400;
      return reply.code(statusCode).send({
        error: typed.message || String(error),
        ...(statusCode === 409 ? { code: 'TEAM_TODO_CONFLICT' } : {})
      });
    }
  }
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

  // Matter workflow: deadlines, result closure, task runs and the global decision dashboard.
  app.get('/api/dashboard', async (req) => {
    try { return getDashboardData(await sharedNodes(req)); }
    catch (err) { return {...getDashboardData(),sharedWarning: String(err instanceof Error ? err.message : err)}; }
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
      const typed = err as Error & { statusCode?: number };
      return reply.code(typed.statusCode || 400).send({ error: typed.message || String(err) });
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

  app.post<{Params: {deadlineId: string}; Body:{date:string;time?:string;expected:string}}>('/api/deadlines/:deadlineId/reschedule', async (req) => {
    if (req.params.deadlineId.startsWith('shared-')) throw new Error('总控当前接口不支持修改节点日期，请在案件总控核对庭期');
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
      const error = err as Error & { statusCode?: number };
      return reply.code(error.statusCode || 400).send({
        error: error.message,
        ...(error.statusCode === 404 ? { code: 'DEADLINE_NOT_FOUND' } : {})
      });
    }
  };

  app.patch<{ Params: { deadlineId: string }; Body: DeadlineEditInput }>('/api/deadlines/:deadlineId/details', async (req, reply) => {
    return runDeadlineMutation(reply, async () => ({ deadline: req.params.deadlineId.startsWith('shared-')
      ? await editSharedDeadline(req, req.params.deadlineId, req.body)
      : editDeadline(req.params.deadlineId, req.body) }));
  });

  app.delete<{ Params: { deadlineId: string }; Body: { expectedUpdatedAt: string } }>('/api/deadlines/:deadlineId', async (req, reply) => {
    if (req.params.deadlineId.startsWith('shared-')) {
      return runDeadlineMutation(reply, async () => deleteSharedDeadline(req, req.params.deadlineId, req.body?.expectedUpdatedAt));
    }
    // 本地节点：agent 通道先过高危审批（审批错误由全局 setErrorHandler 映射为 409/403），
    // 其余错误沿用原 runDeadlineMutation 的状态码语义。
    try {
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

  app.post<{ Params: { deadlineId: string } }>('/api/deadlines/:deadlineId/complete', async (req, reply) => {
    const body = (req.body || {}) as { result?: string; next?: Omit<DeadlineInput, 'caseId'>; expectedUpdatedAt?: string };
    if (!body.expectedUpdatedAt) return reply.code(400).send({ error: '缺少节点版本 expectedUpdatedAt，请刷新后重试' });
    const noteText = typeof body.result === 'string' ? body.result : '';
    try {
      if (req.params.deadlineId.startsWith('shared-')) {
        try {
          const completed = await changeSharedNode(req, req.params.deadlineId, 'result', {
            result: noteText,
            next_date: body.next?.eventDate,
            next_notes: body.next?.title
          }, body.expectedUpdatedAt);
          return { completed };
        } catch (err) {
          if (!noteText.trim() && (err as { statusCode?: number }).statusCode !== 409) {
            const completed = await changeSharedNode(req, req.params.deadlineId, 'result', {
              result: '已办结', next_date: body.next?.eventDate, next_notes: body.next?.title
            }, body.expectedUpdatedAt);
            return { completed };
          }
          throw err;
        }
      }
      const result = completeDeadlineWithNext(req.params.deadlineId, noteText, body.next, body.expectedUpdatedAt);
      caseEvents.emit('case_update', { caseId: result.completed.caseId, type: 'deadline_completed', deadlineId: result.completed.id });
      return result;
    } catch (error) {
      const typed = error as Error & { statusCode?: number };
      return reply.code(typed.statusCode || 400).send({ error: typed.message });
    }
  });

  app.get<{ Querystring: { caseId?: string; limit?: string } }>('/api/tasks', async (req) => ({
    tasks: listTasks(req.query.caseId, Number(req.query.limit || 100))
  }));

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
          const closed = item.closed === true || isClosedCaseName(path.resolve(String(item.absPath || '')));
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
          }, { watch: false });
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

  // Serve built web frontend if present (single-port production mode)
  const webDist = process.env.WORKBENCH_WEB_DIST
    ? path.resolve(process.env.WORKBENCH_WEB_DIST)
    : path.join(WORKSPACE_ROOT, 'apps/web/dist');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      cacheControl: false,
      setHeaders: (res, filePath) => {
        // index.html 必须每次回源校验，避免浏览器启发式缓存旧前端导致「按钮点了没反应」；
        // 带内容哈希的 JS/CSS 资源可长缓存
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      }
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'API route not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  startIncrementalCaseScanner();
  startWechatChannel();
  return app;
}

async function startServer() {
  const releaseStartupLock = acquireStorageRootLock();
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    app = await createApp();
    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      try {
        await app!.close();
      } catch (err) {
        console.error('[shutdown] error closing app:', err);
      }
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    await app.listen({ port: runtimeConfig.port, host: '127.0.0.1' });
    console.log(
      `[连越律师工作台 Server] listening on http://127.0.0.1:${runtimeConfig.port} | storage=${runtimeConfig.caseStorageRoot} | engine=${runtimeConfig.agentEngine} | model=${runtimeConfig.chatModel}`
    );
  } catch (error) {
    if (app) await app.close().catch(() => undefined);
    else releaseStartupLock();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
