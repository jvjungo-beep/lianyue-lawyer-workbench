import type { FastifyInstance } from 'fastify';
import type { RetainerGenerateRequest } from '@litigation/shared';
import { getCaseRow } from '../db.js';
import { getRetainerTemplateRegistryReport, listTemplateGenerationRecords } from '../templateRegistry.js';
import { collectRetainerFieldIssues } from '../retainerValidation.js';
import { getRetainer342TemplateCatalog } from '../retainer342Service.js';

/**
 * 程序性材料模板治理路由（B0-模块 5）：
 * - GET  /api/retainer-templates                     模板注册表/版本/hash 与一致性校验报告（避免与既有 /api/templates 诉讼模板冲突）
 * - GET  /api/cases/:caseId/template-generations     本地生成留痕（模板版本/输入快照/输出文件）
 * - POST /api/cases/:caseId/retainer/validate        生成前字段校验统一入口（多字段定位）
 */
export function registerTemplateRoutes(app: FastifyInstance) {
  app.get('/api/retainer-templates', async () => getRetainerTemplateRegistryReport());
  app.get('/api/retainer-templates/342', async () => getRetainer342TemplateCatalog());

  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/template-generations', async (req, reply) => {
    const row = getCaseRow(req.params.caseId);
    if (!row) return reply.code(404).send({ error: '案件不存在' });
    const warnings: string[] = [];
    const records = listTemplateGenerationRecords(req.params.caseId, row.rootPath, warnings);
    return { caseId: req.params.caseId, records, ...(warnings.length ? { degraded: true, warnings } : {}) };
  });

  app.post<{ Params: { caseId: string }; Body: Partial<RetainerGenerateRequest> }>(
    '/api/cases/:caseId/retainer/validate',
    async (req, reply) => {
      if (!getCaseRow(req.params.caseId)) return reply.code(404).send({ error: '案件不存在' });
      return collectRetainerFieldIssues(req.body || {});
    }
  );
}
