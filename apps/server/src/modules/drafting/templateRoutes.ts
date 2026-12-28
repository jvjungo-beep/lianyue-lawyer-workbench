import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { runtimeConfig } from '../../config.js';
import { fail } from './index.js';
import { library, loadTemplate, installTemplate, renderTemplate, templateBytes } from './templates.js';
import {
  DRAFTING_TEMPLATE_LIMITS as limits,
  isDraftingTemplateDocType,
  type DraftingTemplateDocType,
} from '@litigation/shared';
export function registerTemplateCenter(app: FastifyInstance) {
  const url = '/api/drafting/templates';
  app.get(url, async () => library(runtimeConfig.caseStorageRoot));
  app.get<{ Params: { id: string } }>(url + '/:id', async (req) => {
    const { lines, fieldOnlyRows } = loadTemplate(runtimeConfig.caseStorageRoot, req.params.id);
    return fieldOnlyRows.length ? { lines, fieldOnlyRows } : { lines };
  });
  app.post<{ Querystring: { category?: string; docType?: DraftingTemplateDocType } }>(url, async (req) => {
    const docType = req.query.docType;
    if (docType !== undefined && !isDraftingTemplateDocType(docType)) return fail('模板类型无效');
    const f = await req.file({ limits: { fileSize: 8 * 1024 * 1024 } });
    if (!f) return fail('请选择 DOCX 模板');
    return installTemplate(
      runtimeConfig.caseStorageRoot,
      f.filename,
      String(req.query.category || '我的模板'),
      await f.toBuffer(),
      docType,
    );
  });
  app.post<{ Params: { id: string } }>(url + '/:id/word', async (req, reply) => {
    const data = templateBytes(runtimeConfig.caseStorageRoot, req.params.id);
    const input = z
      .object({
        parties: z
          .record(
            z.string().regex(/^\d+$/),
            z.array(z.string().trim().min(1).max(limits.party)).min(1).max(limits.partiesPerRow),
          )
          .optional(),
        values: z.array(z.string().max(limits.value)).max(500),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return fail('填写内容无效');
    const out = renderTemplate(data, input.data.values, input.data.parties);
    return reply.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(out);
  });
}
