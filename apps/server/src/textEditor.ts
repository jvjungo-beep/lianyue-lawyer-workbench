import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { getCaseRow, getDocument, saveDocumentPages, upsertDocument } from './db.js';
import { caseEvents, computeSha256, resolveSafeCasePath } from './caseManager.js';
import { parseDocumentFile } from './docParser.js';

const TEXT_EXTENSIONS = new Set(['.md', '.txt']);
const FORMAT_NOTICE = '纯文本保留原始字符与换行，不转换格式；保存前自动备份，并刷新真实行号索引。';

function resolveTextDocument(docId: string): { doc: CaseDocument; rootPath: string; sourcePath: string } {
  const doc = getDocument(docId);
  if (!doc || !TEXT_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 MD／TXT 文本');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  return { doc, rootPath: row.rootPath, sourcePath: resolveSafeCasePath(row.rootPath, doc.relPath) };
}

export async function readTextContent(docId: string): Promise<{ text: string; formatNotice: string }> {
  const { sourcePath } = resolveTextDocument(docId);
  return { text: fs.readFileSync(sourcePath, 'utf-8'), formatNotice: FORMAT_NOTICE };
}

export async function saveTextContent(docId: string, text: string): Promise<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string; formatNotice: string }> {
  if (text.length > 500_000) throw new Error('单次编辑文本过大，请分段保存');
  const { doc, rootPath, sourcePath } = resolveTextDocument(docId);
  const cacheDir = path.join(rootPath, '.litigation_index');
  const backupDir = path.join(cacheDir, 'text-backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `${doc.id}-${Date.now()}.txt`);
  fs.copyFileSync(sourcePath, backupPath);
  const temporaryPath = path.join(cacheDir, `${doc.id}-text-temp-${process.pid}`);
  fs.writeFileSync(temporaryPath, text, 'utf-8');
  fs.renameSync(temporaryPath, sourcePath);

  const parsed = await parseDocumentFile({
    absPath: sourcePath,
    fileName: doc.fileName,
    ext: doc.ext,
    mimeType: doc.mimeType,
    cacheDir,
    skipVision: true
  });
  const updated: CaseDocument = {
    ...doc,
    sizeBytes: Buffer.byteLength(text, 'utf-8'),
    sha256: computeSha256(Buffer.from(text, 'utf-8')),
    pageCount: parsed.pageCount,
    parseStatus: 'ready',
    parseMethod: parsed.parseMethod,
    parseError: undefined,
    visualNotes: parsed.visualNotes,
    updatedAt: new Date().toISOString()
  };
  upsertDocument(updated);
  saveDocumentPages(doc.caseId, doc.id, parsed.pages);
  caseEvents.emit('case_update', { caseId: doc.caseId, type: 'file_modified_externally', docId: doc.id, fileName: doc.fileName });
  return { document: updated, pages: parsed.pages, backupPath, formatNotice: FORMAT_NOTICE };
}
