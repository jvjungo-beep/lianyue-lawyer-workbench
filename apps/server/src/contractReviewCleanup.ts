import path from 'node:path';
import type { ContractReviewCandidate, ContractReviewCleanupResult } from '@litigation/shared';
import { listCases } from './db.js';
import { dismissCase, previewCaseDismissalImpact } from './caseDismissalService.js';
import { isStandaloneContractReviewMatter } from './localCaseScanner.js';

/**
 * 合同审查/修改不是独立案件：它不是常年顾问/项目容器时，应从平台案件清单移除。
 * 这里复用既有「这不是案件，移出平台」语义：
 * - 只清理平台登记、材料索引、待办与开庭节点、办案会话；
 * - 保留历史工作日志；
 * - 不删除、不移动、不改写任何案卷文件；
 * - 写入本机排除清单，后续扫描不再收回。
 */
export function listStandaloneContractReviewCases(): ContractReviewCandidate[] {
  return listCases()
    .filter((item) => isStandaloneContractReviewMatter([item.name, path.basename(item.rootPath)]))
    .map((item) => {
      const impact = previewCaseDismissalImpact(item.id);
      return {
        caseId: item.id,
        caseName: item.name,
        rootPath: item.rootPath,
        businessCategory: item.businessCategory,
        workStatus: item.workStatus,
        impactDigest: impact.digest,
        willRename: impact.willRename,
        newFolderName: impact.newFolderName
      };
    });
}

export async function cleanupStandaloneContractReviewCases(
  options: {
    dryRun?: boolean;
    confirmations?: Array<{ caseId?: string; impactDigest?: string; confirmed?: boolean }>;
  } = {}
): Promise<ContractReviewCleanupResult> {
  const dryRun = options.dryRun === true;
  const candidates = listStandaloneContractReviewCases();
  const result: ContractReviewCleanupResult = {
    ok: true,
    dryRun,
    total: candidates.length,
    candidates,
    dismissed: [],
    failed: []
  };
  if (dryRun) return result;
  const byId = new Map((options.confirmations || []).map((item) => [item.caseId || '', item]));
  if (candidates.length > 0 && byId.size === 0) {
    throw Object.assign(new Error('合同审查清理必须逐案查看影响清单并二次确认'), {
      statusCode: 409,
      code: 'DISMISS_CONFIRMATION_REQUIRED'
    });
  }
  // 候选集合发生变化（新增或减少）必须整批拒绝，不能把检查后新登记的合同审查案顺带移出。
  if (byId.size !== candidates.length) {
    throw Object.assign(new Error('合同审查候选清单已变化，请重新检查并确认后再清理'), {
      statusCode: 409,
      code: 'DISMISS_IMPACT_CHANGED'
    });
  }
  // 执行前先逐案核对影响清单摘要：缺确认或清单变化一律整批停止，不清理任何案件。
  for (const candidate of candidates) {
    const confirmation = byId.get(candidate.caseId);
    if (!confirmation || confirmation.confirmed !== true || !confirmation.impactDigest) {
      throw Object.assign(new Error('合同审查清理必须逐案查看影响清单并二次确认'), {
        statusCode: 409,
        code: 'DISMISS_CONFIRMATION_REQUIRED'
      });
    }
    const impact = previewCaseDismissalImpact(candidate.caseId);
    if (impact.digest !== confirmation.impactDigest) {
      throw Object.assign(new Error(`案件「${candidate.caseName}」影响清单已变化，请重新确认`), {
        statusCode: 409,
        code: 'DISMISS_IMPACT_CHANGED'
      });
    }
  }

  for (const candidate of candidates) {
    try {
      const dismissed = await dismissCase(candidate.caseId, 'manual');
      result.dismissed.push({
        caseId: candidate.caseId,
        caseName: candidate.caseName,
        rootPath: dismissed.rootPath,
        originalRootPath: candidate.rootPath,
        ...(dismissed.folderRename ? { folderRename: dismissed.folderRename } : {})
      });
    } catch (error) {
      result.failed.push({
        caseId: candidate.caseId,
        caseName: candidate.caseName,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return result;
}
