import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, RetainerGeneratedFile, RetainerTemplateGenerationRecord } from '@litigation/shared';
import { verifyCaseDirectory } from './caseDirectoryGuard.js';
import { inspectSafeCasePath, readSafeCaseFile } from './caseFiles.js';
import { getDb, getDocument } from './db.js';
import { listTemplateGenerationRecords, templateGenerationRecordsDir } from './templateRegistry.js';

type Output = RetainerGeneratedFile & { sha256?: string };
type Evidence = { case_id: string; rel_path: string; sha256: string };
const oldLink = /^\/api\/documents\/(doc_[a-f0-9]{8})\/raw\?download=1$/;
const pathKey = (value: string) => value.replaceAll('\\', '/').normalize('NFC');

function changed(): never {
  throw Object.assign(new Error('委托手续与登记原件不符，请核对案件、恢复原件或重新选择生成批次'), {
    statusCode: 409, code: 'RETAINER_FILE_CONFLICT'
  });
}

function lookup(doc: CaseDocument): Evidence | undefined {
  return getDb().prepare('SELECT case_id, rel_path, sha256 FROM retainer_download_evidence WHERE document_id=?')
    .get(doc.id) as Evidence | undefined;
}

function matches(doc: CaseDocument, output: Output): boolean {
  return pathKey(output.relPath) === pathKey(doc.relPath) &&
    (!output.sha256 || output.sha256.toLowerCase() === doc.sha256.toLowerCase());
}

// 只记同案、精确旧链接和已核对的登记版本。即使此后旧 JSON 离线，也不能退回普通下载。
function remember(doc: CaseDocument): void {
  const saved = lookup(doc);
  if (saved) {
    if (saved.case_id !== doc.caseId || saved.rel_path !== pathKey(doc.relPath) || saved.sha256 !== doc.sha256.toLowerCase()) changed();
    return;
  }
  try {
    getDb().prepare('INSERT INTO retainer_download_evidence(case_id, document_id, rel_path, sha256) VALUES (?,?,?,?)')
      .run(doc.caseId, doc.id, pathKey(doc.relPath), doc.sha256.toLowerCase());
  } catch {
    throw Object.assign(new Error('无法保存旧手续的下载依据，请核对本机存储状态后重试'), {
      statusCode: 503, code: 'RETAINER_EVIDENCE_UNAVAILABLE'
    });
  }
}

/** 仅在已核对目录的列表出口登记来源。只读取材和本机降级展示不写入。 */
export function prepareRetainerDownloads(records: RetainerTemplateGenerationRecord[], warnings: string[]): void {
  let unavailable = false;
  for (const record of records) {
    for (const output of record.outputFiles as Output[]) {
      const id = typeof output.downloadUrl === 'string' && oldLink.exec(output.downloadUrl)?.[1];
      if (!id) continue;
      try {
        const doc = getDocument(id);
        if (doc && doc.caseId === record.caseId && doc.ext.toLowerCase() === '.docx' && matches(doc, output)) {
          remember(doc);
          continue;
        }
      } catch {
        // 无法保留可跨重启核对的来源时，只展示这条历史明细。
      }
      delete output.downloadUrl;
      unavailable = true;
    }
  }
  if (unavailable) warnings.push('部分旧手续下载依据无法核实或保存，已保留历史明细，请核对原件与本机登记后重试');
}

function historicalArray(json: unknown): unknown[] {
  try {
    const items: unknown = JSON.parse(String(json));
    if (Array.isArray(items)) return items;
  } catch { /* 清单损坏时仍可核对本批的模板快照。 */ }
  return [];
}

// 首次取旧号不能依赖已经打开过历史列表。展示字段缺失不抹掉同案登记的链接或版本。
// 空清单只能由批次目录、原模板名和角色共同提示需要保护，不能据此持久认领旧号。
function localSource(doc: CaseDocument, link: string) {
  let exact = false, protect = false;
  const rows = getDb().prepare(`SELECT output_files_json, template_snapshot_json, batch_dir_rel_path
    FROM template_generation_records WHERE case_id=?`).all(doc.caseId);
  for (const row of rows) {
    const outputs = historicalArray(row.output_files_json);
    let partial = !outputs.length;
    for (const item of outputs) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) { partial = true; continue; }
      const { downloadUrl, relPath, sha256 } = item as Record<string, unknown>;
      const samePath = typeof relPath === 'string' && pathKey(relPath) === pathKey(doc.relPath);
      const sameHash = typeof sha256 === 'string' && sha256.toLowerCase() === doc.sha256.toLowerCase();
      if (downloadUrl === link) {
        if (!samePath || (sha256 != null && !sameHash)) changed();
        exact = true;
      } else if (!downloadUrl && samePath && sameHash) protect = true;
      if (typeof relPath !== 'string') partial = true;
    }
    if (partial && doc.docType && doc.parseMethod === 'manual' &&
        pathKey(String(row.batch_dir_rel_path)) === pathKey(doc.folderPath) &&
        historicalArray(row.template_snapshot_json).some(item => {
          if (!item || typeof item !== 'object') return false;
          const { fileName, role } = item as Record<string, unknown>;
          return typeof fileName === 'string' && pathKey(fileName) === pathKey(doc.originalFileName) && role === doc.docType;
        })) protect = true;
  }
  return { exact, protect };
}

export function readRetainerDownload(doc: CaseDocument, rootPath: string): Buffer | undefined {
  const marked = /^doc_retainer_[a-f0-9]{8}$/.test(doc.id);
  if (!marked && (doc.ext.toLowerCase() !== '.docx' || !/^doc_[a-f0-9]{8}$/.test(doc.id))) return;
  const link = '/api/documents/' + encodeURIComponent(doc.id) + '/raw?download=1';
  const local = localSource(doc, link);
  const saved = marked ? undefined : lookup(doc);
  const known = marked || !!saved || local.exact || local.protect;
  // 可能直接打开升级前收藏的链接。只在可信案卷内查旧 JSON，不按名称或同路径猜测普通文档。
  const hasLegacy = !marked && fs.existsSync(templateGenerationRecordsDir(rootPath));
  if (!known && !hasLegacy) return;
  const targetDir = path.dirname(path.resolve(rootPath, doc.relPath));
  let checked;
  try {
    checked = verifyCaseDirectory(doc.caseId, { targetDir });
  } catch (error) {
    if (!known) return;
    throw error;
  }
  if (checked.rootPath !== rootPath || !checked.targetInsideCase) {
    if (!known) return;
    changed();
  }
  const outputs = hasLegacy ? listTemplateGenerationRecords(doc.caseId, rootPath, [], { backfill: false })
    .flatMap((record) => record.outputFiles as Output[]).filter((item) => item.relPath && item.downloadUrl === link) : [];
  if (!known && !outputs.length) return;
  if (outputs.some((output) => !matches(doc, output))) changed();
  if (inspectSafeCasePath(rootPath, doc.relPath, 'file')?.stat.size !== doc.sizeBytes) changed();
  // 返回核过摘要的同一份字节，不能验完再按原路径打开一次。
  const file = readSafeCaseFile(rootPath, doc.relPath);
  verifyCaseDirectory(doc.caseId, {
    targetDir, expectedDirectory: checked.directoryToken, expectedTarget: checked.targetToken
  });
  if (file.sourceSha !== doc.sha256.toLowerCase()) changed();
  // 校验目录和实际字节后才可记住从旧 JSON 找回的精确链接。失败的首次打开不产生依据。
  if (!marked && (saved || (!local.exact && outputs.length))) remember(doc);
  return file.buffer;
}
