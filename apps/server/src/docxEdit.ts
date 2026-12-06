import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { getCaseRow, getDocument, saveDocumentPages, upsertDocument, withDocumentTransaction } from './db.js';
import { caseEvents } from './caseManager.js';
import { ensureDocxPreviewFile, parseDocumentFile } from './docParser.js';
import { normalizeDocxEastAsianFonts } from './docxFonts.js';
import {
  DocumentConflictError,
  atomicWriteCaseFile,
  inspectSafeAbsoluteCaseFile,
  inspectSafeCasePath,
  readSafeCaseFile,
  requireExpectedSha,
  withDocumentWriteLock
} from './caseFiles.js';

const EDITOR_EXTENSIONS = new Set(['.docx', '.doc', '.wps', '.rtf']);
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export async function resolveEditableDocx(docId: string): Promise<{ doc: CaseDocument; rootPath: string; sourcePath: string }> {
  const doc = getDocument(docId);
  if (!doc || !EDITOR_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 Word 文档');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  const source = inspectSafeCasePath(row.rootPath, doc.relPath, 'file')!;
  inspectSafeCasePath(row.rootPath, '.litigation_index', 'directory', 'createParents');
  const sourcePath = await ensureDocxPreviewFile(source.absPath, doc.ext, path.join(row.rootPath, '.litigation_index'));
  if (!sourcePath || !fs.existsSync(sourcePath)) throw new Error('未能生成可编辑的 DOCX 文件');
  const checked = inspectSafeAbsoluteCaseFile(row.rootPath, sourcePath);
  return { doc, rootPath: row.rootPath, sourcePath: checked.absPath };
}

export async function serveEditedDocx(docId: string): Promise<{ sourcePath: string; sourceSha: string; buffer: Buffer }> {
  const { rootPath, sourcePath } = await resolveEditableDocx(docId);
  const sourceRel = path.relative(rootPath, sourcePath).split(path.sep).join('/');
  const source = readSafeCaseFile(rootPath, sourceRel);
  return { sourcePath, sourceSha: source.sourceSha, buffer: source.buffer };
}

export async function saveEditedDocx(
  docId: string,
  buffer: Buffer,
  backupFolder = 'word-backups',
  expectedSha?: string
): Promise<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string }> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new Error('保存结果不是有效的 DOCX 文件');
  }
  if (buffer.length > 80 * 1024 * 1024) throw new Error('编辑后的 DOCX 超过 80 MiB，无法保存');
  if (!/^word-backups$|^text-backups$/.test(backupFolder)) throw new Error('备份目录不合法');
  const expected = requireExpectedSha(expectedSha);
  const normalizedBuffer = normalizeDocxEastAsianFonts(buffer);
  return withDocumentWriteLock(docId, async () => {
    const { doc, rootPath, sourcePath } = await resolveEditableDocx(docId);
    const sourceRel = path.relative(rootPath, sourcePath).split(path.sep).join('/');
    const original = readSafeCaseFile(rootPath, sourceRel);
    if (original.sourceSha !== expected) throw new DocumentConflictError('Word 已在别处修改，请重新加载编辑器后再保存');
    const cacheDir = path.join(rootPath, '.litigation_index');
    const backupRel = `.litigation_index/${backupFolder}/${doc.id}-${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 6)}.docx`;
    const backupPath = path.join(rootPath, ...backupRel.split('/'));
    atomicWriteCaseFile(rootPath, backupRel, original.buffer);
    const { sourceSha } = atomicWriteCaseFile(rootPath, sourceRel, normalizedBuffer, expected);

    inspectSafeAbsoluteCaseFile(rootPath, sourcePath);
    const parsed = await parseDocumentFile({
      absPath: sourcePath,
      fileName: doc.fileName,
      ext: '.docx',
      mimeType: DOCX_MIME,
      cacheDir,
      preferRawText: true
    });
    if (readSafeCaseFile(rootPath, sourceRel).sourceSha !== sourceSha) {
      throw new DocumentConflictError('保存后的索引刷新期间 Word 又发生变化，请重新读取并刷新索引');
    }
    const isDirectDocx = doc.ext.toLowerCase() === '.docx';
    const updated: CaseDocument = {
      ...doc,
      sizeBytes: isDirectDocx ? normalizedBuffer.length : doc.sizeBytes,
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
    return { document: updated, pages: parsed.pages, backupPath };
  });
}
