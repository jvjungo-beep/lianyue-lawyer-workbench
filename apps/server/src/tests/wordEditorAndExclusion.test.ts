import test, { after } from 'node:test';
import { bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-word-exclude-'));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { listCases, getDocumentPages } = await import('../db.js');
const app = await createApp();

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('未登记 Word 可预览编辑备份回写，误收录可软排除并恢复', async () => {
  const created = createNewCase({ caseName: 'Word 与排除测试案' });
  const caseId = created.profile.caseId;
  const word = new Document({
    sections: [{ properties: {}, children: [new Paragraph({ children: [new TextRun('原合同第一条：双方应当履约。')] })] }]
  });
  const customDir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(customDir, { recursive: true });
  const wordPath = path.join(customDir, '测试合同.docx');
  fs.writeFileSync(wordPath, await Packer.toBuffer(word));

  const registered = await app.inject({ method: 'POST', headers: { 'x-litigation-workbench': '1' }, url: `/api/cases/${caseId}/register-file`, payload: { relPath: '07_客户补充材料/测试合同.docx' } });
  assert.equal(registered.statusCode, 200);
  const doc = registered.json().document;
  assert.equal(doc.ext, '.docx');
  assert.equal(doc.parseStatus, 'ready');

  const before = await app.inject({ method: 'GET', url: `/api/documents/${doc.id}/word-content` });
  assert.equal(before.statusCode, 200);
  assert.match(before.json().text, /原合同第一条/);
  assert.match(before.json().sourceSha, /^[a-f0-9]{64}$/);

  const saved = await app.inject({ method: 'PUT', headers: { 'x-litigation-workbench': '1' }, url: `/api/documents/${doc.id}/word-content`, payload: { text: '修订后的第一条：双方应当立即履约。\n第二条：新增验收条款。', expectedSha: before.json().sourceSha } });
  assert.equal(saved.statusCode, 200);
  assert.equal(fs.existsSync(saved.json().backupPath), true);
  assert.match(getDocumentPages(doc.id).map((page) => page.text).join('\n'), /修订后的第一条/);
  assert.match(getDocumentPages(doc.id).map((page) => page.text).join('\n'), /新增验收条款/);

  const originalRoot = created.rootPath;
  const headers = { ...await bootstrapTestWorkbenchSession(app), 'x-litigation-direct-user': '1' };
  const excluded = await app.inject({ method: 'POST', headers, url: `/api/cases/${caseId}/exclude`, payload: { excluded: true } });
  assert.equal(excluded.statusCode, 200);
  assert.equal(excluded.json().profile.excluded, true);
  assert.equal(fs.existsSync(originalRoot), true);
  assert.match(fs.readFileSync(path.join(originalRoot, '_案件摘要.md'), 'utf-8'), /是否排除: true/);
  assert.equal(listCases().find((item) => item.id === caseId)?.excluded, true);
  const marker = fs.readFileSync(path.join(originalRoot, '_并非案件项目.md'), 'utf-8');
  assert.match(marker, /标识类型: 并非案件项目/);
  assert.match(marker, new RegExp(`原案件ID: ${caseId}`));
  assert.match(marker, /原目录及其中材料未被移动或删除/);

  const restored = await app.inject({ method: 'POST', headers, url: `/api/cases/${caseId}/exclude`, payload: { excluded: false } });
  assert.equal(restored.statusCode, 200);
  assert.equal(restored.json().profile.excluded, false);
  assert.match(fs.readFileSync(path.join(originalRoot, '_案件摘要.md'), 'utf-8'), /是否排除: false/);
  assert.equal(fs.existsSync(path.join(originalRoot, '_并非案件项目.md')), false);
  assert.equal(fs.existsSync(originalRoot), true);
});

test('未登记 PDF 可解析并进入右侧预览', async () => {
  const created = createNewCase({ caseName: 'PDF 预览测试案' });
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([420, 600]);
  page.drawText('PDF_PREVIEW_TEST_UNIQUE_CONTENT', { x: 35, y: 500, size: 12, font });
  // Keep the fixture above the native-text threshold so this local parsing test
  // never depends on a cloud vision model's nondeterministic Markdown escaping.
  page.drawText('Native PDF text layer verification prevents this fixture from being treated as a scan.', { x: 35, y: 470, size: 10, font });
  const dir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '测试预览.pdf'), await pdf.save());

  const response = await app.inject({ method: 'POST', headers: { 'x-litigation-workbench': '1' }, url: `/api/cases/${created.profile.caseId}/register-file`, payload: { relPath: '07_客户补充材料/测试预览.pdf' } });
  assert.equal(response.statusCode, 200);
  const doc = response.json().document;
  assert.equal(doc.ext, '.pdf');
  assert.equal(doc.parseStatus, 'ready');
  const pages = getDocumentPages(doc.id);
  assert.equal(pages.length, 1);
  assert.match(pages[0].text, /PDF_PREVIEW_TEST_UNIQUE_CONTENT/);
  assert.equal(pages[0].locatorType, 'physical_page');
});
