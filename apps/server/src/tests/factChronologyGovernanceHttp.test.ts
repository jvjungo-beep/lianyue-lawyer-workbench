import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { FACT_CHRONOLOGY_REVIEW_CHECKLIST, FACT_CHRONOLOGY_REVIEW_CONFIRMATION } from '@litigation/shared';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-fact-governance-http-')));
const privateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-fact-governance-http-private-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = privateRoot;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb } = await import('../db.js');
const { registerCaseFile } = await import('../wordEditor.js');
const { runFactChronologyForDocument } = await import('../factChronologyService.js');
const app = await createApp();
const UI_HEADERS = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
  await removeTempDir(privateRoot);
});

function modelOutput(blockIds: string[]): string {
  return JSON.stringify({
    excerpts: [
      { key: 'q1', block_ids: [blockIds[0]], locator: 'PDF页序 P1', literal_text: '补充协议' },
      { key: 'q2', block_ids: [blockIds[1]], locator: 'PDF页序 P2', literal_text: '2024年5月25日前' }
    ],
    persons: [
      { key: 'p1', display_name: '合成甲', person_type: 'organization', name_variants: [{ value: '合成甲', source_excerpt_keys: ['q1'] }], roles: [{ value: '甲方', source_excerpt_keys: ['q1'] }], identity_status: 'active', pending: [] },
      { key: 'p2', display_name: '合成乙', person_type: 'organization', name_variants: [{ value: '合成乙', source_excerpt_keys: ['q2'] }], roles: [{ value: '乙方', source_excerpt_keys: ['q2'] }], identity_status: 'active', pending: [] }
    ],
    facts: [
      { key: 'f1', statement: '《补充协议》载明甲方为合成甲。', person_keys: ['p1'], excerpt_keys: ['q1'], time_text: '2024年5月21日', sort_time: '2024-05-21T00:00:00+08:00', time_precision: 'exact', evidence_form: 'documentary', content_nature: 'contractual_terms', proof_scope: 'content_recorded', reading_status: 'text_read', dispute_status: 'unknown' },
      { key: 'f2', statement: '《补充协议》载明乙方应于2024年5月25日前支付60000元。', person_keys: ['p2'], excerpt_keys: ['q2'], time_text: '2024年5月25日前', sort_time: '2024-05-25T00:00:00+08:00', time_precision: 'exact', evidence_form: 'documentary', content_nature: 'contractual_terms', proof_scope: 'content_recorded', reading_status: 'text_read', dispute_status: 'unknown' }
    ],
    relations: [],
    coverage: blockIds.map((id, index) => ({ block_id: id, status: 'extracted', fact_keys: [`f${index + 1}`], reason: '' }))
  });
}

test('模块6单批复核/封存/导出 HTTP：本地守卫、实际摘要绑定、确认门禁与下载头', async () => {
  const created = createNewCase({ caseName: '事实治理HTTP测试案', causeOfAction: '买卖合同纠纷' });
  const caseId = created.profile.caseId;
  const relPath = '06_待确认收件箱/待人工复核归档/事实治理HTTP输入.pdf';
  const sourcePath = path.join(created.rootPath, ...relPath.split('/'));
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  pdf.addPage([300, 400]);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.writeFileSync(sourcePath, Buffer.from(await pdf.save()));
  const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });

  const run = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: (async () => ({
      pages: [
        { pageNumber: 1, text: '补充协议\n签约日期：2024年5月21日\n甲方：合成甲\n乙方：合成乙', locatorType: 'physical_page' as const },
        { pageNumber: 2, text: '第一条 合成乙应于2024年5月25日前向合成甲支付60000元。', locatorType: 'physical_page' as const }
      ],
      pageCount: 2,
      parseMethod: 'mineru_ocr' as const,
      parseStatus: 'ready' as const
    })) as never,
    classifier: async (messages) => {
      const ids = Array.from(new Set(messages[1].content.match(/B\d{6}/g) || []));
      assert.equal(ids.length, 2);
      return modelOutput(ids);
    },
    maxAttempts: 1
  });
  assert.equal(run.ok, true, run.message);
  const batch = run.batch!;
  const encodedFolder = encodeURIComponent(batch.batchFolder);
  const basePath = `/api/cases/${caseId}/fact-chronology/${encodedFolder}`;
  const validBody = {
    revisionId: batch.revisionId,
    expectedRevisionDigest: batch.revisionDigest,
    reviewer: '合成HTTP复核律师',
    confirmation: FACT_CHRONOLOGY_REVIEW_CONFIRMATION,
    checklist: Object.fromEntries(FACT_CHRONOLOGY_REVIEW_CHECKLIST.map((item) => [item.key, true]))
  };

  const noGuard = await app.inject({ method: 'POST', url: `${basePath}/review`, payload: validBody });
  assert.equal(noGuard.statusCode, 403, '非 GET 路由仍受本地工作台请求标识守卫');

  const reviewed = await app.inject({ method: 'POST', url: `${basePath}/review`, headers: UI_HEADERS, payload: validBody });
  assert.equal(reviewed.statusCode, 200, reviewed.body);
  assert.equal(reviewed.json().reviewed, true);

  const noConfirm = await app.inject({
    method: 'POST', url: `${basePath}/finalize`, headers: UI_HEADERS,
    payload: { revisionId: batch.revisionId, expectedRevisionDigest: batch.revisionDigest }
  });
  assert.equal(noConfirm.statusCode, 400);
  assert.equal(noConfirm.json().code, 'FACT_FINALIZE_CONFIRM_REQUIRED');

  const staleFinalize = await app.inject({
    method: 'POST', url: `${basePath}/finalize`, headers: UI_HEADERS,
    payload: { revisionId: batch.revisionId, expectedRevisionDigest: '0'.repeat(64), confirm: true }
  });
  assert.equal(staleFinalize.statusCode, 409);
  assert.equal(staleFinalize.json().code, 'FACT_REVISION_STALE');

  const beforeSeal = await app.inject({
    method: 'GET',
    url: `${basePath}/export?format=json&revisionId=${batch.revisionId}&expectedRevisionDigest=${batch.revisionDigest}`
  });
  assert.equal(beforeSeal.statusCode, 409);
  assert.equal(beforeSeal.json().code, 'FACT_NOT_FINALIZED');

  const finalized = await app.inject({
    method: 'POST', url: `${basePath}/finalize`, headers: UI_HEADERS,
    payload: { revisionId: batch.revisionId, expectedRevisionDigest: batch.revisionDigest, confirm: true }
  });
  assert.equal(finalized.statusCode, 200, finalized.body);
  assert.equal(finalized.json().finalized, true);

  const view = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/fact-chronology` });
  assert.equal(view.statusCode, 200);
  const afterBatch = view.json().batches[0];
  assert.equal(afterBatch.reviewStatus, 'finalized');
  assert.equal(afterBatch.exportAvailable, true);
  assert.equal(afterBatch.confirmedExportAvailable, true);
  assert.equal(afterBatch.revisionDigest, batch.revisionDigest);

  const exported = await app.inject({
    method: 'GET',
    url: `${basePath}/export?format=json&revisionId=${batch.revisionId}&expectedRevisionDigest=${batch.revisionDigest}`
  });
  assert.equal(exported.statusCode, 200, exported.body);
  assert.match(String(exported.headers['content-disposition']), /attachment; filename="fact-chronology-r\d+\.json"/);
  assert.equal(exported.headers['x-fact-revision-digest'], batch.revisionDigest);
  assert.equal(exported.headers['x-fact-publication-digest'], finalized.json().publicationDigest);
  const bundle = exported.json() as Record<string, any>;
  assert.equal(bundle.facts.length, 2);
  assert.equal(bundle.report.includes('事实'), true);

  const staleExport = await app.inject({
    method: 'GET',
    url: `${basePath}/export?format=json&revisionId=${batch.revisionId}&expectedRevisionDigest=${'0'.repeat(64)}`
  });
  assert.equal(staleExport.statusCode, 409);
  assert.equal(staleExport.json().code, 'FACT_REVISION_STALE');

  const reviewAfterSeal = await app.inject({ method: 'POST', url: `${basePath}/review`, headers: UI_HEADERS, payload: validBody });
  assert.equal(reviewAfterSeal.statusCode, 409);
  assert.equal(reviewAfterSeal.json().code, 'FACT_ALREADY_FINALIZED');
});
