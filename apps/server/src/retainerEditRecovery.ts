import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument } from '@litigation/shared';
import { guardDocumentRead, verifyCaseDirectory } from './caseDirectoryGuard.js';
import { readSafeCaseFile, withDocumentWriteLock } from './caseFiles.js';
import { getCaseRow, getDb, getDocument, getDocumentPages, saveDocumentPages, withDocumentTransaction } from './db.js';
import { caseEvents } from './caseManager.js';
import type { ParsedDocumentResult } from './docParser.js';
import type { parseDocumentForUse } from './documentAccess.js';
import { syncFileIdentity } from './nutstoreGuard.js';
import { readLegacyTemplateGenerationRecords, templateGenerationRecordsDir, type UnverifiedLegacyLink } from './templateRegistry.js';

// 仅用于选择保存失败提示。旧号须有同案、同路径的原批链接或已有凭据，不能按文件名推断或在这里回填。
// 直接核对原始链接归属，不能借列表可展示性（名称、角色、摘要）判断，否则残缺旧明细会退回普通错误。
export function isRetainerEditFailure(documentId: string): boolean {
  if (/^doc_retainer_[a-f0-9]{8}$/.test(documentId)) return true;
  if (!/^doc_[a-f0-9]{8}$/.test(documentId)) return false;
  try {
    const doc = getDocument(documentId);
    if (!doc || doc.ext.toLowerCase() !== '.docx') return false;
    const key = (rel: string) => rel.replaceAll('\\', '/').normalize('NFC');
    const rel = key(doc.relPath);
    if (getDb().prepare('SELECT 1 FROM retainer_download_evidence WHERE document_id=? AND case_id=? AND rel_path=?')
      .get(documentId, doc.caseId, rel)) return true;
    const root = getCaseRow(doc.caseId)?.rootPath;
    if (!root) return false;
    const link = '/api/documents/' + documentId + '/raw?download=1';
    const exact = (item: unknown) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const { downloadUrl, relPath } = item as { downloadUrl?: unknown; relPath?: unknown };
      return downloadUrl === link && typeof relPath === 'string' && key(relPath) === rel;
    };
    const rows = getDb().prepare('SELECT output_files_json FROM template_generation_records WHERE case_id=?')
      .all(doc.caseId) as Array<{ output_files_json: unknown }>;
    for (const row of rows) {
      let items: unknown;
      try { items = JSON.parse(String(row.output_files_json)); } catch { continue; }
      if (Array.isArray(items) && items.some(exact)) return true;
    }
    if (!fs.existsSync(templateGenerationRecordsDir(root)) || verifyCaseDirectory(doc.caseId).rootPath !== root) return false;
    const unverifiedLinks: UnverifiedLegacyLink[] = [];
    const legacy = readLegacyTemplateGenerationRecords(doc.caseId, root, [], { separate: true, unverifiedLinks });
    return legacy.some(record => record.outputFiles.some(exact)) || unverifiedLinks.some(exact);
  } catch {
    return false;
  }
}

type Receipt = {
  token: string;
  expires: number;
  indexVersion: string;
  fileVersion: string;
  parsedVersion: string;
};

// 只留本进程的版本指纹，不存路径、正文、页或历史。下一次同号失败会替换上次回执。
const pending = new Map<string, Receipt>();
const lifetime = 15 * 60_000;
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const indexVersion = (doc: CaseDocument) => digest([doc, getDocumentPages(doc.id)]);

class StaleReceipt extends Error {
  readonly statusCode = 409;
  readonly code = 'RETAINER_EDIT_RECEIPT_STALE';
  constructor() {
    super('登记回执已失效，或案件、文件、索引已变化。请保留草稿，重新打开本案并核对磁盘文件和登记，勿重复保存。');
  }
}

function inspect(doc: CaseDocument) {
  const root = getCaseRow(doc.caseId)?.rootPath;
  if (!root) throw new StaleReceipt();
  const targetDir = path.dirname(path.resolve(root, doc.relPath));
  const checked = verifyCaseDirectory(doc.caseId, { targetDir });
  if (checked.rootPath !== root || !checked.targetInsideCase) throw new StaleReceipt();
  const checkOwner = guardDocumentRead(doc, root);
  const { absPath, sourceSha, stat } = readSafeCaseFile(root, doc.relPath);
  const entity = fs.lstatSync(absPath, { bigint: true });
  if (!entity.isFile() || !entity.ino || Number(entity.dev) !== stat.dev || Number(entity.ino) !== stat.ino) throw new StaleReceipt();
  checkOwner(doc.relPath);
  const version = digest([checked.targetToken, syncFileIdentity(entity), String(entity.ctimeNs), sourceSha]);
  return { absPath, root, version, sourceSha, sizeBytes: stat.size };
}

export class RetainerEditIndexError extends Error {
  readonly statusCode = 500;
  readonly code = 'RETAINER_EDIT_INDEX_FAILED';
  readonly retainerEditReceipt?: string;

  constructor(doc: CaseDocument, edited: CaseDocument, parsed: ParsedDocumentResult, cause: unknown) {
    super('手续编辑稿已写入磁盘，保存前的文件已备份，但本机索引登记失败。请勿重复保存，请先核对本案文件，再重新登记。', { cause });
    pending.delete(doc.id);
    try {
      const file = inspect(doc);
      if (file.sourceSha !== edited.sha256 || file.sizeBytes !== edited.sizeBytes || digest(getDocument(doc.id)) !== digest(doc)) return;
      const token = randomUUID();
      const expires = Date.now() + lifetime;
      pending.set(doc.id, {
        token, expires, indexVersion: indexVersion(doc), fileVersion: file.version, parsedVersion: digest(parsed)
      });
      this.retainerEditReceipt = token;
      const id = doc.id;
      setTimeout(() => { if (pending.get(id)?.token === token) pending.delete(id); }, lifetime).unref();
    } catch {
      // 不能固定版本时仍报告真实写入结果，不提供无条件登记。
    }
  }
}

export interface RetainerRetry {
  retainerEditReceipt?: unknown;
  documentId?: unknown;
  confirmed?: unknown;
  previewOnly?: unknown;
  relPath?: unknown;
}

export async function retryRetainerEditIndex(caseId: string, body: RetainerRetry, parse: typeof parseDocumentForUse) {
  const { documentId, retainerEditReceipt } = body;
  if (body.confirmed !== true || body.previewOnly !== true || body.relPath !== undefined ||
      typeof documentId !== 'string' || typeof retainerEditReceipt !== 'string') throw new StaleReceipt();
  return withDocumentWriteLock(documentId, async () => {
    const receipt = pending.get(documentId);
    if (!receipt || receipt.token !== retainerEditReceipt) throw new StaleReceipt();
    const verify = (afterWrite = false) => {
      try {
        const doc = getDocument(documentId);
        if (!doc || doc.caseId !== caseId || receipt.expires <= Date.now() ||
            pending.get(doc.id) !== receipt || (!afterWrite && indexVersion(doc) !== receipt.indexVersion)) throw new StaleReceipt();
        const file = inspect(doc);
        if (file.version !== receipt.fileVersion) throw new StaleReceipt();
        return { doc, file };
      } catch {
        throw new StaleReceipt();
      }
    };
    let registered;
    try {
      const { doc, file } = verify();
      const parsed = await parse('preview', {
        absPath: file.absPath, fileName: doc.fileName, ext: doc.ext, mimeType: doc.mimeType,
        cacheDir: path.join(file.root, '.litigation_index'), preferRawText: true
      });
      if (parsed.parseStatus === 'failed') throw new Error('无法读取本次编辑稿');
      if (digest(parsed) !== receipt.parsedVersion) throw new StaleReceipt();
      // 通用登记会预写记录并更新案件时间。这里只允许重试本件的版本、解析索引和页。
      const document = withDocumentTransaction(() => {
        verify();
        const changed = getDb().prepare(
          'UPDATE documents SET size_bytes=?, sha256=?, page_count=?, parse_status=?, parse_method=?, ' +
          'parse_error=NULL, visual_notes=?, updated_at=? WHERE id=? AND case_id=? AND rel_path=? AND sha256=?'
        ).run(file.sizeBytes, file.sourceSha, parsed.pageCount, parsed.parseStatus ?? 'ready', parsed.parseMethod,
          parsed.visualNotes ?? null, new Date().toISOString(), documentId, caseId, doc.relPath, doc.sha256);
        if (changed.changes !== 1) throw new StaleReceipt();
        saveDocumentPages(caseId, documentId, parsed.pages);
        const current = verify(true).doc;
        if (current.sha256 !== file.sourceSha || current.relPath !== doc.relPath) throw new StaleReceipt();
        return current;
      });
      pending.delete(documentId);
      registered = { document, pages: parsed.pages };
    } catch (error) {
      if (error instanceof StaleReceipt) throw error;
      throw Object.assign(new Error('本机索引仍未登记成功，未写入文件。请保留草稿，核对本机存储及文件后再手动登记。'), {
        statusCode: 500, code: 'RETAINER_EDIT_RETRY_FAILED', cause: error
      });
    }
    caseEvents.emit('case_update', { caseId, type: 'doc_updated', docId: documentId, fileName: registered.document.fileName });
    return registered;
  });
}
