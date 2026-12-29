import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { consumeDeadlineDeleteConfirmation } from './modules/caseManagement/deadlineDeletePreview.js';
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
  listDeadlineDeleteTargets,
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
  version?: string;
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
            op.expectedUpdatedAt || '',
            op.intent || 'default'
          ].join('|'));
          const converted = convertDeadlineToLogInTx(db, caseId, op.deadlineId, {
            date: op.date,
            content: op.content,
            authorId,
            completeDeadline: op.completeDeadline,
            expectedUpdatedAt: op.expectedUpdatedAt,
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

export function normalizedDeleteRequest(caseId: string, input: CaseTodosLogsDeleteInput) {
  assertRegisteredCase(caseId);
  for (const ids of [input.deadlineIds, input.logIds]) {
    if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim()))) {
      throw new CaseLogError('批量目标必须逐项给出有效 ID', 400);
    }
  }
  for (const targets of [input.deadlineTargets, input.logTargets]) {
    if (targets !== undefined && (!Array.isArray(targets) || targets.some(t => !t || typeof t !== 'object'))) {
      throw new CaseLogError('批量目标格式不正确', 400);
    }
  }
  const supplied = input.deadlineTargets ?? [];
  const logTargets = input.logTargets ?? [];
  const deadlineIds = [...new Set(input.deadlineIds ?? supplied.map(t => t.deadlineId))].sort();
  const logIds = [...new Set(input.logIds ?? logTargets.map(t => t.logId))].sort();
  if (supplied.some(t => !deadlineIds.includes(t.deadlineId)) || logTargets.some(t => !logIds.includes(t.logId))
    || new Set(supplied.map(t => t.deadlineId)).size !== supplied.length || new Set(logTargets.map(t => t.logId)).size !== logTargets.length) {
    throw new CaseLogError('删除目标与确认清单不符', 409, 'TARGET_CHANGED');
  }
  if (deadlineIds.length === 0 && logIds.length === 0) {
    throw new CaseLogError('请指定要删除的本案待办或日志 ID', 400);
  }
  if (deadlineIds.length + logIds.length > MAX_BATCH_OPS) {
    throw new CaseLogError(`单次最多删除 ${MAX_BATCH_OPS} 条记录`, 400);
  }

  if (deadlineIds.some(id => typeof id !== 'string' || !id.trim()) || logIds.some(id => typeof id !== 'string' || !id.trim())
    || (input.reason !== undefined && typeof input.reason !== 'string')) {
    throw new CaseLogError('删除对象或原因格式错误', 400);
  }
  return { deadlineIds, logIds };
}

export function validateAndBuildDeleteSummary(
  caseId: string,
  input: CaseTodosLogsDeleteInput
): {
  caseId: string;
  deadlineIds: string[];
  logIds: string[];
  items: DeleteTargetSummaryItem[];
  deadlineTargets: Array<{ deadlineId: string; expectedUpdatedAt: string }>;
} {
  const { deadlineIds, logIds } = normalizedDeleteRequest(caseId, input);
  const supplied = input.deadlineTargets ?? [];
  const items: DeleteTargetSummaryItem[] = [];
  const deadlineTargets: Array<{ deadlineId: string; expectedUpdatedAt: string }> = [];
  const expandedIds = new Set<string>();
  for (const deadlineId of deadlineIds) {
    const deadline = assertOwnedDeadline(caseId, deadlineId);
    const suppliedVersion = supplied.find(t => t.deadlineId === deadlineId);
    if (suppliedVersion && suppliedVersion.expectedUpdatedAt !== deadline.updatedAt) {
      throw new CaseLogError('待办版本已变化，请重新核对', 409, 'TARGET_CHANGED');
    }
    for (const target of listDeadlineDeleteTargets(deadline)) {
      if (expandedIds.has(target.id)) continue;
      expandedIds.add(target.id);
      deadlineTargets.push({ deadlineId: target.id, expectedUpdatedAt: target.updatedAt });
      items.push({
        kind: 'deadline', id: target.id, title: target.title, date: target.eventDate, version: target.updatedAt
      });
    }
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
  if (items.length > MAX_BATCH_OPS) throw new CaseLogError('展开同庭期登记后超过单批上限，请分批核对', 400);
  return { caseId, deadlineIds, logIds, items, deadlineTargets };
}

export function executeDeleteCaseTodosLogs(args: {
  caseId: string;
  deadlineIds: string[];
  logIds: string[];
  deadlineTargets?: Array<{ deadlineId: string; expectedUpdatedAt: string }>;
  logTargets?: Array<{ logId: string; expectedRevision: number; operationId: string; confirmationId?: string }>;
  agentApprovalId?: string;
  directConfirmation?: { scopeId: string; confirmed: boolean; targets: NonNullable<CaseTodosLogsDeleteInput['deadlineTargets']> };
}): { ok: true; caseId: string; deletedDeadlineIds: string[]; deletedLogIds: string[] } {
  assertRegisteredCase(args.caseId);
  const db = getDb();
  const deletedDeadlineIds: string[] = [];
  const deletedLogIds: string[] = [];
  const targetMap = new Map((args.deadlineTargets || []).map((target) => [target.deadlineId, target.expectedUpdatedAt]));

  db.exec('BEGIN IMMEDIATE');
  try {
    assertRegisteredCase(args.caseId);
    if (!Array.isArray(args.deadlineIds) || !Array.isArray(args.logIds) || (!args.deadlineIds.length && !args.logIds.length)
      || (!!args.directConfirmation === !!args.agentApprovalId)) {
      throw new CaseLogError('删除须经审批或本人确认', 409, 'CONFIRMATION_REQUIRED');
    }
    if (args.agentApprovalId) {
      const claimed = db.prepare(`SELECT a.args_json FROM agent_approvals a
        JOIN ux_approval_targets t ON t.approval_id=a.id WHERE a.id=? AND a.tool='delete_case_todos_logs'
          AND a.session_key=? AND a.status='approved' AND a.result_json IS NULL
          AND t.execution_state='executing' AND t.claim_id IS NOT NULL`).get(args.agentApprovalId, args.caseId);
      const original = claimed && JSON.parse(String(claimed.args_json));
      if (!original || !(['caseId','deadlineIds','deadlineTargets','logIds','logTargets'] as const)
        .every(key => isDeepStrictEqual(original[key], args[key]))) {
        throw new CaseLogError('未取得该批次对象的执行权，请核对审批单', 409, 'CONFIRMATION_REQUIRED');
      }
    }
    if (targetMap.size !== (args.deadlineTargets?.length ?? 0) || new Set(args.deadlineIds).size !== args.deadlineIds.length
      || new Set(args.logIds).size !== args.logIds.length || args.logIds.length !== (args.logTargets?.length ?? 0)) {
      throw new CaseLogError('目标清单缺失或重复', 409, 'TARGET_CHANGED');
    }
    for (const logId of args.logIds) {
      assertOwnedLog(args.caseId, logId);
      const target = args.logTargets?.find(item => item.logId === logId);
      if (!target?.operationId || currentLocalLogRevision(db, logId) !== target.expectedRevision) {
        throw new CaseLogError('日志版本已变化，请重新核对', 409, 'REVISION_CONFLICT');
      }
    }
    // 事务内一次性严格核对全体待办 ID、所属案、所见版本与完整影响集合；不允许跳过或现场替换版本。
    const planned: Array<{ deadlineId: string; expectedUpdatedAt: string }> = [];
    const expectedExpanded = new Set<string>();
    for (const deadlineId of args.deadlineIds || []) {
      if (deadlineId.startsWith('shared-')) {
        throw new CaseLogError('共享总控待办不支持在此批量删除', 400);
      }
      const current = getDeadline(deadlineId);
      if (!current) throw new CaseLogError(`未找到待办 ${deadlineId}`, 404);
      if (current.caseId !== args.caseId) {
        throw new CaseLogError(`禁止跨案删除其他案件的待办（${deadlineId}）`, 403, 'CASE_SCOPE_VIOLATION');
      }
      const expectedUpdatedAt = targetMap.get(deadlineId);
      if (!expectedUpdatedAt) {
        throw new CaseLogError(`待办 ${deadlineId} 缺少冻结版本，请重新核对并要求升级客户端`, 426, 'CLIENT_UPGRADE_REQUIRED');
      }
      if (current.updatedAt !== expectedUpdatedAt) {
        throw new CaseLogError(`待办 ${deadlineId} 版本已变化，请重新核对`, 409, 'DEADLINE_VERSION_CHANGED');
      }
      const expanded = listDeadlineDeleteTargets(current);
      for (const item of expanded) {
        if (item.caseId !== args.caseId) {
          throw new CaseLogError(`禁止跨案删除其他案件的待办（${item.id}）`, 403, 'CASE_SCOPE_VIOLATION');
        }
        const frozen = targetMap.get(item.id);
        if (!frozen || frozen !== item.updatedAt) {
          throw new CaseLogError('待办影响范围已变化，请重新核对', 409, 'DEADLINE_IMPACT_CHANGED');
        }
        expectedExpanded.add(item.id);
      }
      planned.push({ deadlineId, expectedUpdatedAt });
    }
    for (const frozenId of targetMap.keys()) {
      if (!expectedExpanded.has(frozenId)) {
        throw new CaseLogError('待办影响范围已变化，请重新核对', 409, 'DEADLINE_IMPACT_CHANGED');
      }
    }
    const direct = args.directConfirmation;
    if (direct) {
      for (const { deadlineId } of planned) {
        const target = direct.targets.find(item => item.deadlineId === deadlineId);
        if (!target) throw new CaseLogError('请逐项确认待办', 409, 'CONFIRMATION_REQUIRED');
        consumeDeadlineDeleteConfirmation({ ...target, scopeId: direct.scopeId, confirmed: direct.confirmed },
          listDeadlineDeleteTargets(assertOwnedDeadline(args.caseId, deadlineId)));
      }
    }
    const deletedSet = new Set<string>();
    for (const plan of planned) {
      if (deletedSet.has(plan.deadlineId)) continue;
      const res = deleteDeadlineInTx(plan.deadlineId, plan.expectedUpdatedAt);
      for (const id of res.deletedIds || []) {
        if (!expectedExpanded.has(id) || deletedSet.has(id)) throw new CaseLogError('实际删除清单不一致', 409, 'TARGET_CHANGED');
        deletedSet.add(id);
        deletedDeadlineIds.push(id);
      }
    }

    for (const logId of args.logIds || []) {
      const current = getCaseLog(logId);
      if (!current) throw new CaseLogError(`未找到日志 ${logId}`, 404);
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
    if (deletedSet.size !== expectedExpanded.size || deletedDeadlineIds.some(id => getDeadline(id))
      || deletedLogIds.length !== args.logIds.length || deletedLogIds.some(id => getCaseLog(id))) {
      throw new CaseLogError('删除结果回读与确认清单不符，已整批撤回', 409, 'TARGET_CHANGED');
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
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
