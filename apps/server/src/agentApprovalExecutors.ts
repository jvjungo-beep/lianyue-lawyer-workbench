import { registerAgentExecutor } from './agentApprovals.js';
import { bulkDismissCases, dismissCase, previewCaseDismissalImpact } from './caseDismissalService.js';
import { cancelDailyCaseLogItem, deleteCaseLog } from './caseLogService.js';
import { executeDeleteCaseTodosLogs } from './caseTodosLogsBatchService.js';
import { closeCaseWatcher, deleteDocument } from './caseManager.js';
import { deleteCaseRow, getDb } from './db.js';
import { prepareTeamLogsForCaseRemoval } from './modules/teamCollab/teamLogLifecycle.js';
import { closeCaseRuntime } from './dshBridge.js';
import { syncLedgerFiles } from './ledgerService.js';
import { deleteDeadline } from './workflowService.js';
import { cancelStandaloneTodo } from './standaloneTodoService.js';
import { collabMode } from './modules/teamCollab/remoteConfig.js';
import { deleteRemoteCaseLog } from './modules/teamCollab/remoteTeamLogService.js';

/**
 * 高危操作的真实执行器集中注册处（createApp 启动时调用一次）。
 * 初次调用与批准执行共用同一实现；只有破坏性/对外动作需要审批，
 * 常规归档、生成、新建、移动不进入此表（留痕不逐笔审批）。
 */
export function registerAllAgentExecutors(): void {
  // 移出必须带本人确认过的影响清单摘要；状态变化或缺摘要一律零执行。
  registerAgentExecutor('dismiss_case', (args: { caseId: string; impactDigest?: string; confirmed?: boolean }) => {
    if (args.confirmed !== true || !args.impactDigest) {
      throw Object.assign(new Error('移出需要先查看影响清单并二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
    }
    const impact = previewCaseDismissalImpact(args.caseId);
    if (impact.digest !== args.impactDigest) {
      throw Object.assign(new Error('影响清单已变化，请重新查看并确认'), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
    }
    return dismissCase(args.caseId);
  });

  registerAgentExecutor('bulk_dismiss_cases', (args: { caseIds: string[]; confirmations?: Array<{ caseId?: string; impactDigest?: string; confirmed?: boolean }> }) => {
    const byId = new Map((args.confirmations || []).map((item) => [item.caseId || '', item]));
    for (const caseId of args.caseIds || []) {
      const confirmation = byId.get(caseId);
      if (!confirmation || confirmation.confirmed !== true || !confirmation.impactDigest) {
        throw Object.assign(new Error('批量移出必须逐案查看影响清单并二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
      }
      if (previewCaseDismissalImpact(caseId).digest !== confirmation.impactDigest) {
        throw Object.assign(new Error('影响清单已变化，请重新查看并确认'), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
      }
    }
    return bulkDismissCases(args.caseIds);
  });

  registerAgentExecutor('delete_case', async (args: { caseId: string; impactDigest?: string; confirmed?: boolean }) => {
    if (args.confirmed !== true || !args.impactDigest) {
      throw Object.assign(new Error('删除案件登记需要先查看影响清单并二次确认'), { statusCode: 409, code: 'DISMISS_CONFIRMATION_REQUIRED' });
    }
    if (previewCaseDismissalImpact(args.caseId).digest !== args.impactDigest) {
      throw Object.assign(new Error('影响清单已变化，请重新查看并确认'), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
    }
    await closeCaseRuntime(args.caseId);
    await closeCaseWatcher(args.caseId);
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      prepareTeamLogsForCaseRemoval(db, args.caseId);
      deleteCaseRow(args.caseId);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    syncLedgerFiles();
    return { ok: true };
  });

  registerAgentExecutor('delete_document', (args: { docId: string }) => {
    deleteDocument(args.docId);
    return { ok: true };
  });

  registerAgentExecutor('delete_deadline', (args: { deadlineId: string; expectedUpdatedAt: string }) =>
    deleteDeadline(args.deadlineId, args.expectedUpdatedAt));

  registerAgentExecutor('delete_standalone_todo', (args: { id: string; expectedUpdatedAt: string }) => ({
    todo: cancelStandaloneTodo(args.id, args.expectedUpdatedAt)
  }));

  registerAgentExecutor('delete_case_log', async (args: {
    caseId: string; logId: string; expectedRevision?: number; operationId?: string; confirmationId?: string; reason?: string; agentApprovalId?: string;
  }) => {
    if (collabMode() === 'remote') {
      if (args.expectedRevision === undefined || !args.operationId || !args.confirmationId) {
        throw new Error('远程删除审批缺少所见版本、操作号或一次性确认');
      }
      await deleteRemoteCaseLog(args.caseId, args.logId, {
        expectedRevision: args.expectedRevision,
        operationId: args.operationId,
        confirmationId: args.confirmationId,
        ...(args.reason ? { reason: args.reason } : {})
      });
      return { id: args.logId, caseId: args.caseId, deleted: true, operationId: args.operationId, scope: 'team' };
    }
    return deleteCaseLog(args.caseId, args.logId, {
      ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
      ...(args.operationId ? { operationId: args.operationId } : {}),
      ...(args.confirmationId ? { confirmationId: args.confirmationId } : {}),
      ...(args.reason ? { reason: args.reason } : {}),
      ...(args.agentApprovalId ? { agentApprovalId: args.agentApprovalId } : {})
    });
  });

  registerAgentExecutor('delete_daily_case_log_item', (args: { batchId: string; itemId: string }) =>
    cancelDailyCaseLogItem(args));

  registerAgentExecutor('delete_case_todos_logs', (args: { caseId: string; deadlineIds: string[]; logIds: string[] }) =>
    executeDeleteCaseTodosLogs(args));
}
