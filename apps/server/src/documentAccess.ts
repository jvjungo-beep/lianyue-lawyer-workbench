import crypto from 'node:crypto';
import path from 'node:path';
import type { CaseDocument } from '@litigation/shared';
import { getCaseRow, getDocument, saveDocumentPages, upsertDocument, withDocumentTransaction } from './db.js';
import { confirmedRetainerEdit, withRetainerDownloadEvidence } from './retainerDownload.js';
import { caseEvents } from './caseManager.js';
import {
  DocumentConflictError,
  atomicWriteCaseFile,
  inspectSafeAbsoluteCaseFile,
  inspectSafeCasePath,
  readSafeCaseFile,
  requireExpectedSha
} from './caseFiles.js';
import { ensureDocxPreviewFile, parseDocumentFile, type ParsedDocumentResult } from './docParser.js';

/**
 * 文档访问统一入口（C1）：把“预览 / 登记 / 重解析 / 显式 OCR”的策略集中在一处。
 *
 * 红线：预览、登记、重解析只做本地解析（文本层、本地 DOCX、LibreOffice 转换），
 * 绝不调用外部 OCR（PRO 4000 / MinerU）或第三方视觉模型；OCR 只能经由显式 OCR 场景触发。
 */
export type DocumentUse = 'preview' | 'register' | 'reparsePreview' | 'ocr' | 'factExtraction';

export interface DocumentUsePolicy {
  allowOcr: boolean;
  allowVision: boolean;
}

export function policyForDocumentUse(use: DocumentUse): DocumentUsePolicy {
  if (use === 'ocr') return { allowOcr: true, allowVision: true };
  // 事实提炼只允许显式 PRO 4000 OCR，不启用第三方视觉模型兜底。
  if (use === 'factExtraction') return { allowOcr: true, allowVision: false };
  return { allowOcr: false, allowVision: false };
}

export function isLocalOnlyDocumentUse(use: DocumentUse): boolean {
  return use !== 'ocr' && use !== 'factExtraction';
}

export async function parseDocumentForUse(
  use: DocumentUse,
  params: Parameters<typeof parseDocumentFile>[0]
): Promise<ParsedDocumentResult> {
  const policy = policyForDocumentUse(use);
  return parseDocumentFile({
    ...params,
    allowOcr: policy.allowOcr,
    allowVision: policy.allowVision,
    // 本地场景沿用 skipVision 的本地快速路径（PDF 只读文字层、图片返回空页），不进入任何外部调用。
    skipVision: !policy.allowOcr && !policy.allowVision
  });
}

/**
 * 模块 6 事实提炼专用强制 OCR 入口（用户已确认全部走工作台内置 PRO 4000）。
 *
 * - 仅此显式用途允许强制 OCR；preview / register / reparsePreview 的策略不变，
 *   仍为零 OCR/视觉外呼；
 * - 使用独立 factExtraction 策略：始终 forceMineru=true，且 allowVision=false，
 *   避免旧文字层或第三方视觉兜底悄悄进入事实输入；
 * - 密钥缺失、隐私模式禁止云端、超时或网关失败由 parseDocumentFile/parsePdfWithMineru 明确报错，
 *   调用方必须检查 parseStatus，绝不把返回的占位文本当作 OCR 成功。
 */
export async function parseDocumentForFactExtraction(
  params: Parameters<typeof parseDocumentFile>[0]
): Promise<ParsedDocumentResult> {
  return parseDocumentForUse('factExtraction', {
    ...params,
    forceMineru: true
  });
}

const WORD_EXTENSIONS = new Set(['.docx', '.doc', '.wps', '.rtf']);

/**
 * 统一的 Word 文档源/预览解析：wordEditor（正文读写）与 docxEdit（SuperDoc/文件保存）
 * 共用同一套安全检查与 LibreOffice 转换缓存逻辑。
 */
export async function resolveWordDocument(docId: string): Promise<{
  doc: CaseDocument;
  rootPath: string;
  cacheDir: string;
  sourcePath: string;
}> {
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
  return { doc, rootPath: row.rootPath, cacheDir, sourcePath: preview.absPath };
}

/**
 * 统一索引刷新入口：保存后把解析结果写回 documents/document_pages 并发出案件更新事件。
 */
export function storeParsedDocumentResult(
  doc: CaseDocument,
  parsed: ParsedDocumentResult,
  options: {
    eventType: 'doc_created' | 'doc_updated';
    overrides?: Partial<CaseDocument>;
    wordBackup?: { path: string; sourceSha: string };
  }
): CaseDocument {
  const updated: CaseDocument = {
    ...doc,
    pageCount: parsed.pageCount,
    parseStatus: parsed.parseStatus || 'ready',
    parseMethod: parsed.parseMethod,
    parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
    visualNotes: parsed.visualNotes,
    ...(options.overrides || {}),
    updatedAt: new Date().toISOString()
  };
  try {
    withDocumentTransaction(() => {
      upsertDocument(updated);
      saveDocumentPages(doc.caseId, doc.id, parsed.pages);
    });
  } catch (error) {
    if (options.wordBackup && confirmedRetainerEdit(updated, options.wordBackup)) {
      throw Object.assign(new Error('手续编辑稿已写入磁盘，保存前的文件已备份，但本机索引登记失败。请勿重复保存，请先核对本案文件，再重新登记。'), {
        statusCode: 500, code: 'RETAINER_EDIT_INDEX_FAILED', cause: error
      });
    }
    throw error;
  }
  caseEvents.emit('case_update', { caseId: doc.caseId, type: options.eventType, docId: doc.id, fileName: doc.fileName });
  return updated;
}

export interface CommitDocumentBufferOptions {
  rootPath: string;
  docId: string;
  /** 案卷根目录下的相对路径（POSIX 分隔）。 */
  targetRel: string;
  buffer: Buffer;
  expectedSha: string;
  backupFolder: 'word-backups' | 'text-backups';
  backupExt: string;
  conflictMessage: string;
  normalize?: (buffer: Buffer) => Buffer;
}

/**
 * 统一保存入口：校验 expectedSha → 写前备份 → 原子写目标 → 返回新 SHA。
 * 调用方必须已持有 withDocumentWriteLock（同文档串行）。
 */
export function commitDocumentBuffer(options: CommitDocumentBufferOptions): {
  sourceSha: string;
  backupPath: string;
} {
  const expected = requireExpectedSha(options.expectedSha);
  if (!/^word-backups$|^text-backups$/.test(options.backupFolder)) throw new Error('备份目录不合法');
  const original = readSafeCaseFile(options.rootPath, options.targetRel);
  if (original.sourceSha !== expected) throw new DocumentConflictError(options.conflictMessage);
  const backupRel = `.litigation_index/${options.backupFolder}/${options.docId}-${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 6)}${options.backupExt}`;
  const editingWord = options.backupFolder === 'word-backups' && (options.normalize || !options.buffer.equals(original.buffer));
  const doc = editingWord ? getDocument(options.docId) : null;
  return withRetainerDownloadEvidence(doc?.relPath === options.targetRel ? doc : null, options.rootPath, () => {
    atomicWriteCaseFile(options.rootPath, backupRel, original.buffer);
    const data = options.normalize ? options.normalize(options.buffer) : options.buffer;
    const { sourceSha } = atomicWriteCaseFile(options.rootPath, options.targetRel, data, expected);
    return { sourceSha, backupPath: path.join(options.rootPath, ...backupRel.split('/')) };
  });
}
