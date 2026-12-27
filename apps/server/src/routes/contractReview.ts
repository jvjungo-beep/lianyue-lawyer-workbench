import type { FastifyInstance } from 'fastify';
import { CONTRACT_REVIEW_MODULE } from '../modules/contractReview/index.js';
import {
  ContractReviewError,
  convertTempProject,
  getConversionPlan,
  failInterruptedContractReviews,
  getContractReview,
  getContractReviewDownload,
  getContractReviewReportData,
  getContractReviewReportManifest,
  getContractReviewReportPart,
  getTempProject,
  listContractReviews,
  listTempProjects,
  submitContractReview,
  previewSupplementReview,
  confirmSupplementPreview
} from '../modules/contractReview/contractReviewService.js';
import type { ContractReviewConversionRequest, ContractReviewEngine, ContractReviewMode, ContractReviewRole, ContractReviewScale, QwenReasoningEffort } from '@litigation/shared';

/**
 * 模块 4：合同审查（主页面独立板块 · 方案 B）路由注册入口。
 * 边界契约见 docs/architecture/modules.md：
 * - 严禁向 cases 表写独立诉讼案件；
 * - 支持关联常年顾问、正式案件及未委托「临时项目（temp_projects）」。
 */
export function registerContractReviewRoutes(app: FastifyInstance): void {
  void CONTRACT_REVIEW_MODULE;
  // 路由注册发生在服务开始监听前：把上一个进程遗留的 running 审查明确收口为 failed。
  failInterruptedContractReviews();

  app.get<{ Querystring: { caseId?: string; tempProjectId?: string } }>('/api/contract-reviews', async (req) => ({
    reviews: listContractReviews({
      caseId: typeof req.query?.caseId === 'string' && req.query.caseId.trim() ? req.query.caseId.trim() : undefined,
      tempProjectId: typeof req.query?.tempProjectId === 'string' && req.query.tempProjectId.trim() ? req.query.tempProjectId.trim() : undefined
    })
  }));

  app.post('/api/contract-reviews', async (req, reply) => {
    if (!req.isMultipart()) {
      return reply.code(400).send({ error: '合同审查提交必须使用 multipart/form-data，并包含合同 .docx 文件', code: 'CONTRACT_FILE_REQUIRED' });
    }
    const fields: Record<string, string> = {};
    let file: { fileName: string; buffer: Buffer } | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file') {
            part.file.resume();
            continue;
          }
          if (file) {
            part.file.resume();
            return reply.code(400).send({ error: '一次只能提交一份合同', code: 'CONTRACT_MULTIPLE_FILES' });
          }
          const buffer = await part.toBuffer();
          file = { fileName: part.filename || '合同.docx', buffer };
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }
    } catch (error) {
      return reply.code(400).send({ error: `读取上传合同失败：${error instanceof Error ? error.message : String(error)}`, code: 'CONTRACT_UPLOAD_INVALID' });
    }
    if (!file) return reply.code(400).send({ error: '未收到合同 DOCX 文件', code: 'CONTRACT_FILE_REQUIRED' });
    try {
      const review = await submitContractReview({
        fileName: file.fileName,
        buffer: file.buffer,
        role: (fields.role || '通用') as ContractReviewRole,
        mode: (fields.mode || 'full-fix') as ContractReviewMode,
        // 缺省由服务层按 LLM 主审处理；仅显式 rules 才走旧关键词规则辅助路径。
        reviewEngine: (fields.reviewEngine || undefined) as ContractReviewEngine | undefined,
        // v0.2 审查尺度：缺省 auto（由 Skill 按结构地板/模型建议/产出特征解析）；显式请求为最低尺度。
        reviewScale: (fields.reviewScale || undefined) as ContractReviewScale | undefined,
        reasoningEffort: (fields.reasoningEffort || undefined) as QwenReasoningEffort | undefined,
        contractType: fields.contractType || undefined,
        tempProjectName: fields.tempProjectName || undefined,
        clientName: fields.clientName || undefined
      });
      return reply.code(201).send({ review });
    } catch (error) {
      if (error instanceof ContractReviewError) {
        return reply.code(error.statusCode).send({
          error: error.message,
          code: error.code,
          ...(error.reviewId ? { review: getContractReview(error.reviewId) } : {})
        });
      }
      return reply.code(500).send({ error: `合同审查失败：${error instanceof Error ? error.message : String(error)}` });
    }
  });

  app.get<{ Params: { id: string } }>('/api/contract-reviews/:id', async (req, reply) => {
    const review = getContractReview(req.params.id);
    if (!review) return reply.code(404).send({ error: '合同审查记录不存在' });
    return { review, tempProject: getTempProject(review.tempProjectId) };
  });

  app.get<{ Params: { id: string }; Querystring: { kind?: string } }>('/api/contract-reviews/:id/download', async (req, reply) => {
    try {
      const download = getContractReviewDownload(req.params.id, String(req.query?.kind || 'redline'));
      const asciiFallback = `contract-review-${req.params.id}.${download.mimeType.includes('json') ? 'json' : download.mimeType.includes('markdown') ? 'md' : 'docx'}`;
      return reply
        .header('Content-Type', download.mimeType)
        .header('Content-Disposition', `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(download.fileName)}`)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'no-store')
        .header('X-Contract-Artifact-Sha256', download.sha256)
        .send(download.bytes);
    } catch (error) {
      if (error instanceof ContractReviewError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      return reply.code(500).send({ error: `下载合同审查成果失败：${error instanceof Error ? error.message : String(error)}` });
    }
  });

  app.post<{ Params: { id: string }; Body: { answers?: unknown } }>('/api/contract-reviews/:id/supplement-preview', async (req, reply) => {
    try {
      const preview = await previewSupplementReview(req.params.id, (req.body || {}).answers);
      return preview;
    } catch (error) {
      if (error instanceof ContractReviewError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      return reply.code(500).send({ error: '补参数重审预览失败：' + (error instanceof Error ? error.message : String(error)) });
    }
  });

  app.post<{ Params: { id: string }; Body: { preview_id?: string } }>('/api/contract-reviews/:id/supplement-confirm', async (req, reply) => {
    try {
      const previewId = (req.body || {}).preview_id;
      if (typeof previewId !== 'string' || !previewId.trim()) return reply.code(400).send({ error: '缺少 preview_id；必须先预览再确认', code: 'CONTRACT_SUPPLEMENT_INVALID' });
      const review = confirmSupplementPreview(req.params.id, previewId.trim());
      return { review };
    } catch (error) {
      if (error instanceof ContractReviewError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      return reply.code(500).send({ error: '补参数重审确认失败：' + (error instanceof Error ? error.message : String(error)) });
    }
  });

  app.get<{ Params: { id: string } }>('/api/contract-reviews/:id/report-manifest', async (req, reply) => {
    try {
      return { manifest: getContractReviewReportManifest(req.params.id) };
    } catch (error) {
      if (error instanceof ContractReviewError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      return reply.code(500).send({ error: '读取内部底稿分节清单失败：' + (error instanceof Error ? error.message : String(error)) });
    }
  });

  app.get<{ Params: { id: string; index: string } }>('/api/contract-reviews/:id/report-parts/:index', async (req, reply) => {
    try {
      const index = Number(req.params.index);
      if (!Number.isInteger(index) || index < 1) return reply.code(400).send({ error: '分节序号必须是正整数', code: 'CONTRACT_DOWNLOAD_KIND_INVALID' });
      return getContractReviewReportPart(req.params.id, index);
    } catch (error) {
      if (error instanceof ContractReviewError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      return reply.code(500).send({ error: '读取内部底稿分节失败：' + (error instanceof Error ? error.message : String(error)) });
    }
  });

  app.get<{ Params: { id: string } }>('/api/contract-reviews/:id/report-data', async (req, reply) => {
    try {
      return getContractReviewReportData(req.params.id);
    } catch (error) {
      if (error instanceof ContractReviewError) return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      return reply.code(500).send({ error: '读取内部审查报告失败：' + (error instanceof Error ? error.message : String(error)) });
    }
  });

  app.get('/api/temp-projects', async () => ({ tempProjects: listTempProjects() }));

  app.get<{ Params: { id: string } }>('/api/temp-projects/:id', async (req, reply) => {
    const tempProject = getTempProject(req.params.id);
    if (!tempProject) return reply.code(404).send({ error: '临时项目不存在' });
    return {
      tempProject,
      reviews: listContractReviews({ tempProjectId: tempProject.id }),
      conversionPlan: getConversionPlan(tempProject.id)
    };
  });

  app.post<{ Params: { id: string }; Body: Partial<ContractReviewConversionRequest> }>(
    '/api/temp-projects/:id/convert',
    async (req, reply) => {
      try {
        const body = (req.body || {}) as Partial<ContractReviewConversionRequest>;
        const result = await convertTempProject(req.params.id, {
          mode: body.mode as ContractReviewConversionRequest['mode'],
          caseId: typeof body.caseId === 'string' ? body.caseId : undefined,
          expectedDirectory: body.expectedDirectory,
          caseName: typeof body.caseName === 'string' ? body.caseName : undefined,
          confirm: body.confirm as true,
          operationId: typeof body.operationId === 'string' ? body.operationId : undefined,
          artifacts: Array.isArray(body.artifacts)
            ? body.artifacts as ContractReviewConversionRequest['artifacts']
            : (body.artifacts as unknown as ContractReviewConversionRequest['artifacts'])
        });
        return result;
      } catch (error) {
        if (error instanceof ContractReviewError) {
          return reply.code(error.statusCode).send({
            error: error.message,
            code: error.code,
            ...(error.details || {})
          });
        }
        return reply.code(500).send({ error: `临时项目转正失败：${error instanceof Error ? error.message : String(error)}` });
      }
    }
  );
}
