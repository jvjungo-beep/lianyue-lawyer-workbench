import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseOcrFileEntry, CaseOcrRunRecord } from '@litigation/shared';
import { makeDirLink, makeFileLink, removeDirLink, removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-case-ocr-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { getCaseOcrStatus, runCaseIncrementalOcr, OCR_OUTPUT_DIR, OCR_MANIFEST_REL, OCR_LOG_REL } = await import('../caseOcrService.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

function writePdf(caseRoot: string, relPath: string, text = relPath) {
  const file = path.join(caseRoot, relPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `%PDF-1.4 fake ${text}`);
  return file;
}

function readManifest(caseRoot: string): { entries: CaseOcrFileEntry[]; runs: CaseOcrRunRecord[] } {
  return JSON.parse(fs.readFileSync(path.join(caseRoot, OCR_MANIFEST_REL), 'utf-8'));
}

function fakeParser(calls: string[]) {
  return {
    parsePdf: async (_buffer: Buffer, fileName: string) => {
      calls.push(fileName);
      return { markdown: `# ${fileName} OCR内容`, pageCount: 3 };
    }
  };
}

test('所选目录仅显示自身和子树，转换勾选项，保留其他目录和旧台账', async () => {
  const { rootPath: caseRoot, profile: { caseId } } = createNewCase({ caseName: '目录OCR测试' });
  const folderRelPath = '证据';
  const direct = '证据/起诉状.pdf';
  const nested = '证据/01_核心文书/合同.PDF';
  const sibling = '证据备份/答辩.pdf';
  const directPdf = writePdf(caseRoot, direct);
  writePdf(caseRoot, nested);
  const siblingPdf = writePdf(caseRoot, sibling);
  writePdf(caseRoot, '根目录.pdf');
  writePdf(caseRoot, '证据/.隐藏/扫描件.pdf');
  writePdf(caseRoot, 'OCR_Markdown/旧文件.pdf');

  const initial = getCaseOcrStatus(caseId, folderRelPath);
  assert.equal(initial.folderRelPath, folderRelPath);
  assert.deepEqual(initial.entries.map((entry) => entry.sourceRelPath).sort(), [direct, nested].sort());
  assert.equal(initial.doneCount, 0);
  assert.equal(initial.pendingCount, 2);
  assert.equal(fs.existsSync(path.join(caseRoot, OCR_MANIFEST_REL)), false);

  const calls: string[] = [];
  const deps = fakeParser(calls);
  const run = await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [nested, nested] }, deps);
  assert.deepEqual(calls, ['合同.PDF']);
  assert.equal(run.summary.running, false);
  assert.equal(run.summary.doneCount, 1);
  assert.equal(run.summary.pendingCount, 1);
  assert.equal(run.run?.mode, 'initial');
  assert.equal(run.run?.folderRelPath, folderRelPath);
  const nestedMd = path.join(caseRoot, OCR_OUTPUT_DIR, '证据/01_核心文书/合同.md');
  assert.match(fs.readFileSync(nestedMd, 'utf-8'), /# 合同\.PDF OCR内容/);
  assert.equal(fs.existsSync(path.join(caseRoot, OCR_OUTPUT_DIR, '证据/起诉状.md')), false);
  assert.equal(fs.existsSync(path.join(caseRoot, OCR_OUTPUT_DIR, '证据备份/答辩.md')), false);

  const skipped = await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [nested] }, deps);
  assert.equal(skipped.run, null);
  assert.deepEqual(calls, ['合同.PDF']);

  const siblingRun = await runCaseIncrementalOcr(caseId, { folderRelPath: '证据备份', selectedPaths: [sibling] }, deps);
  assert.deepEqual(siblingRun.summary.entries.map((entry) => entry.sourceRelPath), [sibling]);
  assert.equal(siblingRun.summary.runs.length, 1);
  const stored = readManifest(caseRoot);
  const legacy = stored.runs[1];
  delete legacy.folderRelPath;
  fs.writeFileSync(path.join(caseRoot, OCR_MANIFEST_REL), JSON.stringify(stored));
  const siblingEntry = stored.entries.find((entry) => entry.sourceRelPath === sibling);
  fs.unlinkSync(siblingPdf);

  writePdf(caseRoot, nested, '修改版');
  assert.equal(getCaseOcrStatus(caseId, folderRelPath).entries.find((entry) => entry.sourceRelPath === nested)?.status, 'pending_updated');
  const updated = await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [nested, direct] }, deps);
  assert.equal(updated.run?.mode, 'incremental');
  assert.equal(updated.run?.convertedCount, 2);
  assert.equal(updated.summary.runs.length, 2);
  assert.deepEqual(fs.readdirSync(path.dirname(nestedMd)), ['合同.md']);
  assert.deepEqual(readManifest(caseRoot).entries.find((entry) => entry.sourceRelPath === sibling), siblingEntry);
  assert.ok(readManifest(caseRoot).runs.some((record) => record.runId === legacy.runId && record.folderRelPath === undefined));
  assert.match(fs.readFileSync(path.join(caseRoot, OCR_LOG_REL), 'utf-8'), /内容更新重识/);

  fs.unlinkSync(nestedMd);
  assert.equal(getCaseOcrStatus(caseId, folderRelPath).entries.find((entry) => entry.sourceRelPath === nested)?.status, 'pending_missing_output');
  fs.unlinkSync(directPdf);
  const restored = await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [nested] }, deps);
  assert.equal(restored.summary.doneCount, 1);
  assert.equal(restored.summary.totalPdfs, 1);
  assert.ok(fs.existsSync(nestedMd));
  assert.equal(readManifest(caseRoot).entries.find((entry) => entry.sourceRelPath === direct)?.removedFromSource, true);
  assert.deepEqual(readManifest(caseRoot).entries.find((entry) => entry.sourceRelPath === sibling), siblingEntry);
});

test('只转其他 PDF 不会把旧输出误认作新版，等长且保持时间也重核所选来源', async () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '虚构增量核对' });
  const a = '卷/甲.pdf';
  const b = '卷/乙.pdf';
  const original = writePdf(rootPath, a, 'v1');
  writePdf(rootPath, b);
  const run = (selected: string) => runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [selected] }, {
    parsePdf: async (buffer) => ({ markdown: buffer.toString(), pageCount: 1 })
  });
  await run(a);
  const stamp = new Date('2026-01-02T00:00:00Z');
  writePdf(rootPath, a, 'v2-expanded');
  fs.utimesSync(original, stamp, stamp);
  await run(b);
  const status = () => getCaseOcrStatus(caseId, '卷').entries.find(e => e.sourceRelPath === a)?.status;
  assert.equal(status(), 'pending_updated');
  assert.equal((await run(b)).run, null);
  assert.equal(status(), 'pending_updated');
  assert.equal((await run(a)).run?.convertedCount, 1);
  assert.equal(status(), 'done');
  writePdf(rootPath, a, 'v3-expanded');
  fs.utimesSync(original, stamp, stamp);
  assert.equal((await run(a)).run?.convertedCount, 1);
  assert.match(fs.readFileSync(path.join(rootPath, OCR_OUTPUT_DIR, '卷/甲.md'), 'utf8'), /v3-expanded/);
  assert.equal((await run(a)).run, null);
});

test('同步噪音与冲突副本的整个路径段都排除，明确选择时返回原因', async () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '虚构过滤测试' });
  const noise = ['卷/~$临时.pdf', '卷/样本（冲突副本）.pdf', '卷/目录（冲突副本）/甲.pdf', '卷/临时.partial/乙.pdf'];
  for (const rel of [...noise, '卷/正常.pdf']) writePdf(rootPath, rel);
  assert.deepEqual(getCaseOcrStatus(caseId, '卷').entries.map(e => e.sourceRelPath), ['卷/正常.pdf']);
  for (const rel of noise) {
    await assert.rejects(runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [rel] }, fakeParser([])), /临时文件|冲突副本/);
    assert.ok(fs.existsSync(path.join(rootPath, rel)));
  }
});

test('拒绝空选择、越界目录和失效文件，失败项需勾选并显式允许重试', async () => {
  const { rootPath: caseRoot, profile: { caseId } } = createNewCase({ caseName: '选择边界OCR测试' });
  const folderRelPath = '证据';
  const selected = '证据/失败件.pdf';
  const unselected = '证据/未勾选.pdf';
  const sibling = '证据2/范围外.pdf';
  writePdf(caseRoot, selected);
  writePdf(caseRoot, unselected);
  writePdf(caseRoot, sibling);
  fs.writeFileSync(path.join(caseRoot, '证据/不可转换.txt'), '文档');
  fs.mkdirSync(path.join(caseRoot, '证据/目录.pdf'));
  const calls: string[] = [];
  const deps = fakeParser(calls);

  for (const badFolder of ['', '.', '..', '证据/../证据2', '证据//目录.pdf', '证据/', '/证据', 'C:/证据', '证据\\目录.pdf', '证据/不可转换.txt', OCR_OUTPUT_DIR.toLowerCase()]) {
    assert.throws(() => getCaseOcrStatus(caseId, badFolder));
  }
  await assert.rejects(runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [] }, deps), /至少勾选/);
  for (const badSelection of [sibling, '证据/../证据2/范围外.pdf', '证据/失效.pdf', '证据/不可转换.txt', '证据/目录.pdf']) {
    await assert.rejects(runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [selected, badSelection] }, deps));
  }
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(path.join(caseRoot, OCR_OUTPUT_DIR)), false);

  const failed = await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [selected] }, {
    parsePdf: async () => { throw new Error('模拟 MinerU 失败'); }
  });
  assert.equal(failed.summary.failedCount, 1);
  assert.equal(failed.run?.failedCount, 1);
  const skipped = await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [selected], retryFailed: false }, deps);
  assert.equal(skipped.run, null);
  await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [unselected], retryFailed: true }, deps);
  assert.deepEqual(calls, ['未勾选.pdf']);
  const retried = await runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [selected], retryFailed: true }, deps);
  assert.equal(retried.summary.doneCount, 2);
  assert.deepEqual(calls, ['未勾选.pdf', '失败件.pdf']);
});

test('拒绝源目录、文件和输出路径的符号链接，包括识别开始后的目录替换', async () => {
  const { rootPath: caseRoot, profile: { caseId } } = createNewCase({ caseName: '符号链接OCR测试' });
  const folderRelPath = '证据';
  const selected = '证据/正文.pdf';
  writePdf(caseRoot, selected);
  const outside = fs.mkdtempSync(path.join(root, 'outside-ocr-'));
  const outsidePdf = writePdf(outside, '外部.pdf');
  makeDirLink(outside, path.join(caseRoot, '外链目录'));
  makeDirLink(outside, path.join(caseRoot, '证据/外链目录'));
  makeFileLink(outsidePdf, path.join(caseRoot, '证据/外链.pdf'));
  makeDirLink(path.join(caseRoot, folderRelPath), path.join(caseRoot, '内链目录'));

  const calls: string[] = [];
  const deps = fakeParser(calls);
  const options = { folderRelPath, selectedPaths: [selected] };
  for (const linkedFolder of ['外链目录', '证据/外链目录', '内链目录']) {
    assert.throws(() => getCaseOcrStatus(caseId, linkedFolder), /符号链接/);
  }
  assert.deepEqual(getCaseOcrStatus(caseId, folderRelPath).entries.map((entry) => entry.sourceRelPath), [selected]);
  for (const linkedFile of ['证据/外链.pdf', '证据/外链目录/外部.pdf']) {
    await assert.rejects(runCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths: [linkedFile] }, deps), /不可用/);
  }

  const output = path.join(caseRoot, OCR_OUTPUT_DIR);
  const outputSubfolder = path.join(output, folderRelPath);
  const outsideMd = path.join(outside, '正文.md');
  const originalOutput = '保留外部内容';
  fs.writeFileSync(outsideMd, originalOutput);
  makeDirLink(outside, output);
  assert.throws(() => getCaseOcrStatus(caseId, folderRelPath), /符号链接/);
  await assert.rejects(runCaseIncrementalOcr(caseId, options, deps), /符号链接/);
  removeDirLink(output);
  fs.mkdirSync(output);

  for (const relPath of [OCR_MANIFEST_REL, OCR_LOG_REL]) {
    const linkedRecord = path.join(caseRoot, relPath);
    makeFileLink(outsideMd, linkedRecord);
    assert.throws(() => getCaseOcrStatus(caseId, folderRelPath), /符号链接/);
    await assert.rejects(runCaseIncrementalOcr(caseId, options, deps), /符号链接/);
    removeDirLink(linkedRecord);
  }

  makeDirLink(outside, outputSubfolder);
  await assert.rejects(runCaseIncrementalOcr(caseId, options, deps), /符号链接/);
  removeDirLink(outputSubfolder);
  fs.mkdirSync(outputSubfolder);
  const linkedMd = path.join(outputSubfolder, '正文.md');
  makeFileLink(outsideMd, linkedMd);
  await assert.rejects(runCaseIncrementalOcr(caseId, options, deps), /符号链接/);
  removeDirLink(linkedMd);
  assert.deepEqual(calls, []);

  const failed = await runCaseIncrementalOcr(caseId, options, {
    parsePdf: async () => {
      removeDirLink(outputSubfolder);
      makeDirLink(outside, outputSubfolder);
      return { markdown: '无效输出', pageCount: 1 };
    }
  });
  assert.equal(failed.run?.failedCount, 1);
  assert.equal(fs.readFileSync(outsideMd, 'utf-8'), originalOutput);
  assert.deepEqual(fs.readdirSync(outside).sort(), ['外部.pdf', '正文.md'].sort());
});

test('同案不同子树串行更新台账，转换期间变更源路径不会写回 MD', async () => {
  const { rootPath: caseRoot, profile: { caseId } } = createNewCase({ caseName: '并发OCR测试' });
  const first = '证据/转换件.pdf';
  const second = '参考/其他.pdf';
  const source = writePdf(caseRoot, first);
  const other = writePdf(caseRoot, second);
  const calls: string[] = [];
  let release!: () => void;
  const beforeFinish = new Promise<void>((resolve) => { release = resolve; });
  const active = runCaseIncrementalOcr(caseId, { folderRelPath: '证据', selectedPaths: [first] }, {
    parsePdf: async () => {
      await beforeFinish;
      return { markdown: '# fake', pageCount: 1 };
    }
  });
  try {
    assert.equal(getCaseOcrStatus(caseId, '参考').running, true);
    await assert.rejects(runCaseIncrementalOcr(caseId, { folderRelPath: '参考', selectedPaths: [second] }, fakeParser(calls)), /正在执行/);
    assert.deepEqual(calls, []);
    fs.unlinkSync(source);
    makeFileLink(other, source);
  } finally {
    release();
  }
  const result = await active;
  assert.equal(result.run?.failedCount, 1);
  assert.equal(fs.existsSync(path.join(caseRoot, OCR_OUTPUT_DIR, '证据/转换件.md')), false);
  assert.equal(getCaseOcrStatus(caseId, '参考').running, false);
  await runCaseIncrementalOcr(caseId, { folderRelPath: '参考', selectedPaths: [second] }, fakeParser(calls));
  assert.deepEqual(calls, ['其他.pdf']);
});
