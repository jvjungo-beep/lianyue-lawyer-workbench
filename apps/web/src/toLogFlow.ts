/** 待办转日志：一次意图一个操作号；未决请求本机留存，结果未知只核对不重发。 */
import type { ConvertDeadlineToLogInput, DeadlineRecord } from '@litigation/shared';
import { newLogOperationId } from './caseLogRecovery';

export interface ToLogPendingRecord {
  operationId: string;
  ownerKey?: string;
  request: Required<Pick<ConvertDeadlineToLogInput, 'date' | 'content' | 'completeDeadline'>> & {
    authorId: string | null;
    expectedUpdatedAt: string;
    intent: 'default' | 'new';
  };
  state: 'processing' | 'unknown';
  createdAt: string;
}

const STORAGE_KEY = 'litigation.toLog.pending.v2';

export function toLogPendingKey(ownerKey: string, caseId: string, deadlineId: string): string {
  return `${ownerKey}|${caseId}|${deadlineId}`;
}

/** 与服务端一致的客户可读文本，用于首次确认时展示和冻结正文。 */
export function formatDeadlineAsLogContent(deadline: Pick<DeadlineRecord, 'title' | 'eventType' | 'place' | 'result' | 'notes'>): string {
  const title = (deadline.title || '').trim();
  const type = (deadline.eventType || '').trim();
  const header = type && type !== '其他' && !title.includes(type) ? `${title}（${type}）` : title;
  const parts = [header];
  if (deadline.place?.trim()) parts.push(`地点：${deadline.place.trim()}`);
  const detail = (deadline.result || deadline.notes || '').trim();
  if (detail) parts.push(detail);
  return parts.join('；');
}

function readAll(): Record<string, ToLogPendingRecord> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, ToLogPendingRecord> : {};
  } catch {
    return {};
  }
}

function writeAll(map: Record<string, ToLogPendingRecord>): boolean {
  try {
    if (Object.keys(map).length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    // 网页缓存只是加速；持久化由本机私有层接口负责，失败时向上层如实报告。
    return false;
  }
}

/** 旧缓存归属不明时不读取、不自动重交；仅同主体精确键可读。 */
export function readToLogPending(ownerKey: string, caseId: string, deadlineId: string): ToLogPendingRecord | null {
  const record = readAll()[toLogPendingKey(ownerKey, caseId, deadlineId)];
  if (!record || typeof record.operationId !== 'string') return null;
  if (record.ownerKey !== undefined && record.ownerKey !== ownerKey) return null;
  return record;
}

export function saveToLogPending(ownerKey: string, caseId: string, deadlineId: string, record: ToLogPendingRecord): boolean {
  const map = readAll();
  map[toLogPendingKey(ownerKey, caseId, deadlineId)] = { ...record, ownerKey };
  return writeAll(map);
}

export function clearToLogPending(ownerKey: string, caseId: string, deadlineId: string): boolean {
  const map = readAll();
  const key = toLogPendingKey(ownerKey, caseId, deadlineId);
  if (!(key in map)) return true;
  delete map[key];
  return writeAll(map);
}

export function newToLogOperationId(): string {
  return newLogOperationId('to-log');
}

export interface ToLogRequestDraft {
  date: string;
  content: string;
  completeDeadline: boolean;
  authorId: string | null;
  expectedUpdatedAt: string;
  intent: 'default' | 'new';
}

export function buildToLogRequest(draft: ToLogRequestDraft): ConvertDeadlineToLogInput & { operationId: string } {
  return {
    operationId: newToLogOperationId(),
    date: draft.date,
    content: draft.content,
    authorId: draft.authorId,
    completeDeadline: draft.completeDeadline,
    expectedUpdatedAt: draft.expectedUpdatedAt,
    intent: draft.intent
  };
}

export interface ToLogLookupView {
  logSaved: boolean;
  deadlineDone: boolean;
  partial: boolean;
  /** 权威端明确证明未执行（not_found），可解除本机 pending 后按原请求重新提交。 */
  canRetry: boolean;
  message: string;
  logId?: string;
  warning?: string;
}

/** 解释按原操作号回查的结果：普通日志回执只能证明写日志，办结状态单独确认。 */
export function interpretToLogLookup(response: unknown): ToLogLookupView {
  const record = (response || {}) as {
    state?: string;
    partial?: boolean;
    completionWarning?: string;
    steps?: {
      log?: { state?: string; referenceId?: string };
      deadline?: { state?: string; message?: string };
    };
    log?: { id?: string };
  };
  const logStep = record.steps?.log;
  const deadlineStep = record.steps?.deadline;
  if (logStep) {
    const logSaved = logStep.state === 'committed';
    const deadlineDone = deadlineStep?.state === 'committed';
    const warning = record.completionWarning || deadlineStep?.message || undefined;
    const canRetry = !logSaved && (record.state === 'not_found' || (record as { authoritativeNotFound?: boolean }).authoritativeNotFound === true);
    return {
      logSaved,
      deadlineDone,
      partial: Boolean(record.partial) || (logSaved && !deadlineDone && deadlineStep?.state === 'manual') || deadlineStep?.state === 'conflict',
      canRetry,
      message: logSaved
        ? deadlineDone
          ? '日志已保存，原待办已办结。'
          : warning
            ? `日志已保存；${warning}`
            : deadlineStep?.state === 'skipped'
              ? '日志已保存；按请求未变更原待办。'
              : '日志已保存，办结结果待核实。'
        : canRetry
          ? '权威记录显示该请求尚未执行，可解除未决后重新提交。'
          : '尚未查到已保存的日志回执，不会自动重发。',
      logId: logStep.referenceId || record.log?.id,
      warning
    };
  }
  if (record.state === 'committed') {
    const id = (record as { log?: { id?: string }; logId?: string }).log?.id || (record as { logId?: string }).logId;
    return { logSaved: true, deadlineDone: false, partial: false, canRetry: false, message: '已查到写日志回执。', logId: id };
  }
  if (record.state === 'not_found' || (record as { authoritativeNotFound?: boolean }).authoritativeNotFound === true) {
    return {
      logSaved: false,
      deadlineDone: false,
      partial: false,
      canRetry: true,
      message: '权威记录显示该请求尚未执行，可解除未决后重新提交。'
    };
  }
  return { logSaved: false, deadlineDone: false, partial: false, canRetry: false, message: '尚未查到回执；不会自动重发，请稍后再核对。' };
}

/** 是否属于结果未知（网络/5xx），只有这类才保留未决并只给「核对结果」。 */
export function isUnknownToLogError(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  if (status === undefined) return true;
  return status === 0 || status >= 500;
}

/** 撤权/无权限/网络异常不解锁未决；不得把它解释为「明确未执行」。 */
export function isPendingLockingError(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  if (status === undefined) return true;
  return status === 0 || status === 401 || status === 403 || status >= 500;
}
