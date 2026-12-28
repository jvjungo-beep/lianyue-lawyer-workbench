import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, RetainerGeneratedFile, RetainerTemplateGenerationRecord } from '@litigation/shared';
import { verifyCaseDirectory } from './caseDirectoryGuard.js';
import { inspectSafeCasePath, readSafeCaseFile } from './caseFiles.js';
import { getDb, getDocument, withDocumentTransaction } from './db.js';
import { readLegacyTemplateGenerationRecords, templateGenerationRecordsDir, type UnverifiedLegacyLink } from './templateRegistry.js';

type Output = RetainerGeneratedFile & { sha256?: string };
type Evidence = { case_id: string; rel_path: string; sha256: string };
const documentLink = /^\/api\/documents\/(doc_(?:retainer_)?[a-f0-9]{8})\/raw\?download=1$/;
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
  if (pathKey(output.relPath) !== pathKey(doc.relPath)) return false;
  // 旧 JSON 离线后，本机缺摘要的明细仍可使用此前已核过的凭据，不能按现址首次补记。
  const digest = output.sha256 ?? lookup(doc)?.sha256;
  return digest?.toLowerCase() === doc.sha256.toLowerCase();
}

function evidenceUnavailable(): never {
  throw Object.assign(new Error('无法保存旧手续的下载依据，请核对本机存储状态后重试'), {
    statusCode: 503, code: 'RETAINER_EVIDENCE_UNAVAILABLE'
  });
}

function readOnlyDatabase(): boolean {
  return !!getDb().prepare('PRAGMA query_only').get()?.query_only;
}

// 精确旧链接确定归属。原批未记摘要时用空值表示版本待核，绝不能借当前登记给它补版本。
function remember(doc: CaseDocument, originalSha: string, verifiedOriginal = false): void {
  const saved = lookup(doc);
  if (saved) {
    if (saved.case_id !== doc.caseId || saved.rel_path !== pathKey(doc.relPath) || (saved.sha256 && saved.sha256 !== originalSha)) changed();
    if (saved.sha256 || !verifiedOriginal || !originalSha) return;
  }
  try {
    // 只在原批唯一摘要、登记和实际取出字节三者一致时补空。不得改绑或替换非空版本。
    const result = saved
      ? getDb().prepare("UPDATE retainer_download_evidence SET sha256=? WHERE case_id=? AND document_id=? AND rel_path=? AND sha256=''")
        .run(originalSha, doc.caseId, doc.id, pathKey(doc.relPath))
      : getDb().prepare('INSERT INTO retainer_download_evidence(case_id, document_id, rel_path, sha256) VALUES (?,?,?,?)')
        .run(doc.caseId, doc.id, pathKey(doc.relPath), originalSha);
    if (!result.changes) evidenceUnavailable();
  } catch {
    evidenceUnavailable();
  }
}

/** 仅在已核对目录的列表出口登记来源。只读取材和本机降级展示不写入。 */
export function prepareRetainerDownloads(
  records: RetainerTemplateGenerationRecord[], warnings: string[], unverifiedLinks: UnverifiedLegacyLink[] = []
): void {
  let unavailable = false;
  for (const record of records) {
    for (const output of record.outputFiles as Output[]) {
      const id = typeof output.downloadUrl === 'string' && oldLink.exec(output.downloadUrl)?.[1];
      if (!id) continue;
      try {
        const doc = getDocument(id);
        if (doc && doc.caseId === record.caseId && doc.ext.toLowerCase() === '.docx' && matches(doc, output)) {
          remember(doc, doc.sha256.toLowerCase());
          continue;
        }
      } catch {
        // 无法保留可跨重启核对的来源时，只展示这条历史明细。
      }
      delete output.downloadUrl;
      unavailable = true;
    }
  }
  for (const link of unverifiedLinks) {
    const id = oldLink.exec(link.downloadUrl)?.[1];
    if (!id) continue;
    try {
      const doc = getDocument(id);
      if (doc?.caseId === link.caseId && doc.ext.toLowerCase() === '.docx' &&
          pathKey(link.relPath) === pathKey(doc.relPath) && !lookup(doc)) remember(doc, '');
    } catch {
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

// 只有精确链接能确定批次归属。旧索引缺链接时，只在同批、同路径上补版本，不能用当前登记反推原稿。
function generationVersions(doc: CaseDocument, link: string) {
  const batches = new Set<string>();
  let linkedPath = false;
  const versions = new Map<string, Set<string>>();
  function collect(batch: string, item: object) {
    const { downloadUrl, relPath, sha256 } = item as Record<string, unknown>;
    const samePath = typeof relPath === 'string' && pathKey(relPath) === pathKey(doc.relPath);
    if (downloadUrl === link) {
      if (relPath && !samePath) changed();
      batches.add(batch);
      linkedPath ||= samePath;
    }
    const digest = typeof sha256 === 'string' && /^[a-f0-9]{64}$/i.test(sha256) ? sha256.toLowerCase() : undefined;
    if (samePath && (!downloadUrl || downloadUrl === link) && digest) {
      if (!versions.has(batch)) versions.set(batch, new Set());
      versions.get(batch)!.add(digest);
    }
    return { downloadUrl, samePath, digest };
  }
  return {
    collect, batches,
    collectUnverified(item: UnverifiedLegacyLink) {
      if (item.downloadUrl === link && pathKey(item.relPath) === pathKey(doc.relPath)) collect(item.batchId, item);
    },
    hasLinkedPath: () => linkedPath,
    digests: () => [...batches].flatMap(batch => [...(versions.get(batch) ?? [])])
  };
}

// 先独立核对登记与同案模板，不用输出清单是否为空来决定是否保护。
// 仅有模板线索时防止错取，不据此持久认领；能确认本批实际属于另一文档时保留普通读取。
function localSource(doc: CaseDocument, link: string) {
  const source = generationVersions(doc, link);
  let protect = false, sameVersion = false;
  const rows = getDb().prepare(`SELECT id, output_files_json, template_snapshot_json, batch_dir_rel_path
    FROM template_generation_records WHERE case_id=?`).all(doc.caseId);
  for (const row of rows) {
    // 重登记及编辑会刷新 parseMethod，不能因此丢掉原有的同案批次线索。
    const templateMatches = doc.docType &&
      pathKey(String(row.batch_dir_rel_path)) === pathKey(doc.folderPath) &&
      historicalArray(row.template_snapshot_json).some(item => {
        if (!item || typeof item !== 'object') return false;
        const { fileName, role } = item as Record<string, unknown>;
        return typeof fileName === 'string' && pathKey(fileName) === pathKey(doc.originalFileName) && role === doc.docType;
      });
    let elsewhere = false, unresolved = false;
    for (const item of historicalArray(row.output_files_json)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const { downloadUrl, samePath, digest } = source.collect(String(row.id), item);
      if (downloadUrl === link) continue;
      if (!samePath) continue;
      // 仅同名、同路径乃至同字节的另一登记，不是该链接指向的输出。坏链接不能消除批次线索。
      const otherId = typeof downloadUrl === 'string' && documentLink.exec(downloadUrl)?.[1];
      const other = otherId && getDocument(otherId);
      if (other && other.caseId === doc.caseId && pathKey(other.relPath) === pathKey(doc.relPath) &&
          digest === other.sha256.toLowerCase()) {
        elsewhere = true;
        continue;
      }
      unresolved = true;
      if (digest === doc.sha256.toLowerCase()) sameVersion = true;
    }
    if (templateMatches && (!elsewhere || unresolved)) protect = true;
  }
  return { source, exact: !!source.batches.size, protect: protect || sameVersion, sameVersion };
}

function collectLegacy(source: ReturnType<typeof generationVersions>, caseId: string, rootPath: string) {
  const unverifiedLinks: UnverifiedLegacyLink[] = [];
  for (const record of readLegacyTemplateGenerationRecords(caseId, rootPath, [], { separate: true, unverifiedLinks })) {
    for (const item of record.outputFiles) source.collect(record.id, item);
  }
  for (const link of unverifiedLinks) source.collectUnverified(link);
}

/** 旧链接在本机尚无归属时，同号换稿前保存独立的原批依据。登记可能已经是中间稿。 */
export function withRetainerDownloadEvidence<T>(doc: CaseDocument | null, rootPath: string, write: () => T): T {
  if (!doc || doc.ext.toLowerCase() !== '.docx' || !/^doc_[a-f0-9]{8}$/.test(doc.id)) return write();
  const saved = lookup(doc);
  if (saved) {
    if (saved.case_id !== doc.caseId || saved.rel_path !== pathKey(doc.relPath)) changed();
    // 前次读取可能已记下归属。即使无需再次插入，也要在改动 Word 和备份前识别只读库。
    if (readOnlyDatabase()) evidenceUnavailable();
    // 仅记身份时旧记录仍互相冲突，未核实唯一版本前不得借写盘绕过冲突。
    if (!saved.sha256) {
      const local = localSource(doc, '/api/documents/' + doc.id + '/raw?download=1');
      if (fs.existsSync(templateGenerationRecordsDir(rootPath))) collectLegacy(local.source, doc.caseId, rootPath);
      if (new Set(local.source.digests()).size > 1) changed();
    }
    return write();
  }
  const local = localSource(doc, '/api/documents/' + doc.id + '/raw?download=1');
  // 已有精确本机链接即不会退回普通取件。只保护仍依赖旧 JSON 辨认的登记。
  if (local.exact) {
    // 本机生成行给出精确链接但尚无独立凭据时，只读库也要在写盘和备份前拒绝。
    if (readOnlyDatabase()) evidenceUnavailable();
    return write();
  }
  if (!fs.existsSync(templateGenerationRecordsDir(rootPath))) return write();
  const targetDir = path.dirname(path.resolve(rootPath, doc.relPath));
  let checked;
  try {
    checked = verifyCaseDirectory(doc.caseId, { targetDir });
  } catch (error) {
    if (!local.protect) return write();
    throw error;
  }
  if (checked.rootPath !== rootPath || !checked.targetInsideCase) {
    if (local.protect) changed();
    return write();
  }
  collectLegacy(local.source, doc.caseId, rootPath);
  const versions = new Set(local.source.digests());
  if (versions.size > 1) changed();
  if (!local.source.hasLinkedPath()) return write();
  verifyCaseDirectory(doc.caseId, {
    targetDir, expectedDirectory: checked.directoryToken, expectedTarget: checked.targetToken
  });
  return withDocumentTransaction(() => {
    const previous = getDocument(doc.id);
    if (!previous || previous.caseId !== doc.caseId || previous.relPath !== doc.relPath ||
        previous.sha256 !== doc.sha256) changed();
    remember(doc, [...versions][0] ?? '');
    return write();
  });
}

/** 仅在编辑写回后的索引事务失败时核对现场，不依靠当前登记推断写入结果或补记来源。 */
export function confirmedRetainerEdit(doc: CaseDocument, backup: { path: string; sourceSha: string }): boolean {
  if (doc.ext.toLowerCase() !== '.docx' || !/^doc_(?:retainer_)?[a-f0-9]{8}$/.test(doc.id)) return false;
  try {
    const registered = getDocument(doc.id);
    if (!registered || registered.caseId !== doc.caseId || registered.relPath !== doc.relPath) return false;
    if (!doc.id.startsWith('doc_retainer_')) {
      const saved = lookup(doc);
      if (saved ? saved.case_id !== doc.caseId || saved.rel_path !== pathKey(doc.relPath)
        : !localSource(doc, '/api/documents/' + doc.id + '/raw?download=1').source.hasLinkedPath()) return false;
    }
    const checked = verifyCaseDirectory(doc.caseId);
    const rel = path.relative(checked.rootPath, backup.path).split(path.sep).join('/');
    if (!rel.startsWith('.litigation_index/word-backups/' + doc.id + '-')) return false;
    const prior = readSafeCaseFile(checked.rootPath, rel);
    if (prior.sourceSha !== backup.sourceSha.toLowerCase()) return false;
    const current = readSafeCaseFile(checked.rootPath, doc.relPath);
    verifyCaseDirectory(doc.caseId, { expectedDirectory: checked.directoryToken });
    return current.sourceSha === doc.sha256 && current.stat.size === doc.sizeBytes;
  } catch {
    return false;
  }
}

export function readRetainerDownload(
  doc: CaseDocument, rootPath: string, preview?: { currentSha?: unknown; download?: unknown }
): Buffer | undefined {
  const marked = /^doc_retainer_[a-f0-9]{8}$/.test(doc.id);
  if (!marked && (doc.ext.toLowerCase() !== '.docx' || !/^doc_[a-f0-9]{8}$/.test(doc.id))) return;
  const link = '/api/documents/' + encodeURIComponent(doc.id) + '/raw?download=1';
  const local = localSource(doc, link);
  const saved = lookup(doc);
  if (saved && (saved.case_id !== doc.caseId || saved.rel_path !== pathKey(doc.relPath))) changed();
  const known = marked || !!saved || local.exact || local.protect;
  // 可能直接打开升级前收藏的链接。只在可信案卷内查旧 JSON，不按名称或同路径猜测普通文档。
  const hasLegacy = fs.existsSync(templateGenerationRecordsDir(rootPath));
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
  // 重新登记及正文保存可以复用 doc_retainer_ 号。两类编号都要查旧 JSON，包括本机已知链接的残缺行。
  const { source } = local;
  const localVersion = source.digests().length > 0;
  if (hasLegacy) collectLegacy(source, doc.caseId, rootPath);
  if (!known && !source.batches.size) return;
  const sha = doc.sha256.toLowerCase();
  const versions = new Set(source.digests());
  if (saved?.sha256) versions.add(saved.sha256);
  const [original] = versions;
  const conflict = versions.size > 1;
  const needsIdentity = !marked && !saved && !local.exact && source.hasLinkedPath();
  const needsVersion = !marked && !saved?.sha256 && !localVersion && source.hasLinkedPath() && original === sha;
  // 仅弱线索的旧登记保留同路径同摘要的核对方式，明确的手续号不得借用其他批次的同名稿。
  const authorized = original ? original === sha : !marked && !saved && !source.batches.size && local.sameVersion;
  const current = preview?.currentSha !== undefined;
  if (current) {
    // 包括只有批次线索的登记，也只允许核实当前稿内联预览。不得借此下载或补记原件。
    if (preview.download !== undefined || typeof preview.currentSha !== 'string' ||
        !/^[a-f0-9]{64}$/.test(preview.currentSha) || preview.currentSha !== sha) changed();
  } else if ((conflict || !authorized) && !needsIdentity) changed();
  if (inspectSafeCasePath(rootPath, doc.relPath, 'file')?.stat.size !== doc.sizeBytes) changed();
  // 返回核过摘要的同一份字节，不能验完再按原路径打开一次。
  const file = readSafeCaseFile(rootPath, doc.relPath);
  verifyCaseDirectory(doc.caseId, {
    targetDir, expectedDirectory: checked.directoryToken, expectedTarget: checked.targetToken
  });
  const latest = getDocument(doc.id);
  if (file.sourceSha !== sha || !latest || latest.caseId !== doc.caseId || latest.relPath !== doc.relPath ||
      latest.sha256 !== doc.sha256 || latest.sizeBytes !== doc.sizeBytes) changed();
  if (!current) {
    if (conflict) {
      // 冲突只能证明旧号归属，不能任选摘要或授权版本；核实案、目录、登记和盘上字节后只记空版本身份。
      remember(doc, '');
      changed();
    }
    // 旧号可能已经登记为中间稿。目录、登记、磁盘一致时保留独立的旧批依据，
    // 即使本次不能交付，也不能让旧 JSON 暂离后退回普通件。绝不拿中间稿补摘要。
    if (needsIdentity || needsVersion) remember(doc, original ?? '', original === sha);
    if (!authorized) changed();
  }
  return file.buffer;
}
