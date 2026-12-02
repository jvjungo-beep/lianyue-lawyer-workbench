import path from 'node:path';
import type { ContractReviewCandidate, ContractReviewCleanupResult } from '@litigation/shared';
import { listCases } from './db.js';
import { dismissCase } from './caseDismissalService.js';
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
    .map((item) => ({
      caseId: item.id,
      caseName: item.name,
      rootPath: item.rootPath,
      businessCategory: item.businessCategory,
      workStatus: item.workStatus
    }));
}

export async function cleanupStandaloneContractReviewCases(
  options: { dryRun?: boolean } = {}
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

  for (const candidate of candidates) {
    try {
      await dismissCase(candidate.caseId, 'manual');
      result.dismissed.push({
        caseId: candidate.caseId,
        caseName: candidate.caseName,
        rootPath: candidate.rootPath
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
