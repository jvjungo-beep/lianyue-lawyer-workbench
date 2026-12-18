/**
 * 模块 6 真实模型抽取冒烟（合成材料 + 临时存储；不触碰真实案卷/主库）。
 *
 * 说明：本脚本为控制耗时，仅将 PRO 4000 OCR 传输层注入为固定合成页文本；
 * 其余链路（skill prepare → import-text → 真实 chat 模型 worker → validate_facts.py → render → API 视图）均为真实执行。
 * 真实 PRO 4000 传输在 factChronologyService.test.ts 用注入断言 forceMineru=true 验证，生产默认调用 parseDocumentForFactExtraction。
 *
 * 用法：pnpm --filter @litigation/server exec tsx ../../scripts/mod6-real-fact-smoke.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-mod6-real-smoke-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-mod6-real-smoke-private-')));

const { createNewCase } = await import('../apps/server/src/caseManager.js');
// scripts/ 在仓库根，解析不到仅安装在 apps/server 下的 pdf-lib；显式从其已构建的 ESM 入口载入。
const { PDFDocument } = await import('../apps/server/node_modules/pdf-lib/dist/pdf-lib.esm.js');
const { closeDb } = await import('../apps/server/src/db.js');
const { registerCaseFile } = await import('../apps/server/src/wordEditor.js');
const {
  getFactChronologyView,
  runFactChronologyForDocument
} = await import('../apps/server/src/factChronologyService.js');

const reportPath = path.join(os.tmpdir(), `mod6-real-fact-smoke-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
const report: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  mode: '真实模型抽取 + 注入合成 OCR 页文本 + 临时存储',
  note: '不包含密钥；不触碰真实案卷或正式数据库；合成材料仅用于验证抽取管线。'
};
let exitCode = 0;
let caseId = '';

try {
  const created = createNewCase({ caseName: '合成模块6真实抽取冒烟案', causeOfAction: '买卖合同纠纷', businessCategory: 'civil' });
  caseId = created.profile.caseId;
  const relPath = '06_待确认收件箱/待人工复核归档/合成-事实梳理真实冒烟.pdf';
  const absPath = path.join(created.rootPath, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  pdf.addPage([300, 400]);
  fs.writeFileSync(absPath, Buffer.from(await pdf.save()));
  const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });

  const fakeOcr = async () => ({
    pages: [
      {
        pageNumber: 1,
        text: '补充协议\n签约日期：2024年5月21日\n甲方：合成甲有限公司\n乙方：合成乙有限公司\n第一条 乙方应于2024年5月25日前向甲方支付60000元。',
        locatorType: 'physical_page' as const
      },
      {
        pageNumber: 2,
        text: '微信聊天记录\n2025年3月1日，合成乙有限公司法定代表人称：明天安排付款。\n2025年3月2日，合成甲有限公司员工表示：尚未收到款。',
        locatorType: 'physical_page' as const
      }
    ],
    pageCount: 2,
    parseMethod: 'mineru_ocr' as const,
    parseStatus: 'ready' as const,
    visualNotes: '合成 OCR 注入（仅本冒烟脚本）'
  });

  const result = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: fakeOcr as never,
    maxAttempts: 2
  });
  report.ok = result.ok;
  report.status = result.status;
  report.message = result.message;
  report.validation = result.validation;
  report.counts = result.batch ? {
    persons: result.batch.persons?.length,
    excerpts: result.batch.excerpts?.length,
    facts: result.batch.facts?.length,
    events: result.batch.chronology?.events.length,
    coverage: result.batch.coverage
  } : undefined;
  report.verifiedOriginalCheckedCount = result.batch?.facts?.filter((fact) => fact.reading_status === 'original_checked').length;
  report.sampleFacts = result.batch?.facts?.slice(0, 8).map((fact) => ({
    fact_id: fact.fact_id,
    statement: fact.statement,
    time_text: fact.time_text,
    time_precision: fact.time_precision,
    content_nature: fact.content_nature,
    proof_scope: fact.proof_scope,
    reading_status: fact.reading_status
  }));
  const view = getFactChronologyView(caseId);
  report.apiView = {
    status: view.status,
    reviewStatus: view.batches[0]?.reviewStatus,
    confirmedExportAvailable: view.batches[0]?.confirmedExportAvailable,
    hasOnlyTextRead: (view.batches[0]?.facts || []).every((fact) => fact.reading_status === 'text_read')
  };
  report.finishedAt = new Date().toISOString();
  if (!result.ok) exitCode = 1;
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  report.finishedAt = new Date().toISOString();
  exitCode = 1;
} finally {
  try { closeDb(); } catch { /* ignore */ }
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  if (process.env.KINGLEX_DATA_ROOT) {
    try { fs.rmSync(process.env.KINGLEX_DATA_ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

console.log(JSON.stringify({ ok: report.ok, status: report.status, reportPath, counts: report.counts, validation: report.validation, apiView: report.apiView, error: report.error }, null, 2));
process.exit(exitCode);
