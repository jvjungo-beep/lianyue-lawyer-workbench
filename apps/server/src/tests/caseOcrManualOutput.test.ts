import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ocr-manual-output-')));
process.env.CASE_STORAGE_ROOT = storage;
const { createNewCase, closeAllCaseWatchers, computeSha256 } = await import('../caseManager.js');
const { runCaseIncrementalOcr, OCR_LOG_REL, OCR_MANIFEST_REL } = await import('../caseOcrService.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(storage);
});

interface ManifestEntryWithOutputProtection {
  sourceRelPath: string;
  outputRelPath: string;
  outputSha256?: string;
  preservedManualRelPath?: string;
  status: string;
}

test('根目录首次同名识别预留日志路径，子目录同名件仍按原路径输出', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '合成日志重名' });
  const sources = ['_OCR识别日志.pdf', '卷/_OCR识别日志.pdf'];
  fs.mkdirSync(path.join(rootPath, '卷'), { recursive: true });
  for (const source of sources) fs.writeFileSync(path.join(rootPath, source), source);
  const run = () => runCaseIncrementalOcr(profile.caseId, {
    folderRelPath: '.', allowRootFolder: true, restrictToSelectedPaths: true, selectedPaths: sources
  }, { parsePdf: async buffer => ({ markdown: '合成正文' + buffer.toString(), pageCount: 1 }) });
  const first = await run();
  assert.equal(first.run?.convertedCount, 2);
  const log = fs.readFileSync(path.join(rootPath, OCR_LOG_REL), 'utf8');
  assert.doesNotMatch(log, /合成正文/);
  for (const source of sources) {
    const entry = first.summary.entries.find(item => item.sourceRelPath === source) as ManifestEntryWithOutputProtection;
    if (source === sources[0]) assert.match(entry.outputRelPath, /_OCR识别日志_系统更新_/);
    else assert.equal(entry.outputRelPath, 'OCR_Markdown/卷/_OCR识别日志.md');
    assert.equal(entry.preservedManualRelPath, undefined);
    const bytes = fs.readFileSync(path.join(rootPath, entry.outputRelPath));
    assert.ok(bytes.toString().includes('合成正文' + source));
    assert.equal(entry.outputSha256, computeSha256(bytes));
    assert.ok(log.includes(entry.outputRelPath));
  }
  assert.equal((await run()).run, null);
});

for (const [label, source, reserved, existingLog = false] of [
  ['小写', '_ocr识别日志.pdf', true],
  ['混合大小写', '_Ocr识别日志.pdf', true],
  ['已有日志', '_ocr识别日志.pdf', true, true],
  ['近似名', '_ocr识别日志复核.pdf', false],
  ['子目录', '卷/_ocr识别日志.pdf', false]
] as const) {
  test(`日志名占位（${label}）保留正文及同案后续识别`, async () => {
    const { rootPath, profile } = createNewCase({ caseName: '合成日志占位' + label });
    const calls: string[] = [];
    const run = (rel: string) => runCaseIncrementalOcr(profile.caseId, {
      folderRelPath: path.posix.dirname(rel), allowRootFolder: true, restrictToSelectedPaths: true, selectedPaths: [rel]
    }, { parsePdf: async buffer => {
      calls.push(buffer.toString());
      return { markdown: '合成正文' + buffer.toString(), pageCount: 1 };
    } });
    const prior = '卷/先前.pdf';
    const next = '卷/正常.pdf';
    fs.mkdirSync(path.join(rootPath, '卷'), { recursive: true });
    for (const rel of [prior, source, next]) fs.writeFileSync(path.join(rootPath, rel), rel);
    if (existingLog) assert.equal((await run(prior)).run?.convertedCount, 1);
    assert.equal((await run(source)).run?.convertedCount, 1);
    assert.equal((await run(next)).run?.convertedCount, 1);
    assert.equal((await run(source)).run, null);
    assert.deepEqual(calls, existingLog ? [prior, source, next] : [source, next]);

    const log = fs.readFileSync(path.join(rootPath, OCR_LOG_REL), 'utf8');
    assert.doesNotMatch(log, /合成正文/);
    const manifest = JSON.parse(fs.readFileSync(path.join(rootPath, OCR_MANIFEST_REL), 'utf8'));
    const entry = (manifest.entries as ManifestEntryWithOutputProtection[]).find(item => item.sourceRelPath === source)!;
    assert.equal(entry.status, 'done');
    assert.equal(entry.preservedManualRelPath, undefined);
    if (reserved) assert.match(entry.outputRelPath, /^OCR_Markdown\/_ocr识别日志_系统更新_/i);
    else assert.equal(entry.outputRelPath, 'OCR_Markdown/' + source.replace(/\.pdf$/, '.md'));
    assert.ok(log.includes(entry.outputRelPath));
    const bytes = fs.readFileSync(path.join(rootPath, entry.outputRelPath));
    assert.ok(bytes.toString().includes('合成正文' + source));
    assert.equal(entry.outputSha256, computeSha256(bytes));
  });
}

test('无登记同名文件、识别失败后重试和旧清单无摘要均不覆盖人工文件', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚构旧文件保护' });
  const source = '卷/甲.pdf';
  const existing = 'OCR_Markdown/卷/甲.md';
  fs.mkdirSync(path.join(rootPath, '卷'), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(rootPath, existing)), { recursive: true });
  fs.writeFileSync(path.join(rootPath, source), 'v1');
  fs.writeFileSync(path.join(rootPath, existing), '原有笔记');
  const options = { folderRelPath: '卷', selectedPaths: [source], retryFailed: true };
  const failed = await runCaseIncrementalOcr(profile.caseId, options, {
    parsePdf: async () => { throw new Error('模拟中断'); }
  });
  assert.equal(failed.run?.failedCount, 1);
  const run = () => runCaseIncrementalOcr(profile.caseId, options, {
    parsePdf: async (buffer) => ({ markdown: buffer.toString(), pageCount: 1 })
  });
  const first = await run();
  assert.equal(fs.readFileSync(path.join(rootPath, existing), 'utf8'), '原有笔记');
  const current = first.summary.entries[0].outputRelPath;
  assert.notEqual(current, existing);
  const manifestPath = path.join(rootPath, OCR_MANIFEST_REL);
  const oldManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  delete oldManifest.entries[0].outputSha256;
  delete oldManifest.entries[0].ctimeMs;
  fs.writeFileSync(manifestPath, JSON.stringify(oldManifest));
  assert.equal((await run()).run, null, '旧清单来源头匹配时保留可读状态');
  fs.appendFileSync(path.join(rootPath, current), '\n人工记录');
  fs.writeFileSync(path.join(rootPath, source), 'v2');
  const updated = await run();
  assert.notEqual(updated.summary.entries[0].outputRelPath, current);
  assert.match(fs.readFileSync(path.join(rootPath, current), 'utf8'), /人工记录/);
});

test('人工修改 OCR MD 后再次转换保留人工版并生成系统更新版，manifest 指向真实新文件', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟OCR人工版本保护' });
  const sourceRelPath = '证据/扫描.pdf';
  fs.mkdirSync(path.join(rootPath, '证据'), { recursive: true });
  fs.writeFileSync(path.join(rootPath, sourceRelPath), '%PDF virtual');
  const options = { folderRelPath: '证据', selectedPaths: [sourceRelPath] };
  const first = await runCaseIncrementalOcr(profile.caseId, options, {
    parsePdf: async () => ({ markdown: '系统第一版', pageCount: 1 })
  });
  const originalOutput = first.summary.entries[0].outputRelPath;
  const originalAbs = path.join(rootPath, originalOutput);
  fs.appendFileSync(originalAbs, '\n人工批注：保留我。\n');
  const manualBytes = fs.readFileSync(originalAbs);

  const second = await runCaseIncrementalOcr(profile.caseId, options, {
    parsePdf: async () => ({ markdown: '系统更新版，不覆盖人工批注', pageCount: 1 })
  });
  assert.equal(second.run?.convertedCount, 1, '人工修改后的已完件再次明确转换应生成系统版本');
  assert.deepEqual(fs.readFileSync(originalAbs), manualBytes);
  const entry = second.summary.entries[0] as typeof second.summary.entries[0] & ManifestEntryWithOutputProtection;
  assert.notEqual(entry.outputRelPath, originalOutput);
  assert.match(entry.outputRelPath, /系统更新/);
  assert.equal(entry.preservedManualRelPath, originalOutput);
  assert.match(fs.readFileSync(path.join(rootPath, entry.outputRelPath), 'utf-8'), /系统更新版/);
  assert.equal(entry.outputSha256, computeSha256(fs.readFileSync(path.join(rootPath, entry.outputRelPath))));

  const stored = JSON.parse(fs.readFileSync(path.join(rootPath, OCR_MANIFEST_REL), 'utf-8')) as { entries: ManifestEntryWithOutputProtection[] };
  const storedEntry = stored.entries.find((item) => item.sourceRelPath === sourceRelPath)!;
  assert.equal(storedEntry.outputRelPath, entry.outputRelPath);
  assert.equal(storedEntry.preservedManualRelPath, originalOutput);
  assert.equal(storedEntry.outputSha256, entry.outputSha256);
  assert.equal(storedEntry.status, 'done');
});
