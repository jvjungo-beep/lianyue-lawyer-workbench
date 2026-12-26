import { randomUUID } from 'node:crypto';
import type {
  CaseLogEntry,
  CaseProfile,
  CaseTodosLogsBatchOperation,
  CaseTodosLogsBatchResult,
  CaseTodosLogsDeleteInput,
  DeadlineRecord
} from '@litigation/shared';
import {
  addCaseLogInTx,
  CaseLogError,
  convertDeadlineToLogInTx,
  deleteCaseLogInTx,
  getCaseLog,
  listCaseLogs,
  updateCaseLogInTx
} from './caseLogService.js';
import { getCaseRow, getDb } from './db.js';
import { currentLocalLogRevision } from './modules/teamCollab/localLogVersions.js';
import { stableOperationUuid } from './modules/teamCollab/operationIds.js';
import { formatDeadlineAsLogContent } from './caseLogService.js';
import {
  completeDeadlineWithNextInTx,
  createDeadlineInTx,
  deleteDeadlineInTx,
  editDeadlineInTx,
  getDeadline,
  listDeadlines,
  rescheduleDeadlineInTx,
  setDeadlineStatusInTx,
  triggerLedgerRefresh
} from './workflowService.js';

const MAX_BATCH_OPS = 100;

export interface CaseTodosLogsSnapshot {
  caseId: string;
  profile: CaseProfile;
  deadlines: DeadlineRecord[];
  logs: CaseLogEntry[];
}

export interface DeleteTargetSummaryItem {
  kind: 'deadline' | 'log';
  id: string;
  title: string;
  date?: string;
}

function assertRegisteredCase(caseId: string): CaseProfile {
  const row = getCaseRow(caseId);
  if (!row || row.profile.excluded) {
    throw new CaseLogError('案件不存在或已移除，不能操作', 404);
  }
  return row.profile;
}

function assertOwnedDeadline(caseId: string, deadlineId: string): DeadlineRecord {
  if (!deadlineId || typeof deadlineId !== 'string') {
    throw new CaseLogError('待办 ID 无效', 400);
  }
  if (deadlineId.startsWith('shared-')) {
    throw new CaseLogError('共享总控待办不支持本地批量改删，请在总控或单条操作中核对', 400);
  }
  const target = getDeadline(deadlineId);
  if (!target) {
    throw new CaseLogError(`未找到待办 ${deadlineId}`, 404);
  }
  if (target.caseId !== caseId) {
    throw new CaseLogError(`禁止跨案操作其他案件的待办事项（${deadlineId}）`, 403, 'CASE_SCOPE_VIOLATION');
  }
  return target;
}

function assertOwnedLog(caseId: string, logId: string): CaseLogEntry {
  if (!logId || typeof logId !== 'string') {
    throw new CaseLogError('日志 ID 无效', 400);
  }
  const target = getCaseLog(logId);
  if (!target) {
    throw new CaseLogError(`未找到日志 ${logId}`, 404);
  }
  if (target.caseId !== caseId) {
    throw new CaseLogError(`禁止跨案操作其他案件的日志（${logId}）`, 403, 'CASE_SCOPE_VIOLATION');
  }
  return target;
}

function wrapWorkflowError(error: unknown): never {
  if (error instanceof CaseLogError) throw error;
  const typed = error as Error & { statusCode?: number; code?: string };
  const status = typed.statusCode === 403 || typed.statusCode === 404 || typed.statusCode === 409 ? typed.statusCode : 400;
  throw new CaseLogError(typed.message || String(error), status, typed.code);
}

export function getCaseTodosAndLogsSnapshot(caseId: string, sharedDeadlines?: DeadlineRecord[]): CaseTodosLogsSnapshot {
  const profile = assertRegisteredCase(caseId);
  return {
    caseId,
    profile,
    deadlines: sharedDeadlines ?? listDeadlines(caseId),
    logs: listCaseLogs(caseId)
  };
}

export function applyCaseTodosLogsBatch(
  caseId: string,
  operations: CaseTodosLogsBatchOperation[],
  options?: { defaultAuthorId?: string | null }
): CaseTodosLogsBatchResult {
  assertRegisteredCase(caseId);
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new CaseLogError('请提供至少一条待办或日志批量操作', 400);
  }
  if (operations.length > MAX_BATCH_OPS) {
    throw new CaseLogError(`单次批量操作最多支持 ${MAX_BATCH_OPS} 条`, 400);
  }

  const db = getDb();
  const applied: CaseTodosLogsBatchResult['applied'] = [];
  const pendingDeleteLogIds = new Set<string>();
  let touchedDeadlines = false;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [index, op] of operations.entries()) {
      if (!op || typeof op !== 'object' || typeof op.op !== 'string') {
        throw new CaseLogError(`第 ${index + 1} 条操作格式无效`, 400);
      }

      switch (op.op) {
        case 'create_deadline': {
          const rawWithCase = op as typeof op & { caseId?: string };
          if (rawWithCase.caseId && rawWithCase.caseId !== caseId) {
            throw new CaseLogError('禁止跨案创建其他案件的待办事项', 403, 'CASE_SCOPE_VIOLATION');
          }
          try {
            const created = createDeadlineInTx({
              caseId,
              eventType: op.eventType,
              title: op.title,
              eventDate: op.eventDate,
              eventTime: op.eventTime,
              place: op.place,
              owner: op.owner,
              notes: op.notes,
              remindBeforeDays: op.remindBeforeDays,
              propertySummary: op.propertySummary,
              preservationCourt: op.preservationCourt,
              operationId: op.operationId
            });
            touchedDeadlines = true;
            applied.push({ index, op: op.op, id: created.id, summary: `新增待办「${created.title}」（${created.eventDate}）` });
          } catch (error) {
            wrapWorkflowError(error);
          }
          break;
        }

        case 'edit_deadline': {
          const current = assertOwnedDeadline(caseId, op.deadlineId);
          try {
            const updated = editDeadlineInTx(op.deadlineId, {
              expectedUpdatedAt: op.expectedUpdatedAt || current.updatedAt,
              ...(op.title !== undefined ? { title: op.title } : {}),
              ...(op.eventType !== undefined ? { eventType: op.eventType } : {}),
              ...(op.eventDate !== undefined ? { eventDate: op.eventDate } : {}),
              ...(op.eventTime !== undefined ? { eventTime: op.eventTime } : {}),
              ...(op.place !== undefined ? { place: op.place } : {}),
              ...(op.owner !== undefined ? { owner: op.owner } : {}),
              ...(op.notes !== undefined ? { notes: op.notes } : {}),
              ...(op.remindBeforeDays !== undefined ? { remindBeforeDays: op.remindBeforeDays } : {}),
              ...(op.propertySummary !== undefined ? { propertySummary: op.propertySummary } : {}),
              ...(op.preservationCourt !== undefined ? { preservationCourt: op.preservationCourt } : {})
            });
            touchedDeadlines = true;
            applied.push({ index, op: op.op, id: updated.id, summary: `修改待办「${updated.title}」` });
          } catch (error) {
            wrapWorkflowError(error);
          }
          break;
        }

        case 'reschedule_deadline': {
          const current = assertOwnedDeadline(caseId, op.deadlineId);
          try {
            const updated = rescheduleDeadlineInTx(
              op.deadlineId,
              op.eventDate,
              op.eventTime || '',
              op.expectedUpdatedAt || current.updatedAt
            );
            touchedDeadlines = true;
            applied.push({ index, op: op.op, id: updated.id, summary: `改期待办「${updated.title}」至 ${updated.eventDate}` });
          } catch (error) {
            wrapWorkflowError(error);
          }
          break;
        }

        case 'complete_deadline': {
          const current = assertOwnedDeadline(caseId, op.deadlineId);
          try {
            const res = completeDeadlineWithNextInTx(
              op.deadlineId,
              op.result || '',
              op.next,
              op.expectedUpdatedAt || current.updatedAt
            );
            touchedDeadlines = true;
            applied.push({
              index,
              op: op.op,
              id: res.completed.id,
              summary: res.next ? `办结待办「${res.completed.title}」并派生下一节点` : `办结待办「${res.completed.title}」`
            });
          } catch (error) {
            wrapWorkflowError(error);
          }
          break;
        }

        case 'set_deadline_status': {
          const current = assertOwnedDeadline(caseId, op.deadlineId);
          try {
            const updated = setDeadlineStatusInTx(
              op.deadlineId,
              op.status,
              op.result,
              op.expectedUpdatedAt || current.updatedAt
            );
            touchedDeadlines = true;
            applied.push({ index, op: op.op, id: updated.id, summary: `更新待办「${updated.title}」状态为 ${updated.status}` });
          } catch (error) {
            wrapWorkflowError(error);
          }
          break;
        }

        case 'convert_deadline_to_log': {
          const current = assertOwnedDeadline(caseId, op.deadlineId);
          const authorId = op.authorId !== undefined ? op.authorId : (options?.defaultAuthorId ?? null);
          // 批量里的稳定子号：缺省按 主体+来源+待办+内容+所见版本 派生，重试复用同一号。
          const operationId = op.operationId || stableOperationUuid([
            'batch-convert-deadline-to-log',
            caseId,
            op.deadlineId,
            authorId ?? 'anonymous',
            op.date || '',
            (op.content ?? formatDeadlineAsLogContent(current)).trim(),
            String(op.completeDeadline !== false),
            op.expectedUpdatedAt || current.updatedAt,
            op.intent || 'default'
          ].join('|'));
          const converted = convertDeadlineToLogInTx(db, caseId, op.deadlineId, {
            date: op.date,
            content: op.content,
            authorId,
            completeDeadline: op.completeDeadline,
            expectedUpdatedAt: op.expectedUpdatedAt || current.updatedAt,
            operationId,
            intent: op.intent
          });
          if (converted.completed) touchedDeadlines = true;
          applied.push({
            index,
            op: op.op,
            id: converted.log.id,
            summary: `待办「${current.title}」已转为日志${converted.completed ? '并办结' : ''}`
          });
          break;
        }

        case 'create_log': {
          const rawWithCase = op as typeof op & { caseId?: string };
          if (rawWithCase.caseId && rawWithCase.caseId !== caseId) {
            throw new CaseLogError('禁止跨案创建其他案件的日志', 403, 'CASE_SCOPE_VIOLATION');
          }
          const authorId = op.authorId !== undefined ? op.authorId : (options?.defaultAuthorId ?? null);
          const created = addCaseLogInTx(db, caseId, {
            date: op.date,
            content: op.content,
            operationId: op.operationId || `batch-log:${randomUUID()}`,
            authorId
          });
          applied.push({ index, op: op.op, id: created.id, summary: `新增 ${created.date} 办案日志` });
          break;
        }

        case 'update_log': {
          const updated = updateCaseLogInTx(db, caseId, op.logId, {
            date: op.date, content: op.content, expectedRevision: op.expectedRevision, operationId: op.operationId
          });
          applied.push({ index, op: op.op, id: updated.id, summary: `更新 ${updated.date} 办案日志` });
          break;
        }

        case 'merge_logs': {
          assertOwnedLog(caseId, op.targetLogId);
          const sourceIds = Array.isArray(op.sourceLogIds) ? op.sourceLogIds : [];
          for (const sourceId of sourceIds) {
            assertOwnedLog(caseId, sourceId);
            const expected = op.sourceRevisions?.[sourceId];
            if (expected === undefined || currentLocalLogRevision(db, sourceId) !== expected) {
              throw new CaseLogError(`合并来源日志 ${sourceId} 已变化或缺少所见版本，整组未修改`, 409, 'REVISION_CONFLICT');
            }
          }
          const updated = updateCaseLogInTx(db, caseId, op.targetLogId, {
            date: op.date, content: op.content, expectedRevision: op.expectedRevision, operationId: op.operationId
          });
          for (const sourceId of sourceIds) {
            if (sourceId !== op.targetLogId) pendingDeleteLogIds.add(sourceId);
          }
          applied.push({
            index,
            op: op.op,
            id: updated.id,
            summary: `已将合并正文写入日志 ${updated.id}（其余 ${pendingDeleteLogIds.size} 条旧日志需二次确认后删除）`
          });
          break;
        }

        default:
          throw new CaseLogError(`不支持的批量操作类型：${String((op as { op?: unknown }).op)}`, 400);
      }
    }

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (touchedDeadlines) triggerLedgerRefresh();

  const pendingList = Array.from(pendingDeleteLogIds);
  return {
    ok: true,
    caseId,
    applied,
    ...(pendingList.length ? { pendingDeleteLogIds: pendingList } : {}),
    deadlines: listDeadlines(caseId),
    logs: listCaseLogs(caseId)
  };
}

export function validateAndBuildDeleteSummary(
  caseId: string,
  input: CaseTodosLogsDeleteInput
): { caseId: string; deadlineIds: string[]; logIds: string[]; items: DeleteTargetSummaryItem[] } {
  assertRegisteredCase(caseId);
  const deadlineIds = Array.from(new Set((input.deadlineIds || []).filter((id) => typeof id === 'string' && id.trim())));
  const logIds = Array.from(new Set([
    ...(input.logIds || []), ...(input.logTargets || []).map(target => target.logId)
  ].filter((id) => typeof id === 'string' && id.trim())));
  if (deadlineIds.length === 0 && logIds.length === 0) {
    throw new CaseLogError('请指定要删除的本案待办或日志 ID', 400);
  }
  if (deadlineIds.length + logIds.length > MAX_BATCH_OPS) {
    throw new CaseLogError(`单次最多删除 ${MAX_BATCH_OPS} 条记录`, 400);
  }

  const items: DeleteTargetSummaryItem[] = [];
  for (const deadlineId of deadlineIds) {
    const deadline = assertOwnedDeadline(caseId, deadlineId);
    items.push({
      kind: 'deadline',
      id: deadline.id,
      title: deadline.title,
      date: deadline.eventDate
    });
  }
  for (const logId of logIds) {
    const log = assertOwnedLog(caseId, logId);
    const preview = log.content.length > 48 ? `${log.content.slice(0, 48)}…` : log.content;
    items.push({
      kind: 'log',
      id: log.id,
      title: preview,
      date: log.date
    });
  }
  return { caseId, deadlineIds, logIds, items };
}

export function executeDeleteCaseTodosLogs(args: {
  caseId: string;
  deadlineIds: string[];
  logIds: string[];
  logTargets?: Array<{ logId: string; expectedRevision: number; operationId: string; confirmationId?: string }>;
  agentApprovalId?: string;
}): { ok: true; caseId: string; deletedDeadlineIds: string[]; deletedLogIds: string[] } {
  assertRegisteredCase(args.caseId);
  const db = getDb();
  const deletedDeadlineIds: string[] = [];
  const deletedLogIds: string[] = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const deadlineId of args.deadlineIds || []) {
      if (deadlineId.startsWith('shared-')) {
        throw new CaseLogError('共享总控待办不支持在此批量删除', 400);
      }
      const current = getDeadline(deadlineId);
      if (!current) continue;
      if (current.caseId !== args.caseId) {
        throw new CaseLogError(`禁止跨案删除其他案件的待办（${deadlineId}）`, 403, 'CASE_SCOPE_VIOLATION');
      }
      const res = deleteDeadlineInTx(deadlineId, current.updatedAt);
      deletedDeadlineIds.push(...(res.deletedIds || [deadlineId]));
    }

    for (const logId of args.logIds || []) {
      const current = getCaseLog(logId);
      if (!current) continue;
      if (current.caseId !== args.caseId) {
        throw new CaseLogError(`禁止跨案删除其他案件的日志（${logId}）`, 403, 'CASE_SCOPE_VIOLATION');
      }
      const target = args.logTargets?.find(item => item.logId === logId);
      if (!target) throw new CaseLogError(`日志 ${logId} 缺少删除版本与固定操作号`, 426, 'CLIENT_UPGRADE_REQUIRED');
      deleteCaseLogInTx(db, args.caseId, logId, {
        expectedRevision: target.expectedRevision,
        operationId: target.operationId,
        ...(target.confirmationId ? { confirmationId: target.confirmationId } : {}),
        ...(args.agentApprovalId ? { agentApprovalId: args.agentApprovalId } : {})
      });
      deletedLogIds.push(logId);
    }

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (deletedDeadlineIds.length > 0) triggerLedgerRefresh();
  return {
    ok: true,
    caseId: args.caseId,
    deletedDeadlineIds: Array.from(new Set(deletedDeadlineIds)),
    deletedLogIds: Array.from(new Set(deletedLogIds))
  };
}
