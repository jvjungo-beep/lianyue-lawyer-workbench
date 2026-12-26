/** 中央协作线协议版本。指纹或字段语义变化时必须递增并保留旧版测试向量。 */
export const COLLAB_PROTOCOL_VERSION = 1;
export const COLLAB_MAX_LOG_CODEPOINTS = 20_000;
export const COLLAB_MAX_TODO_CODEPOINTS = 4_000;
export const COLLAB_MAX_BATCH_ITEMS = 100;
export const COLLAB_MAX_BODY_BYTES = 10 * 1024 * 1024;
export const COLLAB_EVENTS_PAGE_SIZE = 200;
export const COLLAB_OFFLINE_READ_LIMIT_MS = 8 * 60 * 60 * 1000;

export type CollabMode = 'local' | 'remote' | 'importer';
export type CollabScope = 'private' | 'team';
export type CollabWorkspaceRole = 'admin' | 'lawyer' | 'assistant' | 'read_only';
export type CollabResourceAction =
  | 'read' | 'append' | 'edit' | 'delete' | 'client_export' | 'log_backup'
  | 'history_read' | 'deleted_read' | 'restore_version' | 'restore_deleted';
export type CollabOperationState = 'processing' | 'committed' | 'rejected' | 'unknown' | 'not_found';
export type CollabProtectionLevel = 'isolated' | 'protected';
export type CollabEventKind =
  | 'log.created' | 'log.updated' | 'log.deleted' | 'log.restored'
  | 'todo.created' | 'todo.event' | 'daily.reserved' | 'daily.completed'
  | 'daily.assigned' | 'daily.cancelled' | 'authorization.changed';

export interface CollabOperationReceipt {
  workspaceId: string;
  operationId: string;
  epoch: number;
  state: Extract<CollabOperationState, 'committed' | 'rejected'>;
  objectType: 'log' | 'todo' | 'daily_batch' | 'daily_item' | 'confirmation' | 'batch';
  objectId: string;
  revision?: number;
  lastSeq: number;
  committedAt: string;
  protectionLevel: CollabProtectionLevel;
  /** 隔离验收回执必须显式为 true，不能当成生产持久化证明。 */
  nonProduction: boolean;
}

export interface CollabOperationRecord {
  operationId: string;
  state: CollabOperationState;
  requestFingerprint?: string;
  receipt?: CollabOperationReceipt;
  errorCode?: string;
  message?: string;
}

export interface CollabSyncStatus {
  mode: CollabMode;
  configured: boolean;
  workspaceId?: string;
  memberUuid?: string;
  epoch?: number;
  authzVersion?: number;
  cursor?: string;
  watermark?: number;
  lastSyncedAt?: string;
  lastAuthorizedAt?: string;
  tokenExpiresAt?: string;
  degraded: boolean;
  stale: boolean;
  pendingCount: number;
  conflictCount: number;
  message?: string;
  /** R09：区分本机、已配置、已验证、目录写入、试点受理、中央持久、设备版本确认与待接手/已接手。 */
  protectionLevel?: 'local_private' | 'team_central' | 'unknown';
  accessState?: 'local_only' | 'configured_unverified' | 'verified' | 'degraded';
  directoryWritten?: boolean;
  pilotAccepted?: boolean;
  centralDurableConfirmed?: boolean;
  deviceVersionConfirmed?: boolean;
  deviceVersionState?: 'unknown' | 'conflict';
  takeoverState?: 'none' | 'pending' | 'accepted' | 'unassigned';
  effectiveAuthorizationUntil?: string;
  deploymentLimitUntil?: string;
  credentialExpiresAt?: string;
  recommendedTakeoverMaxHours?: number;
  watermarkThrough?: number;
  caseMappings?: Array<{ localCaseId?: string; portableCaseId: string; protectionLevel?: string }>;
  receipts?: Array<{ operationId: string; state: string; errorCode?: string }>;
}

export interface CollabEventEnvelope<T = unknown> {
  workspaceId: string;
  eventId: string;
  seq: number;
  transactionId: string;
  transactionIndex: number;
  transactionCount: number;
  operationId: string;
  objectType: 'log' | 'todo' | 'daily_batch' | 'daily_item' | 'authorization';
  objectId: string;
  kind: CollabEventKind;
  previousRevision?: number | null;
  revision?: number | null;
  actorMemberUuid: string;
  createdAt: string;
  payload: T;
}

export interface CollabEventPage {
  workspaceId: string;
  epoch: number;
  authzVersion: number;
  fromCursor: string;
  nextCursor: string;
  watermark: number;
  events: CollabEventEnvelope[];
  hasMore: boolean;
}

export interface CollabSnapshotPage<T = unknown> {
  snapshotId: string;
  workspaceId: string;
  epoch: number;
  authzVersion: number;
  watermark: number;
  purpose: 'sync' | 'client_report' | 'log_backup';
  resumeCursor?: string;
  nextPageToken?: string;
  totalCount: number;
  items: T[];
  manifestDigest: string;
}

export interface CaseLogVersion {
  workspaceId?: string;
  logId: string;
  revision: number;
  date: string;
  content: string;
  deleted: boolean;
  caseId: string | null;
  caseName: string;
  caseNumber?: string;
  authorId: string | null;
  authorName: string | null;
  actorMemberUuid?: string;
  operationId: string;
  sourceRevision?: number | null;
  sourceTodoId?: string | null;
  sourceDeadlineRef?: string | null;
  dailyItemId?: string | null;
  reason?: string;
  createdAt: string;
  digest: string;
}

export interface CaseLogWithRevision {
  id: string;
  caseId: string | null;
  caseName: string;
  date: string;
  content: string;
  source: 'manual' | 'daily';
  sourceDeadlineId?: string | null;
  authorId: string | null;
  authorName: string | null;
  createdAt: string;
  revision: number;
  deleted: boolean;
  lastSeq?: number;
  teamReadOnly?: boolean;
}

export interface CaseLogWriteInput {
  operationId: string;
  epoch?: number;
  date: string;
  content: string;
  caseId?: string | null;
  authorId?: string | null;
  expectedRevision?: number;
  confirmationId?: string;
  reason?: string;
}

export interface CaseLogRevisionConflict {
  code: 'REVISION_CONFLICT';
  logId: string;
  expectedRevision: number;
  openedVersion?: CaseLogVersion;
  currentVersion: CaseLogVersion;
  draft: { date: string; content: string; operationId: string };
}

export interface LocalLogDraft {
  draftId: string;
  ownerKey: string;
  scope: CollabScope;
  caseId: string | null;
  logId?: string;
  baseRevision?: number;
  date: string;
  content: string;
  version: number;
  updatedAt: string;
  /** 不可对客的内部日志标记随草稿保存，重开/切案/断包不丢。 */
  clientVisible?: boolean;
  /** 提交前冻结的操作号随草稿/未决恢复，避免重开丢号。 */
  operationId?: string;
}

export interface RemotePendingOperation {
  operationId: string;
  ownerKey: string;
  workspaceId: string;
  epoch: number;
  action: string;
  targetId?: string;
  requestJson: string;
  requestFingerprint: string;
  state: 'pending' | 'sent' | 'unknown' | 'committed' | 'rejected' | 'conflict';
  receiptJson?: string;
  errorCode?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LocalPendingIntentRecord {
  operationId: string;
  ownerKey: string;
  scope: CollabScope;
  workspaceId: string;
  epoch: number;
  caseId: string;
  sourceKind: string;
  sourceId: string;
  intent: string;
  requestJson: string;
  requestFingerprint: string;
  state: 'processing' | 'unknown';
  createdAt: string;
  updatedAt: string;
}

export interface CollabConfirmation {
  confirmationId: string;
  workspaceId: string;
  operationId: string;
  action: 'delete' | 'cancel' | 'restore_deleted' | 'restore_version';
  targetIds: string[];
  expectedRevisions: number[];
  expiresAt: string;
}

export interface LogExportPreview {
  planId: string;
  scope: CollabScope;
  purpose: 'client_report' | 'log_backup';
  caseIds: string[];
  unassignedLogIds?: string[];
  destinationId: string;
  destinationLabel: string;
  snapshotId?: string;
  watermark?: number;
  capturedAt: string;
  expiresAt: string;
  entryCount: number;
  versionCount?: number;
  deletedCount?: number;
  estimatedBytes: number;
  /** R10a：生成与验包峰值、可用余量及新旧包并存提示；无法获取容量时为 null/未知。 */
  estimatedPeakBytes?: number;
  availableBytes?: number | null;
  newOldCoexist?: boolean;
  exclusions: Array<{ code: string; count: number; message: string }>;
  manifestDigest: string;
  /** 客户版预览逐项展示：案名案号、来源、日期范围、逐条实际对客文本、疑似重复项与格式。 */
  caseName?: string;
  caseNumber?: string;
  source?: 'local' | 'remote';
  dateRange?: { from: string; to: string } | null;
  formats?: string[];
  shareScopeLabel?: string;
  entries?: Array<{ logId: string; date: string; content: string; needsReview?: boolean }>;
  suspectedDuplicates?: Array<{ date: string; logIds: string[]; message: string }>;
}

export interface LogBackupSelectionCandidate {
  candidateId: string;
  fileName: string;
  sizeBytes: number;
  updatedAt: string;
  origin: 'approved_private_directory' | 'verified_record';
}

export interface LogBackupSelection {
  selectionId: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  expiresAt: string;
  subjectId: string;
  source: CollabScope;
}

export interface LogBackupSelectionResponse {
  systemPickerAvailable: boolean;
  message: string;
  candidates: LogBackupSelectionCandidate[];
  selection?: LogBackupSelection;
}

export interface LogBackupVerificationParts {
  integrity: { ok: boolean; message: string };
  source: { ok: boolean; message: string };
  versions: { ok: boolean; message: string };
  recoverability: { ok: boolean; message: string; requiresOriginalDatabase: boolean };
}

export interface LogBackupInventoryFile {
  backupId: string;
  filePath: string;
  fileName: string;
  sizeBytes: number;
  source: CollabScope;
  subjectId: string;
  destinationId: string;
  destinationDirectory: string;
  /** 首次生成时间（复用不改写）。 */
  createdAt: string;
  lastVerifiedAt: string;
  reusedCount: number;
  reuseKey?: string;
  protected: boolean;
  protectionReasons: string[];
  restoreReferences: number;
  status: 'available' | 'missing' | 'unreadable' | 'changed';
  contentRange?: {
    logCount?: number;
    versionCount?: number;
    deletedCount?: number;
    snapshotAt?: string;
  };
  contentRangeKnown: boolean;
}

export interface LogBackupInventoryGroup {
  key: string;
  source: CollabScope;
  subjectId: string;
  destinationId: string;
  destinationDirectory: string;
  files: LogBackupInventoryFile[];
  protectedCount: number;
  estimatedReleasableBytes: number | null;
  reclaimNote: string;
}

export interface LogBackupInventory {
  generatedAt: string;
  backupRoot: string;
  totalFiles: number;
  totalBytes: number;
  estimatedReleasableBytes: number | null;
  unknownBytes: number | null;
  files: LogBackupInventoryFile[];
  groups: LogBackupInventoryGroup[];
  protections: string[];
  warnings: string[];
  cleanupExecution: 'disabled';
}

export type LogBackupJobState = 'queued' | 'running' | 'verifying' | 'verified' | 'failed';

export interface LogBackupJob {
  jobId: string;
  operationId: string;
  planId: string;
  state: LogBackupJobState;
  scope: CollabScope;
  caseIds: string[];
  unassignedLogIds?: string[];
  createdAt: string;
  updatedAt: string;
  capturedAt?: string;
  watermark?: number;
  entryCount?: number;
  versionCount?: number;
  deletedCount?: number;
  sizeBytes?: number;
  backupId?: string;
  location?: string;
  verifiedAt?: string;
  originalVerifiedAt?: string;
  error?: string;
}

export interface LogRestorePreview {
  previewId: string;
  backupId?: string;
  scope: CollabScope;
  caseId: string | null;
  logId: string;
  sourceRevision: number;
  sourceDigest: string;
  expectedRevision: number;
  currentDeleted: boolean;
  source: Pick<CaseLogVersion, 'date' | 'content' | 'revision' | 'createdAt'>;
  current: Pick<CaseLogVersion, 'date' | 'content' | 'revision' | 'deleted' | 'createdAt'>;
  changedFields: Array<'date' | 'content' | 'deleted'>;
  requiresDeletedConfirmation: boolean;
  expiresAt: string;
}

/**
 * JSON 规范化：对象键排序；对象中的 undefined 等同字段缺失，null 始终保留。
 * 正文不 trim、不 normalize，也不转换 CR/LF。数组中的 undefined/non-finite number 拒绝。
 */
export function canonicalizeCollabJson(value: unknown): string {
  const encode = (input: unknown, inArray = false): string => {
    if (input === null) return 'null';
    if (input === undefined) {
      if (inArray) throw new TypeError('协作指纹数组不允许 undefined');
      return '';
    }
    if (typeof input === 'string' || typeof input === 'boolean') return JSON.stringify(input);
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw new TypeError('协作指纹不允许非有限数字');
      return JSON.stringify(input);
    }
    if (Array.isArray(input)) return `[${input.map(item => encode(item, true)).join(',')}]`;
    if (typeof input === 'object') {
      const record = input as Record<string, unknown>;
      const entries = Object.keys(record).sort().filter(key => record[key] !== undefined)
        .map(key => `${JSON.stringify(key)}:${encode(record[key])}`);
      return `{${entries.join(',')}}`;
    }
    throw new TypeError(`协作指纹不支持 ${typeof input}`);
  };
  return encode(value);
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/** 同构 SHA-256，仅用于内容/请求摘要；备份加密仍由服务端 Node crypto 完成。 */
export function sha256CollabText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const words = new Uint32Array(64);
  const rotate = (value: number, count: number) => (value >>> count) | (value << (32 - count));
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4, false);
    for (let index = 16; index < 64; index += 1) {
      const w15 = words[index - 15];
      const w2 = words[index - 2];
      const s0 = rotate(w15, 7) ^ rotate(w15, 18) ^ (w15 >>> 3);
      const s1 = rotate(w2, 17) ^ rotate(w2, 19) ^ (w2 >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + choice + SHA256_K[index] + words[index]) >>> 0;
      const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
  return [...hash].map(value => value.toString(16).padStart(8, '0')).join('');
}

export function fingerprintCollabRequest(input: {
  actorMemberUuid: string;
  workspaceId: string;
  epoch: number;
  method: string;
  path: string;
  operationId: string;
  body: unknown;
}): string {
  const canonical = canonicalizeCollabJson({
    protocolVersion: COLLAB_PROTOCOL_VERSION,
    actorMemberUuid: input.actorMemberUuid,
    workspaceId: input.workspaceId,
    epoch: input.epoch,
    method: input.method.toUpperCase(),
    path: input.path,
    operationId: input.operationId,
    body: input.body
  });
  return sha256CollabText(`lianyue-collab-v${COLLAB_PROTOCOL_VERSION}\0${canonical}`);
}

export function digestCollabContent(value: unknown): string {
  return sha256CollabText(canonicalizeCollabJson(value));
}

export function digestCollabLogVersion(logDate: string, content: string): string {
  return sha256CollabText(canonicalizeCollabJson({ digestVersion: 1, logDate, content }));
}

export function assertCollabTextLength(value: string, maxCodepoints: number, label: string): void {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`);
  if (Array.from(value).length > maxCodepoints) throw new Error(`${label}不能超过 ${maxCodepoints} 个 Unicode 码点`);
  if (value.includes('\0')) throw new Error(`${label}包含无效字符`);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error(`${label}包含无效 UTF-16 代理项`);
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) throw new Error(`${label}包含无效 UTF-16 代理项`);
  }
}
