import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-case-ocr-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { getCaseOcrStatus, runCaseIncrementalOcr, OCR_OUTPUT_DIR, OCR_LOG_REL } = await import('../caseOcrService.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('本案 PDF 增量转 MD：初次写入独立子目录、仅增量识别新增/变更文件并记录日志', async () => {
  const created = createNewCase({ caseName: '增量OCR测试案件' });
  const caseId = created.profile.caseId;
  const caseRoot = created.rootPath;

  const pdf1 = path.join(caseRoot, '02_我方提交材料', '01_诉状与核心文书', '起诉状.pdf');
  const pdf2 = path.join(caseRoot, '03_对方材料', '对方答辩状.pdf');
  fs.mkdirSync(path.dirname(pdf1), { recursive: true });
  fs.mkdirSync(path.dirname(pdf2), { recursive: true });
  fs.writeFileSync(pdf1, '%PDF-1.4 fake-pdf-1');
  fs.writeFileSync(pdf2, '%PDF-1.4 fake-pdf-2');

  const initialStatus = getCaseOcrStatus(caseId);
  assert.equal(initialStatus.totalPdfs, 2);
  assert.equal(initialStatus.doneCount, 0);
  assert.equal(initialStatus.pendingCount, 2);
  assert.ok(initialStatus.entries.every((e) => e.batchKind === 'initial' && e.status === 'pending_new'));

  const calls: string[] = [];
  let tick = 0;
  const mockDeps = {
    now: () => new Date(Date.UTC(2026, 10, 29, 8, 0, tick++)),
    parsePdf: async (_buf: Buffer, fileName: string) => {
      calls.push(fileName);
      return { markdown: `# ${fileName} OCR内容`, pageCount: 3 };
    }
  };

  // Run 1: initial full OCR
  const run1 = await runCaseIncrementalOcr(caseId, {}, mockDeps);
  assert.equal(calls.length, 2);
  assert.equal(run1.summary.doneCount, 2);
  assert.equal(run1.summary.pendingCount, 0);
  assert.equal(run1.run?.mode, 'initial');
  assert.equal(run1.run?.convertedCount, 2);

  const md1 = path.join(caseRoot, OCR_OUTPUT_DIR, '02_我方提交材料', '01_诉状与核心文书', '起诉状.md');
  const md2 = path.join(caseRoot, OCR_OUTPUT_DIR, '03_对方材料', '对方答辩状.md');
  assert.equal(fs.existsSync(md1), true);
  assert.equal(fs.existsSync(md2), true);
  assert.match(fs.readFileSync(md1, 'utf-8'), /# 起诉状\.pdf OCR内容/);

  const logPath = path.join(caseRoot, OCR_LOG_REL);
  assert.equal(fs.existsSync(logPath), true);
  assert.match(fs.readFileSync(logPath, 'utf-8'), /初次全量 OCR/);

  // Run 2 without adding any PDF: 0 MinerU calls, no duplicate MD files
  calls.length = 0;
  const run2 = await runCaseIncrementalOcr(caseId, {}, mockDeps);
  assert.equal(calls.length, 0);
  assert.equal(run2.run, null);

  // Add 1 new PDF and modify 1 existing PDF -> only these 2 are processed incrementally
  const pdf3 = path.join(caseRoot, '07_客户补充材料', '补充发票.pdf');
  fs.mkdirSync(path.dirname(pdf3), { recursive: true });
  fs.writeFileSync(pdf3, '%PDF-1.4 fake-pdf-3-new');
  fs.writeFileSync(pdf2, '%PDF-1.4 fake-pdf-2-modified-content');

  const statusAfterAdd = getCaseOcrStatus(caseId);
  assert.equal(statusAfterAdd.totalPdfs, 3);
  assert.equal(statusAfterAdd.doneCount, 1);
  assert.equal(statusAfterAdd.pendingCount, 2);
  assert.equal(statusAfterAdd.entries.find((e) => e.sourceRelPath.endsWith('补充发票.pdf'))?.batchKind, 'incremental');
  assert.equal(statusAfterAdd.entries.find((e) => e.sourceRelPath.endsWith('对方答辩状.pdf'))?.batchKind, 'updated');

  calls.length = 0;
  const run3 = await runCaseIncrementalOcr(caseId, {}, mockDeps);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.sort(), ['补充发票.pdf', '对方答辩状.pdf'].sort());
  assert.equal(run3.run?.mode, 'incremental');
  assert.equal(run3.run?.skippedCount, 1);
  assert.equal(run3.run?.convertedCount, 2);
  assert.equal(run3.summary.doneCount, 3);
  assert.equal(run3.summary.pendingCount, 0);

  // Ensure no duplicate _2.md files were produced
  const dir3 = fs.readdirSync(path.join(caseRoot, OCR_OUTPUT_DIR, '03_对方材料'));
  assert.deepEqual(dir3, ['对方答辩状.md']);
  const logContent = fs.readFileSync(logPath, 'utf-8');
  assert.match(logContent, /增量 OCR/);
  assert.match(logContent, /后续新增增量/);
  assert.match(logContent, /内容更新重识/);

  // Deleting an MD triggers missing_output status and regenerates on next run
  const md3 = path.join(caseRoot, OCR_OUTPUT_DIR, '07_客户补充材料', '补充发票.md');
  fs.unlinkSync(md3);
  const statusAfterDelete = getCaseOcrStatus(caseId);
  assert.equal(statusAfterDelete.entries.find((e) => e.sourceRelPath.endsWith('补充发票.pdf'))?.status, 'pending_missing_output');
  calls.length = 0;
  await runCaseIncrementalOcr(caseId, {}, mockDeps);
  assert.deepEqual(calls, ['补充发票.pdf']);
  assert.equal(fs.existsSync(md3), true);
});
