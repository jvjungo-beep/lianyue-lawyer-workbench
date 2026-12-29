import fs from 'node:fs';
import path from 'node:path';
import type { ApprovalTarget } from './modules/system/approvalTargets.js';
import { registerAgentExecutor } from './agentApprovals.js';
import { bulkDismissCases, dismissCase, previewCaseDismissalImpact, removeDismissal, restoreDismissal } from './caseDismissalService.js';
import { cancelDailyCaseLogItem, deleteCaseLog } from './caseLogService.js';
import { executeDeleteCaseTodosLogs } from './caseTodosLogsBatchService.js';
import { closeCaseWatcher, computeSha256, deleteDocument, relocateCaseFolder, resolveSafeCasePath } from './caseManager.js';
import { setCaseExcluded } from './caseExclusion.js';
import { cleanupStandaloneContractReviewCases } from './contractReviewCleanup.js';
import { getPortableId } from './caseIdentity.js';
import { readCaseIdentityMarker } from './caseIdentityMarker.js';
import { resolveDuplicateCaseIdentity, upsertCaseIdentityCache } from './modules/caseManagement/folderTagService.js';
import { deleteCaseRow, getCaseRow as getCaseRowForExecutor, getDb, getDocument } from './db.js';
import { prepareTeamLogsForCaseRemoval } from './modules/teamCollab/teamLogLifecycle.js';
import { closeCaseRuntime } from './dshBridge.js';
import { syncLedgerFiles } from './ledgerService.js';
import { deleteDeadline } from './workflowService.js';
import { cancelStandaloneTodo } from './standaloneTodoService.js';
import { collabMode } from './modules/teamCollab/remoteConfig.js';
import { deleteRemoteCaseLog } from './modules/teamCollab/remoteTeamLogService.js';
import { ensureLogLocalSchemaV2, isLogTakenOverByV2 } from './modules/teamCollab/logLocalStoreV2.js';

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
    if (previewCaseDismissalImpact(args.caseId).digest !== args.impactDigest) {
      throw Object.assign(new Error('删除前影响清单已变化'), { statusCode: 409, code: 'DISMISS_IMPACT_CHANGED' });
    }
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

  registerAgentExecutor('set_case_excluded', (args: { caseId: string; excluded?: boolean }) => {
    const profile = setCaseExcluded(args.caseId, Boolean(args.excluded));
    syncLedgerFiles();
    return { profile };
  });

  registerAgentExecutor('restore_case_dismissal', (args: { id: string; addFolderTag?: boolean; confirmed?: boolean }) => {
    if (args.confirmed !== true) {
      throw Object.assign(new Error('恢复登记需要本人二次确认'), { statusCode: 409, code: 'CONFIRMATION_REQUIRED' });
    }
    const result = restoreDismissal(args.id, { addFolderTag: args.addFolderTag === true });
    syncLedgerFiles();
    return result;
  });

  registerAgentExecutor('remove_case_dismissal', (args: { id: string; confirmed?: boolean }) => {
    if (args.confirmed !== true) {
      throw Object.assign(new Error('解除排除需要本人二次确认'), { statusCode: 409, code: 'CONFIRMATION_REQUIRED' });
    }
    return { ok: true, removed: removeDismissal(args.id) };
  });

  registerAgentExecutor('cleanup_contract_review_cases', async (args: {
    confirmations?: Array<{ caseId?: string; impactDigest?: string; confirmed?: boolean }>;
  }) => cleanupStandaloneContractReviewCases({ dryRun: false, confirmations: args.confirmations || [] }));

  registerAgentExecutor('resolve_duplicate_case_identity', async (args: {
    caseId?: string;
    targetPath: string;
    resolution: 'reissue_new' | 'relocate_existing';
    confirmed?: boolean;
    expectedKeyVersion?: number;
    expectedRootPath?: string;
  }) => {
    if (args.confirmed !== true) {
      throw Object.assign(new Error('解决重复案件 ID 必须先经过二次确认'), { statusCode: 400 });
    }
    if (args.resolution !== 'relocate_existing') {
      return resolveDuplicateCaseIdentity({
        caseId: args.caseId,
        targetPath: args.targetPath,
        resolution: 'reissue_new',
        confirmed: true
      });
    }
    if (!args.caseId) throw Object.assign(new Error('重绑现有案件时必须提供 caseId'), { statusCode: 400 });
    const row = getCaseRowForExecutor(args.caseId);
    if (!row) throw Object.assign(new Error('原案件不存在'), { statusCode: 404 });
    const target = path.resolve(args.targetPath);
    if (fs.existsSync(row.rootPath) && path.resolve(row.rootPath) !== target) {
      throw Object.assign(new Error('原路径仍存在于磁盘，禁止在两份活目录并存时直接改绑；请先为副本重新生成独立 ID'), {
        statusCode: 409,
        code: 'OLD_PATH_STILL_EXISTS'
      });
    }
    const current = getDb().prepare('SELECT COALESCE(mapping_version, 1) AS v FROM cases WHERE id = ?')
      .get(args.caseId) as { v: number } | undefined;
    const expectedKeyVersion = typeof args.expectedKeyVersion === 'number'
      ? args.expectedKeyVersion
      : Number(current?.v || 1);
    const relocated = await relocateCaseFolder(args.caseId, {
      newPath: target,
      expectedKeyVersion,
      ...(args.expectedRootPath ? { expectedRootPath: args.expectedRootPath } : {}),
      acknowledgeManual: true,
      reason: '解决重复案件标识'
    });
    const portableId = relocated.portableId || getPortableId(args.caseId);
    if (!portableId) throw Object.assign(new Error('目标文件夹缺少有效身份标识'), { statusCode: 400 });
    const marker = readCaseIdentityMarker(target);
    upsertCaseIdentityCache(args.caseId, {
      portableCaseId: portableId,
      keyVersion: marker.state === 'ok' ? marker.marker.keyVersion : 1,
      syncState: 'ok'
    });
    return { ok: true, resolution: 'relocate_existing', portableCaseId: portableId, rootPath: relocated.rootPath };
  });

  registerAgentExecutor('delete_document', (args: { docId: string; approvedTargets?: ApprovalTarget[] }) => {
    // 执行前重新校验登记、所属案、真实路径与磁盘内容，对象失踪不得按成功返回。
    const document = getDocument(args.docId);
    if (!document) throw Object.assign(new Error('待删除文件登记不存在或已变更，无法执行'), { statusCode: 404, code: 'DOCUMENT_NOT_FOUND' });
    const frozen = args.approvedTargets?.[0];
    if (!document.sha256 || path.isAbsolute(document.relPath) || document.relPath.split(/[\\/]/).includes('..')
      || (frozen && (frozen.id !== document.id || frozen.caseId !== document.caseId || frozen.relPath !== document.relPath || frozen.version !== document.sha256))) {
      throw Object.assign(new Error('文件所属案、路径或登记版本已变化'), { statusCode: 409, code: 'TARGET_CHANGED' });
    }
    const caseRow = getCaseRowForExecutor(document.caseId);
    if (!caseRow) throw Object.assign(new Error('待删除文件所属案件不存在'), { statusCode: 404, code: 'CASE_NOT_FOUND' });
    let absPath = '';
    try {
      absPath = resolveSafeCasePath(caseRow.rootPath, document.relPath);
    } catch {
      throw Object.assign(new Error('待删除文件路径超出案件目录，拒绝执行'), { statusCode: 400, code: 'DOCUMENT_PATH_INVALID' });
    }
    if (!fs.existsSync(absPath)) throw Object.assign(new Error('待删除文件在磁盘上已失踪，请刷新核对原位置'), { statusCode: 404, code: 'DOCUMENT_FILE_MISSING' });
    let stat: fs.Stats;
    try { stat = fs.statSync(absPath); } catch { throw Object.assign(new Error('待删除文件无法读取'), { statusCode: 409, code: 'DOCUMENT_FILE_MISSING' }); }
    if (!stat.isFile()) throw Object.assign(new Error('待删除对象不是普通文件'), { statusCode: 409, code: 'DOCUMENT_FILE_INVALID' });
    if (document.sha256) {
      const actualSha = computeSha256(fs.readFileSync(absPath));
      if (actualSha !== document.sha256 || stat.size !== document.sizeBytes) {
        throw Object.assign(new Error('待删除文件磁盘内容与登记版本不一致，请重新核对'), { statusCode: 409, code: 'DOCUMENT_CONTENT_CHANGED' });
      }
    }
    deleteDocument(document.id, { requireExisting: true });
    if (getDocument(document.id) || fs.existsSync(absPath)) throw Object.assign(new Error('文件移除结果待核实'), { statusCode: 409, code: 'APPROVAL_RESULT_UNKNOWN' });
    return { ok: true, document: { id: document.id, caseId: document.caseId, fileName: document.fileName } };
  });

  registerAgentExecutor('delete_deadline', (args: { deadlineId: string; expectedUpdatedAt: string; approvedTargets?: ApprovalTarget[] }) =>
    deleteDeadline(args.deadlineId, args.expectedUpdatedAt, targets => {
      const frozen = args.approvedTargets;
      if (!frozen || frozen.length !== targets.length || targets.some((target, i) =>
        target.id !== frozen[i].id || target.caseId !== frozen[i].caseId || target.updatedAt !== frozen[i].version)) {
        throw Object.assign(new Error('审批后待办影响范围已变化'), { statusCode: 409, code: 'TARGET_CHANGED' });
      }
    }));

  registerAgentExecutor('delete_standalone_todo', (args: { id: string; expectedUpdatedAt: string }) => ({
    todo: cancelStandaloneTodo(args.id, args.expectedUpdatedAt)
  }));

  registerAgentExecutor('delete_case_log', async (args: {
    caseId: string; logId: string; expectedRevision?: number; operationId?: string; confirmationId?: string; reason?: string; agentApprovalId?: string;
  }) => {
    const agentDb = getDb();
    ensureLogLocalSchemaV2(agentDb);
    if (isLogTakenOverByV2(agentDb, args.logId)) {
      throw Object.assign(new Error('个人空间日志未开放 Agent 删除，请在桌面端由本人二次确认'), {
        statusCode: 403, code: 'V2_AGENT_DISABLED'
      });
    }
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
