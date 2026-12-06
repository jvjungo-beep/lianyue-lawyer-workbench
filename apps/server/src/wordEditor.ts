import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { getCaseRow, getDocument, getDocumentAtPath, getDocumentPages, saveDocumentPages, upsertDocument, withDocumentTransaction } from './db.js';
import { caseEvents, resolveSafeCasePath } from './caseManager.js';
import { ensureDocxPreviewFile, parseDocumentFile } from './docParser.js';
import {
  DocumentConflictError,
  atomicWriteCaseFile,
  inspectSafeAbsoluteCaseFile,
  inspectSafeCasePath,
  readSafeCaseFile,
  requireExpectedSha,
  withDocumentWriteLock
} from './caseFiles.js';

const WORD_EXTENSIONS = new Set(['.docx', '.doc', '.wps', '.rtf']);

function mimeForExtension(ext: string): string {
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc' || ext === '.wps') return 'application/msword';
  if (ext === '.rtf') return 'application/rtf';
  return 'application/octet-stream';
}

export async function registerCaseFile(caseId: string, relPath: string, _options: { previewOnly?: boolean } = {}): Promise<{ document: CaseDocument; pages: DocumentPage[] }> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const source = readSafeCaseFile(row.rootPath, relPath);
  const absPath = source.absPath;
  const stat = source.stat;
  const sha256 = source.sourceSha;
  const registered = getDocumentAtPath(caseId, relPath, sha256);
  if (registered?.sha256 === sha256) return { document: registered, pages: getDocumentPages(registered.id) };

  const ext = path.extname(relPath).toLowerCase();
  const now = new Date().toISOString();
  const doc: CaseDocument = {
    ...registered,
    id: registered?.id ?? `doc_${crypto.randomUUID().slice(0, 8)}`,
    caseId,
    folderPath: path.posix.dirname(relPath.replace(/\\/g, '/')),
    fileName: path.basename(relPath),
    originalFileName: registered?.originalFileName ?? path.basename(relPath),
    relPath: relPath.replace(/\\/g, '/'),
    ext,
    mimeType: mimeForExtension(ext),
    sizeBytes: stat.size,
    sha256,
    pageCount: 1,
    parseStatus: 'parsing',
    parseError: undefined,
    isArchived: registered?.isArchived ?? !relPath.startsWith('06_'),
    needsReview: registered?.needsReview ?? relPath.startsWith('06_'),
    createdAt: registered?.createdAt ?? now,
    updatedAt: now
  };
  upsertDocument(doc);
  const cacheDir = path.join(row.rootPath, '.litigation_index');
  inspectSafeCasePath(row.rootPath, '.litigation_index', 'directory', 'createParents');
  try {
    const parsed = await parseDocumentFile({
      absPath,
      fileName: doc.fileName,
      ext,
      mimeType: doc.mimeType,
      cacheDir,
      skipVision: true
    });
    if (readSafeCaseFile(row.rootPath, relPath).sourceSha !== sha256) {
      throw new DocumentConflictError('登记期间源文件已变化，请重新登记');
    }
    const updated: CaseDocument = {
      ...doc,
      pageCount: parsed.pageCount,
      parseStatus: parsed.parseStatus || 'ready',
      parseMethod: parsed.parseMethod,
      parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
      visualNotes: parsed.visualNotes,
      updatedAt: new Date().toISOString()
    };
    withDocumentTransaction(() => {
      upsertDocument(updated);
      saveDocumentPages(caseId, doc.id, parsed.pages);
    });
    caseEvents.emit('case_update', { caseId, type: 'doc_created', docId: doc.id });
    return { document: updated, pages: parsed.pages };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failed: CaseDocument = { ...doc, parseStatus: 'failed', parseError: message, needsReview: true, updatedAt: new Date().toISOString() };
    upsertDocument(failed);
    throw error;
  }
}

async function resolveWordPreview(docId: string): Promise<{ doc: CaseDocument; rootPath: string; sourcePath: string; cacheDir: string }> {
  const doc = getDocument(docId);
  if (!doc || !WORD_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 Word 文档');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  const original = inspectSafeCasePath(row.rootPath, doc.relPath, 'file')!;
  const cacheDir = path.join(row.rootPath, '.litigation_index');
  inspectSafeCasePath(row.rootPath, '.litigation_index', 'directory', 'createParents');
  const previewPath = await ensureDocxPreviewFile(original.absPath, doc.ext, cacheDir);
  if (!previewPath) throw new Error('未能将文档转换为可编辑的 DOCX；请确认已安装 LibreOffice');
  const preview = inspectSafeAbsoluteCaseFile(row.rootPath, previewPath);
  return { doc, rootPath: row.rootPath, sourcePath: preview.absPath, cacheDir };
}

export async function readWordContent(docId: string): Promise<{ text: string; formatNotice: string; sourceSha: string }> {
  const { doc, rootPath, sourcePath } = await resolveWordPreview(docId);
  const sourceRel = path.relative(rootPath, sourcePath).split(path.sep).join('/');
  const snapshot = readSafeCaseFile(rootPath, sourceRel);
  const result = await mammoth.extractRawText({ buffer: snapshot.buffer });
  const after = readSafeCaseFile(rootPath, sourceRel);
  if (after.sourceSha !== snapshot.sourceSha) throw new DocumentConflictError('Word 在读取期间已变化，请重新打开');
  return {
    text: result.value,
    sourceSha: snapshot.sourceSha,
    formatNotice: doc.ext.toLowerCase() === '.docx'
      ? '正文级编辑会保留文字和基本段落；复杂表格、文本框、批注及特殊排版可能简化。保存前自动备份原 DOCX。'
      : '当前为旧版格式转换副本，正文级编辑只修改转换后的 DOCX，不改旧版原件；复杂排版可能简化。'
  };
}

export async function saveWordContent(
  docId: string,
  text: string,
  expectedSha: string
): Promise<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string; formatNotice: string }> {
  if (text.length > 500_000) throw new Error('单次编辑正文过大，请分段保存');
  const expected = requireExpectedSha(expectedSha);
  return withDocumentWriteLock(docId, async () => {
    const { doc, rootPath, sourcePath, cacheDir } = await resolveWordPreview(docId);
    const sourceRel = path.relative(rootPath, sourcePath).split(path.sep).join('/');
    const original = readSafeCaseFile(rootPath, sourceRel);
    if (original.sourceSha !== expected) throw new DocumentConflictError('Word 已在别处修改，请重新读取后再保存');
    const backupRel = `.litigation_index/word-backups/${doc.id}-${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 6)}.docx`;
    const backupPath = path.join(rootPath, ...backupRel.split('/'));
    atomicWriteCaseFile(rootPath, backupRel, original.buffer);

    const word = new Document({
      sections: [{
        properties: {},
        children: text.replace(/\r\n/g, '\n').split('\n').map((line) => new Paragraph({
          children: line ? [new TextRun({ text: line, font: 'PingFang SC', size: 24 })] : []
        }))
      }]
    });
    const buffer = await Packer.toBuffer(word);
    const { sourceSha } = atomicWriteCaseFile(rootPath, sourceRel, buffer, expected);

    inspectSafeAbsoluteCaseFile(rootPath, sourcePath);
    const parsed = await parseDocumentFile({
      absPath: sourcePath,
      fileName: doc.fileName,
      ext: '.docx',
      mimeType: mimeForExtension('.docx'),
      cacheDir,
      preferRawText: true
    });
    if (readSafeCaseFile(rootPath, sourceRel).sourceSha !== sourceSha) {
      throw new DocumentConflictError('保存后的索引刷新期间 Word 又发生变化，请重新读取并刷新索引');
    }
    const isDirectDocx = doc.ext.toLowerCase() === '.docx';
    const updated: CaseDocument = {
      ...doc,
      sizeBytes: isDirectDocx ? buffer.length : doc.sizeBytes,
      sha256: isDirectDocx ? sourceSha : doc.sha256,
      pageCount: parsed.pageCount,
      parseStatus: parsed.parseStatus || 'ready',
      parseMethod: parsed.parseMethod,
      parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
      visualNotes: parsed.visualNotes,
      updatedAt: new Date().toISOString()
    };
    withDocumentTransaction(() => {
      upsertDocument(updated);
      saveDocumentPages(doc.caseId, doc.id, parsed.pages);
    });
    caseEvents.emit('case_update', { caseId: doc.caseId, type: 'doc_updated', docId: doc.id, fileName: doc.fileName });
    const formatNotice = isDirectDocx
      ? '正文级编辑会保留文字和基本段落；复杂表格、文本框、批注及特殊排版可能简化。保存前自动备份原 DOCX。'
      : '当前为旧版格式转换副本，正文级编辑只修改转换后的 DOCX，不改旧版原件；复杂排版可能简化。';
    return { document: updated, pages: parsed.pages, backupPath, formatNotice };
  });
}
