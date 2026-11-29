import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { findDuplicateDocument, getCaseRow, getDocument, getDocumentPages, saveDocumentPages, upsertDocument } from './db.js';
import { caseEvents, computeSha256, resolveSafeCasePath } from './caseManager.js';
import { ensureDocxPreviewFile, parseDocumentFile } from './docParser.js';

const WORD_EXTENSIONS = new Set(['.docx', '.doc', '.wps', '.rtf']);

function mimeForExtension(ext: string): string {
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc' || ext === '.wps') return 'application/msword';
  if (ext === '.rtf') return 'application/rtf';
  return 'application/octet-stream';
}

export async function registerCaseFile(caseId: string, relPath: string, options: { previewOnly?: boolean } = {}): Promise<{ document: CaseDocument; pages: DocumentPage[] }> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const absPath = resolveSafeCasePath(row.rootPath, relPath);
  const stat = fs.lstatSync(absPath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('目标不是普通文件');
  const buffer = fs.readFileSync(absPath);
  const sha256 = computeSha256(buffer);
  const duplicate = findDuplicateDocument(caseId, sha256);
  if (duplicate) return { document: duplicate, pages: getDocumentPages(duplicate.id) };

  const ext = path.extname(relPath).toLowerCase();
  const now = new Date().toISOString();
  const doc: CaseDocument = {
    id: `doc_${crypto.randomUUID().slice(0, 8)}`,
    caseId,
    folderPath: path.posix.dirname(relPath.replace(/\\/g, '/')),
    fileName: path.basename(relPath),
    originalFileName: path.basename(relPath),
    relPath: relPath.replace(/\\/g, '/'),
    ext,
    mimeType: mimeForExtension(ext),
    sizeBytes: stat.size,
    sha256,
    pageCount: 1,
    parseStatus: 'parsing',
    isArchived: !relPath.startsWith('06_'),
    needsReview: relPath.startsWith('06_'),
    createdAt: now,
    updatedAt: now
  };
  upsertDocument(doc);
  try {
    const parsed = await parseDocumentFile({
      absPath,
      fileName: doc.fileName,
      ext,
      mimeType: doc.mimeType,
      cacheDir: path.join(row.rootPath, '.litigation_index'),
      skipVision: options.previewOnly
    });
    const updated: CaseDocument = {
      ...doc,
      pageCount: parsed.pageCount,
      parseStatus: parsed.parseStatus || 'ready',
      parseMethod: parsed.parseMethod,
      parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
      visualNotes: parsed.visualNotes,
      updatedAt: new Date().toISOString()
    };
    upsertDocument(updated);
    saveDocumentPages(caseId, doc.id, parsed.pages);
    caseEvents.emit('case_update', { caseId, type: 'doc_created', docId: doc.id });
    return { document: updated, pages: parsed.pages };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failed: CaseDocument = { ...doc, parseStatus: 'failed', parseError: message, needsReview: true, updatedAt: new Date().toISOString() };
    upsertDocument(failed);
    throw error;
  }
}

export async function readWordContent(docId: string): Promise<{ text: string; formatNotice: string }> {
  const doc = getDocument(docId);
  if (!doc || !WORD_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 Word 文档');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  const absPath = resolveSafeCasePath(row.rootPath, doc.relPath);
  const previewPath = await ensureDocxPreviewFile(absPath, doc.ext, path.join(row.rootPath, '.litigation_index'));
  if (!previewPath) throw new Error('未能将文档转换为可编辑的 DOCX；请确认已安装 LibreOffice');
  const result = await mammoth.extractRawText({ path: previewPath });
  return {
    text: result.value,
    formatNotice: doc.ext.toLowerCase() === '.docx'
      ? '正文级编辑会保留文字和基本段落；复杂表格、文本框、批注及特殊排版可能简化。保存前自动备份原 DOCX。'
      : '当前为旧版格式转换副本，正文级编辑只修改转换后的 DOCX，不改旧版原件；复杂排版可能简化。'
  };
}

export async function saveWordContent(docId: string, text: string): Promise<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string; formatNotice: string }> {
  const doc = getDocument(docId);
  if (!doc || !WORD_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 Word 文档');
  if (text.length > 500_000) throw new Error('单次编辑正文过大，请分段保存');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  const absPath = resolveSafeCasePath(row.rootPath, doc.relPath);
  const cacheDir = path.join(row.rootPath, '.litigation_index');
  const previewPath = await ensureDocxPreviewFile(absPath, doc.ext, cacheDir);
  if (!previewPath) throw new Error('未能生成可编辑的 DOCX 文件');

  const backupDir = path.join(cacheDir, 'word-backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `${doc.id}-${Date.now()}.docx`);
  fs.copyFileSync(previewPath, backupPath);

  const word = new Document({
    sections: [{
      properties: {},
      children: text.replace(/\r\n/g, '\n').split('\n').map((line) => new Paragraph({
        children: line ? [new TextRun({ text: line, font: 'PingFang SC', size: 24 })] : []
      }))
    }]
  });
  const buffer = await Packer.toBuffer(word);
  const temporaryPath = path.join(cacheDir, `${doc.id}-edit-temp.docx`);
  fs.writeFileSync(temporaryPath, buffer);
  fs.renameSync(temporaryPath, previewPath);

  const parsed = await parseDocumentFile({
    absPath: previewPath,
    fileName: doc.fileName,
    ext: '.docx',
    mimeType: mimeForExtension('.docx'),
    cacheDir,
    preferRawText: true
  });
  const updated: CaseDocument = {
    ...doc,
    sizeBytes: fs.statSync(previewPath).size,
    sha256: computeSha256(fs.readFileSync(previewPath)),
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
  const { formatNotice } = await readWordContent(docId);
  return { document: updated, pages: parsed.pages, backupPath, formatNotice };
}
