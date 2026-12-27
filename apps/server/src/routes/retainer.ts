import type { FastifyInstance, FastifyReply } from 'fastify';
import { type FilingDraft, type KinglexFilingStep, FilingInputError } from '@litigation/shared';
import { replyRetainerError } from './shared.js';
import {
  createLawyer,
  deleteLawyer,
  listLawyers,
  updateLawyer
} from '../lawyerService.js';
import { generateAgentRetainerDocuments, generateRetainerDocuments, RetainerInputError } from '../retainerService.js';
import { generateRetainer342Documents } from '../retainer342Service.js';
import { RetainerProfileSyncError, syncRetainerProfile } from '../retainerProfileSync.js';
import {
  approveFiling,
  beginStep,
  executeFilingStep,
  confirmFinalForm,
  latestFiling,
  prepareFiling,
  reconcileAbsent,
  recordStep
} from '../kinglexService.js';
import {
  closeSession,
  getSessionStatus,
  hasCredentials,
  openFilingForm,
  openSession,
  runConflictCheck,
  runDuplicateCheck,
  saveCredentials
} from '../kinglexBrowser.js';

function replyGenerationError(reply: FastifyReply, error: unknown) {
  const { code, fields, statusCode } = error as { code?: string; fields?: string[]; statusCode?: number };
  if (statusCode === 409) return reply.code(409).send({ message: (error as Error).message, code, fields });
  return replyRetainerError(reply, error);
}

/** 模块 5：程序性材料生成（律师名册、委托手续与所函生成、金助理预留接口）。 */
export function registerRetainerRoutes(app: FastifyInstance): void {
  // ─── 律师名册与委托手续生成 ───────────────────────────
  app.get('/api/lawyers', async () => listLawyers());
  app.post<{ Body: { name?: string; phone?: string; title?: string; isDefault?: boolean } }>('/api/lawyers', async (req) => {
    return createLawyer({ name: String(req.body?.name || ''), phone: req.body?.phone, title: req.body?.title, isDefault: req.body?.isDefault });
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
      const body = { ...(req.body || {}), caseId: req.params.caseId } as Parameters<typeof generateRetainerDocuments>[0];
      if (body.contentVersion === '342') return await generateRetainer342Documents(body);
      return await generateRetainerDocuments(body);
    } catch (error) {
      return replyGenerationError(reply, error);
    }
  });

  app.post<{ Params: { caseId: string }; Body: unknown }>('/api/cases/:caseId/retainer/profile-sync', async (req, reply) => {
    try {
      return await syncRetainerProfile(req.params.caseId, req.body);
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
  });

  app.post<{ Params: { caseId: string }; Body: Parameters<typeof generateAgentRetainerDocuments>[1] }>('/api/cases/:caseId/retainer/generate-for-agent', async (req, reply) => {
    try {
      return await generateAgentRetainerDocuments(req.params.caseId, req.body);
    } catch (error) {
      return replyGenerationError(reply, error);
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

}
