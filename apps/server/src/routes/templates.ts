import type { FastifyInstance } from 'fastify';
import type { RetainerGenerateRequest } from '@litigation/shared';
import { getCaseRow } from '../db.js';
import { getRetainerTemplateRegistryReport, listTemplateGenerationRecords, selectRetainerTemplates } from '../templateRegistry.js';
import { collectRetainerFieldIssues } from '../retainerValidation.js';
import { checkRetainerPeriod, getRetainer342TemplateCatalog, selectRetainer342Templates } from '../retainer342Service.js';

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

  app.post<{ Params: { caseId: string }; Body: Partial<RetainerGenerateRequest> & { includeIntakeProfile?: boolean } }>(
    '/api/cases/:caseId/retainer/validate',
    async (req, reply) => {
      const row = getCaseRow(req.params.caseId);
      if (!row) return reply.code(404).send({ error: '案件不存在' });
      const input = req.body || {};
      const { issues } = collectRetainerFieldIssues({ ...input, court: input.court ?? row.profile.court });
      const { caseType, documentKinds, proceduralTemplateIds } = input;
      const invalidSelection = issues.some(({ field }) =>
        ['contentVersion', 'caseType', 'partyType', 'parties', 'documentKinds', 'proceduralTemplateIds'].includes(field));
      if (caseType && !invalidSelection && (documentKinds || proceduralTemplateIds?.length)) {
        const partyType = input.parties?.length
          ? (input.parties.some((party) => party.partyType === 'organization') ? 'organization' : 'individual')
          : input.partyType;
        if (input.contentVersion === '342') {
          issues.push(...selectRetainer342Templates({ caseType, partyType, documentKinds, proceduralTemplateIds }).issues);
        } else {
          const feeType = input.feeType === 'semi-risk' ? 'semi-risk' : 'fixed';
          const available = selectRetainerTemplates({ caseType, partyType, feeType });
          const unknown = documentKinds?.filter((kind) => !available.some((entry) => entry.kind === kind));
          if (unknown?.length) issues.push({ field: 'documentKinds', label: '文书种类', message: '当前模板组不支持的文书种类：' + unknown.join('、') });
        }
      }
      if (!issues.length && (caseType === 'criminal' || caseType === 'legal_counsel')) {
        const problem = await checkRetainerPeriod(input);
        if (problem) issues.push(problem);
      }
      // 向导用预检完成时的资料核对旧表单，无需再取整份案件、文档及无关字段。
      if (input.includeIntakeProfile === true && !issues.length) {
        const current = caseType === 'civil' ? row : getCaseRow(req.params.caseId);
        if (!current) return reply.code(404).send({ error: '案件不存在' });
        const { businessCategory, stage, causeOfAction, caseNumber, court, attorney, ourParties, opponentParties } = current.profile;
        return { ok: true, issues, intakeProfile: { businessCategory, stage, causeOfAction, caseNumber, court, attorney, ourParties, opponentParties } };
      }
      return { ok: issues.length === 0, issues };
    }
  );
}
