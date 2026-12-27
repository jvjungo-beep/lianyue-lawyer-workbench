/**
 * 工作日志 V2 中央协议（设计文档 §7）。
 *
 * V1 协议、枚举、DTO 与固定指纹向量保持原样；V2 单独导出协议号、枚举、DTO 与指纹函数，
 * 避免旧客户端或旧目录模式被误当作 V2 授权。
 */
import { canonicalizeCollabJson, sha256CollabText } from './collabProtocol.js';

export const WORK_LOG_PROTOCOL_VERSION_V2 = 2;
export const WORK_LOG_IDENTITY_AUDIENCE = 'litigation-workbench';
export const WORK_LOG_OFFLINE_READ_LIMIT_MS_V2 = 8 * 60 * 60 * 1000;
export const WORK_LOG_CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const WORK_LOG_SNAPSHOT_PAGE_SIZE = 50;
export const WORK_LOG_SNAPSHOT_MAX_PAGE_SIZE = 100;
export const WORK_LOG_EVENTS_PAGE_SIZE = 200;
export const WORK_LOG_EVENTS_MAX_PAGE_SIZE = 500;

export type WorkLogFeatureFlag = 'personalSync' | 'teamLogs' | 'caseChannels' | 'importEnabled';
export const WORK_LOG_FEATURE_FLAGS: readonly WorkLogFeatureFlag[] = [
  'personalSync', 'teamLogs', 'caseChannels', 'importEnabled'
] as const;
/** 所有新功能开关默认关闭；必须由服务端按工作区显式开启。 */
export const WORK_LOG_DEFAULT_FEATURE_FLAGS: Readonly<Record<WorkLogFeatureFlag, boolean>> = Object.freeze({
  personalSync: false,
  teamLogs: false,
  caseChannels: false,
  importEnabled: false
});

export type WorkLogFeatureFlags = Record<WorkLogFeatureFlag, boolean>;
export type WorkLogSpaceKind = 'personal' | 'team';
export type WorkLogPolicyMode = 'strict_v2' | 'legacy';
export type WorkLogBindingKind = 'owner' | 'staff' | 'guest' | 'operator';
export type WorkLogAudienceV2 = 'personal' | 'team' | 'channel';
export type WorkLogLocalAuthority = 'local_only' | 'personal_sync' | 'team_sync';
export type WorkLogProtectionLevel = 'isolated' | 'protected';
export type WorkLogOutboxStateV2 =
  | 'queued_local' | 'sending' | 'unknown' | 'committed' | 'rejected' | 'conflict' | 'not_found';

export type WorkLogActionV2 =
  | 'read' | 'append' | 'edit' | 'delete' | 'restore' | 'history' | 'view_deleted'
  | 'client_export' | 'log_backup' | 'mark_client' | 'share_external' | 'audit_read' | 'ai_use';

export const WORK_LOG_ACTIONS_V2: readonly WorkLogActionV2[] = [
  'read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
  'client_export', 'log_backup', 'mark_client', 'share_external', 'audit_read', 'ai_use'
] as const;

export type WorkLogPurposeV2 = 'sync' | 'client_report' | 'log_backup' | 'audit';

export interface WorkLogAuthorizeDecision {
  allow: boolean;
  reasonCode: string;
  policyVersion: number;
  validUntil: string | null;
  fieldMask: string[];
}

export interface WorkLogV2Receipt {
  workspaceId: string;
  memberUuid: string;
  operationId: string;
  requestFingerprint: string;
  epoch: number;
  authzVersion: number;
  objectType: string;
  objectId: string;
  revision?: number;
  objectVersions: Array<{
    objectType: string;
    objectId: string;
    previousRevision: number | null;
    newRevision: number | null;
  }>;
  lastSeq: number;
  durableWatermark: number;
  protectionLevel: WorkLogProtectionLevel;
  nonProduction: boolean;
  committedAt: string;
  state: 'committed';
  confirmationIds?: string[];
}

export interface WorkLogV2LogPayload {
  logId: string;
  portableCaseId: string;
  caseName: string | null;
  caseNumber: string | null;
  logDate: string;
  content: string | null;
  authorMemberUuid: string;
  revision: number;
  deleted: boolean;
  audience: WorkLogAudienceV2;
  clientVisible: boolean;
  lastSeq: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkLogV2SnapshotItem {
  objectType: 'work_log';
  objectId: string;
  revision: number;
  lastSeq: number;
  deleted: boolean;
  payload: WorkLogV2LogPayload;
  /** 仅 log_backup 用途附带：截至快照 H 的完整版本链。 */
  versions?: Array<Record<string, unknown>>;
}

export interface WorkLogV2SnapshotPage {
  workspaceId: string;
  serverInstanceId: string;
  protocolVersion: 2;
  snapshotId: string;
  purpose: WorkLogPurposeV2;
  epoch: number;
  authzVersion: number;
  watermark: number;
  manifestDigest: string;
  totalCount: number;
  resumeCursor: string;
  offset: number;
  pageSize: number;
  items: WorkLogV2SnapshotItem[];
  nextPageToken: string | null;
}

export interface WorkLogV2Event {
  seq: number;
  eventId: string;
  transactionId: string;
  transactionIndex: number;
  transactionCount: number;
  transactionLastSeq: number;
  visibleTransactionIndex: number;
  visibleTransactionCount: number;
  visibleTransactionFirstSeq: number;
  visibleTransactionLastSeq: number;
  visibleTransactionComplete: boolean;
  operationId: string;
  objectType: 'work_log';
  objectId: string;
  previousRevision: number | null;
  newRevision: number | null;
  action: 'created' | 'updated' | 'deleted' | 'restored';
  actorMemberUuid: string;
  payload: WorkLogV2LogPayload;
  committedAt: string;
}

export interface WorkLogV2EventPage {
  workspaceId: string;
  serverInstanceId: string;
  protocolVersion: 2;
  epoch: number;
  authzVersion: number;
  fromCursor: string;
  nextCursor: string;
  scannedThrough: number;
  watermark: number;
  hasMore: boolean;
  validUntil: string | null;
  events: WorkLogV2Event[];
}

export interface WorkLogProfileInfo {
  profileId: string;
  serverInstanceId: string;
  workspaceId: string;
  memberUuid: string;
  deviceId: string;
  accountRef: string;
  spaceKind: WorkLogSpaceKind;
  mode: 'local_only' | 'personal_sync';
  mappingVersion: number;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
  featureFlags: WorkLogFeatureFlags;
}

export interface WorkLogProfileStatus {
  profileId: string;
  configured: boolean;
  degraded: boolean;
  locked: boolean;
  message?: string;
  epoch?: number;
  authzVersion?: number;
  cursor?: string;
  watermark?: number;
  ackedWatermark?: number;
  lastSyncedAt?: string;
  lastAuthorizedAt?: string;
  readUntil?: string;
  credentialExpiresAt?: string;
  clockTrusted: boolean;
  pendingCount: number;
  unknownCount: number;
  conflictCount: number;
  receiptCount: number;
  featureFlags?: WorkLogFeatureFlags;
}

export interface WorkLogV2Draft {
  draftId: string;
  profileId: string;
  caseId: string | null;
  portableCaseId: string | null;
  logId?: string;
  baseRevision?: number;
  date: string;
  content: string;
  audience: WorkLogAudienceV2;
  clientVisible: boolean;
  operationId?: string;
  version: number;
  updatedAt: string;
}

export interface WorkLogOutboxRecordV2 {
  profileId: string;
  operationId: string;
  action: string;
  targetId?: string;
  logId?: string;
  portableCaseId?: string;
  state: WorkLogOutboxStateV2;
  errorCode?: string;
  attemptCount: number;
  nextRetryAt?: string;
  createdAt: string;
  updatedAt: string;
  receipt?: WorkLogV2Receipt;
  /** 409 冲突时中央返回的当前版快照（仅内存/本机加密保存，用于三方对照）。 */
  conflictCurrent?: Record<string, unknown>;
}

export interface WorkLogV2ConfirmRequest {
  operationId: string;
  epoch: number;
  authzVersion: number;
  targetOperationId: string;
  action: 'delete_log' | 'restore_log';
  logId: string;
  expectedRevision: number;
  sourceRevision?: number | null;
  sourceDigest?: string | null;
  reason: string;
  approval: {
    kind: 'user_double_check';
    acknowledgement: 'CONFIRM';
    confirmedAt: string;
    proof: string;
  };
}

export interface WorkLogV2ClientLog {
  id: string;
  logId: string;
  caseId: string | null;
  portableCaseId: string | null;
  caseName: string;
  date: string;
  content: string;
  authorId: string | null;
  authorName: string | null;
  authorMemberUuid?: string;
  revision: number;
  deleted: boolean;
  audience: WorkLogAudienceV2;
  clientVisible: boolean;
  source: 'local_only' | 'personal_sync';
  lastSeq?: number;
  allowedActions?: WorkLogActionV2[];
}

export interface WorkLogV2ProfileBindResult {
  profile: WorkLogProfileInfo;
  member: {
    memberUuid: string;
    displayName: string;
    role: string;
    bindingKind: WorkLogBindingKind;
  };
  epoch: number;
  authzVersion: number;
  deviceId: string;
  serverInstanceId: string;
}

export interface WorkLogV2OnboardingPreview {
  action: WorkLogActionV2;
  allowed: boolean;
  reasonCode: string;
}

export interface WorkLogIdentityAssertionInput {
  issuer: string;
  subject: string;
  displayName?: string;
  audience: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  space: { kind: WorkLogSpaceKind; workspaceId?: string; orgId?: string; createPersonal?: boolean };
  device: { deviceId: string; label?: string };
}

/**
 * V2 请求指纹：协议号、成员、工作区、方法、规范路径、操作号和完整冻结业务字段；
 * 明确区分空值与缺失，排除动态令牌；与 V1 指纹域完全隔离。
 */
export function fingerprintWorkLogRequestV2(input: {
  actorMemberUuid: string;
  workspaceId: string;
  epoch: number;
  method: string;
  path: string;
  operationId: string;
  body: unknown;
}): string {
  const canonical = canonicalizeCollabJson({
    protocolVersion: WORK_LOG_PROTOCOL_VERSION_V2,
    actorMemberUuid: input.actorMemberUuid,
    workspaceId: input.workspaceId,
    epoch: input.epoch,
    method: input.method.toUpperCase(),
    path: input.path,
    operationId: input.operationId,
    body: input.body
  });
  return sha256CollabText(`lianyue-worklog-v${WORK_LOG_PROTOCOL_VERSION_V2}\0${canonical}`);
}

/** V2 来源去重引用（待办转录等）：不得根据正文相似、日期或人名去重。 */
export function workLogSourceReferenceV2(input: {
  workspaceId: string;
  portableCaseId: string;
  sourceKind: string;
  sourceId: string;
  authorMemberUuid: string;
  intent: 'default' | 'new';
  operationId?: string;
}): string {
  const canonical = canonicalizeCollabJson({
    protocolVersion: 2,
    workspaceId: input.workspaceId,
    portableCaseId: input.portableCaseId,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    authorMemberUuid: input.authorMemberUuid,
    intent: input.intent,
    ...(input.intent === 'new' ? { operationId: input.operationId ?? null } : {})
  });
  return sha256CollabText(`lianyue-worklog-source-v2\0${canonical}`);
}

export function defaultWorkLogFeatureFlags(): WorkLogFeatureFlags {
  return { ...WORK_LOG_DEFAULT_FEATURE_FLAGS };
}
