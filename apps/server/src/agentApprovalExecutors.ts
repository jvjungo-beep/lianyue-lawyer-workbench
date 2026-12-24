import { registerAgentExecutor } from './agentApprovals.js';
import { bulkDismissCases, dismissCase } from './caseDismissalService.js';
import { cancelDailyCaseLogItem, deleteCaseLog } from './caseLogService.js';
import { executeDeleteCaseTodosLogs } from './caseTodosLogsBatchService.js';
import { closeCaseWatcher, deleteDocument } from './caseManager.js';
import { deleteCaseRow, getDb } from './db.js';
import { prepareTeamLogsForCaseRemoval } from './modules/teamCollab/teamLogLifecycle.js';
import { closeCaseRuntime } from './dshBridge.js';
import { syncLedgerFiles } from './ledgerService.js';
import { deleteDeadline } from './workflowService.js';
import { cancelStandaloneTodo } from './standaloneTodoService.js';

/**
 * 高危操作的真实执行器集中注册处（createApp 启动时调用一次）。
 * 初次调用与批准执行共用同一实现；只有破坏性/对外动作需要审批，
 * 常规归档、生成、新建、移动不进入此表（留痕不逐笔审批）。
 */
export function registerAllAgentExecutors(): void {
  registerAgentExecutor('dismiss_case', (args: { caseId: string }) => dismissCase(args.caseId));

  registerAgentExecutor('bulk_dismiss_cases', (args: { caseIds: string[] }) => bulkDismissCases(args.caseIds));

  registerAgentExecutor('delete_case', async (args: { caseId: string }) => {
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

  registerAgentExecutor('delete_case_log', (args: { caseId: string; logId: string }) =>
    deleteCaseLog(args.caseId, args.logId));

  registerAgentExecutor('delete_daily_case_log_item', (args: { batchId: string; itemId: string }) =>
    cancelDailyCaseLogItem(args));

  registerAgentExecutor('delete_case_todos_logs', (args: { caseId: string; deadlineIds: string[]; logIds: string[] }) =>
    executeDeleteCaseTodosLogs(args));
}
