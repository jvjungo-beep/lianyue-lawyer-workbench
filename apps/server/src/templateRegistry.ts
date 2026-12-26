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

/**
 * 旧版留痕只读扫描：用于无损回填 SQLite 与 SQLite 不可用时的只读兼容。
 * 损坏的单个 JSON 不阻断其余记录；不删除、不改写旧文件。
 */
function readLegacyTemplateGenerationRecords(caseId: string, caseRootPath: string, warnings: string[]): RetainerTemplateGenerationRecord[] {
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
  const records = new Map<string, RetainerTemplateGenerationRecord>();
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
      const { id, templateSnapshot, inputsSnapshot, outputFiles, createdAt } = record;
      // 坏项不能先占用同 ID。只核对必要结构，不限定历史时间格式或快照内部字段。
      if (typeof id !== 'string' || !id.trim() || typeof createdAt !== 'string' || !createdAt.trim() ||
          !Array.isArray(templateSnapshot) || !Array.isArray(outputFiles) ||
          !inputsSnapshot || typeof inputsSnapshot !== 'object' || Array.isArray(inputsSnapshot)) {
        unreadable++;
        continue;
      }
      if (records.has(id)) continue;
      records.set(id, {
        id, caseId, registryVersion: String(record.registryVersion || ''),
        templateSnapshot, inputsSnapshot, outputFiles,
        batchDirRelPath: String(record.batchDirRelPath || ''), createdAt
      });
    } catch {
      unreadable++;
    }
  }
  if (conflicts) warnings.push(`已跳过 ${conflicts} 份旧版留痕冲突副本，原文件已保留，请核对`);
  if (unreadable) warnings.push(`有 ${unreadable} 份旧版留痕读取失败，原文件已保留`);
  return [...records.values()];
}

function sortTemplateGenerationRecords(records: RetainerTemplateGenerationRecord[]): RetainerTemplateGenerationRecord[] {
  return [...records].sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
}

function mapTemplateGenerationRow(row: Record<string, unknown>): RetainerTemplateGenerationRecord | null {
  try {
    const templateSnapshot = JSON.parse(String(row.template_snapshot_json || '[]'));
    const inputsSnapshot = JSON.parse(String(row.inputs_snapshot_json || '{}'));
    const outputFiles = JSON.parse(String(row.output_files_json || '[]'));
    if (
      typeof row.id !== 'string' ||
      typeof row.case_id !== 'string' ||
      typeof row.created_at !== 'string' ||
      !Array.isArray(templateSnapshot) ||
      !inputsSnapshot ||
      typeof inputsSnapshot !== 'object' ||
      !Array.isArray(outputFiles)
    ) {
      return null;
    }
    return {
      id: row.id,
      caseId: row.case_id,
      registryVersion: String(row.registry_version || ''),
      templateSnapshot,
      inputsSnapshot,
      outputFiles,
      batchDirRelPath: String(row.batch_dir_rel_path || ''),
      createdAt: row.created_at
    };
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

export function listTemplateGenerationRecords(caseId: string, caseRootPath: string, warnings: string[] = []): RetainerTemplateGenerationRecord[] {
  const legacy = readLegacyTemplateGenerationRecords(caseId, caseRootPath, warnings);
  let local: RetainerTemplateGenerationRecord[];
  try {
    const rows = getDb()
      .prepare(
        `SELECT id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json,
                output_files_json, batch_dir_rel_path, created_at
           FROM template_generation_records WHERE case_id = ? ORDER BY created_at DESC`
      )
      .all(caseId) as Array<Record<string, unknown>>;
    local = rows.map(mapTemplateGenerationRow).filter((item): item is RetainerTemplateGenerationRecord => item !== null);
    if (local.length !== rows.length) warnings.push('部分本机留痕无法解析，已跳过并保留原记录');
  } catch {
    warnings.push('本机留痕读取失败，当前仅展示可用的旧版记录');
    return sortTemplateGenerationRecords(legacy);
  }
  // 先确定可读结果，再尝试回填。只读数据库或写入失败均不影响当前展示。
  const seen = new Set(local.map((item) => item.id));
  const pending = legacy.filter((item) => !seen.has(item.id));
  try {
    backfillLegacyRecords(caseId, pending);
  } catch {
    warnings.push('旧版留痕回填失败，当前已合并展示可读的本机与旧版记录');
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
