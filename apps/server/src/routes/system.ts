import type { FastifyInstance } from 'fastify';
import { MIME_BY_EXT } from './shared.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  LITIGATION_TEMPLATES,
  QWEN_REASONING_EFFORTS,
  type CaseDocument,
  type ChatMessageChannel,
  type QwenReasoningEffort,
  type AgentApprovalItem
} from '@litigation/shared';
import {
  expandHome,
  getPublicSettings,
  runtimeConfig,
  updateRuntimeSettings
} from '../config.js';
import {
  clearChatMessages,
  createChatThread,
  deleteChatThread,
  canUseChatThread,
  getCaseRow,
  getDocument,
  getDocumentPages,
  getDb,
  listDocuments,
  renameChatThread,
  saveDocumentPages,
  searchEvidence,
  setSkillOverride,
  updateSinglePageText,
  upsertDocument,
  withDocumentTransaction
} from '../db.js';
import {
  caseEvents,
  openFileInLocalApp,
  resolveSafeCasePath,
  watchCaseDirectory
} from '../caseManager.js';
import { startIncrementalCaseScanner, stopIncrementalCaseScanner } from '../incrementalCaseScanner.js';
import { startAutoCaseReconcile, stopAutoCaseReconcile } from '../modules/caseManagement/autoReconcileService.js';
import { ensureDocxPreviewFile } from '../docParser.js';
import { parseDocumentForUse } from '../documentAccess.js';
import {
  createCaseSubfolder,
  listCaseFileTree,
  moveCaseDocumentSafely,
  openCaseFileLocally,
  openSafeCaseReadStream
} from '../caseFiles.js';
import { getLedgerStatus, initializeLedger } from '../ledgerService.js';
import { readWordContent, registerCaseFile, saveWordContent } from '../wordEditor.js';
import { readTextContent, saveTextContent } from '../textEditor.js';
import { saveSuperDocFile, serveSuperDocFile } from '../superdocEditor.js';
import { testMineruConnection } from '../mineruClient.js';
import { isInternalSkillId, listPublicSkills } from '../skillLoader.js';
import { closeCaseRuntime } from '../dshBridge.js';
import { cancelAgentRun } from '../agentRunRegistry.js';
import { isCaseVisible, visibleMessages, visibleThreads } from '../modules/system/taskAccess.js';
import { findBusyThreadTask, getChatTaskProgress, reportCancelling, startChatRun, subscribeChatRun } from '../modules/system/chatRunService.js';
import { privateScopeForRequest } from '../modules/system/privateScope.js';
import { getPrivateDraft, listActivePrivateDraftSummaries, putPrivateDraft, settlePrivateDraft } from '../modules/system/privateDrafts.js';
import { getTaskOverview, markTaskSeen } from '../modules/system/taskOverview.js';
import { claimApprovalTargetExecution, completeApprovalTargetExecution, getApprovalTargetReview } from '../modules/system/approvalTargets.js';
import {
  approveAgentApproval,
  countPendingAgentApprovals,
  executeApprovedAgentApproval,
  getAgentApproval,
  listAgentApprovals,
  rejectAgentApproval,
  withAgentApproval,
  type AgentApprovalStatus
} from '../agentApprovals.js';
import { findTaskRunByOperationId, isTaskVisibleInScope, listTaskCenterRecords } from '../workflowService.js';

/** Layer 0：系统健康、台账、设置、模板、通用文件/预览/编辑、审批中心、技能与 AI 对话路由。 */
export function registerSystemRoutes(app: FastifyInstance): void {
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
    await stopAutoCaseReconcile();
    try {
      return await initializeLedger(req.body?.rootPath);
    } finally {
      startIncrementalCaseScanner();
      startAutoCaseReconcile();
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

  app.post('/api/settings/test-mineru', async (req) => {
    const body = (req.body || {}) as { mineruApiKey?: unknown };
    return testMineruConnection(typeof body.mineruApiKey === 'string' ? body.mineruApiKey : undefined);
  });

  app.get('/api/templates', async () => ({ templates: LITIGATION_TEMPLATES }));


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
    const parsed = await parseDocumentForUse('reparsePreview', {
      absPath,
      fileName: doc.fileName,
      ext: doc.ext,
      mimeType: doc.mimeType,
      cacheDir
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


  // ─── Agent 高危操作审批中心：列表/批准/拒绝，仅工作台 UI 使用（不注册到任何 agent 工具面）
  app.get('/api/agent-approvals', async (req) => {
    const status = (req.query as { status?: string }).status;
    const allowed: AgentApprovalStatus[] = ['pending', 'approved', 'rejected', 'expired'];
    const filter = allowed.includes(status as AgentApprovalStatus) ? (status as AgentApprovalStatus) : undefined;
    const approvals = listAgentApprovals(filter).map((item) => {
      const target = getDb().prepare('SELECT execution_state FROM ux_approval_targets WHERE approval_id=?').get(item.id) as { execution_state?: AgentApprovalItem['executionState'] } | undefined;
      const executionState = target?.execution_state || 'unclaimed';
      return {
        ...item, executionState, canReview: Boolean(target),
        canApprove: item.status === 'pending' && Boolean(target) && executionState === 'unclaimed',
        ...(target ? {} : { blockedReason: '旧审批缺少可信对象快照，只能拒绝或人工核查' })
      };
    });
    return { approvals, pendingCount: countPendingAgentApprovals() };
  });
  app.get<{ Params: { id: string } }>('/api/agent-approvals/:id', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    try {
      const review = getApprovalTargetReview(req.params.id, scope.scopeId);
      return { approval: review.approval, targets: review.targets, targetDigest: review.targetDigest,
        canApprove: review.canApprove, blockedReason: review.blockedReason,
        confirmationToken: review.confirmationToken, expiresAt: review.expiresAt };
    } catch (error) {
      return reply.code((error as { statusCode?: number }).statusCode || 500).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: { decidedBy?: string; confirmed?: boolean; targetDigest?: string; confirmationToken?: string } }>('/api/agent-approvals/:id/approve', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    try {
      if (req.body?.confirmed !== true || !req.body.targetDigest || !req.body.confirmationToken) {
        return reply.code(409).send({ code: 'CONFIRMATION_REQUIRED', error: '请先逐项核对对象并确认' });
      }
      const decidedBy = (req.body?.decidedBy || '律师').slice(0, 40);
      claimApprovalTargetExecution(req.params.id, scope.scopeId, req.body.targetDigest, req.body.confirmationToken, decidedBy);
      const row = getAgentApproval(req.params.id);
      let result: unknown;
      try {
        result = await executeApprovedAgentApproval(req.params.id);
      } catch (error) {
        completeApprovalTargetExecution(req.params.id, 'unknown', 'EXECUTION_RESULT_UNKNOWN');
        throw error;
      }
      completeApprovalTargetExecution(req.params.id, 'committed');
      if (row?.session_key && ['delete_case_todos_logs', 'delete_case_log', 'delete_deadline'].includes(row.tool)) {
        try { caseEvents.emit('case_update', { caseId: row.session_key, type: 'todos_logs_updated' }); } catch { /* 通知失败不改写已提交回执 */ }
      }
      return { result, executionState: 'committed' };
    } catch (error) {
      const typed = error as { statusCode?: number; code?: string };
      const status = typed.statusCode || (typed.code && typed.code.startsWith('APPROVAL_') ? 409 : 500);
      return reply.code(status).send({
        code: typed.code || 'APPROVAL_RESULT_UNKNOWN', error: error instanceof Error ? error.message : String(error)
      });
    }
  });
  app.post<{ Params: { id: string }; Body: { decidedBy?: string; reason?: string } }>('/api/agent-approvals/:id/reject', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    try {
      rejectAgentApproval(req.params.id, (req.body?.decidedBy || '律师').slice(0, 40), (req.body?.reason || '').slice(0, 200));
      return { ok: true };
    } catch (error) {
      const typed = error as { statusCode?: number; code?: string };
      return reply.code(typed.statusCode || (typed.code && typed.code.startsWith('APPROVAL_') ? 409 : 500)).send({
        code: typed.code || 'APPROVAL_REJECTED', error: error instanceof Error ? error.message : String(error)
      });
    }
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


  const busyResponse = (req: Parameters<typeof privateScopeForRequest>[0], taskId: string) => ({
    code: 'THREAD_BUSY', error: '任务运行或停止中，暂不能删除或清空原会话',
    ...(isTaskVisibleInScope(taskId, privateScopeForRequest(req)?.scopeId) ? { taskId } : {})
  });
  // Chat Threads & Messages & Streaming Agent Turn (DeepSeek Harness + Legal MCP)
  app.get<{ Params: { caseId: string }; Querystring: { channel?: string } }>('/api/cases/:caseId/chat/threads', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    if (!isCaseVisible(req.params.caseId)) return reply.code(404).send({ error: '案件不可用' });
    reply.header('Cache-Control', 'no-store');
    return { threads: visibleThreads(req.params.caseId, channel, privateScopeForRequest(req)?.scopeId) };
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/chat/threads', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const body = (req.body || {}) as { channel?: ChatMessageChannel; title?: string };
    const channel: ChatMessageChannel = body.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    const thread = createChatThread(req.params.caseId, channel, body.title);
    return { thread };
  });

  app.patch<{ Params: { caseId: string; threadId: string } }>('/api/cases/:caseId/chat/threads/:threadId', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const body = (req.body || {}) as { channel?: ChatMessageChannel; title?: string };
    const channel: ChatMessageChannel = body.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    const title = (body.title || '').trim();
    if (!title) return reply.code(400).send({ error: '对话标题不能为空' });
    const updated = renameChatThread(req.params.caseId, channel, req.params.threadId, title);
    if (!updated) return reply.code(404).send({ error: '对话不存在或不属于当前案件' });
    return { thread: updated };
  });

  app.delete<{ Params: { caseId: string; threadId: string }; Querystring: { channel?: string } }>(
    '/api/cases/:caseId/chat/threads/:threadId',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
      const busy = findBusyThreadTask(req.params.caseId, channel, req.params.threadId);
      if (busy) return reply.code(409).send(busyResponse(req, busy.id));
      await closeCaseRuntime(req.params.caseId, '用户删除本案对话线程', { channel });
      const afterClose = findBusyThreadTask(req.params.caseId, channel, req.params.threadId);
      if (afterClose) return reply.code(409).send(busyResponse(req, afterClose.id));
      const ok = deleteChatThread(req.params.caseId, channel, req.params.threadId);
      if (!ok) return reply.code(404).send({ error: '对话不存在或不属于当前案件' });
      return { ok: true };
    }
  );

  app.get<{ Params: { caseId: string }; Querystring: { channel?: string; threadId?: string } }>('/api/cases/:caseId/messages', async (req, reply) => {
    const channel = req.query.channel || 'assistant';
    if (!['assistant', 'todos_logs'].includes(channel) || (req.query.threadId !== undefined && typeof req.query.threadId !== 'string')) {
      return reply.code(400).send({ error: '会话参数无效' });
    }
    const threadId = req.query.threadId?.trim() || 'default';
    if (!isCaseVisible(req.params.caseId) || !canUseChatThread(req.params.caseId, channel as ChatMessageChannel, threadId)) {
      return reply.code(404).send({ code: 'THREAD_NOT_FOUND', error: '原会话已删除或不可用' });
    }
    reply.header('Cache-Control', 'no-store');
    return { messages: visibleMessages(req.params.caseId, channel as ChatMessageChannel, threadId, privateScopeForRequest(req)?.scopeId) };
  });

  app.delete<{ Params: { caseId: string }; Querystring: { channel?: string; threadId?: string } }>('/api/cases/:caseId/messages', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    const threadId = req.query?.threadId?.trim() || undefined;
    const busy = findBusyThreadTask(req.params.caseId, channel, threadId);
    if (busy) return reply.code(409).send(busyResponse(req, busy.id));
    await closeCaseRuntime(req.params.caseId, '用户清空本案对话', { channel });
    const afterClose = findBusyThreadTask(req.params.caseId, channel, threadId);
    if (afterClose) return reply.code(409).send(busyResponse(req, afterClose.id));
    clearChatMessages(req.params.caseId, channel, threadId);
    return { ok: true };
  });

  app.get('/api/workbench/drafts', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    const query = req.query as { kind?: string; subjectKey?: string };
    return { items: listActivePrivateDraftSummaries(scope.scopeId, query) };
  });
  app.get<{ Params: { draftId: string } }>('/api/workbench/drafts/:draftId', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    const draft = getPrivateDraft(scope.scopeId, req.params.draftId);
    if (!draft) return reply.code(404).send({ code: 'DRAFT_NOT_FOUND', error: '草稿不存在或不可见' });
    return { draft };
  });
  app.put<{ Params: { draftId: string } }>('/api/workbench/drafts/:draftId', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    try {
      const body = req.body as Omit<Parameters<typeof putPrivateDraft>[0], 'scopeId' | 'draftId'>;
      const draft = putPrivateDraft({ ...body, scopeId: scope.scopeId, draftId: req.params.draftId });
      return { draft };
    } catch (error) {
      const typed = error as { statusCode?: number; code?: string };
      return reply.code(typed.statusCode || 500).send({ code: typed.code, error: error instanceof Error ? error.message : String(error) });
    }
  });
  app.post<{ Params: { draftId: string } }>('/api/workbench/drafts/:draftId/settle', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    try {
      const body = req.body as Omit<Parameters<typeof settlePrivateDraft>[0], 'scopeId' | 'draftId'>;
      return settlePrivateDraft({ ...body, scopeId: scope.scopeId, draftId: req.params.draftId });
    } catch (error) {
      const typed = error as { statusCode?: number; code?: string };
      return reply.code(typed.statusCode || 500).send({ code: typed.code, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/tasks/overview', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    const query = req.query as { bucket?: 'active' | 'pendingApprovals' | 'unseenDone' | 'failed' | 'all'; cursor?: string; limit?: string };
    reply.header('Cache-Control', 'no-store');
    return getTaskOverview({ scopeId: scope.scopeId, bucket: query.bucket, cursor: query.cursor, limit: Number(query.limit || 50) });
  });
  app.post<{ Params: { taskId: string }; Body: { revision: number; assistantMessageId?: string } }>('/api/tasks/:taskId/seen', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    if (!Number.isSafeInteger(req.body?.revision)) return reply.code(400).send({ code: 'INVALID_REVISION', error: '请提供结果版本' });
    try { return markTaskSeen(scope.scopeId, req.params.taskId, req.body.revision, req.body.assistantMessageId); }
    catch (error) {
      const typed = error as { statusCode?: number; code?: string };
      return reply.code(typed.statusCode || 500).send({ code: typed.code, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Params: { taskId: string } }>('/api/tasks/:taskId/progress', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    const progress = getChatTaskProgress(req.params.taskId, scope.scopeId);
    if (!progress) return reply.code(404).send({ code: 'TASK_NOT_FOUND', error: '任务不存在或不可用' });
    return progress;
  });

  app.post<{ Params: { taskId: string } }>('/api/tasks/:taskId/cancel', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    const progress = getChatTaskProgress(req.params.taskId, scope.scopeId);
    if (!progress) return reply.code(404).send({ code: 'TASK_NOT_FOUND', error: '任务不存在或不可用' });
    if (!['running', 'queued'].includes(progress.task.status)) {
      return { ok: true, status: progress.task.status, message: '任务已有持久状态，未重复停止' };
    }
    const transition = cancelAgentRun(req.params.taskId, { reason: '用户停止本次处理' });
    if (!transition.record || transition.alreadyTerminal) {
      return { ok: false, status: progress.task.status, message: '正在核实结果，请查询原任务' };
    }
    if (transition.changed) reportCancelling(req.params.taskId);
    return { ok: true, status: transition.record.status, message: '停止请求已发送，正在核实最终状态' };
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/chat', async (req, reply) => {
    const caseId = req.params.caseId;
    const body = (req.body || {}) as {
      message?: string;
      channel?: ChatMessageChannel;
      threadId?: string;
      originTab?: string;
      defaultAuthorId?: string | null;
      skillId?: string;
      referencedDocIds?: string[];
      externalReferences?: string[];
      reasoningEffort?: QwenReasoningEffort;
      draftId?: string;
      draftRevision?: number;
      operationId?: string;
    };
    const channel: ChatMessageChannel = body.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    if ((body.operationId !== undefined && (typeof body.operationId !== 'string' || !body.operationId.trim())) ||
        (body.threadId !== undefined && typeof body.threadId !== 'string') ||
        (body.channel !== undefined && body.channel !== channel) ||
        (body.originTab !== undefined && !['assistant','todos','logs'].includes(body.originTab))) {
      return reply.code(400).send({ error: '会话参数无效' });
    }
    const operationId = body.operationId?.trim() || `chat:${crypto.randomUUID()}`;
    const address = app.server.address();
    let started: ReturnType<typeof startChatRun>;
    try {
      started = startChatRun({
        caseId, message: body.message || '', channel, threadId: body.threadId?.trim() || 'default',
        originTab: body.originTab || (channel === 'assistant' ? 'assistant' : undefined), operationId, defaultAuthorId: body.defaultAuthorId,
        skillId: body.skillId, referencedDocIds: body.referencedDocIds, externalReferences: body.externalReferences,
        reasoningEffort: QWEN_REASONING_EFFORTS.includes(body.reasoningEffort as QwenReasoningEffort) ? body.reasoningEffort : undefined,
        draftId: body.draftId, draftRevision: body.draftRevision,
        apiBase: typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : undefined,
        scopeId: privateScopeForRequest(req)?.scopeId
      });
    } catch (error) {
      const typed = error as { statusCode?: number; code?: string; taskId?: string; status?: string; field?: string };
      return reply.code(typed.statusCode || 500).send({
        error: error instanceof Error ? error.message : String(error), code: typed.code,
        ...(typed.field ? { field: typed.field } : {}),
        ...(typed.taskId ? { taskId: typed.taskId, status: typed.status } : {})
      });
    }
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive'
    });
    const sendSse = (event: string, data: unknown) => {
      if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    sendSse('start', {
      taskId: started.taskRun.id, operationId, caseId, channel, threadId: body.threadId?.trim() || 'default',
      originTab: body.originTab || (channel === 'assistant' ? 'assistant' : undefined), startedAt: started.taskRun.createdAt, revision: 1
    });
    const unsubscribe = subscribeChatRun(started.taskRun.id, ({ event, data }) => {
      sendSse(event, data);
      if (event === 'done' || event === 'cancelled' || event === 'error') reply.raw.end();
    });
    reply.raw.once('close', unsubscribe);
  });


  app.get<{ Querystring: { caseId?: string; limit?: string; sinceSeq?: string } }>('/api/tasks', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const scopeId = privateScopeForRequest(req)?.scopeId;
    const since = req.query.sinceSeq === undefined ? undefined : Number(req.query.sinceSeq);
    if (since !== undefined && (!Number.isSafeInteger(since) || since < 0)) {
      return reply.code(400).send({ code: 'INVALID_CURSOR', error: '任务序号无效' });
    }
    const tasks = listTaskCenterRecords(req.query.caseId, Number(req.query.limit || 100), since, scopeId);
    return { tasks, serverSeq: Math.max(since || 0, ...tasks.map(task => task.eventSeq || 0)) };
  });
  app.get<{ Params: { operationId: string }; Querystring: { caseId?: string } }>('/api/tasks/by-operation/:operationId', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const scopeId = privateScopeForRequest(req)?.scopeId;
    return { task: findTaskRunByOperationId(req.params.operationId, scopeId, req.query.caseId, true) || null };
  });
}
