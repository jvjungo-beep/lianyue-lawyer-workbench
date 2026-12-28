import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  FolderCollabAuthor,
  FolderCollabIssue,
  FolderCollabLog,
  FolderCollabSnapshot,
  FolderCollabTodo,
  TeamPerson,
  TeamTodoEvent,
  TeamTodoItem,
  TeamTodoIssue
} from '@litigation/shared';
import { runtimeConfig } from '../../config.js';
import { getCaseRow, getDb } from '../../db.js';
import { getPortableId } from '../../caseIdentity.js';
import { findCaseIdentityConflictCopies, readCaseIdentityMarker } from '../../caseIdentityMarker.js';
import { portableIdFromProfile, portableMetadataFileState, readPortableCaseMetadata } from '../../casePortableMetadata.js';
import {
  assertSafeLocalSqliteRoot,
  atomicPublishImmutableFile,
  canonicalPathForGuard,
  isIgnoredSyncNoiseFile,
  isNutstoreConflictFileName,
  localPath,
  normalizeSyncNameNFC,
  normalizeSyncPathNFC
} from '../../nutstoreGuard.js';
import { latestChanges, scanMember, type LogChange } from './logFiles.js';
import { readMemberUuid } from './member.js';
import { readDiskSnapshot, readTeamTodoConfig, teamTodoPrivateRoot, type TeamTodoRawRecord } from '../../teamTodoStore.js';
import { materializeStore } from '../../teamTodoService.js';
import { listLawyers } from '../../lawyerService.js';
import { WorkLogV2Error } from './logLocalStoreV2.js';

export const FOLDER_COLLAB_PROTOCOL_SEGMENTS = ['协作记录', '工作台', 'v1', 'data'] as const;
export const FOLDER_COLLAB_REL_PREFIX = FOLDER_COLLAB_PROTOCOL_SEGMENTS.join('/');
export const FOLDER_COLLAB_UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const FOLDER_COLLAB_TODO_ID_PATTERN = /^todo_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const FOLDER_COLLAB_ID_PATTERN = /^[\p{L}\p{N}._:-]{1,256}$/u;
const AUTHOR_MAPPING_FILE = 'folder-collab-authors.json';
const CACHE_SCHEMA_VERSION = 1;
const PRIVATE_MAX_BYTES = 32 * 1024 * 1024;
const MARKER_MAX_BYTES = 2048;
const NON_BLOCKING_ISSUE_CODES = new Set([
  'todo_state_conflict',
  'todo_operation_conflict',
  'todo_invalid_event_base',
  'todo_duplicate_event_id',
  'portable_id_missing'
]);
const IDENTITY_OR_BINDING_CODES = new Set([
  'identity_conflict',
  'identity_conflict_copy',
  'identity_marker_invalid',
  'identity_binding_invalid',
  'case_metadata_invalid',
  'identity_id_invalid',
  'legacy_config_conflict',
  'unsafe_root',
  'unsafe_path',
  'author_identity',
  'author_identity_mismatch',
  'author_identity_missing',
  'author_marker_conflict',
  'author_name_changed'
]);

export class FolderCollabError extends Error {
  constructor(message: string, public readonly statusCode: number, public readonly code = 'FOLDER_COLLAB_ERROR') {
    super(message);
    this.name = 'FolderCollabError';
  }
}

export interface FolderCollabResolvedCase {
  caseId: string;
  rootPath: string;
  rootReal: string | null;
  rootStat: fs.BigIntStats | null;
  rootAvailable: boolean;
  rootWritable: boolean;
  bindingPortableId: string | null;
  diskPortableId: string | null;
  metadataPortableId: string | null;
  portableCaseId: string | null;
  identityConflict: boolean;
  identityInvalid: boolean;
  legacyConflict: boolean;
  issues: FolderCollabIssue[];
  rootRevision: string;
  caseName: string;
  caseNumber: string;
  basePath: string | null;
  authorsDir: string | null;
  tasksDir: string | null;
  cacheKey: string;
}

export interface FolderCollabAnalysis {
  resolved: FolderCollabResolvedCase;
  snapshot: FolderCollabSnapshot;
  rawRecords: TeamTodoRawRecord[];
  logChanges: LogChange[];
  /** 原始待办 ID（含重复创建别名）-> 归并后的 canonical todoId。 */
  todoAliases: Record<string, string>;
}

interface FolderCollabCacheRecord {
  schemaVersion: 1;
  key: string;
  caseId: string;
  readAt: string;
  rootRevision: string;
  authors: FolderCollabAuthor[];
  todos: FolderCollabTodo[];
  logs: FolderCollabLog[];
  rawRecords: TeamTodoRawRecord[];
  logChanges: LogChange[];
}

function issue(code: string, message: string, issuePath?: string): FolderCollabIssue {
  return { code, message, ...(issuePath ? { path: issuePath } : {}) };
}

function isDegradedIssues(issues: FolderCollabIssue[]): boolean {
  return issues.some((item) => !NON_BLOCKING_ISSUE_CODES.has(item.code));
}

function caseFold(value: string): string {
  return process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value;
}

function pathWithin(root: string, target: string): boolean {
  const normalizedRoot = caseFold(path.resolve(root).normalize('NFC'));
  const normalizedTarget = caseFold(path.resolve(target).normalize('NFC'));
  if (normalizedTarget === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`;
  return normalizedTarget.startsWith(prefix);
}

function relativePosix(root: string, target: string): string {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return path.basename(target).normalize('NFC');
  return rel.split(path.sep).join('/').normalize('NFC');
}

export function folderCollabShortUuid(memberUuid: string): string {
  return memberUuid.slice(0, 8);
}

function lstatIfExists(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

function lstatBigIfExists(target: string): fs.BigIntStats | null {
  try {
    return fs.lstatSync(target, { bigint: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

function isWritableDirectory(directory: string): boolean {
  try {
    fs.accessSync(directory, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function isTrustedSystemRootAlias(componentPath: string): boolean {
  if (process.platform !== 'darwin') return false;
  const resolved = path.resolve(componentPath);
  return resolved === '/var' || resolved === '/tmp' || resolved === '/etc';
}

/** 逐层核验案根路径链：拒绝任意父级/末级符号链接（仅放行 macOS 系统别名 /var、/tmp、/etc）。 */
function inspectRootPathChain(rootPath: string): { ok: boolean; reason?: 'unavailable' | 'unsafe' } {
  const absolute = path.resolve(rootPath);
  const parsed = path.parse(absolute);
  const parts = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let stat: fs.Stats | null;
    try {
      stat = lstatIfExists(current);
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    if (!stat) return { ok: false, reason: 'unavailable' };
    if (stat.isSymbolicLink()) {
      if (!isTrustedSystemRootAlias(current)) return { ok: false, reason: 'unsafe' };
      continue;
    }
    if (index < parts.length - 1 && !stat.isDirectory()) return { ok: false, reason: 'unavailable' };
  }
  return { ok: true };
}

function portableCaseTakenOverByV2(portableCaseId: string): boolean {
  try {
    const db = getDb();
    const table = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='case_log_authority_v2'"
    ).get();
    if (!table) return false;
    return Boolean(db.prepare(
      "SELECT 1 FROM case_log_authority_v2 WHERE portable_case_id=? AND authority IN ('personal_sync','team_sync') LIMIT 1"
    ).get(portableCaseId));
  } catch {
    return false;
  }
}

function assertNotTakenOverByV2(portableIds: Array<string | null | undefined>): void {
  for (const portableCaseId of new Set(portableIds.filter((value): value is string => Boolean(value)))) {
    if (portableCaseTakenOverByV2(portableCaseId)) {
      throw new WorkLogV2Error(
        '该案件已由个人空间同步接管，旧本机写/恢复/导出/备份入口已冻结，请使用新版协议',
        426,
        'CLIENT_UPGRADE_REQUIRED',
        { portableCaseId }
      );
    }
  }
}

function normalizeName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = normalizeSyncNameNFC(value);
  if (!name || Array.from(name).length > 200 || localPath.test(name)) return undefined;
  return name;
}

function sanitizeMessage(message: string, resolved: Pick<FolderCollabResolvedCase, 'rootPath' | 'rootReal' | 'basePath' | 'authorsDir' | 'tasksDir'>): string {
  let text = message;
  const replacements = [
    resolved.tasksDir,
    resolved.authorsDir,
    resolved.basePath,
    resolved.rootReal,
    resolved.rootPath
  ].filter((value): value is string => Boolean(value));
  replacements.sort((left, right) => right.length - left.length);
  for (const target of replacements) {
    if (!target || !text.includes(target)) continue;
    const relative = resolved.rootReal && pathWithin(resolved.rootReal, target)
      ? relativePosix(resolved.rootReal, target)
      : path.basename(target).normalize('NFC');
    text = text.split(target).join(relative);
  }
  return text;
}

function mapFsError(error: unknown, fallbackCode = 'DIRECTORY_UNAVAILABLE'): FolderCollabError {
  if (error instanceof FolderCollabError) return error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'EEXIST') return new FolderCollabError('共享文件已存在或发生冲突，已拒绝覆盖', 409, 'FILE_CONFLICT');
  return new FolderCollabError('案件文件夹或协议目录暂时不可用，请检查挂载与权限', 503, fallbackCode);
}

function computeCacheKey(resolved: {
  caseId: string;
  rootPath: string;
  storageRoot: string;
  bindingPortableId: string | null;
}): string {
  return crypto.createHash('sha256').update(JSON.stringify({
    ledger: normalizeSyncPathNFC(resolved.storageRoot),
    caseId: resolved.caseId,
    registeredRootPath: normalizeSyncPathNFC(resolved.rootPath),
    binding: resolved.bindingPortableId ?? ''
  })).digest('hex');
}

export function resolveFolderCollabCase(caseId: string): FolderCollabResolvedCase {
  const row = getCaseRow(caseId);
  if (!row) throw new FolderCollabError('案件不存在', 404, 'CASE_NOT_FOUND');
  const rootPath = path.resolve(row.rootPath);
  const storageRoot = path.resolve(runtimeConfig.caseStorageRoot);
  const issues: FolderCollabIssue[] = [];
  let rootAvailable = false;
  let rootWritable = false;
  let rootReal: string | null = null;
  let rootStat: fs.BigIntStats | null = null;
  let rootUnsafe = false;

  const rootChain = inspectRootPathChain(rootPath);
  if (rootChain.reason === 'unsafe') {
    issues.push(issue('unsafe_root', '案件根目录路径包含符号链接，已拒绝访问'));
    rootUnsafe = true;
  } else if (rootChain.reason === 'unavailable') {
    issues.push(issue('root_unavailable', '案件文件夹不存在或未挂载'));
  }
  try {
    if (rootChain.ok) {
      const stat = lstatBigIfExists(rootPath);
      if (!stat) {
        issues.push(issue('root_unavailable', '案件文件夹不存在或未挂载'));
        rootStat = null;
      } else if (stat.isSymbolicLink() || !stat.isDirectory()) {
        issues.push(issue('unsafe_root', '案件根目录必须是普通目录且不能是符号链接'));
        rootUnsafe = true;
      } else {
      rootStat = stat;
      try {
        rootReal = fs.realpathSync.native(rootPath);
      } catch {
        issues.push(issue('root_unavailable', '案件文件夹真实路径不可访问'));
      }
      if (rootReal) {
        rootAvailable = true;
        try {
          fs.accessSync(rootReal, fs.constants.W_OK);
          rootWritable = true;
        } catch {
          issues.push(issue('root_read_only', '案件文件夹当前只读，仅可查看，已停止写入'));
        }
      }
      }
    }
  } catch {
    if (!issues.some((item) => item.code === 'unsafe_root' || item.code === 'root_unavailable')) {
      issues.push(issue('root_unavailable', '案件文件夹不存在、未挂载或不可访问'));
    }
  }

  let bindingPortableId: string | null = null;
  let identityInvalid = false;
  let identityConflict = false;
  try {
    bindingPortableId = getPortableId(caseId);
  } catch {
    bindingPortableId = null;
  }
  if (bindingPortableId && !FOLDER_COLLAB_ID_PATTERN.test(bindingPortableId)) {
    issues.push(issue('identity_binding_invalid', '本机案件绑定标识格式无效，请到原案件管理入口核对'));
    identityInvalid = true;
  }

  let diskPortableId: string | null = null;
  let metadataPortableId: string | null = null;
  const evidenceIds: string[] = [];
  if (bindingPortableId) evidenceIds.push(bindingPortableId);

  if (rootReal) {
    try {
      const copies = findCaseIdentityConflictCopies(rootReal);
      if (copies.length > 0) {
        issues.push(issue('identity_conflict_copy', `检测到案件标识冲突副本，已停止写入：${copies.join('、')}`));
        identityInvalid = true;
      }
    } catch {
      // 根目录已确认可读；列目录失败时由后续读取降级报告。
    }
    const marker = readCaseIdentityMarker(rootReal);
    if (marker.state === 'ok') {
      diskPortableId = marker.marker.portableCaseId;
      evidenceIds.push(diskPortableId);
    } else if (marker.state === 'invalid') {
      issues.push(issue('identity_marker_invalid', '案件标识文件损坏，请到原案件管理入口核对'));
      identityInvalid = true;
    }
    const metadataState = portableMetadataFileState(rootReal);
    if (metadataState === 'invalid') {
      issues.push(issue('case_metadata_invalid', '案件元数据文件损坏，请到原案件管理入口核对'));
      identityInvalid = true;
    } else if (metadataState === 'ok') {
      const disk = readPortableCaseMetadata(rootReal);
      if (disk?.source === 'portable') {
        const id = portableIdFromProfile(disk.profile);
        if (id) {
          metadataPortableId = id;
          evidenceIds.push(id);
        }
      }
    }
  }

  if (new Set(evidenceIds).size > 1) {
    issues.push(issue('identity_conflict', '案件标识、元数据与可移植 ID 证据不一致，请到原案件管理入口核对'));
    identityConflict = true;
    identityInvalid = true;
  }

  let portableCaseId: string | null = diskPortableId || metadataPortableId || bindingPortableId || null;
  if (portableCaseId && !FOLDER_COLLAB_ID_PATTERN.test(portableCaseId)) {
    issues.push(issue('identity_id_invalid', '案件可移植标识格式不支持共享'));
    portableCaseId = null;
  }
  if (!portableCaseId && !identityInvalid) {
    issues.push(issue('portable_id_missing', '尚未取得可用的可移植案件标识，请先在原案件入口完成登记后再写'));
  }
  assertNotTakenOverByV2([bindingPortableId, diskPortableId, metadataPortableId, portableCaseId]);

  const basePath = rootReal ? path.join(rootReal, ...FOLDER_COLLAB_PROTOCOL_SEGMENTS) : null;
  const authorsDir = basePath ? path.join(basePath, 'authors') : null;
  const tasksDir = basePath ? path.join(basePath, 'tasks') : null;

  let rootRevision = '';
  if (rootAvailable && rootReal && rootStat) {
    rootRevision = crypto.createHash('sha256').update(JSON.stringify({
      ledger: normalizeSyncPathNFC(storageRoot),
      caseId,
      rootPath: normalizeSyncPathNFC(rootPath),
      realPath: normalizeSyncPathNFC(rootReal),
      dev: rootStat.dev.toString(),
      ino: rootStat.ino.toString(),
      binding: bindingPortableId ?? '',
      marker: diskPortableId ?? '',
      metadata: metadataPortableId ?? ''
    })).digest('hex');
  }

  const caseName = normalizeName(row.profile.caseName) || path.basename(rootPath).normalize('NFC') || '未命名案件';
  const caseNumber = typeof row.profile.caseNumber === 'string' ? row.profile.caseNumber.trim().normalize('NFC') : '';
  const cacheKey = computeCacheKey({ caseId, rootPath, storageRoot, bindingPortableId });

  const resolved: FolderCollabResolvedCase = {
    caseId,
    rootPath,
    rootReal,
    rootStat,
    rootAvailable,
    rootWritable,
    bindingPortableId,
    diskPortableId,
    metadataPortableId,
    portableCaseId,
    identityConflict,
    identityInvalid,
    legacyConflict: false,
    issues,
    rootRevision,
    caseName,
    caseNumber,
    basePath,
    authorsDir,
    tasksDir,
    cacheKey
  };

  if (basePath && authorsDir && tasksDir) {
    const legacyIssues = checkLegacyConfigConflicts(authorsDir, tasksDir);
    if (legacyIssues.length > 0) {
      resolved.issues.push(...legacyIssues);
      resolved.legacyConflict = true;
    }
  }
  return resolved;
}

function checkLegacyConfigConflicts(authorsDir: string, tasksDir: string): FolderCollabIssue[] {
  let config;
  try {
    config = readTeamTodoConfig({ allowProtocolConflict: true });
  } catch {
    return [issue('legacy_config_unavailable', '旧团队目录配置无法读取，无法确认是否与本案文件夹混用')];
  }
  const conflicts: FolderCollabIssue[] = [];
  const canonicalTasks = canonicalPathForGuard(tasksDir);
  const canonicalAuthors = canonicalPathForGuard(authorsDir);
  const sameOrInside = (candidate: string, target: string): boolean => pathWithin(target, candidate);
  if (config.todoRoot) {
    const oldTodo = canonicalPathForGuard(config.todoRoot);
    if (sameOrInside(oldTodo, canonicalTasks)) {
      conflicts.push(issue('legacy_config_conflict', '旧团队任务目录指向本案待办目录，已停止写入以防混用'));
    }
  }
  if (config.workLogRoot) {
    const oldWorkLog = canonicalPathForGuard(config.workLogRoot);
    if (caseFold(oldWorkLog) === caseFold(canonicalAuthors)) {
      conflicts.push(issue('legacy_config_conflict', '旧工作日志目录会把本案署名目录识别为旧成员，已停止写入'));
    }
  }
  for (const folder of config.memberFolders || []) {
    if (!folder) continue;
    const oldFolder = canonicalPathForGuard(folder);
    if (sameOrInside(oldFolder, canonicalAuthors)) {
      conflicts.push(issue('legacy_config_conflict', '旧独立成员目录映射指向本案署名目录，已停止写入'));
      break;
    }
  }
  return conflicts;
}

interface ChainInspection {
  status: 'ok' | 'missing' | 'unsafe' | 'unavailable';
  path?: string;
  issue?: FolderCollabIssue;
}

function inspectDirectoryChain(rootReal: string, segments: readonly string[]): ChainInspection {
  let current = rootReal;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const child = path.join(current, segment);
    if (!pathWithin(rootReal, child)) {
      return { status: 'unsafe', issue: issue('unsafe_path', '共享路径越出案件文件夹') };
    }
    let stat: fs.Stats | null;
    try {
      stat = lstatIfExists(child);
    } catch {
      return { status: 'unavailable', issue: issue('directory_unavailable', '共享目录暂不可访问') };
    }
    if (!stat) return { status: 'missing', path: child };
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return {
        status: 'unsafe',
        issue: issue('unsafe_path', '共享目录包含符号链接或非目录项', segments.slice(0, index + 1).join('/'))
      };
    }
    let real: string;
    try {
      real = fs.realpathSync.native(child);
    } catch {
      return { status: 'unavailable', issue: issue('directory_unavailable', '共享目录暂不可访问') };
    }
    if (!pathWithin(rootReal, real)) {
      return {
        status: 'unsafe',
        issue: issue('unsafe_path', '共享目录真实路径越出案件文件夹', segments.slice(0, index + 1).join('/'))
      };
    }
    current = real;
  }
  return { status: 'ok', path: current };
}

function cacheFilePath(cacheKey: string): string {
  return path.join(teamTodoPrivateRoot(), `folder-collab-${cacheKey}.json`);
}

function readCache(resolved: FolderCollabResolvedCase): FolderCollabCacheRecord | null {
  const target = cacheFilePath(resolved.cacheKey);
  try {
    if (!assertSafeExistingPrivateRoot()) return null;
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > PRIVATE_MAX_BYTES) return null;
    const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as Partial<FolderCollabCacheRecord>;
    if (!raw || raw.schemaVersion !== CACHE_SCHEMA_VERSION || raw.key !== resolved.cacheKey || raw.caseId !== resolved.caseId) return null;
    if (typeof raw.readAt !== 'string' || typeof raw.rootRevision !== 'string') return null;
    if (![raw.authors, raw.todos, raw.logs, raw.rawRecords, raw.logChanges].every(Array.isArray)) return null;
    return raw as FolderCollabCacheRecord;
  } catch {
    return null;
  }
}

function ensurePrivateDirectory(target: string): void {
  const stat = lstatIfExists(target);
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new FolderCollabError('本机私有数据目录不是普通目录', 503, 'PRIVATE_STORAGE_UNSAFE');
    }
    if (process.platform !== 'win32') {
      try { fs.chmodSync(target, 0o700); } catch { /* 保持现有权限，不掩盖后续写入错误 */ }
    }
    return;
  }
  try {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    const created = fs.lstatSync(target);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new FolderCollabError('本机私有数据目录不是普通目录', 503, 'PRIVATE_STORAGE_UNSAFE');
    }
    if (process.platform !== 'win32') fs.chmodSync(target, 0o700);
  } catch (error) {
    if (error instanceof FolderCollabError) throw error;
    throw new FolderCollabError('无法创建本机私有数据目录', 503, 'PRIVATE_STORAGE_UNAVAILABLE');
  }
}

function assertSafePrivateRoot(): string {
  const root = teamTodoPrivateRoot();
  try {
    assertSafeLocalSqliteRoot(root);
  } catch {
    throw new FolderCollabError('本机私有数据目录不能位于坚果云同步目录内', 503, 'PRIVATE_STORAGE_UNSAFE');
  }
  ensurePrivateDirectory(root);
  return root;
}

function assertSafeExistingPrivateRoot(): string | null {
  const root = teamTodoPrivateRoot();
  try {
    assertSafeLocalSqliteRoot(root);
  } catch {
    throw new FolderCollabError('本机私有数据目录不能位于坚果云同步目录内', 503, 'PRIVATE_STORAGE_UNSAFE');
  }
  const stat = lstatIfExists(root);
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new FolderCollabError('本机私有数据目录不是普通目录', 503, 'PRIVATE_STORAGE_UNSAFE');
  }
  return root;
}

function writePrivateJsonAtomic(target: string, payload: unknown): void {
  const root = assertSafePrivateRoot();
  const directory = path.dirname(target);
  if (path.resolve(directory) !== path.resolve(root)) {
    throw new FolderCollabError('私有数据路径越界', 503, 'PRIVATE_STORAGE_UNSAFE');
  }
  const data = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8');
  const temporary = path.join(directory, `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    let offset = 0;
    while (offset < data.length) offset += fs.writeSync(fd, data, offset, data.length - offset);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (process.platform !== 'win32') fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, target);
    try {
      const dirFd = fs.openSync(directory, fs.constants.O_RDONLY);
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch { /* 目录 fsync 平台差异忽略 */ }
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* preserve original failure */ }
    }
    try { fs.unlinkSync(temporary); } catch { /* ignore cleanup failure */ }
    throw error instanceof FolderCollabError ? error : new FolderCollabError('本机私有数据写入失败', 503, 'PRIVATE_STORAGE_UNAVAILABLE');
  }
}

function writeCache(resolved: FolderCollabResolvedCase, payload: FolderCollabCacheRecord): void {
  try {
    writePrivateJsonAtomic(cacheFilePath(resolved.cacheKey), payload);
  } catch {
    // 私有缓存是只读加速，不因缓存写入失败阻断共享目录读取。
  }
}

interface AuthorMappingEntry {
  memberUuid: string;
  name?: string;
  authorId?: string;
}

interface AuthorMappingFile {
  schemaVersion: 1;
  mappings: Record<string, AuthorMappingEntry>;
}

function authorMappingPath(): string {
  return path.join(teamTodoPrivateRoot(), AUTHOR_MAPPING_FILE);
}

function readAuthorMappingFile(): AuthorMappingFile {
  if (!assertSafeExistingPrivateRoot()) return { schemaVersion: 1, mappings: {} };
  const target = authorMappingPath();
  const stat = lstatIfExists(target);
  if (!stat) return { schemaVersion: 1, mappings: {} };
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > PRIVATE_MAX_BYTES) {
    throw new FolderCollabError('本机署名映射文件损坏，请检查', 503, 'AUTHOR_MAPPING_UNAVAILABLE');
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8')) as Partial<AuthorMappingFile>;
    if (!parsed || parsed.schemaVersion !== 1 || !parsed.mappings || typeof parsed.mappings !== 'object' || Array.isArray(parsed.mappings)) {
      throw new Error('invalid mapping file');
    }
    return parsed as AuthorMappingFile;
  } catch (error) {
    if (error instanceof FolderCollabError) throw error;
    throw new FolderCollabError('本机署名映射文件损坏，请检查', 503, 'AUTHOR_MAPPING_UNAVAILABLE');
  }
}

function mappingKeyFor(storageRoot: string, authorId: string): string {
  return crypto.createHash('sha256').update(`${normalizeSyncPathNFC(storageRoot)}\0${authorId}`).digest('hex');
}

export interface ResolvedLocalAuthor {
  mappingKey: string;
  memberUuid: string;
  personKey: string;
  lawyerName: string;
  proposedName: string;
  existingMapping: boolean;
  existingCaseAuthor?: FolderCollabAuthor;
}

export function resolveLocalAuthor(
  resolved: FolderCollabResolvedCase,
  authorId: string,
  knownAuthors: FolderCollabAuthor[] = []
): ResolvedLocalAuthor {
  if (typeof authorId !== 'string' || !authorId.trim() || authorId.length > 200) {
    throw new FolderCollabError('缺少有效的署名 ID，请重新选择署名', 400, 'AUTHOR_INVALID');
  }
  const normalizedAuthorId = authorId.trim();
  const lawyer = listLawyers().find((item) => item.id === normalizedAuthorId);
  if (!lawyer) throw new FolderCollabError('署名不存在，请重新选择', 400, 'AUTHOR_NOT_FOUND');
  const lawyerName = normalizeName(lawyer.name);
  if (!lawyerName) throw new FolderCollabError('署名姓名无效，请检查律师档案', 400, 'AUTHOR_INVALID');
  const mappingKey = mappingKeyFor(runtimeConfig.caseStorageRoot, normalizedAuthorId);
  const mappingFile = readAuthorMappingFile();
  const mapped = mappingFile.mappings[mappingKey];
  let memberUuid: string;
  let existingMapping = false;
  if (mapped) {
    if (typeof mapped.memberUuid !== 'string' || !FOLDER_COLLAB_UUID_PATTERN.test(mapped.memberUuid)) {
      throw new FolderCollabError('本机署名映射文件损坏，请检查', 503, 'AUTHOR_MAPPING_UNAVAILABLE');
    }
    memberUuid = mapped.memberUuid;
    existingMapping = true;
  } else {
    memberUuid = crypto.randomUUID();
  }
  const personKey = `person_${memberUuid.replaceAll('-', '')}`;
  const existingCaseAuthor = knownAuthors.find((author) => author.memberUuid === memberUuid);
  return {
    mappingKey,
    memberUuid,
    personKey,
    lawyerName,
    proposedName: existingCaseAuthor?.name || lawyerName,
    existingMapping,
    ...(existingCaseAuthor ? { existingCaseAuthor } : {})
  };
}

export function persistLocalAuthorMapping(
  resolved: FolderCollabResolvedCase,
  localAuthor: ResolvedLocalAuthor
): void {
  void resolved;
  const mappingFile = readAuthorMappingFile();
  const existing = mappingFile.mappings[localAuthor.mappingKey];
  if (existing) {
    if (existing.memberUuid !== localAuthor.memberUuid) {
      throw new FolderCollabError('本机署名映射冲突，请检查', 503, 'AUTHOR_MAPPING_UNAVAILABLE');
    }
    return;
  }
  const mappings: Record<string, AuthorMappingEntry> = {};
  for (const [key, entry] of Object.entries(mappingFile.mappings)) {
    mappings[key] = {
      memberUuid: entry.memberUuid,
      ...(typeof entry.name === 'string' && entry.name ? { name: entry.name } : {})
    };
  }
  mappings[localAuthor.mappingKey] = {
    memberUuid: localAuthor.memberUuid,
    name: localAuthor.lawyerName
  };
  writePrivateJsonAtomic(authorMappingPath(), { schemaVersion: 1, mappings });
}

export interface ReadyAuthor {
  memberUuid: string;
  personKey: string;
  name: string;
  authorDir: string;
}

function ensureSafeDirectorySegments(resolved: FolderCollabResolvedCase, segments: readonly string[]): string {
  if (!resolved.rootReal || !resolved.rootAvailable) {
    throw new FolderCollabError('案件文件夹不可用', 503, 'ROOT_UNAVAILABLE');
  }
  if (!resolved.rootWritable) {
    throw new FolderCollabError('案件文件夹只读，已停止写入', 503, 'ROOT_READ_ONLY');
  }
  let current = resolved.rootReal;
  for (const segment of segments) {
    // 保留调用方传入的原生路径分量；协议固定分量本身为 NFC，UUID/日期为 ASCII。
    const name = segment;
    const validated = normalizeSyncNameNFC(segment);
    if (!validated || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) {
      throw new FolderCollabError('共享路径分量非法', 400, 'INVALID_PATH');
    }
    const child = path.join(current, name);
    if (!pathWithin(resolved.rootReal, child)) {
      throw new FolderCollabError('共享路径越出案件文件夹', 409, 'UNSAFE_PATH');
    }
    let stat: fs.Stats | null;
    try {
      stat = lstatIfExists(child);
    } catch (error) {
      throw mapFsError(error);
    }
    if (!stat) {
      try {
        fs.mkdirSync(child, { mode: 0o700 });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code !== 'EEXIST') throw mapFsError(error);
      }
      try {
        stat = fs.lstatSync(child);
      } catch (error) {
        throw mapFsError(error);
      }
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new FolderCollabError('共享路径包含符号链接或同名异物', 409, 'UNSAFE_PATH');
    }
    let real: string;
    try {
      real = fs.realpathSync.native(child);
    } catch (error) {
      throw mapFsError(error);
    }
    if (!pathWithin(resolved.rootReal, real)) {
      throw new FolderCollabError('共享路径真实路径越出案件文件夹', 409, 'UNSAFE_PATH');
    }
    current = real;
  }
  return current;
}

export function ensureFolderCollabDirectory(resolved: FolderCollabResolvedCase, segments: readonly string[]): string {
  return ensureSafeDirectorySegments(resolved, [...FOLDER_COLLAB_PROTOCOL_SEGMENTS, ...segments]);
}

function publishMarkerNoParents(file: string, payload: unknown): void {
  const data = `${JSON.stringify(payload)}\n`;
  const existing = lstatIfExists(file);
  if (existing) {
    verifyMarkerContent(file, payload);
    return;
  }
  try {
    atomicPublishImmutableFile(file, data, { createParents: false });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    const statusCode = (error as { statusCode?: number })?.statusCode;
    if (code === 'EEXIST' || statusCode === 409) {
      verifyMarkerContent(file, payload);
      return;
    }
    throw mapFsError(error);
  }
}

function verifyMarkerContent(file: string, expected: unknown): void {
  const stat = lstatIfExists(file);
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size > MARKER_MAX_BYTES) {
    throw new FolderCollabError('署名标记文件异常', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const exp = expected as Record<string, unknown>;
    if (parsed.memberUuid !== exp.memberUuid) {
      throw new FolderCollabError('署名标记身份冲突', 409, 'AUTHOR_MARKER_CONFLICT');
    }
    if (
      typeof exp.name === 'string' && typeof parsed.name === 'string'
      && normalizeSyncNameNFC(parsed.name) !== normalizeSyncNameNFC(exp.name)
    ) {
      throw new FolderCollabError('署名标记姓名冲突', 409, 'AUTHOR_MARKER_CONFLICT');
    }
  } catch (error) {
    if (error instanceof FolderCollabError) throw error;
    throw new FolderCollabError('署名标记文件损坏', 409, 'AUTHOR_MARKER_CONFLICT');
  }
}

interface MarkerNameResult {
  name?: string;
  invalid?: boolean;
}

function readMarkerName(authorDir: string, memberUuid: string): MarkerNameResult {
  const normal = path.join(authorDir, 'workbench-member.json');
  const stat = lstatIfExists(normal);
  if (!stat) return {};
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MARKER_MAX_BYTES) {
    throw new FolderCollabError('署名标记文件异常', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(normal, 'utf8')) as Record<string, unknown>;
  } catch {
    throw new FolderCollabError('署名标记文件损坏', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  if (parsed.memberUuid !== memberUuid) {
    throw new FolderCollabError('署名标记身份冲突', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  if (parsed.name === undefined) return {};
  const name = normalizeName(parsed.name);
  if (!name) return { invalid: true };
  return { name };
}

export function ensureAuthorReady(
  resolved: FolderCollabResolvedCase,
  localAuthor: ResolvedLocalAuthor
): ReadyAuthor {
  const authorDir = ensureSafeDirectorySegments(resolved, [...FOLDER_COLLAB_PROTOCOL_SEGMENTS, 'authors', localAuthor.memberUuid]);
  // 前置目录/标记写入前再做一次完整标记核验，避免并发建目录时写入冲突身份。
  for (const entry of safeReaddir(authorDir)) {
    if (isNutstoreConflictFileName(entry.name)) {
      throw new FolderCollabError('署名目录存在冲突副本，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
    }
  }
  let existingUuid: string | undefined;
  try {
    existingUuid = readMemberUuid(authorDir);
  } catch {
    throw new FolderCollabError('署名标记冲突或损坏，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  if (existingUuid && existingUuid !== localAuthor.memberUuid) {
    throw new FolderCollabError('署名目录身份不一致，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  const hiddenFile = path.join(authorDir, '.workbench-member.json');
  const normalFile = path.join(authorDir, 'workbench-member.json');
  const hiddenExists = Boolean(lstatIfExists(hiddenFile));
  const normalExists = Boolean(lstatIfExists(normalFile));
  if (!hiddenExists && !normalExists && existingUuid) {
    throw new FolderCollabError('署名标记缺失，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  const markerNameResult = readMarkerName(authorDir, localAuthor.memberUuid);
  if (markerNameResult.invalid) {
    throw new FolderCollabError('署名标记姓名无效，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  const existingCaseAuthor = localAuthor.existingCaseAuthor;
  if (existingCaseAuthor) {
    const expectedName = normalizeName(existingCaseAuthor.name);
    const expectedExplicit = expectedName && expectedName !== folderCollabShortUuid(existingCaseAuthor.memberUuid);
    if (expectedExplicit) {
      if (!normalExists || !markerNameResult.name
        || normalizeSyncNameNFC(markerNameResult.name) !== normalizeSyncNameNFC(expectedName!)) {
        throw new FolderCollabError('署名姓名与本案首次署名快照不一致，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
      }
    }
  }
  let fixedName = markerNameResult.name;
  if (!hiddenExists) {
    publishMarkerNoParents(hiddenFile, { memberUuid: localAuthor.memberUuid });
  } else {
    verifyMarkerContent(hiddenFile, { memberUuid: localAuthor.memberUuid });
  }
  if (!normalExists) {
    const name = fixedName || localAuthor.proposedName;
    publishMarkerNoParents(normalFile, { memberUuid: localAuthor.memberUuid, name });
    fixedName = name;
  } else if (!fixedName) {
    fixedName = normalizeName(localAuthor.proposedName);
  }
  let verified: string | undefined;
  try {
    verified = readMemberUuid(authorDir);
  } catch {
    throw new FolderCollabError('署名标记冲突或损坏，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  if (verified !== localAuthor.memberUuid) {
    throw new FolderCollabError('署名标记身份不一致，已停止写入', 409, 'AUTHOR_MARKER_CONFLICT');
  }
  const displayName = fixedName || folderCollabShortUuid(localAuthor.memberUuid);
  return {
    memberUuid: localAuthor.memberUuid,
    personKey: localAuthor.personKey,
    name: displayName,
    authorDir
  };
}

function safeReaddir(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    throw mapFsError(error);
  }
}

// ─── 读取与快照 ─────────────────────────────────────────────

function reportConflictCopies(
  rootReal: string,
  directory: string,
  relativeBase: string,
  issues: FolderCollabIssue[],
  depth = 0
): void {
  if (depth > 8) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const nfcName = entry.name.normalize('NFC');
    if (isNutstoreConflictFileName(entry.name)) {
      issues.push(issue('conflict_copy', `已保留冲突副本 ${nfcName}`, `${relativeBase}/${nfcName}`));
      continue;
    }
    if (isIgnoredSyncNoiseFile(entry.name) || entry.isSymbolicLink()) continue;
    if (!entry.isDirectory()) continue;
    const child = path.join(directory, entry.name);
    try {
      const real = fs.realpathSync.native(child);
      if (!pathWithin(rootReal, real)) continue;
    } catch {
      continue;
    }
    reportConflictCopies(rootReal, child, `${relativeBase}/${nfcName}`, issues, depth + 1);
  }
}

interface ScannedAuthorState {
  authors: FolderCollabAuthor[];
  logChanges: LogChange[];
  issues: FolderCollabIssue[];
  unavailable: boolean;
}

function scanAuthors(resolved: FolderCollabResolvedCase): ScannedAuthorState {
  const authors: FolderCollabAuthor[] = [];
  const logChanges: LogChange[] = [];
  const issues: FolderCollabIssue[] = [];
  const rootReal = resolved.rootReal!;
  const authorsRel = `${FOLDER_COLLAB_REL_PREFIX}/authors`;
  const chain = inspectDirectoryChain(rootReal, [...FOLDER_COLLAB_PROTOCOL_SEGMENTS, 'authors']);
  if (chain.status === 'missing') return { authors, logChanges, issues, unavailable: false };
  if (chain.status !== 'ok' || !chain.path) {
    if (chain.issue) issues.push(chain.issue);
    return { authors, logChanges, issues, unavailable: true };
  }
  const authorsDir = chain.path;
  if (resolved.rootWritable && !isWritableDirectory(authorsDir)) {
    issues.push(issue('authors_read_only', '署名目录当前只读，已停止写入', authorsRel));
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(authorsDir, { withFileTypes: true });
  } catch {
    issues.push(issue('directory_unavailable', '署名目录暂不可访问', authorsRel));
    return { authors, logChanges, issues, unavailable: true };
  }
  for (const entry of entries) {
    const rawName = entry.name;
    if (isNutstoreConflictFileName(rawName)) {
      issues.push(issue('conflict_copy', `已保留冲突副本 ${rawName.normalize('NFC')}`, `${authorsRel}/${rawName.normalize('NFC')}`));
      continue;
    }
    if (isIgnoredSyncNoiseFile(rawName)) continue;
    const nfcName = normalizeSyncNameNFC(rawName);
    if (!FOLDER_COLLAB_UUID_PATTERN.test(nfcName)) {
      issues.push(issue('invalid_author_entry', `署名目录包含非 UUID 项：${nfcName}`, `${authorsRel}/${nfcName}`));
      continue;
    }
    const authorPath = path.join(authorsDir, rawName);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(authorPath);
    } catch {
      issues.push(issue('directory_unavailable', '署名目录暂不可访问', `${authorsRel}/${nfcName}`));
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      issues.push(issue('unsafe_path', '署名路径不是普通目录', `${authorsRel}/${nfcName}`));
      continue;
    }
    try {
      const real = fs.realpathSync.native(authorPath);
      if (!pathWithin(rootReal, real)) {
        issues.push(issue('unsafe_path', '署名目录真实路径越出案件文件夹', `${authorsRel}/${nfcName}`));
        continue;
      }
    } catch {
      issues.push(issue('directory_unavailable', '署名目录暂不可访问', `${authorsRel}/${nfcName}`));
      continue;
    }
    let authorEntries: fs.Dirent[];
    try {
      authorEntries = fs.readdirSync(authorPath, { withFileTypes: true });
    } catch {
      issues.push(issue('directory_unavailable', '署名目录暂不可访问', `${authorsRel}/${nfcName}`));
      continue;
    }
    void authorEntries;
    reportConflictCopies(rootReal, authorPath, `${authorsRel}/${nfcName}`, issues);
    let memberUuid: string | undefined;
    try {
      memberUuid = readMemberUuid(authorPath);
    } catch (error) {
      issues.push(issue('author_identity', `署名目录 ${nfcName}：${error instanceof Error ? error.message : '身份文件异常'}`, `${authorsRel}/${nfcName}`));
      continue;
    }
    if (!memberUuid) {
      issues.push(issue('author_identity_missing', `署名目录 ${nfcName} 两份身份标记均缺失`, `${authorsRel}/${nfcName}`));
      continue;
    }
    if (memberUuid !== nfcName) {
      issues.push(issue('author_identity_mismatch', `署名目录 ${nfcName} 与标记身份不一致`, `${authorsRel}/${nfcName}`));
      continue;
    }
    let name: string | undefined;
    try {
      const markerNameResult = readMarkerName(authorPath, memberUuid);
      if (markerNameResult.invalid) {
        issues.push(issue('author_identity', '署名标记姓名无效或包含本机路径', `${authorsRel}/${nfcName}`));
      }
      name = markerNameResult.name;
    } catch (error) {
      issues.push(issue('author_identity', error instanceof Error ? error.message : '署名标记异常', `${authorsRel}/${nfcName}`));
      continue;
    }
    const displayName = name || folderCollabShortUuid(memberUuid);
    const personKey = `person_${memberUuid.replaceAll('-', '')}`;
    authors.push({ personKey, memberUuid, name: displayName });
    const member: TeamPerson = {
      personKey,
      memberUuid,
      identityConfirmed: true,
      name: displayName,
      workLogFolder: authorPath,
      available: true
    };
    const scanIssues: string[] = [];
    const changes: LogChange[] = [];
    try {
      scanMember(member, (change) => changes.push(change), scanIssues);
    } catch (error) {
      scanIssues.push(error instanceof Error ? error.message : String(error));
    }
    for (const rawMessage of scanIssues) {
      const message = rawMessage.normalize('NFC');
      if (message.includes('已保留冲突副本')) {
        // 冲突副本已由 reportConflictCopies 递归按精确相对路径报告，避免重复诊断。
        continue;
      }
      issues.push(issue('log_file_issue', sanitizeMessage(`${displayName}：${message}`, resolved), `${authorsRel}/${nfcName}`));
    }
    logChanges.push(...changes);
  }
  authors.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN') || left.memberUuid.localeCompare(right.memberUuid));
  return { authors, logChanges, issues, unavailable: false };
}

const TODO_FATAL_CODES = new Set([
  'todo_root_unavailable',
  'items_unavailable',
  'events_unavailable',
  'invalid_event',
  'invalid_item',
  'orphan_events',
  'events_missing',
  'events_marker_missing',
  'events_marker_invalid',
  'events_marker_unreadable'
]);

interface ScannedTaskState {
  rawRecords: TeamTodoRawRecord[];
  structuralIssues: FolderCollabIssue[];
  unavailable: boolean;
}

function mapDiskIssue(resolved: FolderCollabResolvedCase, raw: TeamTodoIssue, rootReal: string): FolderCollabIssue {
  const code = raw.code === 'sync_copy' ? 'conflict_copy' : raw.code;
  const relPath = raw.path ? relativePosix(rootReal, raw.path) : undefined;
  const message = sanitizeMessage(raw.message, resolved);
  return issue(code, message, relPath);
}

function scanTasks(resolved: FolderCollabResolvedCase, previous: FolderCollabCacheRecord | null): ScannedTaskState {
  const structuralIssues: FolderCollabIssue[] = [];
  const rootReal = resolved.rootReal!;
  const tasksRel = `${FOLDER_COLLAB_REL_PREFIX}/tasks`;
  const chain = inspectDirectoryChain(rootReal, [...FOLDER_COLLAB_PROTOCOL_SEGMENTS, 'tasks']);
  if (chain.status === 'missing') {
    if (previous && previous.rawRecords.length > 0) {
      structuralIssues.push(issue('tasks_missing', '待办目录缺失，保留上次快照并暂停写入', tasksRel));
      return { rawRecords: previous.rawRecords, structuralIssues, unavailable: true };
    }
    return { rawRecords: [], structuralIssues, unavailable: false };
  }
  if (chain.status !== 'ok' || !chain.path) {
    if (chain.issue) structuralIssues.push(chain.issue);
    if (previous && previous.rawRecords.length > 0) {
      return { rawRecords: previous.rawRecords, structuralIssues, unavailable: true };
    }
    return { rawRecords: [], structuralIssues, unavailable: true };
  }
  const tasksDir = chain.path;
  if (resolved.rootWritable && !isWritableDirectory(tasksDir)) {
    structuralIssues.push(issue('tasks_read_only', '待办目录当前只读，已停止写入', tasksRel));
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(tasksDir, { withFileTypes: true });
  } catch {
    structuralIssues.push(issue('directory_unavailable', '待办目录暂不可访问', tasksRel));
    return {
      rawRecords: previous?.rawRecords || [],
      structuralIssues,
      unavailable: true
    };
  }
  for (const entry of entries) {
    if (isNutstoreConflictFileName(entry.name)) {
      structuralIssues.push(issue('conflict_copy', `已保留冲突副本 ${entry.name.normalize('NFC')}`, `${tasksRel}/${entry.name.normalize('NFC')}`));
      continue;
    }
    if (isIgnoredSyncNoiseFile(entry.name)) continue;
    const name = normalizeSyncNameNFC(entry.name);
    if (name !== 'items' && name !== 'events') {
      structuralIssues.push(issue('unexpected_entry', `待办目录包含未识别的项：${name}`, `${tasksRel}/${name}`));
    }
  }
  let disk: { records: TeamTodoRawRecord[]; issues: TeamTodoIssue[] };
  try {
    disk = readDiskSnapshot(tasksDir);
  } catch {
    structuralIssues.push(issue('directory_unavailable', '待办目录暂不可访问', tasksRel));
    return {
      rawRecords: previous?.rawRecords || [],
      structuralIssues,
      unavailable: true
    };
  }
  for (const rawIssue of disk.issues) {
    structuralIssues.push(mapDiskIssue(resolved, rawIssue, rootReal));
  }
  {
    const markerRequired = disk.records.length > 0;
    const eventsDir = path.join(tasksDir, 'events');
    const eventsStat = lstatIfExists(eventsDir);
    if (!eventsStat) {
      if (markerRequired) {
        structuralIssues.push(issue('events_missing', '已有待办但缺少事件目录，按同步不完整处理', `${tasksRel}/events`));
      }
    } else if (eventsStat.isSymbolicLink() || !eventsStat.isDirectory()) {
      if (markerRequired) {
        structuralIssues.push(issue('unsafe_path', '待办事件目录不是普通目录', `${tasksRel}/events`));
      }
    } else {
      const marker = path.join(eventsDir, 'workbench-events.json');
      const markerStat = lstatIfExists(marker);
      if (!markerStat) {
        if (markerRequired) {
          structuralIssues.push(issue('events_marker_missing', '已有待办但缺少事件目录标记，按同步不完整处理', `${tasksRel}/events/workbench-events.json`));
        }
      } else if (markerStat.isSymbolicLink() || !markerStat.isFile() || markerStat.size <= 0 || markerStat.size > 1024 * 1024) {
        structuralIssues.push(issue('events_marker_invalid', '待办事件目录标记异常', `${tasksRel}/events/workbench-events.json`));
      } else {
        try {
          const markerJson = JSON.parse(fs.readFileSync(marker, 'utf8')) as { schemaVersion?: unknown };
          if (!markerJson || typeof markerJson !== 'object' || Array.isArray(markerJson) || markerJson.schemaVersion !== 1) {
            structuralIssues.push(issue('events_marker_invalid', '待办事件目录标记版本不受支持', `${tasksRel}/events/workbench-events.json`));
          }
        } catch {
          structuralIssues.push(issue('events_marker_invalid', '待办事件目录标记损坏', `${tasksRel}/events/workbench-events.json`));
        }
      }
    }
  }

  let usePrevious = false;
  if (previous && previous.rawRecords.length > 0) {
    const currentById = new Map(disk.records.map((record) => [record.item.todoId, record]));
    let mismatch = false;
    for (const oldRecord of previous.rawRecords) {
      const now = currentById.get(oldRecord.item.todoId);
      if (!now || JSON.stringify(now.item) !== JSON.stringify(oldRecord.item)) {
        mismatch = true;
        break;
      }
      const currentEvents = new Map(now.events.map((event) => [event.eventId, JSON.stringify(event)]));
      if (oldRecord.events.some((event) => currentEvents.get(event.eventId) !== JSON.stringify(event))) {
        mismatch = true;
        break;
      }
    }
    if (mismatch) {
      structuralIssues.push(issue('todo_history_mismatch', '已读待办记录消失或被改写，保留上次快照并暂停写入', tasksRel));
      usePrevious = true;
    }
  }
  const fatal = structuralIssues.some((item) => TODO_FATAL_CODES.has(item.code));
  if (fatal && previous && previous.rawRecords.length > 0) usePrevious = true;
  const rawRecords = usePrevious ? previous!.rawRecords : disk.records;
  // 共享文件若夹带本机 caseId，禁止送入归并/portableCase()；剥离并标降级停写。
  const sanitizedRecords: TeamTodoRawRecord[] = [];
  for (const record of rawRecords) {
    if (Object.prototype.hasOwnProperty.call(record.item, 'caseId')) {
      structuralIssues.push(issue(
        'local_case_id_forbidden',
        '共享待办包含本机 caseId，已忽略该字段并停止写入',
        `${tasksRel}/items/${record.item.todoId}.json`
      ));
      const { caseId: _localCaseId, ...sanitizedItem } = record.item as TeamTodoItem & { caseId?: string };
      sanitizedRecords.push({ ...record, item: sanitizedItem as TeamTodoItem });
    } else {
      sanitizedRecords.push(record);
    }
  }
  return { rawRecords: sanitizedRecords, structuralIssues, unavailable: fatal || usePrevious };
}

function emptySnapshot(caseId: string, rootRevision: string, readAt: string, issues: FolderCollabIssue[], degraded: boolean): FolderCollabSnapshot {
  return { caseId, rootRevision, readAt, degraded, issues, authors: [], todos: [], logs: [] };
}

function cachedSnapshot(
  resolved: FolderCollabResolvedCase,
  cache: FolderCollabCacheRecord,
  issues: FolderCollabIssue[],
  options: { offline: boolean; degraded: boolean }
): FolderCollabSnapshot {
  return {
    caseId: resolved.caseId,
    rootRevision: options.offline ? '' : resolved.rootRevision,
    readAt: cache.readAt,
    degraded: options.degraded,
    issues,
    authors: cache.authors.map((author) => ({ ...author })),
    todos: cache.todos.map((todo) => ({ ...todo, events: todo.events.map((event) => ({ ...event })) })),
    logs: cache.logs.map((log) => ({ ...log }))
  };
}

export function analyzeFolderCollab(
  caseId: string,
  options: { updateCache?: boolean } = {}
): FolderCollabAnalysis {
  const resolved = resolveFolderCollabCase(caseId);
  const issues: FolderCollabIssue[] = [...resolved.issues];
  const previous = !resolved.identityConflict && !resolved.identityInvalid ? readCache(resolved) : null;
  const now = new Date().toISOString();

  // 身份证据冲突/损坏时停止读取协作内容，不展示缓存也不扫描共享目录。
  if (resolved.identityConflict || resolved.identityInvalid) {
    return {
      resolved,
      snapshot: emptySnapshot(caseId, resolved.rootRevision, now, issues, true),
      rawRecords: [],
      logChanges: [],
      todoAliases: {}
    };
  }
  // 案根路径链包含符号链接时拒绝访问，也不回放可能属于其他目录的缓存。
  if (resolved.issues.some((item) => item.code === 'unsafe_root')) {
    return {
      resolved,
      snapshot: emptySnapshot(caseId, '', now, issues, true),
      rawRecords: [],
      logChanges: [],
      todoAliases: {}
    };
  }

  if (!resolved.rootAvailable || !resolved.rootReal || !resolved.basePath || !resolved.authorsDir || !resolved.tasksDir) {
    if (previous) {
      issues.push(issue('offline_snapshot', '案件文件夹暂不可用，展示上次读取的快照'));
      return {
        resolved,
        snapshot: cachedSnapshot(resolved, previous, issues, { offline: true, degraded: true }),
        rawRecords: previous.rawRecords,
        logChanges: previous.logChanges,
        todoAliases: {}
      };
    }
    issues.push(issue('snapshot_unavailable', '案件文件夹不可用，暂不可读'));
    return {
      resolved,
      snapshot: emptySnapshot(caseId, '', now, issues, true),
      rawRecords: [],
      logChanges: [],
      todoAliases: {}
    };
  }

  const baseChain = inspectDirectoryChain(resolved.rootReal, FOLDER_COLLAB_PROTOCOL_SEGMENTS);
  if (baseChain.status === 'missing') {
    if (previous && (previous.authors.length > 0 || previous.logs.length > 0 || previous.rawRecords.length > 0 || previous.todos.length > 0)) {
      issues.push(issue('shared_data_missing', '案件文件夹协作目录缺失，保留上次快照并暂停写入'));
      return {
        resolved,
        snapshot: cachedSnapshot(resolved, previous, issues, { offline: true, degraded: true }),
        rawRecords: previous.rawRecords,
        logChanges: previous.logChanges,
        todoAliases: {}
      };
    }
    return {
      resolved,
      snapshot: emptySnapshot(caseId, resolved.rootRevision, now, issues, isDegradedIssues(issues)),
      rawRecords: [],
      logChanges: [],
      todoAliases: {}
    };
  }
  if (baseChain.status !== 'ok' || !baseChain.path) {
    if (baseChain.issue) issues.push(baseChain.issue);
    if (previous) {
      return {
        resolved,
        snapshot: cachedSnapshot(resolved, previous, issues, { offline: true, degraded: true }),
        rawRecords: previous.rawRecords,
        logChanges: previous.logChanges,
        todoAliases: {}
      };
    }
    return {
      resolved,
      snapshot: emptySnapshot(caseId, resolved.rootRevision, now, issues, true),
      rawRecords: [],
      logChanges: [],
      todoAliases: {}
    };
  }
  const baseDir = baseChain.path;
  if (resolved.rootWritable && !isWritableDirectory(baseDir)) {
    issues.push(issue('directory_read_only', '协作目录当前只读，已停止写入', FOLDER_COLLAB_REL_PREFIX));
  }

  // B 根层的冲突副本必须原样保留并报告；噪音忽略。
  try {
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (isNutstoreConflictFileName(entry.name)) {
        issues.push(issue('conflict_copy', `已保留冲突副本 ${entry.name.normalize('NFC')}`, `${FOLDER_COLLAB_REL_PREFIX}/${entry.name.normalize('NFC')}`));
      }
    }
  } catch {
    issues.push(issue('directory_unavailable', '协作目录暂不可访问'));
  }

  const scannedAuthors = scanAuthors(resolved);
  issues.push(...scannedAuthors.issues);
  const scannedTasks = scanTasks(resolved, previous);
  issues.push(...scannedTasks.structuralIssues);
  const materialized = materializeStore({ records: scannedTasks.rawRecords, issues: [] });
  for (const rawIssue of materialized.issues) {
    issues.push(issue(`todo_${rawIssue.code}`, sanitizeMessage(rawIssue.message, resolved)));
  }

  let authors = scannedAuthors.authors;
  let logChanges = scannedAuthors.logChanges;
  let logs: FolderCollabLog[] = [];
  let rawRecords = scannedTasks.rawRecords;
  let usePreviousLogs = false;
  let previousAuthorsUsed = false;

  if (previous && scannedAuthors.unavailable) {
    authors = previous.authors.map((author) => ({ ...author }));
    logChanges = previous.logChanges;
    usePreviousLogs = true;
  }
  if (previous && !scannedAuthors.unavailable) {
    if (previous.authors.length > 0) {
      const currentById = new Map(authors.map((author) => [author.memberUuid, author]));
      const previousById = new Map(previous.authors.map((author) => [author.memberUuid, author]));
      let reconciledAuthors = authors.map((author) => {
        const old = previousById.get(author.memberUuid);
        if (!old || old.name === author.name) return author;
        const oldHadExplicitName = old.name !== folderCollabShortUuid(old.memberUuid);
        if (oldHadExplicitName) {
          issues.push(issue(
            'author_name_changed',
            `署名 ${author.memberUuid} 的名称与本案首次署名快照不一致，已停止写入`
          ));
          return { ...author, name: old.name };
        }
        return author;
      });
      const missing = previous.authors.filter((author) => !currentById.has(author.memberUuid));
      if (missing.length > 0) {
        issues.push(issue('author_history_mismatch', '已读署名目录消失，保留上次署名列表并暂停写入'));
        reconciledAuthors = [...reconciledAuthors, ...missing.map((author) => ({ ...author }))]
          .filter((author, index, list) => list.findIndex((other) => other.memberUuid === author.memberUuid) === index)
          .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN') || left.memberUuid.localeCompare(right.memberUuid));
        previousAuthorsUsed = true;
      }
      authors = reconciledAuthors;
    }
    const currentChanges = new Map<string, string>();
    for (const change of scannedAuthors.logChanges) {
      if (!currentChanges.has(change.operationId)) currentChanges.set(change.operationId, JSON.stringify(change));
    }
    const missingChange = previous.logChanges.some((change) => currentChanges.get(change.operationId) !== JSON.stringify(change));
    if (missingChange) {
      issues.push(issue('log_history_mismatch', '已读日志记录消失或被改写，保留上次快照并暂停写入'));
      usePreviousLogs = true;
    }
    if (previousAuthorsUsed && scannedAuthors.authors.length === 0) usePreviousLogs = true;
  }

  if (usePreviousLogs && previous) {
    logs = previous.logs.map((log) => ({ ...log }));
    logChanges = previous.logChanges;
  } else {
    const deduped: LogChange[] = [];
    const byOperation = new Map<string, LogChange>();
    for (const change of scannedAuthors.logChanges) {
      const existing = byOperation.get(change.operationId);
      if (!existing) {
        byOperation.set(change.operationId, change);
        deduped.push(change);
      } else if (JSON.stringify(existing) !== JSON.stringify(change)) {
        issues.push(issue('operation_conflict', `日志操作号 ${change.operationId} 对应不同内容，待核对`));
      }
    }
    logChanges = deduped;
    const latestIssues: string[] = [];
    const latest = latestChanges(deduped, latestIssues);
    for (const message of latestIssues) {
      issues.push(issue('log_chain_issue', sanitizeMessage(message.normalize('NFC'), resolved)));
    }
    logs = latest.map((change) => ({
      logId: change.logId,
      author: change.author,
      memberUuid: change.memberUuid,
      date: change.date,
      createdAt: change.createdAt,
      content: change.content
    })).sort((left, right) =>
      right.date.localeCompare(left.date)
      || right.createdAt.localeCompare(left.createdAt)
      || left.logId.localeCompare(right.logId));
  }

  const todoRecords = materialized?.records;
  const todoAliases: Record<string, string> = {};
  for (const record of rawRecords) {
    const canonical = todoRecords?.get(record.item.todoId)?.item.todoId || record.item.todoId;
    todoAliases[record.item.todoId] = canonical;
  }
  const todos: FolderCollabTodo[] = (materialized?.items || []).map((item) => ({
    ...item,
    currentStatusEventId: todoRecords?.get(item.todoId)?.statusEventId ?? null,
    events: item.events.map((event: TeamTodoEvent) => ({ ...event }))
  }));
  todos.sort((left, right) => {
    const rank = (item: FolderCollabTodo): number => item.status === 'conflict' ? 2 : item.active && item.status === 'pending' ? 0 : 1;
    return rank(left) - rank(right)
      || left.createdAt.localeCompare(right.createdAt)
      || left.todoId.localeCompare(right.todoId);
  });

  const degraded = isDegradedIssues(issues);
  const snapshot: FolderCollabSnapshot = {
    caseId,
    rootRevision: resolved.rootRevision,
    readAt: now,
    degraded,
    issues,
    authors,
    todos,
    logs
  };

  const hasSnapshotData = Boolean(previous) || authors.length > 0 || logs.length > 0 || rawRecords.length > 0;
  if (!degraded && options.updateCache !== false && !resolved.identityInvalid && hasSnapshotData) {
    writeCache(resolved, {
      schemaVersion: CACHE_SCHEMA_VERSION,
      key: resolved.cacheKey,
      caseId,
      readAt: now,
      rootRevision: resolved.rootRevision,
      authors: authors.map((author) => ({ ...author })),
      todos: todos.map((todo) => ({ ...todo, events: todo.events.map((event) => ({ ...event })) })),
      logs: logs.map((log) => ({ ...log })),
      rawRecords,
      logChanges
    });
  }

  return { resolved, snapshot, rawRecords, logChanges, todoAliases };
}

export function readFolderCollabSnapshot(caseId: string): FolderCollabSnapshot {
  return analyzeFolderCollab(caseId, { updateCache: true }).snapshot;
}

export function folderCollabWriteStatusForIssues(issues: FolderCollabIssue[]): { status: number; code: string; message: string } | null {
  const blocking = issues.filter((item) => !NON_BLOCKING_ISSUE_CODES.has(item.code));
  if (blocking.length === 0) return null;
  const first = blocking[0];
  const status = IDENTITY_OR_BINDING_CODES.has(first.code) ? 409 : 503;
  return {
    status,
    code: `FOLDER_COLLAB_${first.code.toUpperCase()}`,
    message: first.message || '案件文件夹当前不可写'
  };
}
