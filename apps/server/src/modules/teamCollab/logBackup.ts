import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID,
  scrypt, timingSafeEqual
} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, strToU8, Unzip, UnzipInflate, zipSync } from 'fflate';
import { isInsideNutstoreSyncRoot, normalizeSyncPathNFC } from '../../nutstoreGuard.js';

/**
 * §9.7 的可复用核心。调用方负责固定 SQLite 一致性读视图或团队 H 快照；
 * 本模块不导入业务数据库、不发现案卷、不访问云端，也不自动选择目标目录。
 */
export const LOG_BACKUP_FORMAT = 'litigation-log-backup';
export const LOG_BACKUP_FORMAT_VERSION = 1;
export const LOG_BACKUP_FILE_SUFFIX = '.lhb';

const CONTAINER_MAGIC = Buffer.from('LHLOG001', 'ascii');
const MANIFEST_NAME = 'manifest.json';
const DEFAULT_KDF = Object.freeze({ N: 32768, r: 8, p: 1, keyLength: 32, maxmem: 64 * 1024 * 1024 });
const DEFAULT_LIMITS = Object.freeze({
  maxContainerBytes: 128 * 1024 * 1024,
  maxExpandedBytes: 256 * 1024 * 1024,
  maxEntries: 10000,
  maxManifestBytes: 32 * 1024 * 1024,
  maxVersionBytes: 2 * 1024 * 1024
});
const ID_RE = /^[\p{L}\p{N}._:@-]{1,256}$/u;
const SHA256_RE = /^[a-f0-9]{64}$/;
const EXCLUSION_KINDS = [
  'draft', 'pending', 'todo', 'daily_raw', 'credential', 'case_file', 'database',
  'unauthorized', 'incomplete', 'other'
] as const;

type Awaitable<T> = T | Promise<T>;
export type LogBackupSource = 'private' | 'team';
export type LogBackupJobState = 'queued' | 'running' | 'verifying' | 'verified' | 'failed';
export type LogBackupExclusionKind = typeof EXCLUSION_KINDS[number];

export interface LogBackupScope {
  /** 明确案件集合；与 unassignedLogIds 互斥，避免把未委托日志混入案件备份。 */
  caseIds: string[];
  /** 未委托正式日志必须逐条明确选择。 */
  unassignedLogIds: string[];
}

export interface ApprovedBackupDestination {
  destinationId: string;
  /** 调用方已让用户明确批准的既有目录；核心不会自动创建或挑选真实目录。 */
  directory: string;
  approved: true;
}

export interface BackupSourceReference {
  kind: string;
  id: string;
  operationId?: string | null;
  eventId?: string | null;
  parentId?: string | null;
}

/** 正式日志的完整版本。删除版 content=null，非删除版正文原样保留（含空白与 CRLF）。 */
export interface LogBackupVersionInput {
  revision: number;
  date: string;
  deleted: boolean;
  content: string | null;
  author: string;
  operator: string;
  createdAt: string;
  reason?: string | null;
  sourceRef: BackupSourceReference;
  /** 团队版本在连续 H 内的末序号；私有版本必须省略。 */
  sequence?: number | null;
}

export interface LogBackupLogInput {
  logId: string;
  caseId: string | null;
  sourceRef: BackupSourceReference;
  versions: LogBackupVersionInput[];
}

export interface LogBackupExclusionInput {
  kind: LogBackupExclusionKind;
  /** 只有当前操作者有权了解时才可携带稳定 ID；禁止正文、原始批次或凭据。 */
  id?: string;
  reason?: string;
  visible: boolean;
}

export interface TeamBackupSnapshotIdentity {
  workspaceId: string;
  epoch: number;
  authzVersion: number;
  H: number;
}

/** 数据提供方返回的固定一致性快照。logs 只能含已获准的正式日志及完整版本。 */
export interface LogBackupSnapshot {
  snapshotId: string;
  source: LogBackupSource;
  subjectId: string;
  scope: LogBackupScope;
  snapshotAt: string;
  /** complete=true 表示固定清单已完整，缺失授权项必须列入 exclusions，不能静默少页。 */
  complete: true;
  team: TeamBackupSnapshotIdentity | null;
  logs: LogBackupLogInput[];
  exclusions?: LogBackupExclusionInput[];
}

export interface LogBackupSnapshotRequest {
  planId: string;
  source: LogBackupSource;
  subjectId: string;
  scope: LogBackupScope;
}

/**
 * 唯一数据入口。acquire 必须冻结同一 SQLite 读视图或同一团队 H；
 * revalidate 用于生成前及发布前复核挂载、范围与当前权限。团队快照必须提供 revalidate。
 */
export interface LogBackupSnapshotProvider {
  acquire(request: LogBackupSnapshotRequest): Awaitable<LogBackupSnapshot>;
  revalidate?(snapshot: LogBackupSnapshot): Awaitable<void>;
  release?(snapshot: LogBackupSnapshot): Awaitable<void>;
}

export interface LogBackupManifestVersion {
  revision: number;
  date: string;
  deleted: boolean;
  author: string;
  operator: string;
  createdAt: string;
  reason: string | null;
  sourceRef: BackupSourceReference;
  sequence: number | null;
  contentFile: string;
  contentBytes: number;
  contentSha256: string | null;
  versionSha256: string;
}

export interface LogBackupManifestLog {
  logId: string;
  caseId: string | null;
  sourceRef: BackupSourceReference;
  currentRevision: number;
  deleted: boolean;
  logSha256: string;
  versions: LogBackupManifestVersion[];
}

export interface LogBackupCounts {
  caseCount: number;
  unassignedLogCount: number;
  logCount: number;
  activeLogCount: number;
  deletedLogCount: number;
  versionCount: number;
  deletedVersionCount: number;
  excludedCount: number;
}

export interface LogBackupManifest {
  format: typeof LOG_BACKUP_FORMAT;
  formatVersion: typeof LOG_BACKUP_FORMAT_VERSION;
  backupId: string;
  source: LogBackupSource;
  subjectId: string;
  caseIds: string[];
  unassignedLogIds: string[];
  snapshotId: string;
  snapshotAt: string;
  generatedAt: string;
  team: TeamBackupSnapshotIdentity | null;
  logs: LogBackupManifestLog[];
  exclusions: Array<{ kind: LogBackupExclusionKind; id?: string; reason?: string }>;
  excludedByKind: Record<LogBackupExclusionKind, number>;
  counts: LogBackupCounts;
  scopeDigest: string;
  versionListDigest: string;
  reuseKey: string;
  requestFingerprint: string;
}

export interface VerifiedBackupVersion extends LogBackupVersionInput {
  reason: string | null;
  sequence: number | null;
  contentSha256: string | null;
  versionSha256: string;
}

export interface VerifiedBackupLog {
  logId: string;
  caseId: string | null;
  sourceRef: BackupSourceReference;
  currentRevision: number;
  deleted: boolean;
  logSha256: string;
  versions: VerifiedBackupVersion[];
}

export interface VerifiedBackup {
  backupId: string;
  formatVersion: typeof LOG_BACKUP_FORMAT_VERSION;
  source: LogBackupSource;
  subjectId: string;
  caseIds: string[];
  unassignedLogIds: string[];
  snapshotId: string;
  snapshotAt: string;
  generatedAt: string;
  team: TeamBackupSnapshotIdentity | null;
  counts: LogBackupCounts;
  exclusions: LogBackupManifest['exclusions'];
  excludedByKind: LogBackupManifest['excludedByKind'];
  scopeDigest: string;
  versionListDigest: string;
  reuseKey: string;
  requestFingerprint: string;
  manifestSha256: string;
  fileSha256: string;
  fileSize: number;
  expandedBytes: number;
  entryCount: number;
  verifiedAt: string;
  logs: VerifiedBackupLog[];
  /** 仅供内部复用/回写核对，不指向业务数据库。 */
  manifest: LogBackupManifest;
}

export interface LogBackupResult {
  backupId: string;
  filePath: string;
  fileName: string;
  sizeBytes: number;
  fileSha256: string;
  manifestSha256: string;
  originalGeneratedAt: string;
  verifiedAt: string;
  reused: boolean;
}

export interface LogBackupJob {
  jobId: string;
  operationId: string;
  planId: string;
  source: LogBackupSource;
  subjectId: string;
  scope: LogBackupScope;
  destinationId: string;
  state: LogBackupJobState;
  createdAt: string;
  updatedAt: string;
  snapshotAt?: string;
  counts?: LogBackupCounts;
  backupId?: string;
  result?: LogBackupResult;
  errorCode?: string;
  failureReason?: string;
}

export interface LogBackupJobRecord extends LogBackupJob {
  /** 以下为私有台账字段，不进入备份包或公共状态响应。 */
  fingerprint: string;
  destination: { destinationId: string; directory: string };
  preRegisteredBackupId: string;
  recoveryBackupIds: string[];
  reuseKey?: string;
  credentialCheck: {
    kdf: KdfParameters;
    verifier: string;
  };
}

/** 任务与已发布目录项均由调用方注入持久化；可使用私有 SQLite 或合成内存台账。 */
export interface LogBackupLedger {
  getJob(subjectId: string, operationId: string): Awaitable<LogBackupJobRecord | null | undefined>;
  saveJob(job: LogBackupJobRecord): Awaitable<void>;
  listJobs?(): Awaitable<LogBackupJobRecord[]>;
}

export interface LogBackupRequest {
  operationId: string;
  planId: string;
  source: LogBackupSource;
  subjectId: string;
  caseIds?: string[];
  unassignedLogIds?: string[];
  destination: ApprovedBackupDestination;
  /** 独立恢复凭据；仅用于内存派生密钥，不写入文件名、manifest、台账或日志。 */
  password: string;
}

export interface LogBackupSafetyOptions {
  nutstoreRoots?: string[];
  repositoryRoots?: string[];
  caseStorageRoots?: string[];
  sharedRoots?: string[];
}

export interface LogBackupLimits {
  maxContainerBytes: number;
  maxExpandedBytes: number;
  maxEntries: number;
  maxManifestBytes: number;
  maxVersionBytes: number;
}

export interface LogBackupServiceOptions extends LogBackupSafetyOptions {
  isolationRoot?: string;
  limits?: Partial<LogBackupLimits>;
  now?: () => Date;
}

export interface VerifyBackupFileOptions extends LogBackupSafetyOptions {
  filePath: string;
  password: string;
  /** 模拟受控文件选择器；禁止把任意未批准路径当作恢复输入。 */
  approved: true;
  isolationRoot?: string;
  limits?: Partial<LogBackupLimits>;
  now?: () => Date;
  /** 团队包展示正文前必须在线复核当前工作区、代次、范围与权限。 */
  authorizeTeam?: (manifest: LogBackupManifest) => Awaitable<void>;
}

interface KdfParameters {
  name: 'scrypt';
  salt: string;
  N: number;
  r: number;
  p: number;
  keyLength: 32;
  maxmem: number;
}

interface ContainerHeader {
  format: typeof LOG_BACKUP_FORMAT;
  formatVersion: typeof LOG_BACKUP_FORMAT_VERSION;
  backupId: string;
  kdf: KdfParameters;
  cipher: { name: 'aes-256-gcm'; nonce: string; tagBytes: 16 };
  payload: { encoding: 'zip'; plaintextBytes: number; plaintextSha256: string };
}

interface PreparedBackup {
  manifest: LogBackupManifest;
  zipBytes: Buffer;
}

interface ActiveJob {
  fingerprint: string;
  promise: Promise<LogBackupJobRecord>;
}

export class LogBackupError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode = 400
  ) {
    super(message);
    this.name = 'LogBackupError';
  }
}

function fail(message: string, code: string, statusCode = 400): never {
  throw new LogBackupError(message, code, statusCode);
}

function sha256(data: Buffer | string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('摘要输入含非有限数字', 'INVALID_SNAPSHOT');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  fail('摘要输入含不支持的值', 'INVALID_SNAPSHOT');
}

function normalizeId(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(`${field} 无效`, 'INVALID_IDENTIFIER');
  const normalized = value.normalize('NFC');
  if (!ID_RE.test(normalized)) fail(`${field} 无效`, 'INVALID_IDENTIFIER');
  return normalized;
}

function normalizeOperationId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(value)) {
    fail('operationId 无效', 'INVALID_OPERATION');
  }
  return value;
}

function normalizeScope(caseIds?: string[], unassignedLogIds?: string[]): LogBackupScope {
  const cases = [...new Set((caseIds || []).map(value => normalizeId(value, 'caseId')))].sort();
  const unassigned = [...new Set((unassignedLogIds || []).map(value => normalizeId(value, 'logId')))].sort();
  if (cases.length > 0 && unassigned.length > 0) {
    fail('案件与未委托日志必须分包选择', 'MIXED_BACKUP_SCOPE');
  }
  if (cases.length + unassigned.length === 0) fail('备份范围不能为空', 'EMPTY_BACKUP_SCOPE');
  return { caseIds: cases, unassignedLogIds: unassigned };
}

function requirePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) {
    fail('恢复凭据长度须为 12–1024 个字符', 'INVALID_RECOVERY_CREDENTIAL');
  }
  return password;
}

function isoTime(value: unknown, field: string): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    fail(`${field} 时间无效`, 'INVALID_SNAPSHOT');
  }
  return new Date(value).toISOString();
}

function logDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('日志日期无效', 'INVALID_LOG_VERSION');
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (parsed.toISOString().slice(0, 10) !== value) fail('日志日期无效', 'INVALID_LOG_VERSION');
  return value;
}

function normalizeSourceRef(value: BackupSourceReference): BackupSourceReference {
  if (!value || typeof value !== 'object') fail('来源引用缺失', 'INVALID_SOURCE_REFERENCE');
  const ref: BackupSourceReference = {
    kind: normalizeId(value.kind, 'sourceRef.kind'),
    id: normalizeId(value.id, 'sourceRef.id')
  };
  for (const key of ['operationId', 'eventId', 'parentId'] as const) {
    const item = value[key];
    if (item !== undefined && item !== null) ref[key] = normalizeId(item, `sourceRef.${key}`);
    else if (item === null) ref[key] = null;
  }
  return ref;
}

function limitsWithDefaults(overrides?: Partial<LogBackupLimits>): LogBackupLimits {
  const result = { ...DEFAULT_LIMITS, ...overrides };
  for (const [key, value] of Object.entries(result)) {
    if (!Number.isSafeInteger(value) || value <= 0) fail(`展开限制 ${key} 无效`, 'INVALID_LIMIT');
  }
  if (result.maxManifestBytes > result.maxExpandedBytes || result.maxVersionBytes > result.maxExpandedBytes) {
    fail('展开限制互相矛盾', 'INVALID_LIMIT');
  }
  return result;
}

function pathWithin(target: string, root: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function findRepositoryRoot(start: string): string | null {
  let current = path.resolve(start);
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function defaultForbiddenRoots(options: LogBackupSafetyOptions): string[] {
  const roots = [
    ...(options.repositoryRoots || []),
    ...(options.caseStorageRoots || []),
    ...(options.sharedRoots || []),
    process.env.CASE_STORAGE_ROOT || '',
    path.join(os.homedir(), 'LitigationHarnessData'),
    ...(process.platform === 'darwin' ? ['/Volumes'] : [])
  ].filter(Boolean);
  const moduleRepo = findRepositoryRoot(path.dirname(fileURLToPath(import.meta.url)));
  const cwdRepo = findRepositoryRoot(process.cwd());
  if (moduleRepo) roots.push(moduleRepo);
  if (cwdRepo) roots.push(cwdRepo);
  return roots;
}

function isAllowedSystemAlias(component: string): boolean {
  return process.platform === 'darwin' && ['/var', '/tmp', '/etc'].includes(component);
}

function assertNoLinkComponents(target: string): void {
  const resolved = path.resolve(target);
  const parsed = path.parse(resolved);
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) fail('批准路径不存在', 'DESTINATION_NOT_FOUND');
    if (stat.isSymbolicLink() && !isAllowedSystemAlias(current)) {
      fail('路径中的符号链接或目录联接不受支持', 'SYMLINK_REJECTED');
    }
  }
}

function assertOutsideForbidden(target: string, options: LogBackupSafetyOptions): void {
  const normalized = normalizeSyncPathNFC(target);
  const nutstore = isInsideNutstoreSyncRoot(normalized, { roots: options.nutstoreRoots });
  if (nutstore.inside) fail('日志备份不得写入坚果云同步目录', 'NUTSTORE_DESTINATION_REJECTED');
  let real = normalized;
  try { real = normalizeSyncPathNFC(fs.realpathSync.native(normalized)); } catch { /* 不存在时仍做词法校验 */ }
  for (const item of defaultForbiddenRoots(options)) {
    const root = normalizeSyncPathNFC(item);
    let realRoot = root;
    try { realRoot = normalizeSyncPathNFC(fs.realpathSync.native(root)); } catch { /* 保留词法根 */ }
    if ([root, realRoot].some(forbidden => pathWithin(normalized, forbidden) || pathWithin(real, forbidden))) {
      fail('目标不得位于代码仓库、案卷或共享卷', 'FORBIDDEN_DESTINATION');
    }
  }
}

export function validateLogBackupDestination(
  destination: ApprovedBackupDestination,
  options: LogBackupSafetyOptions = {}
): string {
  if (!destination || destination.approved !== true) fail('目标目录未获明确批准', 'DESTINATION_NOT_APPROVED');
  normalizeId(destination.destinationId, 'destinationId');
  if (typeof destination.directory !== 'string' || !path.isAbsolute(destination.directory)) {
    fail('目标目录必须是明确的绝对路径', 'INVALID_DESTINATION');
  }
  assertNoLinkComponents(destination.directory);
  const stat = fs.lstatSync(destination.directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('目标不是普通私有目录', 'INVALID_DESTINATION');
  assertOutsideForbidden(destination.directory, options);
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    fail('目标目录权限必须禁止同组及其他用户访问', 'UNSAFE_DESTINATION_PERMISSIONS');
  }
  const real = normalizeSyncPathNFC(fs.realpathSync.native(destination.directory));
  assertOutsideForbidden(real, options);
  return real;
}

export function validateSelectedFile(filePath: string, options: LogBackupSafetyOptions): string {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) fail('验包文件必须是受控绝对路径', 'INVALID_BACKUP_FILE');
  assertNoLinkComponents(filePath);
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('验包对象不是普通文件', 'INVALID_BACKUP_FILE');
  assertOutsideForbidden(filePath, options);
  const real = normalizeSyncPathNFC(fs.realpathSync.native(filePath));
  assertOutsideForbidden(real, options);
  return real;
}

function readRegularFile(filePath: string, maxBytes: number): Buffer {
  const before = fs.lstatSync(filePath);
  if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes) {
    fail('备份文件过大或不是普通文件', 'INVALID_BACKUP_FILE');
  }
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const now = fs.fstatSync(fd);
    if (now.dev !== before.dev || now.ino !== before.ino || now.size !== before.size) {
      fail('备份文件在读取期间发生变化', 'BACKUP_CHANGED_DURING_READ');
    }
    const data = fs.readFileSync(fd);
    if (data.length !== now.size) fail('备份文件读取长度不一致', 'TRUNCATED_BACKUP');
    return data;
  } finally {
    fs.closeSync(fd);
  }
}

function deriveKey(password: string, kdf: KdfParameters): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(kdf.salt, 'base64'), kdf.keyLength, {
      N: kdf.N, r: kdf.r, p: kdf.p, maxmem: kdf.maxmem
    }, (error, key) => {
      if (error) reject(new LogBackupError('恢复凭据派生失败', 'KDF_FAILED'));
      else resolve(key);
    });
  });
}

function validateKdf(value: unknown): KdfParameters {
  const kdf = value as KdfParameters;
  if (!kdf || kdf.name !== 'scrypt' || typeof kdf.salt !== 'string') fail('未知密码 KDF', 'UNKNOWN_BACKUP_FORMAT');
  let salt: Buffer;
  try { salt = Buffer.from(kdf.salt, 'base64'); } catch { fail('KDF salt 无效', 'INVALID_BACKUP_FORMAT'); }
  if (salt.length < 16 || salt.length > 64 || salt.toString('base64') !== kdf.salt) {
    fail('KDF salt 无效', 'INVALID_BACKUP_FORMAT');
  }
  if (!Number.isSafeInteger(kdf.N) || kdf.N < 16384 || kdf.N > 1048576 || (kdf.N & (kdf.N - 1)) !== 0 ||
      !Number.isSafeInteger(kdf.r) || kdf.r < 1 || kdf.r > 32 ||
      !Number.isSafeInteger(kdf.p) || kdf.p < 1 || kdf.p > 16 ||
      kdf.keyLength !== 32 || !Number.isSafeInteger(kdf.maxmem) ||
      kdf.maxmem < 128 * kdf.N * kdf.r || kdf.maxmem > 2 * 1024 * 1024 * 1024) {
    fail('KDF 参数超出受控范围', 'INVALID_BACKUP_FORMAT');
  }
  return { name: 'scrypt', salt: kdf.salt, N: kdf.N, r: kdf.r, p: kdf.p, keyLength: 32, maxmem: kdf.maxmem };
}

function makeKdf(): KdfParameters {
  return { name: 'scrypt', salt: randomBytes(16).toString('base64'), ...DEFAULT_KDF };
}

function credentialVerifier(key: Buffer, fingerprint: string): string {
  return createHmac('sha256', key).update(`litigation-log-backup-idempotency\0${fingerprint}`).digest('base64');
}

function assertCredential(record: LogBackupJobRecord, password: string): Promise<void> {
  return deriveKey(password, record.credentialCheck.kdf).then(key => {
    const actual = Buffer.from(credentialVerifier(key, record.fingerprint), 'base64');
    const expected = Buffer.from(record.credentialCheck.verifier, 'base64');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      fail('operationId 对应的恢复凭据不同', 'IDEMPOTENCY_MISMATCH', 409);
    }
  });
}

function safeText(value: unknown, field: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > maxLength || (!allowEmpty && value.length === 0) || value.includes('\0')) {
    fail(`${field} 无效`, 'INVALID_SNAPSHOT');
  }
  return value;
}

function normalizeTeamIdentity(value: TeamBackupSnapshotIdentity | null, source: LogBackupSource): TeamBackupSnapshotIdentity | null {
  if (source === 'private') {
    if (value !== null) fail('私有快照不得携带团队身份', 'SNAPSHOT_SOURCE_MISMATCH');
    return null;
  }
  if (!value || typeof value !== 'object') fail('团队快照缺少 workspace/epoch/authzVersion/H', 'TEAM_SNAPSHOT_REQUIRED');
  if (!Number.isSafeInteger(value.epoch) || value.epoch < 0 ||
      !Number.isSafeInteger(value.authzVersion) || value.authzVersion < 0 ||
      !Number.isSafeInteger(value.H) || value.H < 0) {
    fail('团队代次、授权版本或 H 无效', 'INVALID_TEAM_SNAPSHOT');
  }
  return {
    workspaceId: normalizeId(value.workspaceId, 'workspaceId'),
    epoch: value.epoch,
    authzVersion: value.authzVersion,
    H: value.H
  };
}

function normalizeExclusions(input: LogBackupExclusionInput[] | undefined): {
  visible: LogBackupManifest['exclusions'];
  byKind: Record<LogBackupExclusionKind, number>;
} {
  const byKind = Object.fromEntries(EXCLUSION_KINDS.map(kind => [kind, 0])) as Record<LogBackupExclusionKind, number>;
  const visible: LogBackupManifest['exclusions'] = [];
  for (const item of input || []) {
    if (!item || !EXCLUSION_KINDS.includes(item.kind)) fail('排除类别未知', 'INVALID_EXCLUSION');
    byKind[item.kind]++;
    // 凭据永远不携带标识或说明；其他项也只有明确可见时才进入清单。
    if (item.visible && item.kind !== 'credential') {
      const exclusion: { kind: LogBackupExclusionKind; id?: string; reason?: string } = { kind: item.kind };
      if (item.id !== undefined) exclusion.id = normalizeId(item.id, 'exclusion.id');
      if (item.reason !== undefined) exclusion.reason = safeText(item.reason, 'exclusion.reason', 500, true);
      visible.push(exclusion);
    }
  }
  return { visible, byKind };
}

function fullVersionForHash(logId: string, caseId: string | null, version: LogBackupVersionInput): Record<string, unknown> {
  return {
    logId, caseId, revision: version.revision, date: version.date, deleted: version.deleted,
    content: version.content, author: version.author, operator: version.operator,
    createdAt: version.createdAt, reason: version.reason ?? null,
    sourceRef: version.sourceRef, sequence: version.sequence ?? null
  };
}

function scopeDigest(source: LogBackupSource, subjectId: string, scope: LogBackupScope): string {
  return sha256(canonical({ source, subjectId, caseIds: scope.caseIds, unassignedLogIds: scope.unassignedLogIds }));
}

function reuseDigest(manifest: Pick<LogBackupManifest,
  'source' | 'subjectId' | 'caseIds' | 'unassignedLogIds' | 'team' | 'versionListDigest'>): string {
  return sha256(canonical({
    source: manifest.source,
    subjectId: manifest.subjectId,
    caseIds: manifest.caseIds,
    unassignedLogIds: manifest.unassignedLogIds,
    workspaceId: manifest.team?.workspaceId ?? null,
    epoch: manifest.team?.epoch ?? null,
    authzVersion: manifest.team?.authzVersion ?? null,
    versionListDigest: manifest.versionListDigest
  }));
}

function prepareBackup(
  snapshot: LogBackupSnapshot,
  request: LogBackupSnapshotRequest,
  backupId: string,
  requestFingerprint: string,
  generatedAt: string,
  limits: LogBackupLimits
): PreparedBackup {
  if (!snapshot || snapshot.complete !== true || snapshot.source !== request.source || snapshot.subjectId !== request.subjectId) {
    fail('快照来源、主体或完整性不符', 'SNAPSHOT_MISMATCH');
  }
  const scope = normalizeScope(snapshot.scope?.caseIds, snapshot.scope?.unassignedLogIds);
  if (canonical(scope) !== canonical(request.scope)) fail('快照范围与固定请求不符', 'SNAPSHOT_SCOPE_CHANGED', 409);
  const snapshotId = normalizeId(snapshot.snapshotId, 'snapshotId');
  const snapshotAt = isoTime(snapshot.snapshotAt, 'snapshotAt');
  const team = normalizeTeamIdentity(snapshot.team, snapshot.source);
  if (snapshot.source === 'team' && !team) fail('团队快照元数据缺失', 'TEAM_SNAPSHOT_REQUIRED');

  const logs = [...(snapshot.logs || [])].sort((a, b) => String(a.logId).localeCompare(String(b.logId)));
  const manifestLogs: LogBackupManifestLog[] = [];
  const files: Record<string, Uint8Array> = {};
  const seenLogs = new Set<string>();
  const seenContentFiles = new Set<string>();
  const selectedUnassigned = new Set(scope.unassignedLogIds);
  const foundUnassigned = new Set<string>();
  let versionCount = 0;
  let deletedVersionCount = 0;
  let deletedLogCount = 0;

  for (let logIndex = 0; logIndex < logs.length; logIndex++) {
    const input = logs[logIndex];
    const logId = normalizeId(input?.logId, 'logId');
    if (seenLogs.has(logId)) fail('固定快照含重复日志', 'DUPLICATE_LOG');
    seenLogs.add(logId);
    const caseId = input.caseId === null ? null : normalizeId(input.caseId, 'caseId');
    if (caseId === null) {
      if (!selectedUnassigned.has(logId)) fail('未委托日志未被逐项选择', 'UNASSIGNED_OUT_OF_SCOPE');
      foundUnassigned.add(logId);
    } else if (!scope.caseIds.includes(caseId)) {
      fail('日志案件超出明确备份范围', 'CASE_OUT_OF_SCOPE');
    }
    if (!Array.isArray(input.versions) || input.versions.length === 0) {
      fail('正式日志缺少完整版本链', 'INCOMPLETE_VERSION_CHAIN');
    }
    const versions = [...input.versions].sort((a, b) => a.revision - b.revision);
    const manifestVersions: LogBackupManifestVersion[] = [];
    const hashVersions: Record<string, unknown>[] = [];
    for (let index = 0; index < versions.length; index++) {
      const raw = versions[index];
      if (!Number.isSafeInteger(raw.revision) || raw.revision !== index + 1) {
        fail('版本必须从 1 连续递增且不得重复', 'INCOMPLETE_VERSION_CHAIN');
      }
      if (raw.deleted === true ? raw.content !== null : typeof raw.content !== 'string') {
        fail('删除标记与正文状态不符', 'INVALID_DELETE_MARKER');
      }
      const contentBytes = raw.content === null ? 0 : Buffer.byteLength(raw.content, 'utf8');
      if (contentBytes > limits.maxVersionBytes) fail('单版正文超过备份上限', 'VERSION_TOO_LARGE', 413);
      const sequence = snapshot.source === 'team' ? raw.sequence : null;
      if (snapshot.source === 'team') {
        if (!Number.isSafeInteger(sequence) || (sequence as number) < 1 || (sequence as number) > (team as TeamBackupSnapshotIdentity).H) {
          fail('团队版本超出固定 H 或缺少事务序号', 'VERSION_OUTSIDE_H');
        }
      } else if (raw.sequence !== undefined && raw.sequence !== null) {
        fail('私有版本不得携带团队事务序号', 'SNAPSHOT_SOURCE_MISMATCH');
      }
      const version: LogBackupVersionInput = {
        revision: raw.revision,
        date: logDate(raw.date),
        deleted: raw.deleted,
        content: raw.content,
        author: safeText(raw.author, 'author', 1024),
        operator: safeText(raw.operator, 'operator', 1024),
        createdAt: isoTime(raw.createdAt, 'version.createdAt'),
        reason: raw.reason === undefined || raw.reason === null ? null : safeText(raw.reason, 'reason', 4000, true),
        sourceRef: normalizeSourceRef(raw.sourceRef),
        sequence
      };
      const fullHashValue = fullVersionForHash(logId, caseId, version);
      const versionSha256 = sha256(canonical(fullHashValue));
      const contentFile = `content/${String(logIndex + 1).padStart(6, '0')}/${version.revision}.json`;
      if (seenContentFiles.has(contentFile)) fail('备份内容路径重复', 'DUPLICATE_ARCHIVE_ENTRY');
      seenContentFiles.add(contentFile);
      const bodyBytes = strToU8(JSON.stringify(fullHashValue));
      if (bodyBytes.length > limits.maxVersionBytes + 64 * 1024) fail('版本条目超过展开上限', 'VERSION_TOO_LARGE', 413);
      files[contentFile] = bodyBytes;
      manifestVersions.push({
        revision: version.revision,
        date: version.date,
        deleted: version.deleted,
        author: version.author,
        operator: version.operator,
        createdAt: version.createdAt,
        reason: version.reason ?? null,
        sourceRef: version.sourceRef,
        sequence: version.sequence ?? null,
        contentFile,
        contentBytes,
        contentSha256: version.content === null ? null : sha256(version.content),
        versionSha256
      });
      hashVersions.push(fullHashValue);
      versionCount++;
      if (version.deleted) deletedVersionCount++;
    }
    const tip = versions[versions.length - 1];
    if (tip.deleted) deletedLogCount++;
    const sourceRef = normalizeSourceRef(input.sourceRef);
    const logSha256 = sha256(canonical({ logId, caseId, sourceRef, versions: hashVersions }));
    manifestLogs.push({
      logId, caseId, sourceRef, currentRevision: tip.revision, deleted: tip.deleted,
      logSha256, versions: manifestVersions
    });
  }
  if (scope.unassignedLogIds.some(logId => !foundUnassigned.has(logId))) {
    fail('固定清单中的未委托日志缺失，拒绝生成不完整备份', 'FIXED_SNAPSHOT_ITEM_MISSING');
  }
  if (manifestLogs.length === 0) fail('没有具备完整授权的正式日志，拒绝生成空包', 'EMPTY_BACKUP');

  const exclusions = normalizeExclusions(snapshot.exclusions);
  const versionListDigest = sha256(canonical(manifestLogs.map(log => ({
    logId: log.logId, versions: log.versions.map(version => version.versionSha256)
  }))));
  const counts: LogBackupCounts = {
    caseCount: scope.caseIds.length,
    unassignedLogCount: scope.unassignedLogIds.length,
    logCount: manifestLogs.length,
    activeLogCount: manifestLogs.length - deletedLogCount,
    deletedLogCount,
    versionCount,
    deletedVersionCount,
    excludedCount: Object.values(exclusions.byKind).reduce((sum, count) => sum + count, 0)
  };
  const manifestBase = {
    format: LOG_BACKUP_FORMAT,
    formatVersion: LOG_BACKUP_FORMAT_VERSION,
    backupId,
    source: snapshot.source,
    subjectId: request.subjectId,
    caseIds: scope.caseIds,
    unassignedLogIds: scope.unassignedLogIds,
    snapshotId,
    snapshotAt,
    generatedAt,
    team,
    logs: manifestLogs,
    exclusions: exclusions.visible,
    excludedByKind: exclusions.byKind,
    counts,
    scopeDigest: scopeDigest(snapshot.source, request.subjectId, scope),
    versionListDigest,
    requestFingerprint
  } satisfies Omit<LogBackupManifest, 'reuseKey'>;
  const manifest: LogBackupManifest = { ...manifestBase, reuseKey: reuseDigest(manifestBase) };
  const manifestBytes = strToU8(JSON.stringify(manifest, null, 2));
  if (manifestBytes.length > limits.maxManifestBytes) fail('备份 manifest 超过上限', 'MANIFEST_TOO_LARGE', 413);
  files[MANIFEST_NAME] = manifestBytes;
  const expandedBytes = Object.values(files).reduce((sum, bytes) => sum + bytes.length, 0);
  if (expandedBytes > limits.maxExpandedBytes || Object.keys(files).length > limits.maxEntries) {
    fail('备份展开大小或条目数超过上限', 'BACKUP_EXPANDED_LIMIT', 413);
  }
  const zipBytes = Buffer.from(zipSync(files, { level: 6 }));
  if (zipBytes.length + 4096 > limits.maxContainerBytes) fail('备份文件超过容量上限', 'BACKUP_TOO_LARGE', 413);
  return { manifest, zipBytes };
}

function headerAad(headerBytes: Buffer): Buffer {
  const prefix = Buffer.allocUnsafe(CONTAINER_MAGIC.length + 4);
  CONTAINER_MAGIC.copy(prefix, 0);
  prefix.writeUInt32BE(headerBytes.length, CONTAINER_MAGIC.length);
  return Buffer.concat([prefix, headerBytes]);
}

function encodeContainer(
  zipBytes: Buffer,
  backupId: string,
  kdf: KdfParameters,
  key: Buffer,
  maxContainerBytes: number
): Buffer {
  const nonce = randomBytes(12);
  const baseHeader: ContainerHeader = {
    format: LOG_BACKUP_FORMAT,
    formatVersion: LOG_BACKUP_FORMAT_VERSION,
    backupId,
    kdf,
    cipher: { name: 'aes-256-gcm', nonce: nonce.toString('base64'), tagBytes: 16 },
    payload: { encoding: 'zip', plaintextBytes: zipBytes.length, plaintextSha256: sha256(zipBytes) }
  };
  const headerBytes = Buffer.from(JSON.stringify(baseHeader), 'utf8');
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(headerAad(headerBytes), { plaintextLength: zipBytes.length });
  const encrypted = Buffer.concat([cipher.update(zipBytes), cipher.final()]);
  const tag = cipher.getAuthTag();
  const prefix = Buffer.allocUnsafe(CONTAINER_MAGIC.length + 4);
  CONTAINER_MAGIC.copy(prefix, 0);
  prefix.writeUInt32BE(headerBytes.length, CONTAINER_MAGIC.length);
  const result = Buffer.concat([prefix, headerBytes, encrypted, tag]);
  if (result.length > maxContainerBytes) fail('加密备份超过容量上限', 'BACKUP_TOO_LARGE', 413);
  return result;
}

function parseContainer(data: Buffer): { header: ContainerHeader; headerBytes: Buffer; encrypted: Buffer; tag: Buffer } {
  if (data.length < CONTAINER_MAGIC.length + 4 + 16 || !data.subarray(0, CONTAINER_MAGIC.length).equals(CONTAINER_MAGIC)) {
    fail('未知日志备份容器格式', 'UNKNOWN_BACKUP_FORMAT');
  }
  const headerLength = data.readUInt32BE(CONTAINER_MAGIC.length);
  const headerStart = CONTAINER_MAGIC.length + 4;
  const payloadStart = headerStart + headerLength;
  if (headerLength < 32 || headerLength > 16384 || payloadStart + 16 > data.length) {
    fail('备份头损坏或文件被截断', 'TRUNCATED_BACKUP');
  }
  const headerBytes = data.subarray(headerStart, payloadStart);
  let header: ContainerHeader;
  try { header = JSON.parse(headerBytes.toString('utf8')) as ContainerHeader; }
  catch { fail('备份头 JSON 无效', 'INVALID_BACKUP_FORMAT'); }
  if (!header || header.format !== LOG_BACKUP_FORMAT || header.formatVersion !== LOG_BACKUP_FORMAT_VERSION ||
      normalizeId(header.backupId, 'backupId') !== header.backupId ||
      header.cipher?.name !== 'aes-256-gcm' || header.cipher.tagBytes !== 16 ||
      header.payload?.encoding !== 'zip' ||
      !Number.isSafeInteger(header.payload.plaintextBytes) || header.payload.plaintextBytes < 0 ||
      !SHA256_RE.test(header.payload.plaintextSha256)) {
    fail('备份版本、算法或摘要格式不受支持', 'UNKNOWN_BACKUP_FORMAT');
  }
  validateKdf(header.kdf);
  const nonce = Buffer.from(header.cipher.nonce, 'base64');
  if (nonce.length !== 12 || nonce.toString('base64') !== header.cipher.nonce) {
    fail('AES-GCM nonce 无效', 'INVALID_BACKUP_FORMAT');
  }
  const encrypted = data.subarray(payloadStart, data.length - 16);
  const tag = data.subarray(data.length - 16);
  if (encrypted.length !== header.payload.plaintextBytes) {
    fail('备份密文长度不符或文件被截断', 'TRUNCATED_BACKUP');
  }
  return { header, headerBytes, encrypted, tag };
}

async function decryptContainer(data: Buffer, password: string, limits: LogBackupLimits): Promise<{
  header: ContainerHeader;
  zipBytes: Buffer;
}> {
  const parsed = parseContainer(data);
  if (parsed.header.payload.plaintextBytes > limits.maxContainerBytes) {
    fail('备份展开前大小超过上限', 'BACKUP_TOO_LARGE', 413);
  }
  const key = await deriveKey(requirePassword(password), validateKdf(parsed.header.kdf));
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.header.cipher.nonce, 'base64'));
    decipher.setAAD(headerAad(Buffer.from(parsed.headerBytes)), { plaintextLength: parsed.encrypted.length });
    decipher.setAuthTag(parsed.tag);
    const zipBytes = Buffer.concat([decipher.update(parsed.encrypted), decipher.final()]);
    if (zipBytes.length !== parsed.header.payload.plaintextBytes ||
        zipBytes.length !== parsed.encrypted.length || sha256(zipBytes) !== parsed.header.payload.plaintextSha256) {
      fail('备份明文长度或摘要不符', 'BACKUP_AUTHENTICATION_FAILED');
    }
    return { header: parsed.header, zipBytes };
  } catch (error) {
    if (error instanceof LogBackupError) throw error;
    fail('备份解密或认证失败（凭据错误、篡改或截断）', 'BACKUP_AUTHENTICATION_FAILED');
  }
}

function safeArchivePath(name: string): string[] {
  if (!name || name.length > 512 || name.includes('\\') || name.includes('\0') || name.startsWith('/') ||
      /^[a-z]:/i.test(name) || name !== name.normalize('NFC')) {
    fail('ZIP 条目包含越界或非 NFC 路径', 'UNSAFE_ARCHIVE_PATH');
  }
  const segments = name.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) {
    fail('ZIP 条目包含越界路径', 'UNSAFE_ARCHIVE_PATH');
  }
  return segments;
}

function extractZipInEmptyDirectory(
  zipBytes: Buffer,
  isolationRoot: string,
  limits: LogBackupLimits
): { files: Map<string, Buffer>; expandedBytes: number } {
  const root = path.resolve(isolationRoot);
  assertNoLinkComponents(root);
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail('隔离验包根目录无效', 'INVALID_ISOLATION_ROOT');
  const quarantine = fs.mkdtempSync(path.join(root, '.log-backup-verify-'));
  try {
    if (fs.readdirSync(quarantine).length !== 0) fail('隔离验包目录不是空白目录', 'NONEMPTY_ISOLATION_DIRECTORY');
    fs.chmodSync(quarantine, 0o700);
    const files = new Map<string, Buffer>();
    const collisionNames = new Set<string>();
    let expandedBytes = 0;
    let streamError: Error | null = null;
    const reader = new Unzip(file => {
      try {
        if (files.size >= limits.maxEntries) fail('ZIP 条目数超过上限', 'BACKUP_ENTRY_LIMIT', 413);
        const segments = safeArchivePath(file.name);
        const collisionName = file.name.normalize('NFC').toLocaleLowerCase('en-US');
        if (collisionNames.has(collisionName)) fail('ZIP 含重复或大小写冲突条目', 'DUPLICATE_ARCHIVE_ENTRY');
        collisionNames.add(collisionName);
        if (file.originalSize !== undefined && file.originalSize > limits.maxExpandedBytes) {
          fail('ZIP 声明展开大小超过上限', 'BACKUP_EXPANDED_LIMIT', 413);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        file.ondata = (error, chunk, final) => {
          if (streamError) return;
          if (error) { streamError = error; return; }
          size += chunk.length;
          expandedBytes += chunk.length;
          if (size > limits.maxExpandedBytes || expandedBytes > limits.maxExpandedBytes) {
            streamError = new LogBackupError('ZIP 实际展开大小超过上限', 'BACKUP_EXPANDED_LIMIT', 413);
            return;
          }
          chunks.push(Buffer.from(chunk));
          if (final && !streamError) {
            if (file.originalSize !== undefined && file.originalSize !== size) {
              streamError = new LogBackupError('ZIP 条目展开大小与目录不符', 'INVALID_ZIP');
              return;
            }
            const target = path.join(quarantine, ...segments);
            if (!pathWithin(target, quarantine)) {
              streamError = new LogBackupError('ZIP 条目越出隔离目录', 'UNSAFE_ARCHIVE_PATH');
              return;
            }
            fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
            fs.writeFileSync(target, Buffer.concat(chunks), { flag: 'wx', mode: 0o600 });
            files.set(file.name, Buffer.concat(chunks));
          }
        };
        file.start();
      } catch (error) {
        streamError = error as Error;
      }
    });
    reader.register(UnzipInflate);
    reader.push(zipBytes, true);
    if (streamError) throw streamError;
    if (files.size === 0) fail('ZIP 为空或格式未知', 'UNKNOWN_BACKUP_FORMAT');
    return { files, expandedBytes };
  } catch (error) {
    if (error instanceof LogBackupError) throw error;
    fail('ZIP 损坏、截断或格式不受支持', 'INVALID_ZIP');
  } finally {
    fs.rmSync(quarantine, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  }
}

function parseJsonObject(bytes: Buffer, label: string): Record<string, unknown> {
  try {
    const value = JSON.parse(strFromU8(bytes)) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} 必须是对象`, 'INVALID_MANIFEST');
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof LogBackupError) throw error;
    fail(`${label} JSON 无效`, 'INVALID_MANIFEST');
  }
}

function exactKeys(value: Record<string, unknown>, expected: string[], label: string): void {
  const actual = Object.keys(value).sort();
  if (canonical(actual) !== canonical([...expected].sort())) fail(`${label} 含未知或缺失字段`, 'UNKNOWN_BACKUP_FORMAT');
}

function normalizeStoredSourceRef(value: unknown): BackupSourceReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('manifest 来源引用无效', 'INVALID_MANIFEST');
  return normalizeSourceRef(value as BackupSourceReference);
}

function verifyManifestAndFiles(
  rawManifest: Record<string, unknown>,
  manifestBytes: Buffer,
  files: Map<string, Buffer>,
  containerBackupId: string,
  limits: LogBackupLimits
): { manifest: LogBackupManifest; logs: VerifiedBackupLog[] } {
  if (rawManifest.format !== LOG_BACKUP_FORMAT || rawManifest.formatVersion !== LOG_BACKUP_FORMAT_VERSION) {
    fail('manifest 格式版本未知', 'UNKNOWN_BACKUP_FORMAT');
  }
  const backupId = normalizeId(rawManifest.backupId, 'backupId');
  if (backupId !== containerBackupId) fail('容器与 manifest 的 backupId 不一致', 'BACKUP_ID_MISMATCH');
  const source = rawManifest.source;
  if (source !== 'private' && source !== 'team') fail('manifest 来源未知', 'UNKNOWN_BACKUP_FORMAT');
  const subjectId = normalizeId(rawManifest.subjectId, 'subjectId');
  const caseIds = Array.isArray(rawManifest.caseIds) ? rawManifest.caseIds as string[] : [];
  const unassignedLogIds = Array.isArray(rawManifest.unassignedLogIds) ? rawManifest.unassignedLogIds as string[] : [];
  const scope = normalizeScope(caseIds, unassignedLogIds);
  if (canonical(scope.caseIds) !== canonical(caseIds) || canonical(scope.unassignedLogIds) !== canonical(unassignedLogIds)) {
    fail('manifest 范围未排序、含重复项或非法 ID', 'INVALID_MANIFEST');
  }
  const team = normalizeTeamIdentity(rawManifest.team as TeamBackupSnapshotIdentity | null, source);
  const snapshotId = normalizeId(rawManifest.snapshotId, 'snapshotId');
  const snapshotAt = isoTime(rawManifest.snapshotAt, 'snapshotAt');
  const generatedAt = isoTime(rawManifest.generatedAt, 'generatedAt');
  if (!SHA256_RE.test(String(rawManifest.scopeDigest)) || !SHA256_RE.test(String(rawManifest.versionListDigest)) ||
      !SHA256_RE.test(String(rawManifest.reuseKey)) || !SHA256_RE.test(String(rawManifest.requestFingerprint))) {
    fail('manifest 摘要格式无效', 'INVALID_MANIFEST');
  }
  if (!Array.isArray(rawManifest.logs) || rawManifest.logs.length === 0) fail('备份 manifest 无合格日志', 'EMPTY_BACKUP');
  const expectedFiles = new Set<string>([MANIFEST_NAME]);
  const seenLogs = new Set<string>();
  const foundUnassigned = new Set<string>();
  const verifiedLogs: VerifiedBackupLog[] = [];
  const manifestLogs: LogBackupManifestLog[] = [];
  let versionCount = 0;
  let deletedVersionCount = 0;
  let deletedLogCount = 0;

  for (let logIndex = 0; logIndex < rawManifest.logs.length; logIndex++) {
    const rawLog = rawManifest.logs[logIndex] as LogBackupManifestLog;
    if (!rawLog || typeof rawLog !== 'object') fail('manifest 日志项无效', 'INVALID_MANIFEST');
    const logId = normalizeId(rawLog.logId, 'logId');
    if (seenLogs.has(logId)) fail('manifest 含重复日志', 'DUPLICATE_LOG');
    seenLogs.add(logId);
    const caseId = rawLog.caseId === null ? null : normalizeId(rawLog.caseId, 'caseId');
    if (caseId === null) {
      if (!scope.unassignedLogIds.includes(logId)) fail('manifest 未委托日志越界', 'UNASSIGNED_OUT_OF_SCOPE');
      foundUnassigned.add(logId);
    } else if (!scope.caseIds.includes(caseId)) fail('manifest 案件日志越界', 'CASE_OUT_OF_SCOPE');
    if (!Array.isArray(rawLog.versions) || rawLog.versions.length === 0) fail('manifest 版本链缺失', 'INCOMPLETE_VERSION_CHAIN');
    const sourceRef = normalizeStoredSourceRef(rawLog.sourceRef);
    const fullVersions: VerifiedBackupVersion[] = [];
    const hashVersions: Record<string, unknown>[] = [];
    const manifestVersions: LogBackupManifestVersion[] = [];
    for (let versionIndex = 0; versionIndex < rawLog.versions.length; versionIndex++) {
      const item = rawLog.versions[versionIndex];
      if (!item || !Number.isSafeInteger(item.revision) || item.revision !== versionIndex + 1) {
        fail('manifest 版本重复、缺链或顺序异常', 'INCOMPLETE_VERSION_CHAIN');
      }
      const contentFile = `content/${String(logIndex + 1).padStart(6, '0')}/${item.revision}.json`;
      if (item.contentFile !== contentFile || expectedFiles.has(contentFile)) {
        fail('manifest 内容路径异常或重复', 'UNSAFE_ARCHIVE_PATH');
      }
      expectedFiles.add(contentFile);
      const bodyBytes = files.get(contentFile);
      if (!bodyBytes) fail('版本正文条目缺失', 'MISSING_VERSION_CONTENT');
      if (bodyBytes.length > limits.maxVersionBytes + 64 * 1024) fail('版本正文条目过大', 'VERSION_TOO_LARGE', 413);
      const body = parseJsonObject(bodyBytes, '版本正文');
      exactKeys(body, [
        'logId', 'caseId', 'revision', 'date', 'deleted', 'content', 'author', 'operator',
        'createdAt', 'reason', 'sourceRef', 'sequence'
      ], '版本正文');
      if (normalizeId(body.logId, 'logId') !== logId ||
          (body.caseId === null ? null : normalizeId(body.caseId, 'caseId')) !== caseId) {
        fail('版本正文归属与 manifest 不符', 'VERSION_OWNER_MISMATCH');
      }
      const deleted = body.deleted;
      if (typeof deleted !== 'boolean' || (deleted ? body.content !== null : typeof body.content !== 'string')) {
        fail('版本删除标记或正文无效', 'INVALID_DELETE_MARKER');
      }
      const sequence = source === 'team' ? body.sequence : null;
      if (source === 'team') {
        if (!Number.isSafeInteger(sequence) || (sequence as number) < 1 || (sequence as number) > (team as TeamBackupSnapshotIdentity).H) {
          fail('版本序号超出 manifest 固定 H', 'VERSION_OUTSIDE_H');
        }
      } else if (body.sequence !== null) fail('私有包含团队序号', 'SNAPSHOT_SOURCE_MISMATCH');
      const normalized: LogBackupVersionInput = {
        revision: body.revision as number,
        date: logDate(body.date),
        deleted,
        content: body.content as string | null,
        author: safeText(body.author, 'author', 1024),
        operator: safeText(body.operator, 'operator', 1024),
        createdAt: isoTime(body.createdAt, 'version.createdAt'),
        reason: body.reason === null ? null : safeText(body.reason, 'reason', 4000, true),
        sourceRef: normalizeStoredSourceRef(body.sourceRef),
        sequence: sequence as number | null
      };
      if (normalized.revision !== item.revision || normalized.content !== null &&
          Buffer.byteLength(normalized.content, 'utf8') > limits.maxVersionBytes) {
        fail('版本号或正文大小无效', 'INVALID_LOG_VERSION');
      }
      const fullHashValue = fullVersionForHash(logId, caseId, normalized);
      const versionSha256 = sha256(canonical(fullHashValue));
      const contentBytes = normalized.content === null ? 0 : Buffer.byteLength(normalized.content, 'utf8');
      const contentSha256 = normalized.content === null ? null : sha256(normalized.content);
      if (item.versionSha256 !== versionSha256 || item.contentSha256 !== contentSha256 ||
          item.contentBytes !== contentBytes || item.date !== normalized.date || item.deleted !== normalized.deleted ||
          item.author !== normalized.author || item.operator !== normalized.operator ||
          item.createdAt !== normalized.createdAt || (item.reason ?? null) !== normalized.reason ||
          canonical(item.sourceRef) !== canonical(normalized.sourceRef) || (item.sequence ?? null) !== normalized.sequence) {
        fail('逐项 SHA-256 或版本元数据不匹配', 'VERSION_DIGEST_MISMATCH');
      }
      const verifiedVersion: VerifiedBackupVersion = {
        ...normalized,
        reason: normalized.reason ?? null,
        sequence: normalized.sequence ?? null,
        contentSha256,
        versionSha256
      };
      fullVersions.push(verifiedVersion);
      hashVersions.push(fullHashValue);
      manifestVersions.push({
        revision: normalized.revision,
        date: normalized.date,
        deleted: normalized.deleted,
        author: normalized.author,
        operator: normalized.operator,
        createdAt: normalized.createdAt,
        reason: normalized.reason ?? null,
        sourceRef: normalized.sourceRef,
        sequence: normalized.sequence ?? null,
        contentFile,
        contentBytes,
        contentSha256,
        versionSha256
      });
      versionCount++;
      if (normalized.deleted) deletedVersionCount++;
    }
    const tip = fullVersions[fullVersions.length - 1];
    if (tip.deleted) deletedLogCount++;
    const logSha256 = sha256(canonical({ logId, caseId, sourceRef, versions: hashVersions }));
    if (rawLog.currentRevision !== tip.revision || rawLog.deleted !== tip.deleted || rawLog.logSha256 !== logSha256) {
      fail('日志当前版本、删除状态或逐项摘要不符', 'LOG_DIGEST_MISMATCH');
    }
    verifiedLogs.push({
      logId, caseId, sourceRef, currentRevision: tip.revision, deleted: tip.deleted,
      logSha256, versions: fullVersions
    });
    manifestLogs.push({
      logId, caseId, sourceRef, currentRevision: tip.revision, deleted: tip.deleted,
      logSha256, versions: manifestVersions
    });
  }
  if (scope.unassignedLogIds.some(logId => !foundUnassigned.has(logId))) {
    fail('manifest 缺少明确选择的未委托日志', 'FIXED_SNAPSHOT_ITEM_MISSING');
  }
  for (const name of files.keys()) {
    if (!expectedFiles.has(name)) fail('ZIP 含未知或越界条目', 'UNKNOWN_ARCHIVE_ENTRY');
  }
  if (files.size !== expectedFiles.size) fail('ZIP 条目数与 manifest 不符', 'ARCHIVE_ENTRY_COUNT_MISMATCH');

  if (!Array.isArray(rawManifest.exclusions) || !rawManifest.excludedByKind || typeof rawManifest.excludedByKind !== 'object') {
    fail('manifest 排除计数无效', 'INVALID_MANIFEST');
  }
  const exclusions: LogBackupManifest['exclusions'] = [];
  const visibleByKind = Object.fromEntries(EXCLUSION_KINDS.map(kind => [kind, 0])) as Record<LogBackupExclusionKind, number>;
  for (const raw of rawManifest.exclusions as Array<{ kind: LogBackupExclusionKind; id?: string; reason?: string }>) {
    if (!raw || !EXCLUSION_KINDS.includes(raw.kind) || raw.kind === 'credential') fail('manifest 排除项无效', 'INVALID_MANIFEST');
    visibleByKind[raw.kind]++;
    const item: { kind: LogBackupExclusionKind; id?: string; reason?: string } = { kind: raw.kind };
    if (raw.id !== undefined) item.id = normalizeId(raw.id, 'exclusion.id');
    if (raw.reason !== undefined) item.reason = safeText(raw.reason, 'exclusion.reason', 500, true);
    exclusions.push(item);
  }
  const excludedByKind = Object.fromEntries(EXCLUSION_KINDS.map(kind => {
    const count = (rawManifest.excludedByKind as Record<string, unknown>)[kind];
    if (!Number.isSafeInteger(count) || (count as number) < visibleByKind[kind]) fail('排除分类计数不符', 'COUNT_MISMATCH');
    return [kind, count as number];
  })) as Record<LogBackupExclusionKind, number>;
  if (Object.keys(rawManifest.excludedByKind).length !== EXCLUSION_KINDS.length) fail('排除分类含未知键', 'UNKNOWN_BACKUP_FORMAT');
  const excludedCount = Object.values(excludedByKind).reduce((sum, count) => sum + count, 0);
  const counts: LogBackupCounts = {
    caseCount: scope.caseIds.length,
    unassignedLogCount: scope.unassignedLogIds.length,
    logCount: manifestLogs.length,
    activeLogCount: manifestLogs.length - deletedLogCount,
    deletedLogCount,
    versionCount,
    deletedVersionCount,
    excludedCount
  };
  if (canonical(rawManifest.counts) !== canonical(counts)) fail('manifest 总数与实际条目不符', 'COUNT_MISMATCH');
  const expectedScopeDigest = scopeDigest(source, subjectId, scope);
  const versionListDigest = sha256(canonical(manifestLogs.map(log => ({
    logId: log.logId, versions: log.versions.map(version => version.versionSha256)
  }))));
  if (rawManifest.scopeDigest !== expectedScopeDigest || rawManifest.versionListDigest !== versionListDigest) {
    fail('范围或版本清单摘要不符', 'MANIFEST_DIGEST_MISMATCH');
  }
  const manifestBase = {
    format: LOG_BACKUP_FORMAT,
    formatVersion: LOG_BACKUP_FORMAT_VERSION,
    backupId,
    source,
    subjectId,
    caseIds: scope.caseIds,
    unassignedLogIds: scope.unassignedLogIds,
    snapshotId,
    snapshotAt,
    generatedAt,
    team,
    logs: manifestLogs,
    exclusions,
    excludedByKind,
    counts,
    scopeDigest: expectedScopeDigest,
    versionListDigest,
    requestFingerprint: String(rawManifest.requestFingerprint)
  } satisfies Omit<LogBackupManifest, 'reuseKey'>;
  if (rawManifest.reuseKey !== reuseDigest(manifestBase)) fail('复用摘要不符', 'MANIFEST_DIGEST_MISMATCH');
  const manifest: LogBackupManifest = { ...manifestBase, reuseKey: String(rawManifest.reuseKey) };
  // manifestSha256 针对原始字节另行计算；这里仅确保没有尾随未知内容。
  if (Buffer.byteLength(strFromU8(manifestBytes)) !== manifestBytes.length) fail('manifest 编码无效', 'INVALID_MANIFEST');
  return { manifest, logs: verifiedLogs };
}

async function readAndVerifyBackup(
  filePath: string,
  password: string,
  options: LogBackupSafetyOptions & {
    isolationRoot?: string;
    limits?: Partial<LogBackupLimits>;
    now?: () => Date;
    authorizeTeam?: (manifest: LogBackupManifest) => Awaitable<void>;
  }
): Promise<VerifiedBackup> {
  const limits = limitsWithDefaults(options.limits);
  const safeFile = validateSelectedFile(filePath, options);
  const data = readRegularFile(safeFile, limits.maxContainerBytes);
  const { header, zipBytes } = await decryptContainer(data, password, limits);
  const isolationRoot = options.isolationRoot || fs.realpathSync.native(os.tmpdir());
  const extracted = extractZipInEmptyDirectory(zipBytes, isolationRoot, limits);
  const manifestBytes = extracted.files.get(MANIFEST_NAME);
  if (!manifestBytes || manifestBytes.length > limits.maxManifestBytes) fail('manifest 缺失或过大', 'INVALID_MANIFEST');
  const rawManifest = parseJsonObject(manifestBytes, 'manifest');
  const { manifest, logs } = verifyManifestAndFiles(rawManifest, manifestBytes, extracted.files, header.backupId, limits);
  if (manifest.source === 'team') {
    if (!options.authorizeTeam) fail('团队日志展示前必须在线复核当前授权', 'TEAM_AUTHORIZATION_REQUIRED', 403);
    try { await options.authorizeTeam(manifest); }
    catch (error) {
      if (error instanceof LogBackupError) throw error;
      fail('团队备份当前授权复核失败', 'TEAM_AUTHORIZATION_FAILED', 403);
    }
  }
  return {
    backupId: manifest.backupId,
    formatVersion: LOG_BACKUP_FORMAT_VERSION,
    source: manifest.source,
    subjectId: manifest.subjectId,
    caseIds: [...manifest.caseIds],
    unassignedLogIds: [...manifest.unassignedLogIds],
    snapshotId: manifest.snapshotId,
    snapshotAt: manifest.snapshotAt,
    generatedAt: manifest.generatedAt,
    team: manifest.team ? { ...manifest.team } : null,
    counts: { ...manifest.counts },
    exclusions: manifest.exclusions.map(item => ({ ...item })),
    excludedByKind: { ...manifest.excludedByKind },
    scopeDigest: manifest.scopeDigest,
    versionListDigest: manifest.versionListDigest,
    reuseKey: manifest.reuseKey,
    requestFingerprint: manifest.requestFingerprint,
    manifestSha256: sha256(manifestBytes),
    fileSha256: sha256(data),
    fileSize: data.length,
    expandedBytes: extracted.expandedBytes,
    entryCount: extracted.files.size,
    verifiedAt: (options.now?.() || new Date()).toISOString(),
    logs,
    manifest
  };
}

/** 独立换机验包。只读所选文件并写一次性空白隔离目录，绝不写业务库。 */
export async function verifyBackupFile(options: VerifyBackupFileOptions): Promise<VerifiedBackup> {
  if (!options || options.approved !== true) fail('验包文件未经受控选择', 'BACKUP_FILE_NOT_APPROVED');
  requirePassword(options.password);
  return readAndVerifyBackup(options.filePath, options.password, options);
}

interface NormalizedRequest {
  operationId: string;
  planId: string;
  source: LogBackupSource;
  subjectId: string;
  scope: LogBackupScope;
  destination: { destinationId: string; directory: string; approved: true };
  password: string;
  fingerprint: string;
}

function cloneJob(job: LogBackupJobRecord): LogBackupJobRecord {
  return structuredClone(job);
}

function publicJob(job: LogBackupJobRecord): LogBackupJob {
  const {
    fingerprint: _fingerprint,
    destination: _destination,
    preRegisteredBackupId: _preRegisteredBackupId,
    recoveryBackupIds: _recoveryBackupIds,
    reuseKey: _reuseKey,
    credentialCheck: _credentialCheck,
    ...result
  } = cloneJob(job);
  return result;
}

function backupFileName(backupId: string): string {
  return `log-backup-${backupId}${LOG_BACKUP_FILE_SUFFIX}`;
}

function fsyncDirectory(directory: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(directory, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
  } catch {
    // 某些平台/文件系统不支持目录 fsync；文件本身已 fsync，硬链接仍禁止覆盖。
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export class LogBackupService {
  private readonly safety: LogBackupSafetyOptions;
  private readonly limits: LogBackupLimits;
  private readonly isolationRoot: string;
  private readonly now: () => Date;
  private readonly active = new Map<string, ActiveJob>();
  private readonly operationQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly provider: LogBackupSnapshotProvider,
    private readonly ledger: LogBackupLedger,
    options: LogBackupServiceOptions = {}
  ) {
    this.safety = {
      nutstoreRoots: options.nutstoreRoots,
      repositoryRoots: options.repositoryRoots,
      caseStorageRoots: options.caseStorageRoots,
      sharedRoots: options.sharedRoots
    };
    this.limits = limitsWithDefaults(options.limits);
    this.isolationRoot = options.isolationRoot || fs.realpathSync.native(os.tmpdir());
    this.now = options.now || (() => new Date());
  }

  private time(): string {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) fail('任务时钟无效', 'INVALID_CLOCK');
    return value.toISOString();
  }

  private normalizeRequest(input: LogBackupRequest): NormalizedRequest {
    if (!input || (input.source !== 'private' && input.source !== 'team')) fail('备份来源无效', 'INVALID_BACKUP_SOURCE');
    const operationId = normalizeOperationId(input.operationId);
    const planId = normalizeId(input.planId, 'planId');
    const subjectId = normalizeId(input.subjectId, 'subjectId');
    const scope = normalizeScope(input.caseIds, input.unassignedLogIds);
    const password = requirePassword(input.password);
    const realDirectory = validateLogBackupDestination(input.destination, this.safety);
    const destination = {
      destinationId: normalizeId(input.destination.destinationId, 'destinationId'),
      directory: realDirectory,
      approved: true as const
    };
    const fingerprint = sha256(canonical({
      operationId, planId, source: input.source, subjectId, scope,
      destination: { destinationId: destination.destinationId, directory: destination.directory }
    }));
    return { operationId, planId, source: input.source, subjectId, scope, destination, password, fingerprint };
  }

  private snapshotRequest(request: NormalizedRequest): LogBackupSnapshotRequest {
    return {
      planId: request.planId,
      source: request.source,
      subjectId: request.subjectId,
      scope: structuredClone(request.scope)
    };
  }

  /** 首响应只表示 queued；只有完整回读通过并落盘后才进入 verified。 */
  async start(input: LogBackupRequest): Promise<LogBackupJob> {
    const request = this.normalizeRequest(input);
    const key = `${request.subjectId}\0${request.operationId}`;
    const previous = this.operationQueues.get(key) || Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.startSerialized(request));
    const tail = run.then(() => undefined, () => undefined);
    this.operationQueues.set(key, tail);
    try {
      return publicJob(await run);
    } finally {
      if (this.operationQueues.get(key) === tail) this.operationQueues.delete(key);
    }
  }

  private async startSerialized(request: NormalizedRequest): Promise<LogBackupJobRecord> {
    const stored = await this.ledger.getJob(request.subjectId, request.operationId);
    let job = stored ? cloneJob(stored) : null;
    if (job) {
      if (job.fingerprint !== request.fingerprint || job.subjectId !== request.subjectId ||
          job.operationId !== request.operationId) {
        fail('同一 operationId 的请求指纹不同', 'IDEMPOTENCY_MISMATCH', 409);
      }
      await assertCredential(job, request.password);
      if (job.state === 'verified' && job.result) return job;
      if (!this.active.has(job.jobId)) this.scheduleRecovery(job, request);
      return job;
    }

    const kdf = makeKdf();
    const key = await deriveKey(request.password, kdf);
    const timestamp = this.time();
    job = {
      jobId: randomUUID(),
      operationId: request.operationId,
      planId: request.planId,
      source: request.source,
      subjectId: request.subjectId,
      scope: structuredClone(request.scope),
      destinationId: request.destination.destinationId,
      destination: {
        destinationId: request.destination.destinationId,
        directory: request.destination.directory
      },
      state: 'queued',
      createdAt: timestamp,
      updatedAt: timestamp,
      fingerprint: request.fingerprint,
      preRegisteredBackupId: randomUUID(),
      recoveryBackupIds: [],
      credentialCheck: { kdf, verifier: credentialVerifier(key, request.fingerprint) }
    };
    job.recoveryBackupIds = [job.preRegisteredBackupId];
    await this.ledger.saveJob(cloneJob(job));
    this.scheduleNew(job, request, key);
    return job;
  }

  private scheduleNew(job: LogBackupJobRecord, request: NormalizedRequest, key: Buffer): void {
    const promise = this.executeNew(cloneJob(job), request, key);
    this.track(job.jobId, request.fingerprint, promise);
  }

  private scheduleRecovery(job: LogBackupJobRecord, request: NormalizedRequest): void {
    const promise = this.recoverPublished(cloneJob(job), request);
    this.track(job.jobId, request.fingerprint, promise);
  }

  private track(jobId: string, fingerprint: string, promise: Promise<LogBackupJobRecord>): void {
    this.active.set(jobId, { fingerprint, promise });
    promise.catch(() => undefined).finally(() => {
      const current = this.active.get(jobId);
      if (current?.promise === promise) this.active.delete(jobId);
    });
  }

  private async save(job: LogBackupJobRecord): Promise<void> {
    job.updatedAt = this.time();
    await this.ledger.saveJob(cloneJob(job));
  }

  private async transition(job: LogBackupJobRecord, state: LogBackupJobState): Promise<void> {
    job.state = state;
    if (state !== 'verified') {
      delete job.result;
      delete job.backupId;
    }
    if (state !== 'failed') {
      delete job.errorCode;
      delete job.failureReason;
    }
    await this.save(job);
  }

  private async failJob(job: LogBackupJobRecord, error: unknown, artifactMayExist: boolean): Promise<LogBackupJobRecord> {
    const pendingResult = Boolean(job.result);
    delete job.result;
    delete job.backupId;
    job.state = 'failed';
    job.errorCode = artifactMayExist || pendingResult
      ? 'RESULT_PENDING_CONFIRMATION'
      : error instanceof LogBackupError ? error.code : 'BACKUP_FAILED';
    job.failureReason = artifactMayExist || pendingResult
      ? '成品可能已发布但结果未落盘；必须按原 operationId 复验，尚未报告成功'
      : error instanceof LogBackupError ? error.message : '备份失败；未发布成品';
    await this.save(job);
    return job;
  }

  private async revalidate(snapshot: LogBackupSnapshot): Promise<void> {
    if (snapshot.source === 'team' && !this.provider.revalidate) {
      fail('团队快照必须提供在线授权复验', 'TEAM_REVALIDATION_REQUIRED', 503);
    }
    if (!this.provider.revalidate) return;
    try { await this.provider.revalidate(snapshot); }
    catch (error) {
      if (error instanceof LogBackupError) throw error;
      fail('快照挂载、范围或当前权限复验失败', 'SNAPSHOT_REVALIDATION_FAILED', 409);
    }
  }

  private teamAuthorizer(snapshot: LogBackupSnapshot): (manifest: LogBackupManifest) => Promise<void> {
    return async manifest => {
      await this.revalidate(snapshot);
      const current = snapshot.team;
      if (!current || !manifest.team || current.workspaceId !== manifest.team.workspaceId ||
          current.epoch !== manifest.team.epoch || current.authzVersion !== manifest.team.authzVersion) {
        fail('团队工作区、代次或授权版本已变化', 'TEAM_AUTHORIZATION_CHANGED', 409);
      }
    };
  }

  private async executeNew(
    job: LogBackupJobRecord,
    request: NormalizedRequest,
    key: Buffer
  ): Promise<LogBackupJobRecord> {
    let snapshot: LogBackupSnapshot | undefined;
    let tempPath = '';
    let publishedPath = '';
    try {
      await this.transition(job, 'running');
      snapshot = await this.provider.acquire(this.snapshotRequest(request));
      await this.revalidate(snapshot);
      const prepared = prepareBackup(
        snapshot,
        this.snapshotRequest(request),
        job.preRegisteredBackupId,
        job.fingerprint,
        this.time(),
        this.limits
      );
      job.snapshotAt = prepared.manifest.snapshotAt;
      job.counts = { ...prepared.manifest.counts };
      job.reuseKey = prepared.manifest.reuseKey;
      await this.save(job);

      await this.transition(job, 'verifying');
      const reused = await this.tryReuse(job, request, snapshot);
      if (reused) return await this.saveVerified(job, reused.verification, reused.filePath, true);

      // 固定清单与权限再次复核后，才创建本机临时成品。
      await this.revalidate(snapshot);
      const directory = validateLogBackupDestination({
        destinationId: job.destination.destinationId,
        directory: job.destination.directory,
        approved: true
      }, this.safety);
      if (directory !== job.destination.directory) fail('目标真实路径在执行期间变化', 'DESTINATION_CHANGED', 409);
      const encrypted = encodeContainer(prepared.zipBytes, job.preRegisteredBackupId, job.credentialCheck.kdf, key, this.limits.maxContainerBytes);
      const available = fs.statfsSync(directory);
      if (available.bavail * available.bsize < encrypted.length) fail('目标卷可用空间不足', 'INSUFFICIENT_SPACE', 507);
      tempPath = path.join(directory, `.${job.preRegisteredBackupId}.${randomUUID()}.tmp`);
      const fd = fs.openSync(tempPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW || 0), 0o600);
      try {
        fs.writeFileSync(fd, encrypted);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      // 正式 reader 在另一个空白临时目录解密、展开并逐项核对；失败不会发布。
      const verification = await readAndVerifyBackup(tempPath, request.password, {
        ...this.safety,
        isolationRoot: this.isolationRoot,
        limits: this.limits,
        now: this.now,
        authorizeTeam: snapshot.source === 'team' ? this.teamAuthorizer(snapshot) : undefined
      });
      if (verification.requestFingerprint !== job.fingerprint || verification.reuseKey !== job.reuseKey) {
        fail('回读范围或版本清单与固定任务不符', 'BACKUP_VERIFICATION_SCOPE_MISMATCH');
      }
      await this.revalidate(snapshot);
      if (validateLogBackupDestination({
        destinationId: job.destination.destinationId,
        directory: job.destination.directory,
        approved: true
      }, this.safety) !== directory) {
        fail('发布前目标目录发生变化', 'DESTINATION_CHANGED', 409);
      }
      const finalPath = path.join(directory, backupFileName(job.preRegisteredBackupId));
      try {
        fs.linkSync(tempPath, finalPath);
        publishedPath = finalPath;
        fsyncDirectory(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // 可能恰好发生在“发布后、结果落盘前”；不覆盖，只复验唯一同名成品。
        const existing = await readAndVerifyBackup(finalPath, request.password, {
          ...this.safety,
          isolationRoot: this.isolationRoot,
          limits: this.limits,
          now: this.now,
          authorizeTeam: snapshot.source === 'team' ? this.teamAuthorizer(snapshot) : undefined
        });
        if (existing.backupId !== job.preRegisteredBackupId || existing.fileSha256 !== sha256(encrypted)) {
          fail('目标已有不同成品，拒绝覆盖', 'BACKUP_ALREADY_EXISTS', 409);
        }
        publishedPath = finalPath;
      }
      return await this.saveVerified(job, verification, publishedPath, false);
    } catch (error) {
      return this.failJob(job, error, Boolean(publishedPath));
    } finally {
      if (tempPath) {
        try { fs.unlinkSync(tempPath); } catch { /* 已发布或临时文件清理失败均不覆盖成品 */ }
      }
      if (snapshot && this.provider.release) {
        try { await this.provider.release(snapshot); } catch { /* 释放快照不改变已验证事实 */ }
      }
      key.fill(0);
    }
  }

  private async tryReuse(
    job: LogBackupJobRecord,
    request: NormalizedRequest,
    snapshot: LogBackupSnapshot
  ): Promise<{ verification: VerifiedBackup; filePath: string } | null> {
    if (!this.ledger.listJobs) return null;
    const all = await this.ledger.listJobs();
    const candidates = all.filter(item => item.state === 'verified' && item.result && item.reuseKey === job.reuseKey &&
      item.subjectId === job.subjectId && item.source === job.source &&
      item.destination.destinationId === job.destination.destinationId &&
      item.destination.directory === job.destination.directory)
      .sort((a, b) => String(b.result?.verifiedAt).localeCompare(String(a.result?.verifiedAt)));
    for (const candidate of candidates) {
      const filePath = candidate.result?.filePath;
      if (!filePath || !candidate.result) continue;
      try {
        const verification = await readAndVerifyBackup(filePath, request.password, {
          ...this.safety,
          isolationRoot: this.isolationRoot,
          limits: this.limits,
          now: this.now,
          authorizeTeam: snapshot.source === 'team' ? this.teamAuthorizer(snapshot) : undefined
        });
        if (verification.reuseKey !== job.reuseKey || verification.backupId !== candidate.result.backupId) continue;
        if (!job.recoveryBackupIds.includes(verification.backupId)) job.recoveryBackupIds.push(verification.backupId);
        await this.save(job); // 若结果补记中断，可按旧 backupId 找回同一复用件。
        return { verification, filePath };
      } catch (error) {
        if (error instanceof LogBackupError &&
            ['TEAM_AUTHORIZATION_FAILED', 'TEAM_AUTHORIZATION_CHANGED', 'SNAPSHOT_REVALIDATION_FAILED',
              'TEAM_REVALIDATION_REQUIRED'].includes(error.code)) throw error;
        // 旧件缺失、损坏、软链或旧恢复凭据不可用：不冒充复用，另存新件。
      }
    }
    return null;
  }

  private async saveVerified(
    job: LogBackupJobRecord,
    verification: VerifiedBackup,
    filePath: string,
    reused: boolean
  ): Promise<LogBackupJobRecord> {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== verification.fileSize) {
      fail('已验证文件在发布时发生变化', 'BACKUP_CHANGED_DURING_READ');
    }
    const currentBytes = readRegularFile(filePath, this.limits.maxContainerBytes);
    if (sha256(currentBytes) !== verification.fileSha256) {
      fail('已验证文件摘要在发布时发生变化', 'BACKUP_CHANGED_DURING_READ');
    }
    job.state = 'verified';
    job.backupId = verification.backupId;
    job.snapshotAt = verification.snapshotAt;
    job.counts = { ...verification.counts };
    job.result = {
      backupId: verification.backupId,
      filePath,
      fileName: path.basename(filePath),
      sizeBytes: verification.fileSize,
      fileSha256: verification.fileSha256,
      manifestSha256: verification.manifestSha256,
      originalGeneratedAt: verification.generatedAt,
      verifiedAt: verification.verifiedAt,
      reused
    };
    delete job.errorCode;
    delete job.failureReason;
    await this.save(job);
    return job;
  }

  private findPublishedCandidates(job: LogBackupJobRecord): string[] {
    const directory = validateLogBackupDestination({
      destinationId: job.destination.destinationId,
      directory: job.destination.directory,
      approved: true
    }, this.safety);
    const found: string[] = [];
    for (const backupId of new Set(job.recoveryBackupIds)) {
      normalizeId(backupId, 'backupId');
      const candidate = path.join(directory, backupFileName(backupId));
      const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || stat.isSymbolicLink()) fail('候选成品不是普通文件', 'INVALID_PUBLISHED_ARTIFACT');
      found.push(candidate);
    }
    return found;
  }

  /** 重启后按原 operationId、指纹和预登记 backupId 找回唯一成品；未知结果绝不报成功。 */
  private async recoverPublished(job: LogBackupJobRecord, request: NormalizedRequest): Promise<LogBackupJobRecord> {
    let snapshot: LogBackupSnapshot | undefined;
    let candidatePath = '';
    try {
      const candidates = this.findPublishedCandidates(job);
      if (candidates.length === 0) {
        if (job.state === 'failed') return job;
        return this.failJob(job, new LogBackupError('没有找到可唯一复验的已发布成品', 'NO_PUBLISHED_ARTIFACT'), false);
      }
      if (candidates.length !== 1) {
        return this.failJob(job, new LogBackupError('同一操作存在多个候选成品，拒绝猜测', 'AMBIGUOUS_PUBLISHED_ARTIFACT', 409), true);
      }
      candidatePath = candidates[0];
      await this.transition(job, 'verifying');
      if (job.source === 'team') {
        snapshot = await this.provider.acquire(this.snapshotRequest(request));
        if (snapshot.source !== 'team' || snapshot.subjectId !== job.subjectId || snapshot.complete !== true ||
            canonical(normalizeScope(snapshot.scope.caseIds, snapshot.scope.unassignedLogIds)) !== canonical(job.scope)) {
          fail('恢复任务的团队范围与当前快照不符', 'SNAPSHOT_SCOPE_CHANGED', 409);
        }
        await this.revalidate(snapshot);
      }
      const verification = await readAndVerifyBackup(candidatePath, request.password, {
        ...this.safety,
        isolationRoot: this.isolationRoot,
        limits: this.limits,
        now: this.now,
        authorizeTeam: snapshot ? this.teamAuthorizer(snapshot) : undefined
      });
      const directMatch = verification.backupId === job.preRegisteredBackupId &&
        verification.requestFingerprint === job.fingerprint;
      const reuseMatch = Boolean(job.reuseKey && verification.reuseKey === job.reuseKey &&
        job.recoveryBackupIds.includes(verification.backupId));
      if (!directMatch && !reuseMatch) {
        fail('成品与 operationId 的固定范围或版本摘要不符', 'RECOVERY_ARTIFACT_MISMATCH');
      }
      return await this.saveVerified(job, verification, candidatePath, !directMatch);
    } catch (error) {
      return this.failJob(job, error, Boolean(candidatePath));
    } finally {
      if (snapshot && this.provider.release) {
        try { await this.provider.release(snapshot); } catch { /* 不影响独立复验结果 */ }
      }
    }
  }

  async getJob(subjectId: string, operationId: string): Promise<LogBackupJob | null> {
    const job = await this.ledger.getJob(normalizeId(subjectId, 'subjectId'), normalizeOperationId(operationId));
    return job ? publicJob(job) : null;
  }

  /** 轮询使用：只读取已持久化状态，不等待活动任务结束。 */
  async peekJobById(jobId: string): Promise<LogBackupJob | null> {
    const active = this.active.get(jobId);
    if (active && this.ledger.listJobs) {
      const current = (await this.ledger.listJobs()).find(item => item.jobId === jobId);
      if (current) return publicJob(current);
    }
    if (!this.ledger.listJobs) return null;
    const job = (await this.ledger.listJobs()).find(item => item.jobId === jobId);
    return job ? publicJob(job) : null;
  }

  /** 等待本进程任务结束；进程已重启时请先以原 operationId 调用 start 触发唯一成品复验。 */
  async waitForJob(jobId: string): Promise<LogBackupJob> {
    const active = this.active.get(jobId);
    if (active) return publicJob(await active.promise);
    if (this.ledger.listJobs) {
      const job = (await this.ledger.listJobs()).find(item => item.jobId === jobId);
      if (job && (job.state === 'verified' || job.state === 'failed')) return publicJob(job);
    }
    fail('任务不在本进程活动集合中，请按原 operationId 回查', 'JOB_NOT_ACTIVE', 404);
  }
}


// ─── M2.4 V2 个人空间备份准入与清单洁净校验 ─────────────────────────────
export interface V2BackupPrivileges {
  read: boolean;
  history: boolean;
  view_deleted: boolean;
  log_backup: boolean;
}

export function assertV2BackupEligible(input: {
  privileges: V2BackupPrivileges;
  logs: Array<{ logId: string; clientVisible?: boolean; deleted?: boolean }>;
}): Array<{ logId: string; clientVisible: boolean; deleted: boolean }> {
  const { privileges } = input;
  if (!privileges.read || !privileges.history || !privileges.view_deleted || !privileges.log_backup) {
    throw new LogBackupError(
      '个人空间日志备份需要同时具备 read、history、view_deleted 与 log_backup 权限',
      'BACKUP_POLICY_DENIED', 403
    );
  }
  return input.logs.map((log) => ({
    logId: log.logId,
    clientVisible: log.clientVisible === true,
    deleted: log.deleted === true
  }));
}

/** V2 备份清单只能包含正式日志与版本；凭据、草稿、未决队列、原始整批绝不进包。 */
export function assertV2BackupManifestClean(manifest: Record<string, unknown>): void {
  for (const forbidden of ['credentials', 'tokens', 'key', 'drafts', 'outbox', 'pendingIntents', 'requestBodies', 'dailyBatches']) {
    if (manifest[forbidden] !== undefined) {
      throw new LogBackupError(`备份清单包含禁止字段 ${forbidden}`, 'BACKUP_MANIFEST_UNSAFE', 409);
    }
  }
  if (!Array.isArray(manifest.logs)) {
    throw new LogBackupError('备份清单缺少日志数组', 'BACKUP_MANIFEST_UNSAFE', 409);
  }
  for (const raw of manifest.logs) {
    if (!raw || typeof raw !== 'object') throw new LogBackupError('备份清单条目无效', 'BACKUP_MANIFEST_UNSAFE', 409);
    const entry = raw as Record<string, unknown>;
    if ('draft' in entry || 'outbox' in entry || 'token' in entry || 'authorization' in entry) {
      throw new LogBackupError('备份条目包含草稿、未决或凭据', 'BACKUP_MANIFEST_UNSAFE', 409);
    }
  }
}

/** V2 包扩展头：服务、空间、受众、策略版本与摘要；仅描述元数据，不含正文。 */
export function v2BackupPackageHeader(input: {
  workspaceId: string; serverInstanceId: string; profileId: string; spaceKind: string;
  audience: string; policyDigest: string; manifestDigest: string;
}): Record<string, unknown> {
  return {
    formatVersion: 2,
    workspaceId: input.workspaceId,
    serverInstanceId: input.serverInstanceId,
    spaceKind: input.spaceKind,
    audience: input.audience,
    policyDigest: input.policyDigest,
    manifestDigest: input.manifestDigest
  };
}
