import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const sourcePdf = process.env.MOD6_ACCEPTANCE_PDF || '';
if (!sourcePdf || !fs.existsSync(sourcePdf)) throw new Error('缺少 MOD6_ACCEPTANCE_PDF');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lianyue-mod6-real37-'));
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lianyue-mod6-real37-private-'));
fs.mkdirSync(root, { recursive: true });
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = privateRoot;
// 真实 37 页模块 6 验收助手（需要 MOD6_ACCEPTANCE_PDF + 已配置 PRO 4000/模型；不用于常规 CI）。
// 从仓库根运行：MOD6_ACCEPTANCE_PDF=/path/to/真实37页.pdf pnpm --filter @litigation/server exec tsx ../../scripts/acceptance/mod6-real-37-acceptance.ts
const { createNewCase, closeAllCaseWatchers } = await import('../../apps/server/src/caseManager.js');
const { closeDb } = await import('../../apps/server/src/db.js');
const { registerCaseFile } = await import('../../apps/server/src/wordEditor.js');
const { getFactChronologyView, runFactChronologyForDocument } = await import('../../apps/server/src/factChronologyService.js');
const startedAt = new Date().toISOString();
const stageTimes: Array<{ at: string; message: string }> = [];
const progress = (message: string) => {
  const at = new Date().toISOString();
  stageTimes.push({ at, message });
  console.log(`[acceptance ${at}] ${message}`);
};
const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sourceShaBefore = sha(sourcePdf);
const created = createNewCase({ caseName: '模块6真实案卷验收（临时库）', causeOfAction: '买卖合同纠纷', businessCategory: 'civil' });
const caseId = created.profile.caseId;
const relPath = '06_待确认收件箱/待人工复核归档/2-2 证据材料(OCR)_副本.pdf';
const targetPdf = path.join(created.rootPath, ...relPath.split('/'));
fs.mkdirSync(path.dirname(targetPdf), { recursive: true });
fs.copyFileSync(sourcePdf, targetPdf, fs.constants.COPYFILE_EXCL);
progress(`临时案件 ${caseId} 与 PDF 副本已建立，源 PDF SHA=${sourceShaBefore.slice(0, 12)}… 页大小=${fs.statSync(targetPdf).size}`);
const regStart = Date.now();
const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });
progress(`已登记 PDF 为文档 ${registered.document.id}（previewOnly 本地解析 ${Date.now() - regStart}ms）`);
let runResult: unknown = null;
let error: unknown = null;
try {
  runResult = await runFactChronologyForDocument(caseId, registered.document.id, { onProgress: progress, maxAttempts: 2 });
} catch (caught) {
  error = caught;
}
const view = getFactChronologyView(caseId);
const batch = ((runResult as { batch?: any } | null)?.batch) || view.batches[0] || null;
const sourceShaAfter = sha(sourcePdf);
const skillCaseDir = path.join(root, '.litigation_index', 'fact-chronology', caseId);
let effectiveTextPath = '';
let effectiveTextAnchors: number[] = [];
let effectiveTextSha = '';
let validationStored: unknown = null;
let manifest: Record<string, unknown> | null = null;
let revisionAbs = '';
if (batch?.batchFolder && batch?.revisionId) {
  revisionAbs = path.join(skillCaseDir, batch.batchFolder, 'work', 'revisions', batch.revisionId);
  const materials = JSON.parse(fs.readFileSync(path.join(revisionAbs, 'materials.json'), 'utf-8')) as Array<Record<string, unknown>>;
  const material = materials[0] || {};
  if (typeof material.effective_text === 'string') effectiveTextPath = path.join(skillCaseDir, material.effective_text);
  if (effectiveTextPath && fs.existsSync(effectiveTextPath)) {
    const text = fs.readFileSync(effectiveTextPath, 'utf-8');
    effectiveTextSha = sha(effectiveTextPath);
    effectiveTextAnchors = Array.from(text.matchAll(/<!--\s*=+\s*PDF页序\s+P(\d+)\s*=+\s*-->/g)).map((m) => Number(m[1]));
  }
  try { validationStored = JSON.parse(fs.readFileSync(path.join(revisionAbs, 'validation.json'), 'utf-8')); } catch {}
  try { manifest = JSON.parse(fs.readFileSync(path.join(revisionAbs, 'manifest.json'), 'utf-8')); } catch {}
}
const summary = {
  startedAt, finishedAt: new Date().toISOString(), root, privateRoot, caseId, sourcePdfSha256: sourceShaBefore, sourceUnchanged: sourceShaBefore === sourceShaAfter,
  sourcePageCountClaimed: 37, batchFolder: batch?.batchFolder, batchId: batch?.batchId, revisionId: batch?.revisionId, revisionAbs,
  runStatus: (runResult as { status?: string } | null)?.status, ok: (runResult as { ok?: boolean } | null)?.ok, message: (runResult as { message?: string } | null)?.message,
  error: error ? (error instanceof Error ? error.stack || error.message : String(error)) : null,
  counts: { persons: batch?.persons?.length || 0, excerpts: batch?.excerpts?.length || 0, facts: batch?.facts?.length || 0, events: batch?.chronology?.events?.length || 0, coverage: batch?.coverage, validationCounts: batch?.validation?.counts },
  validation: batch?.validation,
  batchStatus: batch?.status, reviewStatus: batch?.reviewStatus, confirmedExportAvailable: batch?.confirmedExportAvailable,
  ocrMethod: batch?.ocrMethod, ocrPageCount: batch?.ocrPageCount, ocrAnchorCount: batch?.ocrAnchorCount, effectiveTextAnchors_count: effectiveTextAnchors.length,
  effectiveTextPagesMatch: effectiveTextAnchors.length === 37 && effectiveTextAnchors.every((p, i) => p === i + 1), effectiveTextSha256: effectiveTextSha,
  storedValidation: validationStored, manifestFinalized: manifest?.finalized, contentReviewExists: revisionAbs ? fs.existsSync(path.join(revisionAbs, 'content_review.json')) : false,
  readingStatusCounts: (batch?.facts || []).reduce((acc: Record<string, number>, f: any) => { acc[f.reading_status] = (acc[f.reading_status] || 0) + 1; return acc; }, {}),
  verificationStatusCounts: (batch?.excerpts || []).reduce((acc: Record<string, number>, q: any) => { acc[q.verification_status] = (acc[q.verification_status] || 0) + 1; return acc; }, {}),
  identityStatusCounts: (batch?.persons || []).reduce((acc: Record<string, number>, p: any) => { acc[p.identity_status] = (acc[p.identity_status] || 0) + 1; return acc; }, {}),
  warnings: batch?.validation?.warnings || [], errors: batch?.validation?.errors || [],
  stageTimes,
  fullFacts: (batch?.facts || []).map((f: any) => ({ fact_id: f.fact_id, time_text: f.time_text, statement: f.statement, time_precision: f.time_precision, proof_scope: f.proof_scope, content_nature: f.content_nature, reading_status: f.reading_status, source_excerpt_ids: f.source_excerpt_ids, block_ids: f.block_ids, person_ids: f.person_ids })),
  fullExcerpts: (batch?.excerpts || []).map((q: any) => ({ excerpt_id: q.excerpt_id, locator: q.locator, literal_text: q.literal_text, block_ids: q.block_ids, verification_status: q.verification_status, fact_ids: q.fact_ids })),
  persons: (batch?.persons || []).map((p: any) => ({ person_id: p.person_id, display_name: p.display_name, person_type: p.person_type, identity_status: p.identity_status, pending: p.pending, role_values: (p.roles || []).map((r: any) => r.value) })),
  sampleChronologyEvents: (batch?.chronology?.events || []).slice(0, 8)
};
const reportPath = path.join(os.tmpdir(), `mod6-real-37-acceptance-report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2), 'utf-8');
console.log(JSON.stringify({ reportPath, root, caseId, ok: summary.ok, status: summary.runStatus, counts: summary.counts, validationStatus: summary.validation?.status, errors: summary.errors, warningCount: summary.warnings.length, ocrPageCount: summary.ocrPageCount, ocrAnchorCount: summary.ocrAnchorCount, effectiveTextPagesMatch: summary.effectiveTextPagesMatch, sourceUnchanged: summary.sourceUnchanged, reviewStatus: summary.reviewStatus, confirmedExportAvailable: summary.confirmedExportAvailable, readingStatusCounts: summary.readingStatusCounts, verificationStatusCounts: summary.verificationStatusCounts, identityStatusCounts: summary.identityStatusCounts, error: summary.error }, null, 2));
closeDb();
