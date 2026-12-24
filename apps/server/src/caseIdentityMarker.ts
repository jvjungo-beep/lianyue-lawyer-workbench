import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseBusinessCategory, CaseIdentityMarker } from '@litigation/shared';
import {
  atomicPublishImmutableFile,
  isNutstoreConflictFileName,
  normalizeSyncNameNFC,
  parseMarkdownFrontmatter,
  writeMarkdownFrontmatter
} from './nutstoreGuard.js';
import { isPortableCaseId } from './casePortableMetadata.js';

/** 案卷根目录内不可变的唯一身份与云端能力码标记文件（严禁包含个人 Token 或本机绝对路径）。 */
export const CASE_IDENTITY_MARKER_FILE = '_案件标识.md';
export const CASE_IDENTITY_SCHEMA_VERSION = 1;
export const CASE_IDENTITY_MARKER_TYPE = 'litigation_case_identity';
const MAX_MARKER_BYTES = 64 * 1024;
const VALID_CATEGORIES = new Set<CaseBusinessCategory>(['civil', 'criminal', 'retainer', 'non_litigation', 'bankruptcy']);
const SHARE_KEY_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function caseIdentityMarkerPath(rootPath: string): string {
  return path.join(rootPath, CASE_IDENTITY_MARKER_FILE);
}

/** 生成 ≥256 位熵的随机单案云端协作能力码（base64url，43 字符）。 */
export function generateCaseShareKey(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** 仅用于服务端持久化或校验比对的 SHA-256 哈希。 */
export function hashCaseShareKey(shareKey: string): string {
  return crypto.createHash('sha256').update(shareKey, 'utf8').digest('hex');
}

export function isCaseIdentityConflictCopy(fileName: string): boolean {
  const nfc = normalizeSyncNameNFC(fileName);
  return nfc.startsWith('_案件标识') && nfc.toLowerCase().endsWith('.md') && isNutstoreConflictFileName(nfc);
}

/** 检测案卷根目录下的 `_案件标识*冲突副本*.md` 文件（仅只读报告，绝不静默删除）。 */
export function findCaseIdentityConflictCopies(rootPath: string): string[] {
  try {
    const entries = fs.readdirSync(rootPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && isCaseIdentityConflictCopy(entry.name))
      .map((entry) => entry.name.normalize('NFC'))
      .sort();
  } catch {
    return [];
  }
}

export type ReadCaseIdentityMarkerResult =
  | { state: 'missing'; filePath: string }
  | { state: 'ok'; filePath: string; marker: CaseIdentityMarker }
  | { state: 'invalid'; filePath: string; error: string };

export function readCaseIdentityMarker(rootPath: string): ReadCaseIdentityMarkerResult {
  const filePath = caseIdentityMarkerPath(rootPath);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'missing', filePath };
    }
    return { state: 'invalid', filePath, error: error instanceof Error ? error.message : String(error) };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { state: 'invalid', filePath, error: '_案件标识.md 必须是非符号链接的普通文件' };
  }
  if (stat.size <= 0 || stat.size > MAX_MARKER_BYTES) {
    return { state: 'invalid', filePath, error: '_案件标识.md 文件大小异常' };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const { frontmatter } = parseMarkdownFrontmatter(raw);
    if (frontmatter.markerType !== CASE_IDENTITY_MARKER_TYPE) {
      return { state: 'invalid', filePath, error: 'markerType 不匹配' };
    }
    const schemaVersion = Number(frontmatter.schemaVersion);
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
      return { state: 'invalid', filePath, error: 'schemaVersion 无效' };
    }
    const portableCaseId = typeof frontmatter.portableCaseId === 'string' ? frontmatter.portableCaseId.trim() : '';
    if (!isPortableCaseId(portableCaseId)) {
      return { state: 'invalid', filePath, error: 'portableCaseId 格式无效' };
    }
    const caseShareKey = typeof frontmatter.caseShareKey === 'string' ? frontmatter.caseShareKey.trim() : '';
    if (!SHARE_KEY_RE.test(caseShareKey)) {
      return { state: 'invalid', filePath, error: 'caseShareKey 格式无效' };
    }
    const keyVersion = Number(frontmatter.keyVersion);
    if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) {
      return { state: 'invalid', filePath, error: 'keyVersion 无效' };
    }
    const initialCategoryRaw = typeof frontmatter.initialCategory === 'string' ? frontmatter.initialCategory.trim() : undefined;
    const initialCategory = initialCategoryRaw && VALID_CATEGORIES.has(initialCategoryRaw as CaseBusinessCategory)
      ? initialCategoryRaw as CaseBusinessCategory
      : undefined;
    const createdAt = typeof frontmatter.createdAt === 'string' && frontmatter.createdAt.trim()
      ? frontmatter.createdAt.trim()
      : '';
    if (!createdAt || Number.isNaN(Date.parse(createdAt))) {
      return { state: 'invalid', filePath, error: 'createdAt 无效' };
    }
    return {
      state: 'ok',
      filePath,
      marker: {
        schemaVersion,
        markerType: CASE_IDENTITY_MARKER_TYPE,
        portableCaseId,
        caseShareKey,
        keyVersion,
        ...(initialCategory ? { initialCategory } : {}),
        createdAt
      }
    };
  } catch (error) {
    return { state: 'invalid', filePath, error: error instanceof Error ? error.message : String(error) };
  }
}

export function formatCaseIdentityMarker(marker: CaseIdentityMarker): string {
  const frontmatter: Record<string, unknown> = {
    schemaVersion: marker.schemaVersion,
    markerType: marker.markerType,
    portableCaseId: marker.portableCaseId,
    caseShareKey: marker.caseShareKey,
    keyVersion: marker.keyVersion,
    ...(marker.initialCategory ? { initialCategory: marker.initialCategory } : {}),
    createdAt: marker.createdAt
  };
  const body = [
    '# 案件唯一标识（请勿删除或复制到其他案件）',
    '',
    '本文件由连越律师工作台自动生成，用于在多台电脑和团队成员之间识别同一案件，并控制云端日志与待办的协作权限。',
    '',
    '- 请勿手工修改上方 `portableCaseId` 或 `caseShareKey`。',
    '- 请勿将本文件夹直接复制粘贴用于新建其他案件；若已复制，工作台会自动拦截并提示为新文件夹重新分配独立 ID。',
    '- 本文件不包含任何个人密码、API Key、个人云端令牌或本机绝对路径。',
    '- 如需将本目录移出案件管理，请在工作台执行「移出平台」或「清除类型标记」，系统会同步消除文件夹名上的类型标签。',
    ''
  ].join('\n');
  return writeMarkdownFrontmatter(frontmatter, body);
}

function atomicReplaceText(filePath: string, content: string): void {
  const directory = path.dirname(filePath);
  const existing = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    throw new Error(`_案件标识.md 不能是符号链接：${filePath}`);
  }
  const tempPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(tempPath, { force: true });
  }
}

export function writeCaseIdentityMarker(
  rootPath: string,
  marker: CaseIdentityMarker,
  options: { immutable?: boolean } = {}
): string {
  const resolvedRoot = path.resolve(rootPath);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`案卷目录不存在或不可访问，拒绝写入 _案件标识.md：${resolvedRoot}`);
  }
  const target = caseIdentityMarkerPath(resolvedRoot);
  const content = formatCaseIdentityMarker(marker);
  if (options.immutable === false) {
    atomicReplaceText(target, content);
  } else {
    atomicPublishImmutableFile(target, content);
  }
  return target;
}

function conflictError(code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409, code });
}

/**
 * 确保案卷根目录存在合法的 `_案件标识.md`：
 * - 若发现冲突副本：fail-closed 拒绝覆写，等待人工处理；
 * - 若已存在有效文件：校验 `portableCaseId` 一致后原样返回，不改写文件；
 * - 若已存在但损坏：fail-closed 拒绝覆写；
 * - 若缺失：以排他硬链接方式原子创建（256 位随机 caseShareKey，keyVersion=1）。
 */
export function ensureCaseIdentityMarker(
  rootPath: string,
  input: { portableCaseId: string; initialCategory?: CaseBusinessCategory }
): { marker: CaseIdentityMarker; created: boolean; filePath: string } {
  if (!isPortableCaseId(input.portableCaseId)) {
    throw Object.assign(new Error(`portableCaseId 格式无效：${input.portableCaseId}`), { statusCode: 400 });
  }
  const conflictCopies = findCaseIdentityConflictCopies(rootPath);
  if (conflictCopies.length > 0) {
    conflictError('IDENTITY_CONFLICT_COPY', `检测到 _案件标识.md 冲突副本（${conflictCopies.join('、')}），请先人工核对解决`);
  }
  const existing = readCaseIdentityMarker(rootPath);
  if (existing.state === 'ok') {
    if (existing.marker.portableCaseId !== input.portableCaseId) {
      conflictError(
        'IDENTITY_MISMATCH',
        `_案件标识.md 中的 portableCaseId（${existing.marker.portableCaseId}）与预期（${input.portableCaseId}）不一致`
      );
    }
    return { marker: existing.marker, created: false, filePath: existing.filePath };
  }
  if (existing.state === 'invalid') {
    conflictError('IDENTITY_MARKER_INVALID', `现有 _案件标识.md 无效或损坏（${existing.error}），未覆盖`);
  }
  const marker: CaseIdentityMarker = {
    schemaVersion: CASE_IDENTITY_SCHEMA_VERSION,
    markerType: CASE_IDENTITY_MARKER_TYPE,
    portableCaseId: input.portableCaseId,
    caseShareKey: generateCaseShareKey(),
    keyVersion: 1,
    ...(input.initialCategory ? { initialCategory: input.initialCategory } : {}),
    createdAt: new Date().toISOString()
  };
  const filePath = writeCaseIdentityMarker(rootPath, marker, { immutable: true });
  return { marker, created: true, filePath };
}

/** 轮换单案 `caseShareKey`（保留 `portableCaseId` 不变，递增 `keyVersion`）。 */
export function rotateCaseIdentityMarkerKey(
  rootPath: string,
  expectedKeyVersion: number,
  options: { nextShareKey?: string; nextKeyVersion?: number } = {}
): { previousKeyVersion: number; marker: CaseIdentityMarker; filePath: string } {
  const conflictCopies = findCaseIdentityConflictCopies(rootPath);
  if (conflictCopies.length > 0) {
    conflictError('IDENTITY_CONFLICT_COPY', `检测到 _案件标识.md 冲突副本，请先处理冲突后再重置协作码`);
  }
  const existing = readCaseIdentityMarker(rootPath);
  if (existing.state !== 'ok') {
    conflictError('IDENTITY_MARKER_MISSING', existing.state === 'missing' ? '案卷缺少 _案件标识.md' : existing.error);
  }
  if (existing.marker.keyVersion !== expectedKeyVersion) {
    conflictError(
      'CASE_KEY_VERSION_OUTDATED',
      `当前协作码版本为 ${existing.marker.keyVersion}，与预期 ${expectedKeyVersion} 不一致`
    );
  }
  const nextKey = options.nextShareKey || generateCaseShareKey();
  if (!SHARE_KEY_RE.test(nextKey)) {
    throw Object.assign(new Error('新 caseShareKey 格式无效'), { statusCode: 400 });
  }
  const nextVersion = options.nextKeyVersion ?? existing.marker.keyVersion + 1;
  const marker: CaseIdentityMarker = {
    ...existing.marker,
    caseShareKey: nextKey,
    keyVersion: nextVersion
  };
  const filePath = writeCaseIdentityMarker(rootPath, marker, { immutable: false });
  return { previousKeyVersion: existing.marker.keyVersion, marker, filePath };
}

/** 用于「复制老案卷当新案」冲突解决：为选定副本重新签发独立 `portableCaseId` + 新 `caseShareKey`。 */
export function reissueCaseIdentityMarker(
  rootPath: string,
  input: { newPortableCaseId: string; initialCategory?: CaseBusinessCategory }
): { marker: CaseIdentityMarker; filePath: string } {
  if (!isPortableCaseId(input.newPortableCaseId)) {
    throw Object.assign(new Error(`newPortableCaseId 格式无效：${input.newPortableCaseId}`), { statusCode: 400 });
  }
  const marker: CaseIdentityMarker = {
    schemaVersion: CASE_IDENTITY_SCHEMA_VERSION,
    markerType: CASE_IDENTITY_MARKER_TYPE,
    portableCaseId: input.newPortableCaseId,
    caseShareKey: generateCaseShareKey(),
    keyVersion: 1,
    ...(input.initialCategory ? { initialCategory: input.initialCategory } : {}),
    createdAt: new Date().toISOString()
  };
  const filePath = writeCaseIdentityMarker(rootPath, marker, { immutable: false });
  return { marker, filePath };
}
