import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import type {
  RetainerDocumentKind,
  RetainerTemplateGenerationRecord,
  RetainerTemplateRegistryEntry,
  RetainerTemplateRegistryReport,
  RetainerTemplateSnapshot
} from '@litigation/shared';
import { getDb } from './db.js';
import { isIgnoredSyncNoiseFile, isNutstoreConflictFileName } from './nutstoreGuard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const REGISTRY_PATH = path.join(SERVER_ROOT, 'assets', 'templates', 'registry.json');
const TEMPLATES_DIR = path.join(SERVER_ROOT, 'vendor', 'litigation-retainer-generator', 'assets', 'templates');

export const RETAINER_TEMPLATE_REGISTRY_PATH = REGISTRY_PATH;
export const RETAINER_TEMPLATES_DIR = TEMPLATES_DIR;
export const TEMPLATE_GENERATIONS_DIRNAME = 'template-generations';

interface RawRegistry {
  schemaVersion: number;
  registryVersion: string;
  generatorVersion: string;
  generatedAt: string;
  templates: RetainerTemplateRegistryEntry[];
}

function readRawRegistry(): RawRegistry {
  const raw = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf-8')) as RawRegistry;
  if (!raw || !Array.isArray(raw.templates)) throw new Error('模板注册表格式无效');
  return raw;
}

function templateXmlText(absPath: string): string {
  const entries = unzipSync(fs.readFileSync(absPath));
  return Object.entries(entries)
    .filter(([name]) => name.endsWith('.xml'))
    .map(([, data]) => strFromU8(data))
    .join('\n');
}

function listActualTemplateFiles(): string[] {
  const files: string[] = [];
  if (!fs.existsSync(TEMPLATES_DIR)) return files;
  for (const profile of fs.readdirSync(TEMPLATES_DIR).sort()) {
    const dir = path.join(TEMPLATES_DIR, profile);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const fileName of fs.readdirSync(dir).sort()) {
      if (fileName.toLowerCase().endsWith('.docx')) files.push(`${profile}/${fileName}`);
    }
  }
  return files;
}

/** 校验注册表与实际模板文件：缺文件、hash 不一致、未登记文件、缺必需槽位。 */
export function verifyRetainerTemplateRegistry(): RetainerTemplateRegistryReport['verification'] {
  const raw = readRawRegistry();
  const registeredPaths = new Set<string>();
  const missingFiles: string[] = [];
  const hashMismatches: string[] = [];
  const missingRequiredSlots: Array<{ key: string; slots: string[] }> = [];
  for (const entry of raw.templates) {
    registeredPaths.add(entry.relativePath);
    const abs = path.join(TEMPLATES_DIR, ...entry.relativePath.split('/'));
    if (!fs.existsSync(abs)) {
      missingFiles.push(entry.relativePath);
      continue;
    }
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    if (sha256 !== entry.sha256) hashMismatches.push(entry.relativePath);
    if (entry.requiredSlots.length) {
      let text = '';
      try {
        text = templateXmlText(abs);
      } catch {
        // 损坏的 docx 也要明确报告为缺槽位，避免静默通过。
      }
      const missing = entry.requiredSlots.filter((slot) => !text.includes(slot));
      if (missing.length) missingRequiredSlots.push({ key: entry.key, slots: missing });
    }
  }
  const unregisteredFiles = listActualTemplateFiles().filter((rel) => !registeredPaths.has(rel));
  return {
    ok: missingFiles.length === 0 && hashMismatches.length === 0 && unregisteredFiles.length === 0 && missingRequiredSlots.length === 0,
    missingFiles,
    hashMismatches,
    unregisteredFiles,
    missingRequiredSlots
  };
}

export function getRetainerTemplateRegistryVersion(): string {
  return readRawRegistry().registryVersion;
}

export function getRetainerTemplateRegistryReport(): RetainerTemplateRegistryReport {
  const raw = readRawRegistry();
  return {
    registryVersion: raw.registryVersion,
    generatorVersion: raw.generatorVersion,
    generatedAt: raw.generatedAt,
    templates: raw.templates,
    verification: verifyRetainerTemplateRegistry()
  };
}

export function resolveRetainerTemplateProfile(input: {
  caseType: 'civil' | 'criminal' | 'legal_counsel';
  partyType?: 'individual' | 'organization';
  feeType?: 'fixed' | 'semi-risk';
}): string {
  if (input.caseType === 'legal_counsel') return '常年法律顾问';
  if (input.caseType === 'criminal') return '刑事';
  const party = input.partyType === 'organization' ? '公司' : '个人';
  const fee = input.feeType === 'semi-risk' ? '半风险' : '固定';
  return `${party}-${fee}`;
}

export function selectRetainerTemplates(input: {
  caseType: 'civil' | 'criminal' | 'legal_counsel';
  partyType?: 'individual' | 'organization';
  feeType?: 'fixed' | 'semi-risk';
  documentKinds?: RetainerDocumentKind[];
}): RetainerTemplateSnapshot[] {
  const profile = resolveRetainerTemplateProfile(input);
  const raw = readRawRegistry();
  const wanted = input.documentKinds?.length ? new Set(input.documentKinds) : null;
  return raw.templates
    .filter((entry) => entry.profile === profile && (!wanted || wanted.has(entry.kind as RetainerDocumentKind)))
    .map((entry) => ({
      key: entry.key,
      profile: entry.profile,
      fileName: entry.fileName,
      kind: entry.kind,
      role: entry.role,
      version: entry.version,
      sha256: entry.sha256
    }));
}

export function templateGenerationRecordsDir(caseRootPath: string): string {
  return path.join(caseRootPath, '.litigation_index', TEMPLATE_GENERATIONS_DIRNAME);
}

type Output = RetainerTemplateGenerationRecord['outputFiles'][number];
type CheckedRecord = { record: RetainerTemplateGenerationRecord; partial: boolean };
// 仅向已核目录的取件出口提供损坏明细的归属线索，不把坏摘要回填成可下载的历史记录。
export type UnverifiedLegacyLink = { caseId: string; batchId: string; relPath: string; downloadUrl: string };

function readableOutput(item: unknown): Output | undefined {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return;
  const { relPath, sha256, fileName, kind, role } = item as Record<string, unknown>;
  if (typeof relPath !== 'string' || (sha256 !== undefined &&
    (typeof sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(sha256)))) return;
  const parts = relPath.split(/[\\/]/);
  if (relPath && (/^[a-z]:/i.test(relPath) || parts.some((part) =>
    !part.trim() || part === '..' || part === '.' || part.includes('\0') || isIgnoredSyncNoiseFile(part)))) return;
  // 兼容早期仅记录相对路径与摘要的索引。案外记录没有路径，必须有明确的文件名。
  if (relPath && sha256 && fileName === undefined && kind === undefined && role === undefined) {
    return { relPath, sha256: String(sha256), fileName: parts.at(-1)!, kind: 'other', role: '委托手续' };
  }
  if (typeof fileName !== 'string' || !fileName.trim() || /[\\/\0]/.test(fileName) ||
      isIgnoredSyncNoiseFile(fileName) || (relPath && parts.at(-1)!.normalize('NFC') !== fileName.normalize('NFC')) ||
      typeof kind !== 'string' || !kind.trim() || typeof role !== 'string' || !role.trim()) return;
  return item as Output;
}

function outputDownloadUrl(file: Output): string | undefined {
  const value = (file as Output & { downloadUrl?: unknown }).downloadUrl;
  return typeof value === 'string' ? value : undefined;
}

function outputConflictKey(file: Output): string {
  return (file.relPath.replaceAll('\\', '/') || '/' + file.fileName).normalize('NFC') + '\0' + (outputDownloadUrl(file) ?? '');
}

function mergeOutputs(first: CheckedRecord | undefined, next: CheckedRecord): CheckedRecord {
  if (!first) return next;
  const files = first.record.outputFiles;
  const incomplete = first.partial || !files.length || files.some((file) => file.relPath && !file.sha256);
  if (!incomplete) return first;
  // 旧版允许空清单和缺摘要。保留本机条目及已登记的新稿，仅在同案、同批、同一路径上补确切摘要。
  const key = (file: Output) => (file.relPath.replaceAll('\\', '/') || '/' + file.fileName).normalize('NFC');
  const existing = new Set(files.map(key));
  const complete = new Set(files.filter((file) => file.sha256).map(key));
  const fallback = new Map<string, string | undefined>();
  for (const file of next.record.outputFiles) {
    if (!file.relPath || !file.sha256) continue;
    const pathKey = key(file);
    // 同一旧批的两个摘要互相冲突，不能任选一个填入缺项。
    if (!fallback.has(pathKey)) fallback.set(pathKey, file.sha256);
    else if (fallback.get(pathKey)?.toLowerCase() !== file.sha256.toLowerCase()) fallback.set(pathKey, undefined);
  }
  const outputFiles = files.map((file) => {
    const digest = file.relPath && !complete.has(key(file)) && fallback.get(key(file));
    return digest ? { ...file, sha256: digest } : file;
  });
  outputFiles.push(...next.record.outputFiles.filter((file) => !existing.has(key(file))));
  return { partial: first.partial || next.partial, record: { ...first.record, outputFiles } };
}

/** 两种来源都先核对必要结构再按 ID 去重，不限制旧时间格式或快照内部字段。 */
function readableTemplateRecord(record: Record<string, unknown>, links?: UnverifiedLegacyLink[]): CheckedRecord | null {
  const { id, caseId, templateSnapshot, inputsSnapshot, outputFiles, createdAt } = record;
  if (typeof id !== 'string' || !id.trim() || typeof caseId !== 'string' ||
      typeof createdAt !== 'string' || !createdAt.trim() ||
      !Array.isArray(templateSnapshot) || !Array.isArray(outputFiles) ||
      !inputsSnapshot || typeof inputsSnapshot !== 'object' || Array.isArray(inputsSnapshot)) return null;
  const files: Output[] = [];
  for (const item of outputFiles) {
    const file = readableOutput(item);
    if (file) files.push(file);
    if (links && (!file || !('downloadUrl' in file)) && typeof item?.downloadUrl === 'string' &&
        typeof item.relPath === 'string' && item.relPath) {
      links.push({ caseId, batchId: id, relPath: item.relPath, downloadUrl: item.downloadUrl });
    }
  }
  if (outputFiles.length && !files.length) return null;
  return {
    partial: files.length !== outputFiles.length,
    record: {
      id, caseId, registryVersion: String(record.registryVersion || ''),
      templateSnapshot, inputsSnapshot: inputsSnapshot as Record<string, unknown>, outputFiles: files,
      batchDirRelPath: String(record.batchDirRelPath || ''), createdAt
    }
  };
}

/**
 * 旧版留痕只读扫描：用于无损回填 SQLite 与 SQLite 不可用时的只读兼容。
 * 损坏的单个 JSON 不阻断其余记录；不删除、不改写旧文件。
 */
export function readLegacyTemplateGenerationRecords(
  caseId: string, caseRootPath: string, warnings: string[], options?: { separate?: boolean; unverifiedLinks?: UnverifiedLegacyLink[] }
): RetainerTemplateGenerationRecord[] {
  const dir = templateGenerationRecordsDir(caseRootPath);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !fs.existsSync(caseRootPath)) {
      warnings.push('旧版留痕目录不可读，当前仅展示可用的本机记录');
    }
    return [];
  }
  const records = new Map<string, CheckedRecord>();
  const collected: CheckedRecord[] = [];
  const separate: RetainerTemplateGenerationRecord[] = [];
  let conflicts = 0;
  let unreadable = 0;
  for (const name of names) {
    if (isIgnoredSyncNoiseFile(name)) {
      if (isNutstoreConflictFileName(name)) conflicts++;
      continue;
    }
    if (!name.endsWith('.json')) continue;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as Partial<RetainerTemplateGenerationRecord> | null;
      if (record?.caseId !== caseId) continue;
      const valid = readableTemplateRecord(record, options?.unverifiedLinks);
      if (!valid) {
        unreadable++;
        continue;
      }
      if (valid.partial) warnings.push('旧版留痕中部分输出明细损坏，已保留可读明细和旧文件');
      // 下载需逐条核对同批次的不同有效版本，不能被展示合并顺序遮住。
      if (options?.separate) separate.push(valid.record);
      else collected.push(valid);
    } catch {
      unreadable++;
    }
  }
  if (conflicts) warnings.push(`已跳过 ${conflicts} 份旧版留痕冲突副本，原文件已保留，请核对`);
  if (unreadable) warnings.push(`有 ${unreadable} 份旧版留痕读取失败，原文件已保留`);
  if (options?.separate) return separate;

  // 同案同下载地址同路径若存在多个有效摘要，不能按文件名顺序任选其一作为版本。
  const digests = new Map<string, Set<string>>();
  for (const { record } of collected) {
    for (const file of record.outputFiles) {
      if (!file.relPath || typeof file.sha256 !== 'string') continue;
      const key = outputConflictKey(file);
      const values = digests.get(key) ?? new Set<string>();
      values.add(file.sha256.toLowerCase());
      digests.set(key, values);
    }
  }
  const ambiguousKeys = new Set<string>();
  for (const [key, values] of digests) if (values.size > 1) ambiguousKeys.add(key);
  let ambiguous = false;
  const conflictLinks = new Set<string>();
  for (const valid of collected) {
    let conflicted = false;
    const files: Output[] = [];
    for (const file of valid.record.outputFiles) {
      if (file.relPath && typeof file.sha256 === 'string' && ambiguousKeys.has(outputConflictKey(file))) {
        conflicted = true;
        const downloadUrl = outputDownloadUrl(file);
        if (options?.unverifiedLinks && file.relPath && downloadUrl) {
          const linkKey = [valid.record.caseId, valid.record.id, file.relPath, downloadUrl].join('\0');
          if (!conflictLinks.has(linkKey)) {
            conflictLinks.add(linkKey);
            options.unverifiedLinks.push({
              caseId: valid.record.caseId, batchId: valid.record.id, relPath: file.relPath, downloadUrl
            });
          }
        }
        continue;
      }
      files.push(file);
    }
    if (conflicted) ambiguous = true;
    if (conflicted && !files.length) continue;
    const kept = conflicted
      ? { partial: valid.partial || files.length !== valid.record.outputFiles.length, record: { ...valid.record, outputFiles: files } }
      : valid;
    records.set(kept.record.id, mergeOutputs(records.get(kept.record.id), kept));
  }
  if (ambiguous) warnings.push('旧版留痕中同号旧记录摘要互相冲突，已保留归属但未认定版本');
  return [...records.values()].map(({ record }) => record);
}

function sortTemplateGenerationRecords(records: RetainerTemplateGenerationRecord[]): RetainerTemplateGenerationRecord[] {
  return [...records].sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
}

function mapTemplateGenerationRow(row: Record<string, unknown>): CheckedRecord | null {
  try {
    return readableTemplateRecord({
      id: row.id, caseId: row.case_id, registryVersion: row.registry_version,
      templateSnapshot: JSON.parse(String(row.template_snapshot_json)),
      inputsSnapshot: JSON.parse(String(row.inputs_snapshot_json)),
      outputFiles: JSON.parse(String(row.output_files_json)),
      batchDirRelPath: row.batch_dir_rel_path, createdAt: row.created_at
    });
  } catch {
    return null;
  }
}

/**
 * 将案卷内旧版 `template-generations/*.json` 幂等回填到 SQLite。
 * 已存在的同 id 记录保持不动；旧 JSON 原样保留，不做删除。
 */
export function importLegacyTemplateGenerationRecords(
  caseId: string,
  caseRootPath: string
): { imported: number; totalLegacy: number; warnings?: string[] } {
  const warnings: string[] = [];
  const legacy = readLegacyTemplateGenerationRecords(caseId, caseRootPath, warnings);
  const imported = backfillLegacyRecords(caseId, legacy);
  return { imported, totalLegacy: legacy.length, ...(warnings.length ? { warnings } : {}) };
}

function backfillLegacyRecords(caseId: string, legacy: RetainerTemplateGenerationRecord[]): number {
  if (!legacy.length) return 0;
  const db = getDb();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO template_generation_records (
       id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json,
       output_files_json, batch_dir_rel_path, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  let imported = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const record of legacy) {
      const result = insert.run(
        record.id,
        caseId,
        record.registryVersion,
        JSON.stringify(record.templateSnapshot),
        JSON.stringify(record.inputsSnapshot),
        JSON.stringify(record.outputFiles),
        record.batchDirRelPath,
        record.createdAt
      );
      if (Number(result.changes) > 0) imported += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
  return imported;
}

export function listTemplateGenerationRecords(
  caseId: string,
  caseRootPath: string,
  warnings: string[] = [],
  options: { backfill?: boolean; localOnly?: boolean; unverifiedLinks?: UnverifiedLegacyLink[] } = {}
): RetainerTemplateGenerationRecord[] {
  const legacy = options.localOnly ? [] : readLegacyTemplateGenerationRecords(caseId, caseRootPath, warnings, options);
  let local: RetainerTemplateGenerationRecord[];
  try {
    const rows = getDb()
      .prepare(
        `SELECT id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json,
                output_files_json, batch_dir_rel_path, created_at
           FROM template_generation_records WHERE case_id = ? ORDER BY created_at DESC`
      )
      .all(caseId) as Array<Record<string, unknown>>;
    const fallback = new Map(legacy.map((record) => [record.id, record]));
    const checked = rows.map(mapTemplateGenerationRow).filter((item): item is CheckedRecord => !!item);
    local = checked.map((item) => {
      const old = fallback.get(item.record.id);
      return old ? mergeOutputs(item, { record: old, partial: false }).record : item.record;
    });
    if (local.length !== rows.length || checked.some((item) => item.partial)) warnings.push('部分本机留痕无法解析，已跳过并保留原记录');
  } catch {
    warnings.push('本机留痕读取失败，当前仅展示可用的旧版记录');
    return sortTemplateGenerationRecords(legacy);
  }
  // 先确定可读结果，再尝试回填。只读数据库或写入失败均不影响当前展示。
  const seen = new Set(local.map((item) => item.id));
  const pending = legacy.filter((item) => !seen.has(item.id));
  if (options.backfill !== false) {
    try {
      backfillLegacyRecords(caseId, pending);
    } catch {
      warnings.push('旧版留痕回填失败，当前已合并展示可读的本机与旧版记录');
    }
  }
  return sortTemplateGenerationRecords([...local, ...pending]);
}

/**
 * 写入本地生成留痕（本机 SQLite `template_generation_records` 表）。
 * 新写入不再创建/追加 JSON 文件；旧 JSON 只读兼容并在 list 时幂等回填。
 * 写失败必须抛出明确错误，由调用方决定是否保留文书并返回显式告警；
 * 绝不能用 undefined/省略 recordId 的方式静默丢失留痕。
 */
export function writeTemplateGenerationRecord(
  caseId: string,
  _caseRootPath: string,
  record: Omit<RetainerTemplateGenerationRecord, 'id' | 'caseId' | 'createdAt'> & { createdAt?: string }
): RetainerTemplateGenerationRecord {
  const createdAt = record.createdAt || new Date().toISOString();
  const id = `tplgen_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const full: RetainerTemplateGenerationRecord = { ...record, id, caseId, createdAt };
  getDb()
    .prepare(
      `INSERT INTO template_generation_records (
         id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json,
         output_files_json, batch_dir_rel_path, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      caseId,
      String(full.registryVersion || ''),
      JSON.stringify(full.templateSnapshot || []),
      JSON.stringify(full.inputsSnapshot || {}),
      JSON.stringify(full.outputFiles || []),
      String(full.batchDirRelPath || ''),
      createdAt
    );
  return full;
}
