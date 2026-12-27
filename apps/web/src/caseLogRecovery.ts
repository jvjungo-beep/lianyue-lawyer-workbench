import type {
  CaseLogRevisionConflict,
  CaseLogVersion,
  CollabOperationReceipt,
  CollabOperationRecord,
  CollabOperationState,
  CollabScope,
  CollabSyncStatus,
  LocalLogDraft,
  LogBackupJob
} from '@litigation/shared';
import type { CollabOperationResult } from './api/teamCollab';

export interface LogOperationInput {
  date: string;
  content: string;
  operationId: string;
  authorId: string;
  clientVisible?: boolean;
}

export function newLogOperationId(prefix = 'log'): string {
  return `${prefix}:${crypto.randomUUID()}`;
}

export function caseLogDraftId(ownerKey: string, caseId: string | null, logId?: string): string {
  return `case-log:${ownerKey}:${caseId ?? 'daily'}:${logId ?? 'new'}`;
}

export function collabScopeForStatus(status: CollabSyncStatus | null | undefined): CollabScope {
  return status?.mode === 'remote' ? 'team' : 'private';
}

export function collabDraftOwnerKey(authorId: string, status: CollabSyncStatus | null | undefined): string {
  return status?.mode === 'remote' && status.memberUuid ? status.memberUuid : authorId;
}

/** 同一原始请求重试才复用操作号；已发送后再改正文必须生成新操作，旧号仍用于回查。 */
export function reuseLogOperation(
  current: LogOperationInput | null,
  next: Omit<LogOperationInput, 'operationId'>,
  generate: () => string = () => newLogOperationId()
): LogOperationInput {
  if (current
    && current.date === next.date
    && current.content === next.content
    && current.authorId === next.authorId
    && (current.clientVisible === false) === (next.clientVisible === false)) {
    return current;
  }
  return { ...next, operationId: generate() };
}

export function shouldDiscardSubmittedDraft(
  submitted: { draftId: string; draftVersion: number; date: string; content: string; clientVisible?: boolean },
  latest: LocalLogDraft | undefined
): boolean {
  return Boolean(latest
    && latest.draftId === submitted.draftId
    && latest.version === submitted.draftVersion
    && latest.date === submitted.date
    && latest.content === submitted.content
    && (submitted.clientVisible === false) === (latest.clientVisible === false));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function operationState(result: CollabOperationResult | null | undefined): CollabOperationState | undefined {
  if (!result) return undefined;
  if ('state' in result && typeof result.state === 'string') return result.state;
  return undefined;
}

export function operationReceipt(result: CollabOperationResult | null | undefined): CollabOperationReceipt | undefined {
  if (!result) return undefined;
  if ('receipt' in result && result.receipt) return result.receipt;
  if ('workspaceId' in result && 'lastSeq' in result) return result as CollabOperationReceipt;
  return undefined;
}

export function isCommittedOperation(result: CollabOperationResult | null | undefined): boolean {
  return operationState(result) === 'committed';
}

function nestedErrorDetails(error: unknown): Record<string, unknown> {
  const root = asRecord(error) || {};
  const details = asRecord(root.details) || {};
  return { ...root, ...details, ...(asRecord(details.details) || {}) };
}

/** 兼容本机仅给 409 的旧响应：调用方随后读取 versions，不自动代填最新版本重试。 */
export function readRevisionConflict(error: unknown): Partial<CaseLogRevisionConflict> | null {
  const details = nestedErrorDetails(error);
  const status = typeof details.status === 'number' ? details.status : undefined;
  const code = typeof details.code === 'string' ? details.code : undefined;
  if (status !== 409 || code !== 'REVISION_CONFLICT') return null;
  const conflict: Partial<CaseLogRevisionConflict> = {
    code: 'REVISION_CONFLICT',
    ...(typeof details.logId === 'string' ? { logId: details.logId } : {}),
    ...(typeof details.expectedRevision === 'number' ? { expectedRevision: details.expectedRevision } : {})
  };
  if (asRecord(details.openedVersion)) conflict.openedVersion = details.openedVersion as CaseLogVersion;
  if (asRecord(details.currentVersion)) conflict.currentVersion = details.currentVersion as CaseLogVersion;
  const draft = asRecord(details.draft);
  if (draft && typeof draft.date === 'string' && typeof draft.content === 'string' && typeof draft.operationId === 'string') {
    conflict.draft = { date: draft.date, content: draft.content, operationId: draft.operationId };
  }
  return conflict;
}

export function newestLogVersion(versions: CaseLogVersion[]): CaseLogVersion | undefined {
  return versions.reduce<CaseLogVersion | undefined>((latest, item) =>
    !latest || item.revision > latest.revision ? item : latest, undefined);
}

export interface CaseLogDiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

export interface CaseLogDiff {
  lines: CaseLogDiffLine[];
  addedCount: number;
  removedCount: number;
  truncated: boolean;
}

/** 展示差异不规范化正文；CRLF 的 \r 与首尾空白仍留在对应行文本中。 */
export function diffCaseLogText(before: string, after: string, maxLines = 240): CaseLogDiff {
  if (before === after) return { lines: [{ kind: 'same', text: after }], addedCount: 0, removedCount: 0, truncated: after.length > 20_000 };
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix += 1;
  const lines: CaseLogDiffLine[] = oldLines.slice(0, prefix).map(text => ({ kind: 'same', text }));
  const removed = oldLines.slice(prefix, oldLines.length - suffix);
  const added = newLines.slice(prefix, newLines.length - suffix);
  lines.push(...removed.map(text => ({ kind: 'removed' as const, text })));
  lines.push(...added.map(text => ({ kind: 'added' as const, text })));
  lines.push(...(suffix ? oldLines.slice(oldLines.length - suffix) : []).map(text => ({ kind: 'same' as const, text })));
  return {
    lines: lines.slice(0, maxLines),
    addedCount: added.length,
    removedCount: removed.length,
    truncated: lines.length > maxLines
  };
}

export function diffCaseLogVersions(version: CaseLogVersion, older?: CaseLogVersion): CaseLogDiff {
  if (version.deleted) {
    return { lines: [{ kind: 'removed', text: older?.content ?? '' }], addedCount: 0, removedCount: 1, truncated: false };
  }
  return diffCaseLogText(older?.content ?? '', version.content);
}

/** 同时兼容共享 LogBackupJob 与核心备份服务的 source/scope/result 命名。 */
export function normalizeLogBackupJob(value: LogBackupJob): LogBackupJob {
  const raw = value as LogBackupJob & {
    source?: CollabScope;
    scope?: CollabScope | { caseIds?: string[]; unassignedLogIds?: string[] };
    snapshotAt?: string;
    counts?: { logCount?: number; versionCount?: number; deletedLogCount?: number };
    result?: { filePath?: string; sizeBytes?: number; verifiedAt?: string; originalGeneratedAt?: string };
    failureReason?: string;
  };
  const rawScope = asRecord(raw.scope);
  const result = asRecord(raw.result);
  return {
    ...value,
    scope: raw.source || (typeof raw.scope === 'string' ? raw.scope : value.scope),
    caseIds: value.caseIds || (rawScope?.caseIds as string[] | undefined) || [],
    unassignedLogIds: value.unassignedLogIds || (rawScope?.unassignedLogIds as string[] | undefined),
    capturedAt: value.capturedAt || raw.snapshotAt,
    entryCount: value.entryCount ?? raw.counts?.logCount,
    versionCount: value.versionCount ?? raw.counts?.versionCount,
    deletedCount: value.deletedCount ?? raw.counts?.deletedLogCount,
    location: value.location || (typeof result?.filePath === 'string' ? result.filePath : undefined),
    sizeBytes: value.sizeBytes ?? (typeof result?.sizeBytes === 'number' ? result.sizeBytes : undefined),
    verifiedAt: value.verifiedAt || (typeof result?.verifiedAt === 'string' ? result.verifiedAt : undefined),
    originalVerifiedAt: value.originalVerifiedAt || (typeof result?.originalGeneratedAt === 'string' ? result.originalGeneratedAt : undefined),
    error: value.error || raw.failureReason
  };
}

export function canShowBackupSuccess(job: LogBackupJob | null | undefined): boolean {
  return job?.state === 'verified' && Boolean(job.backupId) && Boolean(job.verifiedAt || job.updatedAt);
}

export function backupStateLabel(state: LogBackupJob['state']): string {
  const labels: Record<LogBackupJob['state'], string> = {
    queued: '已排队', running: '正在生成', verifying: '正在隔离回读验证', verified: '备份已验证', failed: '备份失败'
  };
  return labels[state];
}

/** 浏览器 File 只有在桌面适配层明确提供绝对 path 时才可作为本机受控路径。 */
export function controlledBackupFilePath(file: File): string {
  const candidate = (file as File & { path?: unknown }).path;
  if (typeof candidate !== 'string') return '';
  return /^(?:\/|[A-Za-z]:[\\/])/.test(candidate) ? candidate : '';
}

const VERIFIED_BACKUP_SESSION_KEY = 'litigation.team-collab.verified-backup.v1';
let volatileVerifiedBackupScope: string | null = null;

/** 本标签页仅记录验包 ID 与范围，不保存正文、路径或恢复凭据。 */
export function rememberVerifiedBackupScope(input: {
  backupId: string; caseIds?: string[]; unassignedLogIds?: string[];
}): void {
  const serialized = JSON.stringify({
    backupId: input.backupId, caseIds: input.caseIds || [], unassignedLogIds: input.unassignedLogIds || []
  });
  // 隐私模式或 Node 22 无 sessionStorage 时，仅保留当前进程内存回退。
  volatileVerifiedBackupScope = serialized;
  try {
    sessionStorage.setItem(VERIFIED_BACKUP_SESSION_KEY, serialized);
  } catch { /* 内存回退仍只含验包 ID 与范围 */ }
}

export function verifiedBackupIdForCase(caseId: string, portableCaseId?: string): string | undefined {
  let raw = volatileVerifiedBackupScope;
  try {
    raw = sessionStorage.getItem(VERIFIED_BACKUP_SESSION_KEY) || volatileVerifiedBackupScope;
  } catch { /* 使用当前进程内存回退 */ }
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as { backupId?: string; caseIds?: string[] };
    const matches = value.caseIds?.includes(caseId) || Boolean(portableCaseId && value.caseIds?.includes(portableCaseId));
    return value.backupId && matches ? value.backupId : undefined;
  } catch { return undefined; }
}


// M2.3 个人空间 V2 编辑器/纠错/回执辅助（实现见 logPersonalV2，统一从此处引用）。
export {
  buildThreeWayComparison,
  resolveThreeWayChoice,
  classifyWorkLogReceiptV2,
  verifyWorkLogReceiptV2,
  validatePersonalDeleteConfirmation,
  switchPersonalProfile,
  applyOperationErrorV2,
  shouldDiscardPersonalDraftV2,
  summarizeTwoDeviceRestore,
  mapDraftToView
} from './logPersonalV2';
export type {
  ThreeWayComparison,
  ThreeWaySource,
  PersonalLogViewState,
  PersonalLogDraftView,
  PersonalLogAudienceChoice
} from './logPersonalV2';
