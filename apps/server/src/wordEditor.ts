import crypto from 'node:crypto';
import path from 'node:path';
import mammoth from 'mammoth';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { getCaseRow, getDocumentAtPath, getDocumentPages, upsertDocument } from './db.js';
import { commitDocumentBuffer, parseDocumentForUse, resolveWordDocument, storeParsedDocumentResult } from './documentAccess.js';
import {
  DocumentConflictError,
  inspectSafeAbsoluteCaseFile,
  inspectSafeCasePath,
  readSafeCaseFile,
  requireExpectedSha,
  withDocumentWriteLock
} from './caseFiles.js';

function mimeForExtension(ext: string): string {
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc' || ext === '.wps') return 'application/msword';
  if (ext === '.rtf') return 'application/rtf';
  return 'application/octet-stream';
}

const registeringInFlight = new Map<string, Promise<{ document: CaseDocument; pages: DocumentPage[] }>>();

export async function registerCaseFile(caseId: string, relPath: string, options: { previewOnly?: boolean } = {}): Promise<{ document: CaseDocument; pages: DocumentPage[] }> {
  const documentUse = options.previewOnly ? 'preview' : 'register';
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const source = readSafeCaseFile(row.rootPath, relPath);
  const key = `${caseId}\u0000${relPath}\u0000${source.sourceSha}\u0000${documentUse}`;
  const inFlight = registeringInFlight.get(key);
  if (inFlight) return inFlight;
  const task = registerCaseFileInner(caseId, relPath, options);
  registeringInFlight.set(key, task);
  try {
    return await task;
  } finally {
    if (registeringInFlight.get(key) === task) registeringInFlight.delete(key);
  }
}

async function registerCaseFileInner(caseId: string, relPath: string, options: { previewOnly?: boolean } = {}): Promise<{ document: CaseDocument; pages: DocumentPage[] }> {
  // 预览与登记都只做本地解析；previewOnly 不再是被忽略的参数，而是显式文档用途。
  const documentUse = options.previewOnly ? 'preview' : 'register';
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const source = readSafeCaseFile(row.rootPath, relPath);
  const absPath = source.absPath;
  const stat = source.stat;
  const sha256 = source.sourceSha;
  const registered = getDocumentAtPath(caseId, relPath, sha256);
  // 只复用成功的索引；此前失败的登记允许显式重新解析，不能把失败当缓存直接返回 200。
  if (registered?.sha256 === sha256 && registered.parseStatus !== 'failed') {
    return { document: registered, pages: getDocumentPages(registered.id) };
  }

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
    pageCount: 0,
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
    const parsed = await parseDocumentForUse(documentUse, {
      absPath,
      fileName: doc.fileName,
      ext,
      mimeType: doc.mimeType,
      cacheDir
    });
    if (readSafeCaseFile(row.rootPath, relPath).sourceSha !== sha256) {
      throw new DocumentConflictError('登记期间源文件已变化，请重新登记');
    }
    const updated = storeParsedDocumentResult(doc, parsed, { eventType: 'doc_created' });
    return { document: updated, pages: parsed.pages };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failed: CaseDocument = { ...doc, pageCount: 0, parseStatus: 'failed', parseError: message, needsReview: true, updatedAt: new Date().toISOString() };
    upsertDocument(failed);
    throw error;
  }
}

export async function readWordContent(docId: string): Promise<{ text: string; formatNotice: string; sourceSha: string }> {
  const { doc, rootPath, sourcePath } = await resolveWordDocument(docId);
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
    const { doc, rootPath, sourcePath, cacheDir } = await resolveWordDocument(docId);
    const sourceRel = path.relative(rootPath, sourcePath).split(path.sep).join('/');

    const word = new Document({
      sections: [{
        properties: {},
        children: text.replace(/\r\n/g, '\n').split('\n').map((line) => new Paragraph({
          children: line ? [new TextRun({ text: line, font: 'PingFang SC', size: 24 })] : []
        }))
      }]
    });
    const buffer = await Packer.toBuffer(word);
    const { sourceSha, backupPath } = commitDocumentBuffer({
      rootPath,
      docId,
      targetRel: sourceRel,
      buffer,
      expectedSha: expected,
      backupFolder: 'word-backups',
      backupExt: '.docx',
      conflictMessage: 'Word 已在别处修改，请重新读取后再保存'
    });

    inspectSafeAbsoluteCaseFile(rootPath, sourcePath);
    const parsed = await parseDocumentForUse('register', {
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
    const updated = storeParsedDocumentResult(doc, parsed, {
      eventType: 'doc_updated',
      overrides: {
        sizeBytes: isDirectDocx ? buffer.length : doc.sizeBytes,
        sha256: isDirectDocx ? sourceSha : doc.sha256
      }
    });
    const formatNotice = isDirectDocx
      ? '正文级编辑会保留文字和基本段落；复杂表格、文本框、批注及特殊排版可能简化。保存前自动备份原 DOCX。'
      : '当前为旧版格式转换副本，正文级编辑只修改转换后的 DOCX，不改旧版原件；复杂排版可能简化。';
    return { document: updated, pages: parsed.pages, backupPath, formatNotice };
  });
}
