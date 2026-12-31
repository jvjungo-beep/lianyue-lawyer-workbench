import type { FastifyInstance, FastifyReply } from 'fastify';
import { MIME_BY_EXT, intakePreviewMime, sendIntakeOriginal } from './shared.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  INBOX_FOLDER_PATH,
  type ArchiveProposalItem,
  type CaseDocument,
  type ChatMessageRecord,
  type IntakeCommitStep,
  type IntakeGuidanceField,
  type IntakeGuidanceItemScope,
  type IntakeGuidanceRequest,
  type WechatChannelConfig,
  type WechatDeliveryExecuteResponse,
  type WechatDeliveryKind,
  type WechatDeliveryPreviewResponse
} from '@litigation/shared';
import {
  getArchiveBatchHistory,
  getCaseRow,
  getDb,
  getDocument,
  insertChatMessage,
  canUseChatThread,
  listChatMessages,
  saveDocumentPages,
  updateChatMessageMetadata,
  upsertDocument,
  withDocumentTransaction
} from '../db.js';
import {
  caseEvents,
  computeSha256,
  assertValidTargetFolder,
  deleteDocument,
  resolveSafeCasePath
} from '../caseManager.js';
import { bindings, addSharedNode } from '../sharedLedger.js';
import { parseDocumentForUse } from '../documentAccess.js';
import { findDuplicateDocumentOnDisk, getUniqueCaseFilePath, moveCaseDocumentSafely } from '../caseFiles.js';
import { classifyAndArchiveDocument } from '../archiveEngine.js';
import {
  analyzeIntakeFiles,
  applyIntakeGuidance,
  analyzeStagedIntakeFiles,
  clearIntakeItems,
  commitIntakeAssignments,
  commitIntakeTodoOnly,
  discardIntakeItem,
  getIntakeCommitOperation,
  getIntakeStagingSnapshot,
  getStagedIntakeItem,
  listPendingIntakeCommitOperations,
  listPendingIntakeCommitOperationsWithDiagnostics,
  listStagedIntakeItems,
  retryIntakeCommitStep,
  openStagedIntakeOriginal,
  processSmsIntake,
  stageIntakeText,
  type IntakeCommitAssignment
} from '../intakeEngine.js';
import {
  cancelStandaloneTodo,
  completeStandaloneTodo,
  createStandaloneTodo,
  getStandaloneTodo,
  listStandaloneTodos,
  rescheduleStandaloneTodo
} from '../standaloneTodoService.js';
import { findWechatCourtSource } from '../wechatChannel/courtSources.js';
import { archivePendingCourtIntakeFromWorkbench, archiveStandaloneWechatTodo, recommendWechatCourtArchive } from '../wechatChannel/courtArchive.js';
import { listWechatConversations } from '../wechatChannel/conversation.js';
import QRCode from 'qrcode';
import {
  getWechatStatus,
  requestWechatBind,
  submitWechatVerifyCode,
  testWechat,
  unbindWechat,
  updateWechatConfig
} from '../wechatChannel/service.js';
import {
  createWechatDeliveryPreview,
  executeWechatDelivery,
  findWechatDeliveryForFile,
  getAuthorizedWechatDeliveryByOperationId,
  previewWechatFile,
  saveWechatFileToCase,
  type SaveWechatFileResult
} from '../wechatChannel/fileDelivery.js';
import { createDeadline } from '../workflowService.js';
import { AgentApprovalError, withAgentApproval } from '../agentApprovals.js';

/** 模块 1：信息和材料入口（微信通道、单案上传与归档确认、跨案收件暂存、法院短信、未立项待办）。 */
export function registerIntakeRoutes(app: FastifyInstance): void {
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
  app.post('/api/wechat/test', async (req, reply) => {
    if (req.headers['x-litigation-direct-user'] !== '1') {
      return reply.code(403).send({ ok: false, message: '连通性测试消息只能由本机律师在界面触发' });
    }
    return testWechat();
  });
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
  // 回发一律「先预览、再确认」：计划固定收件人、来源会话、文件指纹与实际内容。
  app.post<{ Params: { id: string }; Body: { kind?: WechatDeliveryKind } }>(
    '/api/wechat/files/:id/delivery-preview',
    async (req, reply): Promise<WechatDeliveryPreviewResponse> => {
      const kind = req.body?.kind === 'original' ? 'original' : req.body?.kind === 'summary' ? 'summary' : null;
      if (!kind) {
        reply.code(400);
        return { ok: false, code: 'KIND_REQUIRED', message: '请选择要预览的回发内容（摘要或原件）' };
      }
      try {
        const result = await createWechatDeliveryPreview(req.params.id, kind);
        if (!result.ok) reply.code(409);
        return result;
      } catch (err) {
        reply.code(400);
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );
  const executeDelivery = async (
    id: string,
    kind: WechatDeliveryKind,
    body: { planId?: string; operationId?: string; confirmed?: boolean } | undefined,
    directUser: boolean,
    reply: { code: (status: number) => unknown }
  ): Promise<WechatDeliveryExecuteResponse> => {
    if (!directUser) {
      reply.code(403);
      return { ok: false, state: 'blocked', code: 'DIRECT_USER_REQUIRED', message: '回发必须由本机律师在界面确认，Agent 或远程调用不得执行' };
    }
    try {
      const result = await executeWechatDelivery(id, kind, body || {});
      if (result.state === 'blocked') reply.code(409);
      return result;
    } catch (err) {
      reply.code(400);
      return { ok: false, state: 'blocked', message: err instanceof Error ? err.message : String(err) };
    }
  };
  app.post<{ Params: { id: string }; Body: { planId?: string; operationId?: string; confirmed?: boolean } }>(
    '/api/wechat/files/:id/summary',
    async (req, reply) => executeDelivery(req.params.id, 'summary', req.body, req.headers['x-litigation-direct-user'] === '1', reply)
  );
  app.post<{ Params: { id: string }; Body: { planId?: string; operationId?: string; confirmed?: boolean } }>(
    '/api/wechat/files/:id/send',
    async (req, reply) => executeDelivery(req.params.id, 'original', req.body, req.headers['x-litigation-direct-user'] === '1', reply)
  );
  // 受权对象查询：页面重开/重开文件后按当前主体、绑定代次、原会话、fileId、kind 找回最近意图。
  app.get<{ Params: { id: string }; Querystring: { kind?: string } }>(
    '/api/wechat/files/:id/deliveries',
    async (req, reply) => {
      if (req.headers['x-litigation-direct-user'] !== '1') {
        return reply.code(403).send({ ok: false, code: 'DIRECT_USER_REQUIRED', message: '回发核对只能由本机律师在界面发起' });
      }
      const kind = req.query.kind === 'original' ? 'original' : req.query.kind === 'summary' ? 'summary' : null;
      if (!kind) return reply.code(400).send({ ok: false, code: 'KIND_REQUIRED', message: '请选择要核对的内容（摘要或原件）' });
      try {
        const result = findWechatDeliveryForFile(req.params.id, kind);
        if (!result.ok) reply.code(result.code === 'DELIVERY_LEDGER_UNREADABLE' ? 503 : 409);
        return result;
      } catch (err) {
        return reply.code(503).send({
          ok: false,
          code: 'DELIVERY_LEDGER_UNREADABLE',
          error: err instanceof Error ? err.message : '微信回发台账不可读',
          message: err instanceof Error ? err.message : '微信回发台账不可读'
        });
      }
    }
  );
  // 按原操作号只核对回执，不触发任何发送；换绑/错对象/来源不明不返回正文。
  app.get<{ Params: { operationId: string } }>('/api/wechat/deliveries/:operationId', async (req, reply) => {
    if (req.headers['x-litigation-direct-user'] !== '1') {
      return reply.code(403).send({ ok: false, code: 'DIRECT_USER_REQUIRED', message: '回发核对只能由本机律师在界面发起' });
    }
    const result = getAuthorizedWechatDeliveryByOperationId(req.params.operationId);
    if (!result.ok) {
      reply.code(result.code === 'DELIVERY_LEDGER_UNREADABLE' ? 503 : result.code === 'NOT_FOUND' ? 404 : 409);
      return { ok: false, code: result.code, message: result.message, error: result.message };
    }
    return { plan: result.plan };
  });
  app.post<{ Params: { batchId: string }; Body: { caseId?: string } }>(
    '/api/wechat/court-intakes/:batchId/archive',
    async (req, reply) => {
      if (req.headers['x-litigation-direct-user'] !== '1') {
        return reply.code(403).send({ ok: false, message: '法院文书归档确认只能由本机律师在工作台操作' });
      }
      const result = await archivePendingCourtIntakeFromWorkbench({
        batchId: req.params.batchId,
        caseId: req.body?.caseId
      });
      if (!result.ok) reply.code(409);
      return result;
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
    let threadId = 'default';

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
      } else if (part.fieldname === 'threadId') {
        threadId = String(part.value || '').trim() || 'default';
      }
    }

    if (uploadedFiles.length === 0) {
      return reply.code(400).send({ error: '未收到上传文件' });
    }
    if (!canUseChatThread(caseId, 'assistant', threadId)) {
      return reply.code(400).send({ error: '对话线程不存在或不属于当前案件' });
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
        pageCount: 0,
        parseStatus: 'parsing',
        isArchived: false,
        needsReview: true,
        createdAt: now,
        updatedAt: now
      };
      upsertDocument(initialDoc);

      try {
        const parseParams = {
          absPath,
          fileName: file.filename,
          ext,
          mimeType: initialDoc.mimeType,
          cacheDir,
          onProgress: (message: string) => {
            caseEvents.emit('case_update', {
              caseId,
              type: 'parse_progress',
              docId,
              fileName: file.filename,
              message
            });
          }
        };
        // C1 显式策略：multipart 显式 forceMineru=true 才走 OCR，否则本地登记策略。
        const parsed = forceMineru
          ? await parseDocumentForUse('ocr', { ...parseParams, forceMineru: true })
          : await parseDocumentForUse('register', parseParams);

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
          pageCount: 0,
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
      threadId,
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


  // Global Cross-Case Intake: Upload -> Parse -> Match Case Number & Parties -> Commit to Target Cases
  app.get('/api/intake/staged', async (_req, reply) => {
    try {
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
      return { items, todoAddedIds: [...todoAddedIds], snapshot: getIntakeStagingSnapshot() };
    } catch (error) {
      const typed = error as Error & { statusCode?: number; code?: string };
      return reply.code(typed.statusCode || 500).send({
        error: typed.message,
        ...(typed.code ? { code: typed.code } : {})
      });
    }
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

  // 粘贴材料先存本机：只落盘原文并回读校验，不触发模型、OCR、自动归档或创建日志。
  app.post<{ Body: { text?: string; operationId?: string; sourceName?: string } }>(
    '/api/intake/stage',
    async (req, reply) => {
      const body = (req.body || {}) as { text?: string; operationId?: string; sourceName?: string };
      if (typeof body.text !== 'string' || body.text.length === 0) {
        return reply.code(400).send({ error: '请先粘贴需要收件的材料原文' });
      }
      try {
        return stageIntakeText({
          text: body.text,
          operationId: body.operationId,
          sourceName: body.sourceName
        });
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode || 500;
        return reply.code(status).send({
          error: error instanceof Error ? error.message : String(error),
          ...((error as { code?: string }).code ? { code: (error as { code?: string }).code } : {})
        });
      }
    }
  );

  app.post('/api/intake/analyze', async (req, reply) => {
    // 已暂存材料按 ID 分析：复用同一份原件，不再上传；保留原 multipart 上传入口。
    if (String(req.headers['content-type'] || '').includes('application/json')) {
      const body = (req.body || {}) as {
        intakeId?: string;
        intakeIds?: string[];
        mode?: string;
        manualCaseId?: string;
        forceMineru?: boolean;
      };
      const ids = [
        ...(Array.isArray(body.intakeIds) ? body.intakeIds.map(String) : []),
        ...(body.intakeId ? [String(body.intakeId)] : [])
      ].filter(Boolean);
      if (ids.length === 0) {
        return reply.code(400).send({ error: '请指定要分析的暂存材料编号' });
      }
      const items = await analyzeStagedIntakeFiles(ids, {
        mode: body.mode === 'manual' ? 'manual' : 'auto',
        manualCaseId: body.manualCaseId?.trim() || undefined,
        forceMineru: body.forceMineru === true
      });
      return { items };
    }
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

  // 需补办的归档回执：关闭重开后仍可逐项补办或核对，未决不回退为整体失败。
  app.get('/api/intake/operations/pending', async (_req, reply) => {
    try { return listPendingIntakeCommitOperationsWithDiagnostics(); }
    catch (error) {
      return reply.code(503).send({ code: 'INTAKE_PENDING_UNAVAILABLE', error: error instanceof Error ? error.message : String(error) });
    }
  });

  // 单步补办：仅按原 docId 与冻结计划重做确认未生效的一步；共享总控结果不明只提供核对。
  app.post<{ Params: { operationId: string; stepId: string } }>(
    '/api/intake/operations/:operationId/steps/:stepId/retry',
    async (req, reply) => {
      const record = getIntakeCommitOperation(req.params.operationId);
      if (!record) return reply.code(404).send({ error: '没有找到该归档操作号的记录' });
      const step = record.steps.find((item) => item.stepId === req.params.stepId);
      if (!step) return reply.code(404).send({ error: '没有找到该步骤的冻结计划' });
      const sharedBinding = bindings().find((b) => b.case_id === record.caseId);
      const terminal: IntakeCommitStep['state'][] = ['committed', 'reused', 'already_exists', 'not_selected', 'not_applicable'];
      // 共享总控只阻断“提醒写入总控”的未知/失败步骤；文件只读核验恢复与终态回查不涉及远端写入。
      if (sharedBinding && step.kind !== 'file' && !terminal.includes(step.state)) {
        return reply.send({
          ok: false,
          operationId: req.params.operationId,
          stepId: req.params.stepId,
          state: 'needs_review',
          steps: record.steps,
          message: '该案件使用共享总控；总控写入结果不明时仅提供核对，未重复写入，请人工核对'
        });
      }
      const outcome = await retryIntakeCommitStep(
        req.params.operationId,
        req.params.stepId,
        async (input) => {
          const match = bindings().find((binding) => binding.case_id === input.caseId);
          if (match) await addSharedNode(req, match, input);
          else createDeadline(input);
        }
      );
      if (!outcome) return reply.code(404).send({ error: '没有找到该步骤的冻结计划' });
      return outcome;
    }
  );

  app.post('/api/intake/guidance', async (req, reply) => {
    const body = (req.body || {}) as Partial<IntakeGuidanceRequest> & { message?: string; history?: unknown; intakeIds?: unknown };
    if (!body.message || !String(body.message).trim()) {
      return reply.code(400).send({ error: '请输入对收件箱 AI 的指导内容' });
    }
    const payload: IntakeGuidanceRequest = {
      message: String(body.message),
      history: (Array.isArray(body.history) ? body.history : []) as IntakeGuidanceRequest['history'],
      intakeIds: Array.isArray(body.intakeIds) ? body.intakeIds.map(String) : [],
      ...(Array.isArray(body.allowedFields) ? { allowedFields: body.allowedFields as IntakeGuidanceField[] } : {}),
      ...(Array.isArray(body.lockedFields) ? { lockedFields: body.lockedFields as IntakeGuidanceField[] } : {}),
      ...(Array.isArray(body.items) ? { items: body.items as IntakeGuidanceItemScope[] } : {})
    };
    return applyIntakeGuidance(payload);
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


  const runStandaloneMutation = async (reply: FastifyReply, action: () => unknown) => {
    try {
      return await action();
    } catch (error) {
      const typed = error as Error & { statusCode?: number };
      return reply.code(typed.statusCode || 400).send({ error: typed.message });
    }
  };

  app.post<{ Params: { id: string }; Body: { expectedUpdatedAt?: string } }>(
    '/api/standalone-todos/:id/complete',
    async (req, reply) => runStandaloneMutation(reply, () => ({
      todo: completeStandaloneTodo(req.params.id, req.body?.expectedUpdatedAt || '')
    }))
  );

  app.patch<{ Params: { id: string }; Body: { eventDate?: string; expectedUpdatedAt?: string } }>(
    '/api/standalone-todos/:id',
    async (req, reply) => runStandaloneMutation(reply, () => ({
      todo: rescheduleStandaloneTodo(req.params.id, req.body?.eventDate || '', req.body?.expectedUpdatedAt || '')
    }))
  );

  app.delete<{ Params: { id: string }; Body: { expectedUpdatedAt?: string } }>(
    '/api/standalone-todos/:id',
    async (req, reply) => {
      try {
        return await withAgentApproval({
          tool: 'delete_standalone_todo',
          sessionKind: 'mcp',
          args: { id: req.params.id, expectedUpdatedAt: req.body?.expectedUpdatedAt || '' },
          userDirect: req.headers['x-litigation-direct-user'] === '1'
        });
      } catch (error) {
        if (error instanceof AgentApprovalError) throw error;
        const typed = error as Error & { statusCode?: number };
        return reply.code(typed.statusCode || 400).send({ error: typed.message });
      }
    }
  );

  app.delete<{ Querystring: { confirmed?: string }; Body: { snapshotToken?: string; items?: Array<{ intakeId?: string; version?: string }> } }>(
    '/api/intake',
    async (req, reply) => {
      if (req.query?.confirmed !== 'true') {
        return reply.code(409).send({ error: '清空收件箱暂存需要本人二次确认', code: 'CONFIRMATION_REQUIRED' });
      }
      try {
        return clearIntakeItems(req.body || {});
      } catch (error) {
        const typed = error as Error & { statusCode?: number; code?: string; snapshot?: unknown };
        return reply.code(typed.statusCode || 400).send({
          error: typed.message,
          ...(typed.code ? { code: typed.code } : {}),
          ...(typed.snapshot ? { snapshot: typed.snapshot } : {})
        });
      }
    }
  );

  app.delete<{ Params: { intakeId: string }; Querystring: { confirmed?: string }; Body: { expectedVersion?: string } }>(
    '/api/intake/:intakeId',
    async (req, reply) => {
      if (req.query?.confirmed !== 'true') {
        return reply.code(409).send({ error: '移除暂存材料需要本人二次确认', code: 'CONFIRMATION_REQUIRED' });
      }
      try {
        const result = discardIntakeItem(req.params.intakeId, {
          expectedVersion: req.body?.expectedVersion,
          requireVersion: true
        });
        return { ok: true, intakeId: req.params.intakeId, snapshot: result.snapshot };
      } catch (error) {
        const typed = error as Error & { statusCode?: number; code?: string; snapshot?: unknown; governance?: unknown };
        return reply.code(typed.statusCode || 400).send({
          error: typed.message,
          ...(typed.code ? { code: typed.code } : {}),
          ...(typed.snapshot ? { snapshot: typed.snapshot } : {}),
          ...(typed.governance ? { governance: typed.governance } : {})
        });
      }
    }
  );

}
