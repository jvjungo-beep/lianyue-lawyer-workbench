import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { getCaseRow, getDocument, saveDocumentPages, upsertDocument } from './db.js';
import { caseEvents, resolveSafeCasePath } from './caseManager.js';
import { ensureDocxPreviewFile, parseDocumentFile } from './docParser.js';
import { normalizeDocxEastAsianFonts } from './docxFonts.js';

const EDITOR_EXTENSIONS = new Set(['.docx', '.doc', '.wps', '.rtf']);
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export async function resolveEditableDocx(docId: string): Promise<{ doc: CaseDocument; rootPath: string; sourcePath: string }> {
  const doc = getDocument(docId);
  if (!doc || !EDITOR_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 Word 文档');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  const source = resolveSafeCasePath(row.rootPath, doc.relPath);
  const sourcePath = await ensureDocxPreviewFile(source, doc.ext, path.join(row.rootPath, '.litigation_index'));
  if (!sourcePath || !fs.existsSync(sourcePath)) throw new Error('未能生成可编辑的 DOCX 文件');
  return { doc, rootPath: row.rootPath, sourcePath };
}

export async function serveEditedDocx(docId: string): Promise<{ sourcePath: string }> {
  const { sourcePath } = await resolveEditableDocx(docId);
  return { sourcePath };
}

export async function saveEditedDocx(
  docId: string,
  buffer: Buffer,
  backupFolder = 'word-backups'
): Promise<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string }> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new Error('保存结果不是有效的 DOCX 文件');
  }
  if (buffer.length > 80 * 1024 * 1024) throw new Error('编辑后的 DOCX 超过 80 MiB，无法保存');
  const normalizedBuffer = normalizeDocxEastAsianFonts(buffer);
  const { doc, rootPath, sourcePath } = await resolveEditableDocx(docId);
  const cacheDir = path.join(rootPath, '.litigation_index');
  const backupDir = path.join(cacheDir, backupFolder);
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `${doc.id}-${Date.now()}.docx`);
  fs.copyFileSync(sourcePath, backupPath);
  const temporaryPath = path.join(cacheDir, `${doc.id}-edit-temp-${process.pid}.docx`);
  fs.writeFileSync(temporaryPath, normalizedBuffer);
  fs.renameSync(temporaryPath, sourcePath);

  const parsed = await parseDocumentFile({
    absPath: sourcePath,
    fileName: doc.fileName,
    ext: '.docx',
    mimeType: DOCX_MIME,
    cacheDir,
    preferRawText: true
  });
  const updated: CaseDocument = {
    ...doc,
    sizeBytes: normalizedBuffer.length,
    sha256: crypto.createHash('sha256').update(normalizedBuffer).digest('hex'),
    pageCount: parsed.pageCount,
    parseStatus: parsed.parseStatus || 'ready',
    parseMethod: parsed.parseMethod,
    parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
    visualNotes: parsed.visualNotes,
    updatedAt: new Date().toISOString()
  };
  upsertDocument(updated);
  saveDocumentPages(doc.caseId, doc.id, parsed.pages);
  caseEvents.emit('case_update', { caseId: doc.caseId, type: 'file_modified_externally', docId: doc.id, fileName: doc.fileName });
  return { document: updated, pages: parsed.pages, backupPath };
}
