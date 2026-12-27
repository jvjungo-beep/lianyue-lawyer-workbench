import type { FastifyInstance, FastifyReply } from 'fastify';
import { MIME_BY_EXT } from './shared.js';
import { readRetainerDownload } from '../retainerDownload.js';
import { guardDocumentRead } from '../caseDirectoryGuard.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  LITIGATION_TEMPLATES,
  QWEN_REASONING_EFFORTS,
  type CaseDocument,
  type ChatMessageChannel,
  type ChatMessageRecord,
  type ChatPendingApprovalSummary,
  type QwenReasoningEffort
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
  insertChatMessage,
  listChatMessages,
  listChatThreads,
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
import { isRetainerEditFailure, RetainerEditIndexError, type RetainerRetry, retryRetainerEditIndex } from '../retainerEditRecovery.js';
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
import { closeCaseRuntime, runAgentTurn } from '../dshBridge.js';
import { AgentRunControlError, cancelAgentRun, getAgentRunControlError } from '../agentRunRegistry.js';
import {
  approveAgentApproval,
  countPendingAgentApprovals,
  getAgentApproval,
  listAgentApprovals,
  rejectAgentApproval,
  withAgentApproval,
  type AgentApprovalStatus
} from '../agentApprovals.js';
import { createTaskRun, findTaskRunByOperationId, finishTaskRun, listTasks, listTaskCenterRecords } from '../workflowService.js';
import { describeActualModel, resolveChatModel } from '../modelProvider.js';

function sendEditFailure(reply: FastifyReply, documentId: string, error: unknown) {
  if (error instanceof RetainerEditIndexError) {
    const { code, message, retainerEditReceipt } = error;
    return reply.code(500).send({ code, message, retainerEditReceipt });
  }
  // 有明确状态的版本、归属和凭据冲突沿用原提示。文件系统异常不能让 Fastify 直接回显路径。
  const { code, statusCode } = (error ?? {}) as { code?: string; statusCode?: number };
  if ((statusCode && statusCode !== 500) || !isRetainerEditFailure(documentId)) throw error;
  const message = '手续文件保存失败，请核对本案文件、备份目录、写入权限和磁盘空间。';
  return reply.code(500).send({
    statusCode: 500, error: 'Internal Server Error', message,
    code: typeof code === 'string' && /^E[A-Z0-9_]+$/.test(code) ? code : undefined
  });
}

// 保留普通件的流式读取。打开后核对同一目录和登记，再交付已打开的句柄，失败不发送文件头。
function openDocumentStream(root: string, relPath: string, verify: ReturnType<typeof guardDocumentRead>) {
  const stream = openSafeCaseReadStream(root, relPath);
  try {
    verify(relPath);
    return stream;
  } catch (error) {
    stream.destroy();
    throw error;
  }
}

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

  app.post<{ Params: { caseId: string }; Body: RetainerRetry }>('/api/cases/:caseId/register-file', async (req, reply) => {
    if (req.body && Object.hasOwn(req.body, 'retainerEditReceipt')) {
      return retryRetainerEditIndex(req.params.caseId, req.body, parseDocumentForUse);
    }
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

    const body = readRetainerDownload(doc, caseRow.rootPath) ??
      openDocumentStream(caseRow.rootPath, doc.relPath, guardDocumentRead(doc, caseRow.rootPath));
    const mime = MIME_BY_EXT[doc.ext.toLowerCase()] || doc.mimeType || 'application/octet-stream';
    reply.header('Content-Type', mime);
    reply.header('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`);
    return reply.send(body);
  });

  app.get<{ Params: { docId: string }; Querystring: { currentSha?: string; download?: string } }>('/api/documents/:docId/docx-preview', async (req, reply) => {
    const doc = getDocument(req.params.docId);
    if (!doc) return reply.code(404).send({ error: '文档不存在' });
    const caseRow = getCaseRow(doc.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    const absPath = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
    const retainer = readRetainerDownload(doc, caseRow.rootPath, req.query);
    if (retainer) return reply.type(MIME_BY_EXT['.docx']).send(retainer);
    const verify = guardDocumentRead(doc, caseRow.rootPath);
    const cacheDir = resolveSafeCasePath(caseRow.rootPath, '.litigation_index');
    const previewPath = await ensureDocxPreviewFile(absPath, doc.ext, cacheDir);
    if (!previewPath || !fs.existsSync(previewPath)) {
      return reply.code(404).send({ error: '无法生成 Word 预览文件' });
    }
    const previewRel = path.relative(path.resolve(caseRow.rootPath), path.resolve(previewPath)).split(path.sep).join('/');
    const stream = openDocumentStream(caseRow.rootPath, previewRel, verify);
    return reply.type(MIME_BY_EXT['.docx']).send(stream);
  });

  app.get<{ Params: { docId: string } }>('/api/documents/:docId/word-content', async (req) => {
    return readWordContent(req.params.docId);
  });

  app.put<{ Params: { docId: string }; Body: { text?: string; expectedSha?: string } }>('/api/documents/:docId/word-content', async (req, reply) => {
    if (typeof req.body?.text !== 'string') return reply.code(400).send({ error: '缺少 Word 正文' });
    return saveWordContent(req.params.docId, req.body.text, req.body.expectedSha ?? '').catch(error => sendEditFailure(reply, req.params.docId, error));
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
    return saveSuperDocFile(req.params.docId, req.body, typeof sourceSha === 'string' ? sourceSha : '')
      .catch(error => sendEditFailure(reply, req.params.docId, error));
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


  // Chat Threads & Messages & Streaming Agent Turn (DeepSeek Harness + Legal MCP)
  app.get<{ Params: { caseId: string }; Querystring: { channel?: string } }>('/api/cases/:caseId/chat/threads', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    return { threads: listChatThreads(req.params.caseId, channel) };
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
      await closeCaseRuntime(req.params.caseId, '用户删除本案对话线程', { channel });
      const ok = deleteChatThread(req.params.caseId, channel, req.params.threadId);
      if (!ok) return reply.code(404).send({ error: '对话不存在或不属于当前案件' });
      return { ok: true };
    }
  );

  app.get<{ Params: { caseId: string }; Querystring: { channel?: string; threadId?: string } }>('/api/cases/:caseId/messages', async (req) => {
    const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    const threadId = req.query?.threadId?.trim() || undefined;
    return { messages: listChatMessages(req.params.caseId, channel, threadId) };
  });

  app.delete<{ Params: { caseId: string }; Querystring: { channel?: string; threadId?: string } }>('/api/cases/:caseId/messages', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const channel: ChatMessageChannel = req.query?.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    const threadId = req.query?.threadId?.trim() || undefined;
    await closeCaseRuntime(req.params.caseId, '用户清空本案对话', { channel });
    clearChatMessages(req.params.caseId, channel, threadId);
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
      threadId?: string;
      defaultAuthorId?: string | null;
      skillId?: string;
      referencedDocIds?: string[];
      externalReferences?: string[];
      reasoningEffort?: QwenReasoningEffort;
      draftId?: string;
      draftRevision?: number;
      operationId?: string;
    };
    const requestedEffort = QWEN_REASONING_EFFORTS.includes(body.reasoningEffort as QwenReasoningEffort)
      ? body.reasoningEffort
      : undefined;
    const userText = (body.message || '').trim();
    if (!userText) return reply.code(400).send({ error: '消息不能为空' });
    const channel: ChatMessageChannel = body.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    const threadId = body.threadId?.trim() || 'default';
    if (!canUseChatThread(caseId, channel, threadId)) {
      return reply.code(400).send({ error: '对话线程不存在、已删除或不属于当前案件/频道' });
    }

    const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
    // 已启动任务后重试：先找原任务并返回其 ID，不重复执行写工具。
    if (operationId) {
      const existingTask = findTaskRunByOperationId(operationId);
      if (existingTask) {
        return reply.code(409).send({
          error: '原任务已启动，请到任务中心或原会话核对结果，不会重复执行',
          code: 'OPERATION_ALREADY_STARTED',
          taskId: existingTask.id,
          caseId: existingTask.caseId,
          threadId: existingTask.threadId,
          status: existingTask.status
        });
      }
    }
    const clientContext = {
      ...(typeof body.draftId === 'string' && body.draftId ? { draftId: body.draftId } : {}),
      ...(typeof body.draftRevision === 'number' ? { draftRevision: body.draftRevision } : {}),
      ...(operationId ? { operationId } : {}),
      ...(Array.isArray(body.referencedDocIds) ? { referencedDocIds: body.referencedDocIds } : {}),
      threadId
    };
    const userMsg: ChatMessageRecord = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      caseId,
      channel,
      ...(threadId && threadId !== 'default' ? { threadId } : {}),
      role: 'user',
      skillId: body.skillId,
      content: userText,
      ...(Object.keys(clientContext).length > 0 ? { metadata: { type: 'normal' as const, clientContext } } : {}),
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
      modelLabel: actualModelLabel,
      ...(threadId && threadId !== 'default' ? { threadId } : {}),
      ...(operationId ? { operationId } : {})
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
        threadId,
        defaultAuthorId: body.defaultAuthorId ?? null,
        requireDsh: true,
        apiBase: typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : undefined,
        signal: disconnectController.signal,
        userMessage: userText,
        skillId: body.skillId,
        referencedDocIds: body.referencedDocIds,
        externalReferences: body.externalReferences,
        reasoningEffort: requestedEffort,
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
        ...(threadId && threadId !== 'default' ? { threadId } : {}),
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


  app.get<{ Querystring: { caseId?: string; limit?: string; sinceSeq?: string } }>('/api/tasks', async (req) => ({
    tasks: listTaskCenterRecords(
      req.query.caseId,
      Number(req.query.limit || 100),
      req.query.sinceSeq !== undefined && Number.isFinite(Number(req.query.sinceSeq)) ? Number(req.query.sinceSeq) : undefined
    ),
    serverSeq: Date.now()
  }));
  app.get<{ Params: { operationId: string } }>('/api/tasks/by-operation/:operationId', async (req) => ({
    task: findTaskRunByOperationId(req.params.operationId) || null
  }));

}
