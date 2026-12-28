import { isDeepStrictEqual } from 'node:util';
import { assertCaseProfileExpected, assertCheckedProfileExpected } from '../caseManager.js';
import type { FastifyInstance } from 'fastify';
import { retainerProfileSnapshot, type RetainerChecks, type RetainerGenerateRequest } from '@litigation/shared';
import { checkRetainerTarget } from '../retainerService.js';
import { prepareRetainerDownloads } from '../retainerDownload.js';
import { verifyCaseDirectory } from '../caseDirectoryGuard.js';
import { replyRetainerError } from './shared.js';
import { getCaseRow } from '../db.js';
import { getRetainerTemplateRegistryReport, listTemplateGenerationRecords, selectRetainerTemplates, type UnverifiedLegacyLink } from '../templateRegistry.js';
import { collectRetainerFieldIssues } from '../retainerValidation.js';
import { checkRetainerGeneratorFields, getRetainer342TemplateCatalog, selectRetainer342Templates } from '../retainer342Service.js';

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
    let expectedDirectory: string | undefined;
    try {
      expectedDirectory = verifyCaseDirectory(req.params.caseId).directoryToken;
    } catch (error) {
      warnings.push('仅展示本机留痕。' + (error as Error).message);
    }
    const unverifiedLinks: UnverifiedLegacyLink[] = [];
    let records = listTemplateGenerationRecords(req.params.caseId, row.rootPath, warnings, { localOnly: !expectedDirectory, unverifiedLinks });
    if (expectedDirectory) {
      try {
        verifyCaseDirectory(req.params.caseId, { expectedDirectory });
        prepareRetainerDownloads(records, warnings, unverifiedLinks);
      } catch (error) {
        warnings.push('仅展示本机留痕。' + (error as Error).message);
        records = listTemplateGenerationRecords(req.params.caseId, row.rootPath, warnings, { localOnly: true });
      }
    }
    return { caseId: req.params.caseId, records, ...(warnings.length ? { degraded: true, warnings } : {}) };
  });

  app.post<{ Params: { caseId: string }; Body: { expectedDirectory: string; targetDir?: string } }>(
    '/api/cases/:caseId/retainer/target', async (req, reply) => {
      if (!req.body?.expectedDirectory || (req.body.targetDir !== undefined && typeof req.body.targetDir !== 'string')) {
        return reply.code(400).send({ error: '请重新选择案件和保存位置' });
      }
      try {
        return checkRetainerTarget(req.params.caseId, req.body.targetDir?.trim(), req.body).target;
      } catch (error) {
        return replyRetainerError(reply, error);
      }
    }
  );

  app.post<{ Params: { caseId: string }; Body: Partial<RetainerGenerateRequest> & RetainerChecks & { includeIntakeProfile?: boolean; proposedPatch?: RetainerChecks['expectedProfile'] } }>(
    '/api/cases/:caseId/retainer/validate',
    async (req, reply) => {
      const input = req.body || {};
      const row = verifyCaseDirectory(req.params.caseId, { expectedDirectory: input.expectedDirectory });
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
      if (!issues.length) {
        try {
          const preflight = (checks: RetainerChecks) => {
            const current = checkRetainerTarget(req.params.caseId, input.targetDir?.trim(), checks);
            const expected: RetainerChecks['expectedProfile'] = retainerProfileSnapshot(row.profile);
            // 向导重试允许用户把草稿核成与旧档完全相同的待保存值。根档仍须匹配，
            // 实际 PATCH 按完整条件独立核对，生成和发布从不接受这项预检提示。
            const { secondary, profile } = current.checked;
            if (input.includeIntakeProfile && input.proposedPatch && secondary) {
              assertCaseProfileExpected(profile, expected);
              for (const key of ['court', 'attorney', 'ourParties', 'opponentParties'] as const) {
                if (Object.hasOwn(input.proposedPatch, key) && isDeepStrictEqual(input.proposedPatch[key], secondary[key])) {
                  delete expected[key];
                }
              }
            }
            assertCheckedProfileExpected(current.checked, expected);
            return current;
          };
          let current = preflight({
            expectedDirectory: row.directoryToken, expectedTarget: input.expectedTarget, expectedProfile: input.expectedProfile
          });
          const check = checkRetainerGeneratorFields(input);
          if (check) {
            const problem = await check;
            if (problem) issues.push(problem);
            current = preflight({ ...current.target, expectedProfile: input.expectedProfile });
          }
          if (input.includeIntakeProfile === true && !issues.length) {
            return { ok: true, issues, target: current.target, intakeProfile: retainerProfileSnapshot(current.checked.profile) };
          }
        } catch (error) {
          const { code, fields } = error as { code?: string; fields?: string[] };
          if (code === 'CASE_PROFILE_CONFLICT') return reply.code(409).send({ message: (error as Error).message, code, fields });
          return replyRetainerError(reply, error);
        }
      }
      return { ok: issues.length === 0, issues };
    }
  );
}
