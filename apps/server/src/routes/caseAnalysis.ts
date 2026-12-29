import type { FastifyInstance } from 'fastify';
import { getCaseRow } from '../db.js';
import { caseEvents } from '../caseManager.js';
import { EvidenceRegistrationError } from '../modules/caseAnalysis/evidenceRegistration.js';
import { getCaseOcrStatus, runCaseIncrementalOcr } from '../caseOcrService.js';
import { exportEvidenceList } from '../docxExporter.js';
import { executeEvidenceOperation, EvidenceOperationError, getEvidenceOperation, type EvidenceOperationInput } from '../modules/caseAnalysis/evidenceOperations.js';
import { privateScopeForRequest } from '../modules/system/privateScope.js';
import { extractCaseProfileFromMaterials } from '../caseProfileExtractor.js';
import { syncLedgerFiles } from '../ledgerService.js';
import type { ProfileCandidate, ProfileConflict } from '@litigation/shared';
import {
  acceptProfileCandidate,
  getProfileCandidate,
  listProfileCandidateViews,
  normalizeCandidateValue,
  rejectProfileCandidate,
  reopenProfileCandidate,
  toProfileCandidateView,
  upsertProfileCandidates,
  type ProfileCandidateInput
} from '../profileCandidates.js';
import {
  handleCriminalReviewCancel,
  handleCriminalReviewAbandon,
  handleCriminalReviewOcr,
  handleCriminalReviewPreflight,
  handleCriminalReviewResume,
  handleCriminalReviewStart,
  handleCriminalReviewStatus
} from '../criminalReviewService.js';
import {
  FactChronologyError,
  getFactChronologyView,
  runFactChronologyForDocument
} from '../factChronologyService.js';
import {
  exportFactChronologyBatch,
  finalizeFactChronology,
  reviewFactChronology
} from '../factChronologyReviewService.js';

/** 模块 6：案卷梳理（案卷画像抽取、PRO 4000 增量 OCR、证据清单导出与刑事阅卷）。 */
export function registerCaseAnalysisRoutes(app: FastifyInstance): void {
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/extract-profile', async (req, reply) => {
    const caseId = req.params.caseId;
    if (!getCaseRow(caseId)) return reply.code(404).send({ error: '案件不存在' });
    try {
      const report = await extractCaseProfileFromMaterials(caseId);
      // 防御旧抽取器只返回内存候选：补一次幂等落库，并把冲突里的候选 id 映射成落库 id。
      const mappedById = new Map<string, ProfileCandidate>();
      const pendingInsert: ProfileCandidate[] = [];
      for (const candidate of report.candidates || []) {
        const existing = getProfileCandidate(caseId, candidate.id);
        if (existing) mappedById.set(candidate.id, toProfileCandidateView(existing));
        else pendingInsert.push(candidate);
      }
      if (pendingInsert.length) {
        const inputs: ProfileCandidateInput[] = pendingInsert.map((candidate) => {
          const raw = candidate as ProfileCandidate & Partial<ProfileCandidateInput>;
          return {
            field: candidate.field,
            value: candidate.value,
            docId: typeof raw.docId === 'string' ? raw.docId : '',
            page: candidate.page,
            locatorType: typeof raw.locatorType === 'string' ? raw.locatorType : 'physical_page',
            startLine: raw.startLine,
            endLine: raw.endLine,
            quote: candidate.quote,
            sourceKind: typeof raw.sourceKind === 'string' ? raw.sourceKind : '',
            confidence: candidate.confidence,
            note: candidate.reason,
            source: candidate.source
          };
        });
        const storedRows = upsertProfileCandidates(caseId, inputs);
        pendingInsert.forEach((candidate, index) => {
          const stored = storedRows[index];
          if (stored) mappedById.set(candidate.id, toProfileCandidateView(stored));
        });
      }
      const candidatesById = new Map<string, ProfileCandidate>();
      for (const view of mappedById.values()) candidatesById.set(view.id, view);
      const candidates = [...candidatesById.values()];
      const resolveCandidate = (candidate: ProfileCandidate): ProfileCandidate => {
        const mapped = mappedById.get(candidate.id);
        if (mapped) return mapped;
        const stored = getProfileCandidate(caseId, candidate.id);
        if (stored) return toProfileCandidateView(stored);
        const match = candidates.find(
          (view) => view.field === candidate.field && normalizeCandidateValue(view.value) === normalizeCandidateValue(candidate.value)
        );
        return match || candidate;
      };
      const conflicts: ProfileConflict[] = (report.conflicts || []).map((conflict) => ({
        ...conflict,
        candidates: conflict.candidates.map(resolveCandidate)
      }));
      return { ...report, candidates, conflicts };
    } catch (error) {
      return reply.code(500).send({ error: `候选抽取或落库失败：${error instanceof Error ? error.message : String(error)}` });
    }
  });

  app.get<{ Params: { caseId: string }; Querystring: { status?: string } }>('/api/cases/:caseId/profile-candidates', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    const candidates = listProfileCandidateViews(req.params.caseId, req.query.status ?? null);
    return { caseId: req.params.caseId, candidates };
  });

  app.post<{ Params: { caseId: string; id: string }; Body: { overwriteManual?: unknown; decidedBy?: unknown } }>(
    '/api/cases/:caseId/profile-candidates/:id/accept',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      const body = (req.body || {}) as Record<string, unknown>;
      try {
        const result = acceptProfileCandidate(req.params.caseId, req.params.id, {
          overwriteManual: body.overwriteManual === true,
          decidedBy: typeof body.decidedBy === 'string' ? body.decidedBy : undefined
        });
        if (!result.ok) {
          if (result.reason === 'source_changed') {
            return reply.code(409).send({ code: 'PROFILE_CANDIDATE_SOURCE_CHANGED', error: result.message });
          }
          if (result.reason === 'decision_conflict') {
            return reply.code(409).send({ code: 'PROFILE_CANDIDATE_DECIDED', error: result.message });
          }
          if (result.reason === 'manual_conflict') {
            return reply.code(409).send({
              code: 'PROFILE_FIELD_MANUALLY_EDITED',
              error: result.message,
              field: result.field,
              candidate: result.candidate ? toProfileCandidateView(result.candidate) : undefined
            });
          }
          return reply.code(404).send({ error: result.message });
        }
        syncLedgerFiles();
        return {
          ok: true,
          candidate: toProfileCandidateView(result.candidate),
          profile: result.profile,
          manualOverride: result.manualOverride
        };
      } catch (error) {
        return reply.code(500).send({ error: `采纳候选失败：${error instanceof Error ? error.message : String(error)}` });
      }
    }
  );

  app.post<{ Params: { caseId: string; id: string }; Body: { decidedBy?: unknown } }>(
    '/api/cases/:caseId/profile-candidates/:id/reject',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      const body = (req.body || {}) as Record<string, unknown>;
      const updated = rejectProfileCandidate(req.params.caseId, req.params.id, {
        decidedBy: typeof body.decidedBy === 'string' ? body.decidedBy : undefined
      });
      if (!updated) return reply.code(404).send({ error: '候选不存在或不属于该案件' });
      if (updated.status !== 'rejected') return reply.code(409).send({ code: 'PROFILE_CANDIDATE_DECIDED', error: '候选已被采纳，不能再忽略' });
      return { ok: true, candidate: toProfileCandidateView(updated) };
    }
  );

  app.post<{ Params: { caseId: string; id: string } }>(
    '/api/cases/:caseId/profile-candidates/:id/reopen',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      const updated = reopenProfileCandidate(req.params.caseId, req.params.id);
      if (!updated) return reply.code(404).send({ error: '候选不存在或不属于该案件' });
      if (updated.status !== 'pending') return reply.code(409).send({ code: 'PROFILE_CANDIDATE_DECIDED', error: '候选已被采纳，不能再恢复' });
      return { ok: true, candidate: toProfileCandidateView(updated) };
    }
  );

  // 模块 6：事实梳理候选（legal-fact-chronology 修订底稿；AI 整理候选，待律师复核）
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/fact-chronology', async (req, reply) => {
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
    try {
      return getFactChronologyView(req.params.caseId);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return reply.code(500).send({ error: `读取事实梳理候选失败：${msg}` });
    }
  });

  app.post<{ Params: { caseId: string }; Body: { documentId?: unknown } }>(
    '/api/cases/:caseId/fact-chronology/extract',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      const documentId = typeof req.body?.documentId === 'string' ? req.body.documentId.trim() : '';
      if (!documentId) return reply.code(400).send({ error: '请选择已登记的 PDF 材料（documentId）' });
      try {
        const result = await runFactChronologyForDocument(req.params.caseId, documentId);
        if (!result.ok) {
          return reply.code(result.status === 'blocked' ? 503 : 422).send({
            error: result.message || '事实梳理抽取未完成',
            code: result.status === 'blocked' ? 'FACT_EXTRACTION_BLOCKED' : 'FACT_EXTRACTION_FAILED',
            status: result.status,
            validation: result.validation,
            batch: result.batch
          });
        }
        return result;
      } catch (error) {
        const known = error instanceof FactChronologyError;
        const statusCode = known ? error.statusCode : 500;
        const msg = error instanceof Error ? error.message : String(error);
        return reply.code(statusCode).send({ error: `事实梳理失败：${msg}`, code: known ? error.code : 'FACT_CHRONOLOGY_ERROR' });
      }
    }
  );

  // 模块 6：单批独立语义复核（只写 content_review.json，不封存、不改 Q/P/F/R）
  app.post<{ Params: { caseId: string; batchFolder: string }; Body: Record<string, unknown> }>(
    '/api/cases/:caseId/fact-chronology/:batchFolder/review',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      try {
        return await reviewFactChronology(req.params.caseId, req.params.batchFolder, req.body || {});
      } catch (error) {
        const known = error instanceof FactChronologyError;
        return reply.code(known ? error.statusCode : 500).send({
          error: known ? error.message : `记录事实复核失败：${error instanceof Error ? error.message : String(error)}`,
          code: known ? error.code : 'FACT_REVIEW_FAILED'
        });
      }
    }
  );

  // 模块 6：独立确认封存（按当前修订摘要与真实复核记录由技能再校验）
  app.post<{ Params: { caseId: string; batchFolder: string }; Body: Record<string, unknown> }>(
    '/api/cases/:caseId/fact-chronology/:batchFolder/finalize',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      try {
        return await finalizeFactChronology(req.params.caseId, req.params.batchFolder, req.body || {});
      } catch (error) {
        const known = error instanceof FactChronologyError;
        return reply.code(known ? error.statusCode : 500).send({
          error: known ? error.message : `事实封存失败：${error instanceof Error ? error.message : String(error)}`,
          code: known ? error.code : 'FACT_FINALIZE_FAILED'
        });
      }
    }
  );

  // 模块 6：仅导出已封存且与页面修订摘要一致的确认版（JSON 结构包 / Markdown 大事记）
  app.get<{
    Params: { caseId: string; batchFolder: string };
    Querystring: { format?: string; revisionId?: string; expectedRevisionDigest?: string };
  }>(
    '/api/cases/:caseId/fact-chronology/:batchFolder/export',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      try {
        const format = String(req.query?.format || 'json');
        const payload = await exportFactChronologyBatch(
          req.params.caseId,
          req.params.batchFolder,
          String(req.query?.revisionId || ''),
          String(req.query?.expectedRevisionDigest || ''),
          format
        );
        const revisionForName = String(req.query?.revisionId || '')
        const asciiName = `fact-chronology-${/^r\d{6}$/.test(revisionForName) ? revisionForName : 'export'}.${format === 'markdown' ? 'md' : 'json'}`;
        return reply
          .header('Content-Type', payload.mimeType)
          .header('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(payload.fileName)}`)
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'no-store')
          .header('X-Fact-Revision-Digest', payload.revisionDigest)
          .header('X-Fact-Publication-Digest', payload.publicationDigest)
          .send(payload.content);
      } catch (error) {
        const known = error instanceof FactChronologyError;
        return reply.code(known ? error.statusCode : 500).send({
          error: known ? error.message : `导出确认版事实失败：${error instanceof Error ? error.message : String(error)}`,
          code: known ? error.code : 'FACT_EXPORT_FAILED'
        });
      }
    }
  );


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


  app.get<{ Params: { caseId: string; operationId: string } }>('/api/cases/:caseId/export/evidence-list/operations/:operationId', async (req, reply) => {
    const scope = privateScopeForRequest(req);
    if (!scope) return reply.code(403).send({ code: 'WORKBENCH_SESSION_REQUIRED', error: '需要有效的工作台会话' });
    if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ code: 'CASE_NOT_FOUND', error: '案件不存在' });
    const result = getEvidenceOperation(req.params.caseId, req.params.operationId, scope.scopeId);
    if (result.state === 'not_found') return reply.code(404).send({ code: 'OPERATION_NOT_FOUND', error: '未找到原生成操作' });
    return result;
  });

  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/export/evidence-list', async (req, reply) => {
    const caseRow = getCaseRow(req.params.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    const body = (req.body ?? {}) as EvidenceOperationInput;
    if (typeof body !== 'object' || Array.isArray(body) ||
        (body.title !== undefined && typeof body.title !== 'string') ||
        (body.entries !== undefined && !Array.isArray(body.entries)) ||
        (body.documentIds !== undefined && (!Array.isArray(body.documentIds) ||
          body.documentIds.some(id => typeof id !== 'string' || !id.trim())))) {
      return reply.code(400).send({ error: '请核对证据标题、条目和登记件选择' });
    }
    if (Object.hasOwn(body, 'docId') || Object.hasOwn(body, 'documentId') || Object.hasOwn(body, 'pageCountOverrideFor')) {
      return reply.code(400).send({ error: '请在证据行内指定登记标识或页数覆盖版本，批量选择请用 documentIds' });
    }
    if ((body.operationId !== undefined && (typeof body.operationId !== 'string' || !body.operationId.trim() || body.operationId.length > 200)) ||
        (body.retryConfirmed !== undefined && typeof body.retryConfirmed !== 'boolean') || (body.retryConfirmed && !body.operationId)) {
      return reply.code(400).send({ error: '请核对原操作号和重试确认' });
    }
    if (body.sourceVersions !== undefined && (!Array.isArray(body.sourceVersions) ||
        body.sourceVersions.some(v => !v || typeof v.docId !== 'string' || !v.docId.trim() || typeof v.sha256 !== 'string' || !v.sha256))) {
      return reply.code(400).send({ error: 'sourceVersions 每项须包含 docId 与 sha256', field: 'sourceVersions' });
    }
    const { caseId } = req.params;
    const scopeId = privateScopeForRequest(req)?.scopeId;
    try {
      // 先按原号、原请求及分区核验，命中回执时不再解析当前案卷。
      const result = await executeEvidenceOperation({ caseRow, input: body, scopeId }, (entries, operationId, verifySources) =>
        exportEvidenceList({
          caseId, rootPath: caseRow.rootPath, profile: caseRow.profile, title: body.title, entries,
          documentIds: body.entries?.length ? body.documentIds : undefined, operationId, verifySources
        }));
      if (!result.replayed) {
        try { caseEvents.emit('case_update', { caseId, type: 'doc_created', docId: result.document.id }); }
        catch { req.log.warn('证据清单已登记，文件列表通知失败'); }
      }
      return result;
    } catch (error) {
      if (error instanceof EvidenceRegistrationError) {
        return reply.code(error.status).send({ error: error.message, currentRegistration: error.currentRegistration });
      }
      if (error instanceof EvidenceOperationError) {
        return reply.code(error.statusCode).send({
          code: error.code, error: error.message, operationId: body.operationId,
          ...(error.code === 'RETRY_REQUIRES_CONFIRMATION' ? { canRetry: true } : {})
        });
      }
      return reply.code(503).send({ code: 'EVIDENCE_EXPORT_FAILED', error: '生成失败，请核对原操作', operationId: body.operationId });
    }
  });

  // 刑事阅卷：精确 PDF 快照、只读预检、后台批次与续阅
  app.post('/api/cases/:caseId/criminal-review/preflight', handleCriminalReviewPreflight);
  app.post('/api/cases/:caseId/criminal-review/start', handleCriminalReviewStart);
  app.get('/api/cases/:caseId/criminal-review/status', handleCriminalReviewStatus);
  app.post('/api/cases/:caseId/criminal-review/cancel', handleCriminalReviewCancel);
  app.post('/api/cases/:caseId/criminal-review/resume', handleCriminalReviewResume);
  app.post('/api/cases/:caseId/criminal-review/abandon', handleCriminalReviewAbandon);
  app.post('/api/cases/:caseId/criminal-review/ocr', handleCriminalReviewOcr);

}
