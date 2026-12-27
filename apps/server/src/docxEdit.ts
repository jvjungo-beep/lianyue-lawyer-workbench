import path from 'node:path';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { commitDocumentBuffer, parseDocumentForUse, resolveWordDocument, storeParsedDocumentResult } from './documentAccess.js';
import { normalizeDocxEastAsianFonts } from './docxFonts.js';
import { DocumentConflictError, readSafeCaseFile, withDocumentWriteLock } from './caseFiles.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 兼容旧导出：Word 源/预览解析已统一收敛到 documentAccess.resolveWordDocument。 */
export async function resolveEditableDocx(docId: string): Promise<{ doc: CaseDocument; rootPath: string; sourcePath: string }> {
  const { doc, rootPath, sourcePath } = await resolveWordDocument(docId);
  return { doc, rootPath, sourcePath };
}

export async function serveEditedDocx(docId: string): Promise<{ sourcePath: string; sourceSha: string; buffer: Buffer }> {
  const { rootPath, sourcePath } = await resolveWordDocument(docId);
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
  return withDocumentWriteLock(docId, async () => {
    const { doc, rootPath, sourcePath, cacheDir } = await resolveWordDocument(docId);
    const sourceRel = path.relative(rootPath, sourcePath).split(path.sep).join('/');
    const normalizedBuffer = normalizeDocxEastAsianFonts(buffer);
    const { sourceSha, backupPath } = commitDocumentBuffer({
      rootPath,
      docId,
      targetRel: sourceRel,
      buffer: normalizedBuffer,
      expectedSha: expectedSha ?? '',
      backupFolder: backupFolder as 'word-backups' | 'text-backups',
      backupExt: '.docx',
      conflictMessage: 'Word 已在别处修改，请重新加载编辑器后再保存'
    });

    const parsed = await parseDocumentForUse('register', {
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
    const updated = storeParsedDocumentResult(doc, parsed, {
      eventType: 'doc_updated',
      wordBackup: isDirectDocx ? { path: backupPath, sourceSha: expectedSha ?? '' } : undefined,
      overrides: {
        sizeBytes: isDirectDocx ? normalizedBuffer.length : doc.sizeBytes,
        sha256: isDirectDocx ? sourceSha : doc.sha256
      }
    });
    return { document: updated, pages: parsed.pages, backupPath };
  });
}
