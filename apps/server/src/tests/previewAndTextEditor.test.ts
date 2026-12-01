import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-preview-text-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { registerCaseFile } = await import('../wordEditor.js');
const { readTextContent, saveTextContent } = await import('../textEditor.js');
const { getDocumentPages } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('首次预览扫描 PDF 不调用视觉模型或 OCR', async () => {
  const created = createNewCase({ caseName: '纯预览测试案' });
  const dir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(dir, { recursive: true });
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 600]);
  pdf.addPage([420, 600]);
  const sourcePath = path.join(dir, '扫描件.pdf');
  fs.writeFileSync(sourcePath, await pdf.save());
  const previousFetch = globalThis.fetch;
  let modelRequests = 0;
  globalThis.fetch = async () => {
    modelRequests += 1;
    throw new Error('预览不得请求模型');
  };
  try {
    const result = await registerCaseFile(created.profile.caseId, '07_客户补充材料/扫描件.pdf', { previewOnly: true });
    assert.equal(result.document.parseStatus, 'ready');
    assert.equal(result.document.pageCount, 2);
    assert.match(result.document.visualNotes || '', /未调用视觉模型或 OCR/);
    assert.equal(modelRequests, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('MD／TXT 编辑保留原文、自动备份并刷新真实行号', async () => {
  const created = createNewCase({ caseName: '纯文本编辑测试案' });
  const dir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(dir, { recursive: true });
  const sourcePath = path.join(dir, '工作记录.md');
  fs.writeFileSync(sourcePath, '# 工作记录\n\n原始内容。', 'utf-8');
  const { document: doc } = await registerCaseFile(created.profile.caseId, '07_客户补充材料/工作记录.md', { previewOnly: true });
  const before = await readTextContent(doc.id);
  assert.match(before.text, /原始内容/);
  assert.match(before.sourceSha, /^[a-f0-9]{64}$/);
  const result = await saveTextContent(doc.id, '# 工作记录\n\n修改后的内容。\n第三行。', before.sourceSha);
  assert.equal(fs.existsSync(result.backupPath), true);
  assert.match(fs.readFileSync(sourcePath, 'utf-8'), /修改后的内容/);
  const pages = getDocumentPages(doc.id);
  assert.match(pages.map((page) => page.text).join('\n'), /第三行/);
  assert.equal(pages.every((page) => page.locatorType === 'line_range'), true);
  assert.equal(result.document.sha256 === doc.sha256, false);
});
