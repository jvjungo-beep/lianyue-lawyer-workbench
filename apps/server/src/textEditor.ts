import crypto from 'node:crypto';
import path from 'node:path';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { getCaseRow, getDocument, saveDocumentPages, upsertDocument, withDocumentTransaction } from './db.js';
import { caseEvents, resolveSafeCasePath } from './caseManager.js';
import { parseDocumentFile } from './docParser.js';
import {
  DocumentConflictError,
  atomicWriteCaseFile,
  inspectSafeCasePath,
  readSafeCaseFile,
  requireExpectedSha,
  withDocumentWriteLock
} from './caseFiles.js';

const TEXT_EXTENSIONS = new Set(['.md', '.txt']);
const FORMAT_NOTICE = '纯文本保留原始字符与换行，不转换格式；保存前自动备份，并刷新真实行号索引。';

function resolveTextDocument(docId: string): { doc: CaseDocument; rootPath: string; sourcePath: string } {
  const doc = getDocument(docId);
  if (!doc || !TEXT_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 MD／TXT 文本');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  const inspected = inspectSafeCasePath(row.rootPath, doc.relPath, 'file')!;
  return { doc, rootPath: row.rootPath, sourcePath: resolveSafeCasePath(row.rootPath, doc.relPath) || inspected.absPath };
}

export async function readTextContent(docId: string): Promise<{ text: string; formatNotice: string; sourceSha: string }> {
  const { rootPath, doc } = resolveTextDocument(docId);
  const source = readSafeCaseFile(rootPath, doc.relPath);
  return { text: source.buffer.toString('utf-8'), formatNotice: FORMAT_NOTICE, sourceSha: source.sourceSha };
}

export async function saveTextContent(
  docId: string,
  text: string,
  expectedSha: string
): Promise<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string; formatNotice: string }> {
  if (text.length > 500_000) throw new Error('单次编辑文本过大，请分段保存');
  const expected = requireExpectedSha(expectedSha);
  return withDocumentWriteLock(docId, async () => {
    const { doc, rootPath, sourcePath } = resolveTextDocument(docId);
    const original = readSafeCaseFile(rootPath, doc.relPath);
    if (original.sourceSha !== expected) throw new DocumentConflictError('文本已在别处修改，请重新读取后再保存');
    const cacheDir = path.join(rootPath, '.litigation_index');
    inspectSafeCasePath(rootPath, '.litigation_index', 'directory', 'createParents');
    const backupRel = `.litigation_index/text-backups/${doc.id}-${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 6)}.txt`;
    const backupPath = path.join(rootPath, ...backupRel.split('/'));
    atomicWriteCaseFile(rootPath, backupRel, original.buffer);
    const { sourceSha } = atomicWriteCaseFile(rootPath, doc.relPath, Buffer.from(text, 'utf-8'), expected);

    inspectSafeCasePath(rootPath, doc.relPath, 'file');
    const parsed = await parseDocumentFile({
      absPath: sourcePath,
      fileName: doc.fileName,
      ext: doc.ext,
      mimeType: doc.mimeType,
      cacheDir,
      skipVision: true
    });
    if (readSafeCaseFile(rootPath, doc.relPath).sourceSha !== sourceSha) {
      throw new DocumentConflictError('保存后的索引刷新期间文件又发生变化，请重新读取并刷新索引');
    }
    const updated: CaseDocument = {
      ...doc,
      sizeBytes: Buffer.byteLength(text, 'utf-8'),
      sha256: sourceSha,
      pageCount: parsed.pageCount,
      parseStatus: 'ready',
      parseMethod: parsed.parseMethod,
      parseError: undefined,
      visualNotes: parsed.visualNotes,
      updatedAt: new Date().toISOString()
    };
    withDocumentTransaction(() => {
      upsertDocument(updated);
      saveDocumentPages(doc.caseId, doc.id, parsed.pages);
    });
    caseEvents.emit('case_update', { caseId: doc.caseId, type: 'doc_updated', docId: doc.id, fileName: doc.fileName });
    return { document: updated, pages: parsed.pages, backupPath, formatNotice: FORMAT_NOTICE };
  });
}
