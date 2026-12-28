import type {
  CaseProfile,
  DocKind,
  ProfileCandidate,
  ProfileCandidateStatus,
  ProfileConflict,
  ProfileExtractionField
} from '@litigation/shared';
import { DOC_KIND_LABELS, PROFILE_EXTRACTION_FIELDS, PROFILE_FIELD_LABELS } from '@litigation/shared';

/**
 * v0.145 案件概况「待确认」区的纯逻辑（无 React、无 IO，便于单元测试）。
 *
 * 分工：
 * - 分组/出处格式化：抽取返回的 candidates + conflicts → 确认区渲染模型；
 * - 采纳/忽略编排：调用 api → 409 手填保护转「二次确认」→ 成功后重新拉 pending 列表，
 *   让「条目消失 + 概况刷新」有可断言的边界；
 * - 错误分类：409 PROFILE_FIELD_MANUALLY_EDITED 单独识别，其余失败一律把后端 message
 *   原样交给面板显示，绝不吞错。
 */

/** 手填保护的固定提示文案（契约要求逐字出现）。 */
export const MANUAL_OVERWRITE_CONFIRM = '该字段你手动改过，确认覆盖？';
/** 手填保护 409 的 code（服务端 routes/cases.ts 定义）。 */
export const MANUAL_EDIT_CONFLICT_CODE = 'PROFILE_FIELD_MANUALLY_EDITED';

/** 确认区里的一条候选（渲染用，已把出处拍平成一行可读文本）。 */
export interface CandidateReviewEntry {
  id: string;
  field: ProfileExtractionField;
  fieldLabel: string;
  value: string;
  /** 逐字引用原文；空串表示抽取层没给引用。 */
  quote: string;
  quoteVerified: boolean;
  sourceChanged?: boolean;
  /** 引文所在物理页码（0 表示未定位）。 */
  page: number;
  /** 来源材料（案卷内相对路径或文件名）。 */
  source: string;
  /** 出处一行：文书类型 · 来源材料 · 第 N 页（缺项自动省略）。 */
  locator: string;
  confidence: number;
  reason?: string;
  status: ProfileCandidateStatus;
  /** 所属冲突 id；无冲突为空。 */
  conflictId?: string;
  /** 冲突内并列展示（两条并排、互不预选）。 */
  sideBySide: boolean;
}

/** 按字段分组后的确认区模型。 */
export interface CandidateReviewGroup {
  field: ProfileExtractionField;
  label: string;
  /** 冲突说明，如「案号存在 2 个不同取值」；无冲突为空。 */
  message?: string;
  conflictId?: string;
  /**
   * 冲突里预选中的候选 id。v0.145 契约要求「冲突的两条并排且不预选」：
   * 待确认冲突恒为 undefined，律师必须显式点「采纳」才生效。
   */
  preselectedEntryId?: string;
  entries: CandidateReviewEntry[];
}

/** 出处一行：文书类型 · 来源材料 · 第 N 页；页码缺失明确写「页码未定位」，不假装有出处。 */
export function formatCandidateLocator(
  candidate: Pick<ProfileCandidate, 'page' | 'source' | 'docKind' | 'locatorLabel'>
): string {
  const parts: string[] = [];
  if (candidate.docKind) parts.push(DOC_KIND_LABELS[candidate.docKind as DocKind] ?? '其他材料');
  const source = (candidate.source || '').trim();
  if (source) parts.push(source);
  const page = Number.isFinite(candidate.page) ? Math.trunc(candidate.page) : 0;
  parts.push(candidate.locatorLabel || (page > 0 ? `第 ${page} 页` : '页码未定位'));
  return parts.join(' · ');
}

function toReviewEntry(
  candidate: ProfileCandidate,
  conflict: ProfileConflict | undefined,
  sideBySide: boolean
): CandidateReviewEntry {
  return {
    id: candidate.id,
    field: candidate.field,
    fieldLabel: PROFILE_FIELD_LABELS[candidate.field] ?? candidate.field,
    value: candidate.value,
    quote: candidate.quote || '',
    sourceChanged: candidate.sourceChanged,
    quoteVerified: candidate.quoteVerified !== false && Boolean((candidate.quote || '').trim()),
    page: Number.isFinite(candidate.page) ? candidate.page : 0,
    source: candidate.source || '',
    locator: formatCandidateLocator(candidate),
    confidence: Number.isFinite(candidate.confidence) ? candidate.confidence : 0,
    reason: candidate.reason,
    status: candidate.status,
    conflictId: conflict?.id,
    sideBySide
  };
}

/** 仅在首次解析抽取响应时补入旧接口只在冲突中返回的候选。 */
export function candidatesFromExtraction(
  candidates: readonly ProfileCandidate[], conflicts: readonly ProfileConflict[]
): ProfileCandidate[] {
  const initial = new Map(candidates.map(candidate => [candidate.id, candidate]));
  for (const conflict of conflicts) {
    for (const candidate of conflict.candidates) {
      if (candidate.status === 'pending' && !initial.has(candidate.id)) initial.set(candidate.id, candidate);
    }
  }
  return [...initial.values()];
}

/** 待确认列表是当前全集。仅复用成员、取值和来源仍逐一匹配的抽取说明。 */
export function pendingCandidateSnapshot(
  candidates: readonly ProfileCandidate[], conflicts: readonly ProfileConflict[] = []
) {
  const byId = new Map(candidates.filter(item => item.status === 'pending').map(item => [item.id, item]));
  const pending = [...byId.values()];
  return {
    candidates: pending,
    conflicts: conflicts.filter(conflict =>
      conflict.candidates.length === pending.filter(item => !item.sourceChanged && item.field === conflict.field).length &&
      new Set(conflict.candidates.map(item => item.id)).size === conflict.candidates.length &&
      conflict.candidates.every(previous => {
        const current = byId.get(previous.id);
        return !current?.sourceChanged && current?.field === conflict.field && current.value === previous.value && current.source === previous.source;
      }))
  };
}

/** 每次进入案件各持一份。决定发起时立即使旧读取失效，各次刷新以实际发出顺序为准。 */
export class CandidateReviewRequests {
  private read = 0;
  private decision = 0;

  beginRead() {
    const serial = ++this.read;
    return () => this.read === serial;
  }

  beginDecision() {
    this.read++;
    this.decision++;
    return this.currentDecision();
  }

  currentDecision() {
    const serial = this.decision;
    return () => this.decision === serial;
  }
}

/** 当前待确认的单值字段决定是否并列，抽取快照只补充仍匹配的说明。 */
export function groupCandidatesForReview(
  candidates: readonly ProfileCandidate[],
  conflicts: readonly ProfileConflict[] = []
): CandidateReviewGroup[] {
  const conflictByField = new Map<ProfileExtractionField, ProfileConflict>();
  const current = pendingCandidateSnapshot(candidates, conflicts);
  const scalarFields: readonly ProfileExtractionField[] = ['caseNumber', 'court', 'causeOfAction'];
  for (const field of scalarFields) {
    const pending = current.candidates.filter(candidate => !candidate.sourceChanged && candidate.field === field);
    // 与服务端 detectConflicts 一致，多个来源可以指向同一取值。
    const values = new Set(pending.map(candidate => candidate.value.normalize('NFKC').replace(/\s+/g, '').toLowerCase()).filter(Boolean));
    if (values.size < 2) continue;
    const snapshot = current.conflicts.find(conflict => conflict.field === field);
    conflictByField.set(field, snapshot ?? {
      id: `conflict_${field}`, field, candidates: pending, resolution: 'pending_manual',
      message: `${PROFILE_FIELD_LABELS[field]}有 ${values.size} 个不同取值待确认`
    });
  }

  const fieldOrder = new Map<ProfileExtractionField, number>(
    PROFILE_EXTRACTION_FIELDS.map((field, index) => [field, index])
  );
  const groups = new Map<ProfileExtractionField, CandidateReviewGroup>();
  for (const candidate of current.candidates) {
    const conflict = conflictByField.get(candidate.field);
    const active = candidate.sourceChanged ? undefined : conflict;
    const entry = toReviewEntry(candidate, active, Boolean(active));
    if (!active && scalarFields.includes(candidate.field)) {
      entry.reason = entry.reason?.split('；').filter(item => item !== '不同材料/来源取值不一致，需人工确认').join('；') || undefined;
    }
    let group = groups.get(entry.field);
    if (!group) {
      group = {
        field: entry.field,
        label: PROFILE_FIELD_LABELS[entry.field] ?? entry.field,
        message: conflict?.message,
        conflictId: conflict?.id,
        // 契约：冲突并排且不预选。这里始终留空，律师必须显式采纳。
        preselectedEntryId: undefined,
        entries: []
      };
      groups.set(entry.field, group);
    }
    group.entries.push(entry);
  }

  // 组内：置信度高者先，其次按页码与取值稳定排序（刷新后顺序不跳动）。
  for (const group of groups.values()) {
    group.entries.sort((a, b) =>
      b.confidence - a.confidence ||
      a.page - b.page ||
      a.value.localeCompare(b.value, 'zh-Hans-CN')
    );
  }

  return Array.from(groups.values()).sort(
    (a, b) => (fieldOrder.get(a.field) ?? 99) - (fieldOrder.get(b.field) ?? 99)
  );
}

/** 确认区总条数（用于标题「待确认 N 条」）。 */
export function countReviewEntries(groups: readonly CandidateReviewGroup[]): number {
  return groups.reduce((total, group) => total + group.entries.length, 0);
}

/** 后端错误对象的最小形状（不直接 import ApiError，避免逻辑层绑死请求实现）。 */
interface ErrorLike {
  status?: unknown;
  code?: unknown;
  field?: unknown;
  message?: unknown;
}

/** 从任意错误里取「后端 message」；取不到才退化成通用文案，绝不显示 [object Object]。 */
export function candidateErrorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object') {
    const message = (error as ErrorLike).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return '操作失败，请稍后重试';
}

function errorField(error: unknown): ProfileExtractionField | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const field = (error as ErrorLike).field;
  return typeof field === 'string' && (PROFILE_EXTRACTION_FIELDS as readonly string[]).includes(field)
    ? (field as ProfileExtractionField)
    : undefined;
}

/** 错误分类：手填保护 409 单独成一类，其余都按普通失败透传后端 message。 */
export type CandidateActionErrorInfo =
  | { kind: 'manual_conflict'; message: string; backendMessage: string; field?: ProfileExtractionField }
  | { kind: 'failed'; message: string };

export function classifyCandidateActionError(error: unknown): CandidateActionErrorInfo {
  const status = error && typeof error === 'object' ? (error as ErrorLike).status : undefined;
  const code = error && typeof error === 'object' ? (error as ErrorLike).code : undefined;
  const backendMessage = candidateErrorMessage(error);
  if (status === 409 && code === MANUAL_EDIT_CONFLICT_CODE) {
    return {
      kind: 'manual_conflict',
      message: MANUAL_OVERWRITE_CONFIRM,
      backendMessage,
      field: errorField(error)
    };
  }
  return { kind: 'failed', message: backendMessage };
}

/**
 * 确认区动作依赖（生产环境由 CaseInfoPanel 注入 api.*，测试注入假实现）。
 * listPending 必须在采纳/忽略成功后重新拉一次，保证「条目消失」不是纯本地推测。
 */
export interface CandidateReviewDeps {
  accept: (
    caseId: string,
    candidateId: string,
    options: { overwriteManual?: boolean }
  ) => Promise<{ profile?: CaseProfile | null }>;
  reject: (caseId: string, candidateId: string) => Promise<unknown>;
  listPending: (caseId: string) => Promise<ProfileCandidate[]>;
}

type CandidateActionFailure = { outcome: 'failed'; message: string; candidates?: ProfileCandidate[] };

async function failedCandidateAction(deps: CandidateReviewDeps, caseId: string, error: unknown): Promise<CandidateActionFailure> {
  const failure: CandidateActionFailure = { outcome: 'failed', message: candidateErrorMessage(error) };
  const { status, code } = (error as ErrorLike | null) ?? {};
  if (status === 409 && (code === 'PROFILE_CANDIDATE_DECIDED' || code === 'PROFILE_CANDIDATE_SOURCE_CHANGED')) {
    try {
      failure.candidates = await deps.listPending(caseId);
    } catch (refreshError) {
      failure.message += `。刷新待确认列表失败，${candidateErrorMessage(refreshError)}`;
    }
  }
  return failure;
}

export type CandidateAcceptOutcome =
  | { outcome: 'accepted'; profile: CaseProfile | null; candidates: ProfileCandidate[] }
  | { outcome: 'manual_conflict'; message: string; backendMessage: string; field?: ProfileExtractionField }
  | CandidateActionFailure;

export type CandidateRejectOutcome =
  | { outcome: 'rejected'; candidates: ProfileCandidate[] }
  | CandidateActionFailure;

/**
 * 采纳一条候选：
 * 1. 未带 overwriteManual 时先按 false 发送；
 * 2. 命中 409 手填保护 → 返回 manual_conflict（不写任何状态，等律师二次确认）；
 * 3. 成功 → 重新拉 pending 列表并带回服务端最新 profile，面板据此刷新概况。
 */
export async function acceptCandidateAndRefresh(
  deps: CandidateReviewDeps,
  caseId: string,
  candidateId: string,
  options: { overwriteManual?: boolean } = {}
): Promise<CandidateAcceptOutcome> {
  try {
    const result = await deps.accept(caseId, candidateId, {
      overwriteManual: options.overwriteManual === true
    });
    const candidates = await deps.listPending(caseId);
    return { outcome: 'accepted', profile: result.profile ?? null, candidates };
  } catch (error) {
    const info = classifyCandidateActionError(error);
    if (info.kind === 'manual_conflict') {
      return {
        outcome: 'manual_conflict',
        message: info.message,
        backendMessage: info.backendMessage,
        field: info.field
      };
    }
    return failedCandidateAction(deps, caseId, error);
  }
}

/** 忽略一条候选：成功后同样重新拉 pending 列表；失败把后端 message 交回面板。 */
export async function rejectCandidateAndRefresh(
  deps: CandidateReviewDeps,
  caseId: string,
  candidateId: string
): Promise<CandidateRejectOutcome> {
  try {
    await deps.reject(caseId, candidateId);
    const candidates = await deps.listPending(caseId);
    return { outcome: 'rejected', candidates };
  } catch (error) {
    return failedCandidateAction(deps, caseId, error);
  }
}
