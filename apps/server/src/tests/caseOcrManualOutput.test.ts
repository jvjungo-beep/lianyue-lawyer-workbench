import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ocr-manual-output-')));
process.env.CASE_STORAGE_ROOT = storage;
const { createNewCase, closeAllCaseWatchers, computeSha256 } = await import('../caseManager.js');
const { runCaseIncrementalOcr, OCR_MANIFEST_REL } = await import('../caseOcrService.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(storage, { recursive: true, force: true });
});

interface ManifestEntryWithOutputProtection {
  sourceRelPath: string;
  outputRelPath: string;
  outputSha256?: string;
  preservedManualRelPath?: string;
  status: string;
}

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
