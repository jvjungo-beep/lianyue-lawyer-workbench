import type {
  WorkLogOutboxRecordV2, WorkLogProfileStatus, WorkLogV2ClientLog, WorkLogV2Draft,
  WorkLogV2Receipt
} from '@litigation/shared';

export type PersonalLogAudienceChoice = 'local_only' | 'personal' | 'team' | 'channel';

export interface PersonalLogDraftView {
  draftId: string;
  profileId: string;
  caseId: string | null;
  logId?: string;
  baseRevision?: number;
  date: string;
  content: string;
  clientVisible: boolean;
  operationId?: string;
  version: number;
  frozen?: boolean;
}

export interface ThreeWayField<T> {
  opened: T;
  local: T;
  current: T;
  differs: boolean;
}

export interface ThreeWayComparison {
  baseRevision: number;
  openedRevision: number;
  currentRevision: number;
  deleted: boolean;
  suggestedOnly: true;
  canAutoMerge: false;
  needsUserChoice: boolean;
  fields: {
    date: ThreeWayField<string>;
    content: ThreeWayField<string>;
  };
}

export type ThreeWaySource = 'opened' | 'local' | 'current';

export interface PersonalLogViewState {
  profileId: string | null;
  audience: PersonalLogAudienceChoice;
  logs: WorkLogV2ClientLog[];
  drafts: PersonalLogDraftView[];
  frozenDrafts: PersonalLogDraftView[];
  outbox: WorkLogOutboxRecordV2[];
  status?: WorkLogProfileStatus;
  comparison?: ThreeWayComparison;
  error?: { code: string; message: string; status?: number; currentRevision?: number };
  lastReceipt?: WorkLogV2Receipt;
  lastReceiptState?: 'central_confirmed' | 'pilot_accepted' | 'unknown' | 'pending_verification';
}

export function createPersonalLogState(profileId: string | null): PersonalLogViewState {
  return {
    profileId,
    audience: profileId ? 'personal' : 'local_only',
    logs: [],
    drafts: [],
    frozenDrafts: [],
    outbox: []
  };
}

/**
 * 切换同步分区/账号：冻结未提交原稿（仍归原分区），清空旧视图、冲突与状态。
 * 绝不把旧分区草稿改成新分区的个人稿或团队稿，也不自动合并。
 */
export function switchPersonalProfile(state: PersonalLogViewState, nextProfileId: string | null): PersonalLogViewState {
  if (state.profileId === nextProfileId) return state;
  return {
    ...createPersonalLogState(nextProfileId),
    frozenDrafts: [
      ...state.frozenDrafts,
      ...state.drafts.map((draft) => ({ ...draft, frozen: true }))
    ]
  };
}

export function buildThreeWayComparison(input: {
  opened: { date: string; content: string; revision: number };
  localDraft: { date: string; content: string };
  current: { date: string; content: string; revision: number; deleted?: boolean };
}): ThreeWayComparison {
  const deleted = input.current.deleted === true;
  return {
    baseRevision: input.opened.revision,
    openedRevision: input.opened.revision,
    currentRevision: input.current.revision,
    deleted,
    suggestedOnly: true,
    canAutoMerge: false,
    needsUserChoice: true,
    fields: {
      date: {
        opened: input.opened.date,
        local: input.localDraft.date,
        current: input.current.date,
        differs: !(input.opened.date === input.localDraft.date && input.localDraft.date === input.current.date)
      },
      content: {
        opened: input.opened.content,
        local: input.localDraft.content,
        current: input.current.content,
        differs: !(input.opened.content === input.localDraft.content && input.localDraft.content === input.current.content)
      }
    }
  };
}

/** 用户逐字段选择后，以当前版为基线生成新意图；已删对象禁止静默复活。 */
export function resolveThreeWayChoice(
  comparison: ThreeWayComparison,
  choice: { date: ThreeWaySource; content: ThreeWaySource }
): { blocked: true; reason: 'DELETED'; requiresExplicitRestore: true }
  | { blocked: false; date: string; content: string; baseRevision: number } {
  if (comparison.deleted) return { blocked: true, reason: 'DELETED', requiresExplicitRestore: true };
  return {
    blocked: false,
    date: comparison.fields.date[choice.date],
    content: comparison.fields.content[choice.content],
    baseRevision: comparison.currentRevision
  };
}

export function classifyWorkLogReceiptV2(receipt: Partial<WorkLogV2Receipt> | null | undefined): 'central_confirmed' | 'pilot_accepted' | 'unknown' {
  if (!receipt || receipt.state !== 'committed') return 'unknown';
  if (receipt.protectionLevel === 'protected' && receipt.nonProduction === false
    && typeof receipt.lastSeq === 'number' && typeof receipt.durableWatermark === 'number'
    && receipt.lastSeq <= receipt.durableWatermark) return 'central_confirmed';
  if (receipt.protectionLevel === 'isolated' || receipt.nonProduction === true) return 'pilot_accepted';
  return 'unknown';
}

export function verifyWorkLogReceiptV2(
  receipt: Partial<WorkLogV2Receipt> | null | undefined,
  expected: {
    operationId: string;
    workspaceId: string;
    memberUuid: string;
    objectId: string;
    requestFingerprint?: string;
  }
): { ok: true; classification: 'central_confirmed' | 'pilot_accepted' } | { ok: false; classification: 'pending_verification' } {
  if (!receipt || receipt.state !== 'committed') return { ok: false, classification: 'pending_verification' };
  if (receipt.operationId !== expected.operationId
    || receipt.workspaceId !== expected.workspaceId
    || receipt.memberUuid !== expected.memberUuid
    || receipt.objectId !== expected.objectId) {
    return { ok: false, classification: 'pending_verification' };
  }
  if (expected.requestFingerprint && receipt.requestFingerprint !== expected.requestFingerprint) {
    return { ok: false, classification: 'pending_verification' };
  }
  const classification = classifyWorkLogReceiptV2(receipt);
  if (classification === 'unknown') return { ok: false, classification: 'pending_verification' };
  return { ok: true, classification };
}

/** 删除二次确认最低参数；不读取任何请求头认定人已批准。 */
export function validatePersonalDeleteConfirmation(input: {
  logId?: string; expectedRevision?: number; reason?: string; userConfirmed?: boolean;
}): { ok: true } | { ok: false; code: 'CONFIRMATION_REQUIRED' | 'VERSION_REQUIRED' } {
  if (input.userConfirmed !== true) return { ok: false, code: 'CONFIRMATION_REQUIRED' };
  if (!input.logId || !Number.isInteger(input.expectedRevision) || Number(input.expectedRevision) < 1) {
    return { ok: false, code: 'VERSION_REQUIRED' };
  }
  if (!input.reason || !input.reason.trim()) return { ok: false, code: 'CONFIRMATION_REQUIRED' };
  return { ok: true };
}

export function applyOperationErrorV2(
  state: PersonalLogViewState,
  error: { status?: number; code?: string; message: string; details?: { current?: { revision?: number } } }
): PersonalLogViewState {
  const code = error.code || 'UNKNOWN';
  if (error.status === 409 && code === 'REVISION_CONFLICT') {
    return {
      ...state,
      error: {
        code, message: error.message, status: error.status,
        currentRevision: error.details?.current?.revision
      }
    };
  }
  if (error.status === 410 && code === 'DELETED') {
    return { ...state, error: { code: 'DELETED', message: error.message, status: 410 } };
  }
  if (error.status === 426) {
    return { ...state, error: { code: 'CLIENT_UPGRADE_REQUIRED', message: error.message, status: 426 } };
  }
  return { ...state, error: { code, message: error.message, ...(error.status ? { status: error.status } : {}) } };
}

/** 仅当本地草稿版本与内容仍等于已提交原文时清理；新输入保留。 */
export function shouldDiscardPersonalDraftV2(
  draft: PersonalLogDraftView | undefined,
  committed: { operationId: string; date: string; content: string }
): boolean {
  return Boolean(draft
    && (draft.operationId === undefined || draft.operationId === committed.operationId)
    && draft.date === committed.date && draft.content === committed.content);
}

export interface TwoDeviceRestoreOutcome {
  profileId: string;
  statusCode: number;
  outboxState?: string;
  errorCode?: string;
}

export function summarizeTwoDeviceRestore(results: TwoDeviceRestoreOutcome[]): {
  winners: string[];
  losers: Array<{ profileId: string; reason: string }>;
  consistent: boolean;
} {
  const winners = results.filter((item) => item.outboxState === 'committed').map((item) => item.profileId);
  const losers = results.filter((item) => item.outboxState !== 'committed')
    .map((item) => ({ profileId: item.profileId, reason: item.errorCode || `HTTP_${item.statusCode}` }));
  return { winners, losers, consistent: winners.length === 1 };
}

export function mapDraftToView(draft: WorkLogV2Draft): PersonalLogDraftView {
  return {
    draftId: draft.draftId,
    profileId: draft.profileId,
    caseId: draft.caseId,
    ...(draft.logId ? { logId: draft.logId } : {}),
    ...(draft.baseRevision !== undefined ? { baseRevision: draft.baseRevision } : {}),
    date: draft.date,
    content: draft.content,
    clientVisible: draft.clientVisible,
    ...(draft.operationId ? { operationId: draft.operationId } : {}),
    version: draft.version
  };
}


/** P1-8：统一归一化中央 409 details.current（logDate -> date）供三方对照使用。 */
export function normalizeLogV2ConflictCurrent(raw: Record<string, unknown> | null | undefined): {
  date: string; content: string; revision: number; deleted: boolean;
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const revision = Number(raw.revision);
  if (!Number.isInteger(revision) || revision < 1) return null;
  const date = typeof raw.logDate === 'string' ? raw.logDate : typeof raw.date === 'string' ? raw.date : '';
  if (!date) return null;
  return {
    date,
    content: typeof raw.content === 'string' ? raw.content : '',
    revision,
    deleted: raw.deleted === true
  };
}
