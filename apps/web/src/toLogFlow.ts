/** 待办转日志：一次意图一个操作号；未决请求本机留存，结果未知只核对不重发。 */
import type { ConvertDeadlineToLogInput, DeadlineRecord } from '@litigation/shared';
import { newLogOperationId } from './caseLogRecovery';

export interface ToLogPendingRecord {
  operationId: string;
  request: Required<Pick<ConvertDeadlineToLogInput, 'date' | 'content' | 'completeDeadline'>> & {
    authorId: string | null;
    expectedUpdatedAt: string;
    intent: 'default' | 'new';
  };
  state: 'processing' | 'unknown';
  createdAt: string;
}

const STORAGE_KEY = 'litigation.toLog.pending.v1';

export function toLogPendingKey(caseId: string, deadlineId: string): string {
  return `${caseId}:${deadlineId}`;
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

function writeAll(map: Record<string, ToLogPendingRecord>): void {
  try {
    if (Object.keys(map).length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 本机存储不可用时不阻断提交，只是无法跨刷新保留未决提示
  }
}

export function readToLogPending(caseId: string, deadlineId: string): ToLogPendingRecord | null {
  const record = readAll()[toLogPendingKey(caseId, deadlineId)];
  return record && typeof record.operationId === 'string' ? record : null;
}

export function saveToLogPending(caseId: string, deadlineId: string, record: ToLogPendingRecord): void {
  const map = readAll();
  map[toLogPendingKey(caseId, deadlineId)] = record;
  writeAll(map);
}

export function clearToLogPending(caseId: string, deadlineId: string): void {
  const map = readAll();
  delete map[toLogPendingKey(caseId, deadlineId)];
  writeAll(map);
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
