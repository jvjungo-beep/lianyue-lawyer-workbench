import path from 'node:path';
import type { CaseDocument } from '@litigation/shared';
import { verifyCaseDirectory } from './caseDirectoryGuard.js';
import { inspectSafeCasePath, readSafeCaseFile } from './caseFiles.js';
import { listTemplateGenerationRecords } from './templateRegistry.js';

/** 新登记的专属标识在留痕保存失败时也有效。旧版只按本机手续记录中的精确文档链接认领。 */
export function readRetainerDownload(doc: CaseDocument, rootPath: string): Buffer | undefined {
  const marked = /^doc_retainer_[a-f0-9]{8}$/.test(doc.id);
  if (!marked && (doc.ext.toLowerCase() !== '.docx' || !/^doc_[a-f0-9]{8}$/.test(doc.id))) return;
  const link = '/api/documents/' + encodeURIComponent(doc.id) + '/raw?download=1';
  const records = listTemplateGenerationRecords(doc.caseId, rootPath, [], { localOnly: true });
  const outputs = records.flatMap((record) => record.outputFiles).filter((item) =>
    (item as { downloadUrl?: string }).downloadUrl === link);
  if (!marked && !outputs.length) return;

  const targetDir = path.dirname(path.resolve(rootPath, doc.relPath));
  const checked = verifyCaseDirectory(doc.caseId, { targetDir });
  function changed(): never {
    throw Object.assign(new Error('委托手续与登记原件不符，请核对案件和文件后重新选择'), {
      statusCode: 409, code: 'RETAINER_FILE_CONFLICT'
    });
  }
  if (checked.rootPath !== rootPath || !checked.targetInsideCase ||
      outputs.some((output) => output.sha256 && output.sha256.toLowerCase() !== doc.sha256.toLowerCase()) ||
      inspectSafeCasePath(rootPath, doc.relPath, 'file')?.stat.size !== doc.sizeBytes) changed();
  // 返回核过摘要的同一份字节，不能验完再按原路径打开一次。
  const file = readSafeCaseFile(rootPath, doc.relPath);
  verifyCaseDirectory(doc.caseId, {
    targetDir, expectedDirectory: checked.directoryToken, expectedTarget: checked.targetToken
  });
  if (file.sourceSha !== doc.sha256.toLowerCase()) changed();
  return file.buffer;
}
