import { createHash } from 'node:crypto';
import type { CaseDocument } from '@litigation/shared';
import { inspectSafeCasePath, openSafeCaseReadStream } from '../../caseFiles.js';
import { getDocument } from '../../db.js';
import {
  evidencePageCount, explicitPageCount, normalizeEvidenceListEntry, type EvidenceListEntryInput
} from '../../evidenceListRules.js';

function registration(doc: CaseDocument) {
  const relPath = doc.relPath.replace(/\\/g, '/');
  const version = createHash('sha256').update(JSON.stringify([
    doc.caseId, doc.id, relPath, doc.sha256, doc.sizeBytes, doc.pageCount, doc.updatedAt
  ])).digest('hex');
  return { docId: doc.id, relPath, pageCount: evidencePageCount(doc), version };
}

export class EvidenceRegistrationError extends Error {
  constructor(readonly status: 400 | 409, message: string, readonly currentRegistration?: ReturnType<typeof registration>) {
    super(message);
  }
}

function fileStamp(rootPath: string, relPath: string): string {
  try {
    const { dev, ino, size, mtimeMs, ctimeMs } = inspectSafeCasePath(rootPath, relPath, 'file')!.stat;
    return [dev, ino, size, mtimeMs, ctimeMs].join(':');
  } catch {
    throw new EvidenceRegistrationError(409, `登记文件已失效或不可用：${relPath}。请恢复原文件或按新路径登记后重新选择有效材料。`);
  }
}

/** 仅核对本次选用的登记件。保留原输入直到能区分缺页数、沿用旧页数和明确覆盖。 */
export async function prepareEvidenceList(caseId: string, rootPath: string, inputs: EvidenceListEntryInput[]) {
  const checked = new Map<string, { current: ReturnType<typeof registration>; stamp: string }>();
  const entries = [];
  for (const [index, input] of inputs.entries()) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new EvidenceRegistrationError(400, '证据条目必须为对象');
    const { docId, pageCount, pageCountOverrideFor } = input;
    if (docId === undefined && pageCountOverrideFor === undefined) {
      entries.push(normalizeEvidenceListEntry(input, index));
      continue;
    }
    const doc = typeof docId === 'string' && docId ? getDocument(docId) : null;
    if (!doc || doc.caseId !== caseId || !doc.relPath || (input.relPath &&
        (typeof input.relPath !== 'string' || doc.relPath.replace(/\\/g, '/') !== input.relPath.replace(/\\/g, '/')))) {
      throw new EvidenceRegistrationError(400, '证据条目与本案登记路径不匹配，请重新选择材料');
    }
    const current = registration(doc);
    const { relPath, version } = current;
    if (!checked.has(doc.id)) {
      const stamp = fileStamp(rootPath, relPath);
      const digest = createHash('sha256');
      let size = 0;
      try {
        const stream = openSafeCaseReadStream(rootPath, relPath);
        for await (const chunk of stream) digest.update(chunk);
        size = stream.bytesRead;
      } catch {
        throw new EvidenceRegistrationError(409, `登记文件已失效或不可用：${relPath}。请重新登记后重新选择有效材料。`);
      }
      if (size !== doc.sizeBytes || digest.digest('hex') !== doc.sha256 || fileStamp(rootPath, relPath) !== stamp) {
        throw new EvidenceRegistrationError(409, `登记文件内容已变化：${relPath}。请重新登记该文件或重新选择有效材料。`);
      }
      checked.set(doc.id, { current, stamp });
    }
    const supplied = pageCount != null && String(pageCount).trim() !== '';
    const pages = supplied ? explicitPageCount(pageCount) : current.pageCount;
    if (!pages || (!supplied && pageCountOverrideFor !== undefined)) {
      throw new EvidenceRegistrationError(400, '登记件手填页数必须为正整数');
    }
    if ((pageCountOverrideFor !== undefined || pages !== current.pageCount) && pageCountOverrideFor !== version) {
      throw new EvidenceRegistrationError(409,
        `${relPath} 当前登记为 ${current.pageCount} 页。请重选，或核对后手填页数并在 pageCountOverrideFor 传入本次登记版本。`, current);
    }
    entries.push(normalizeEvidenceListEntry({ ...input, relPath, pageCount: pages }, index));
  }
  // Word 打包会让出事件循环；落盘前还要排除中途重登、移动或换件。
  function verifyBeforeWrite() {
    for (const { current, stamp } of checked.values()) {
      const doc = getDocument(current.docId);
      if (!doc || doc.caseId !== caseId || registration(doc).version !== current.version ||
          fileStamp(rootPath, current.relPath) !== stamp) {
        throw new EvidenceRegistrationError(409, '证据登记或原件在出件期间发生变化，请重新选择有效材料');
      }
    }
  }
  return { entries, verifyBeforeWrite };
}
