import type { CaseProfile, CaseWorkStatus } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { updateCaseProfile } from './caseManager.js';
import { syncLedgerFiles } from './ledgerService.js';

// 案件工作状态只是一个「标签」：切换状态时仅写入数据库与根目录描述文件
// （_案件摘要.md 的「工作状态/是否结案」字段、01_基础信息与代理手续/case_profile.json），
// 严禁移动或重命名真实案卷目录——目录位置变化会破坏坚果云等同步工具（用户红线）。
const VALID_WORK_STATUSES: readonly CaseWorkStatus[] = ['preparing', 'active', 'pending_archive', 'archived'];
const BULK_STATUS_LIMIT = 1000;

export function updateCaseWorkStatus(caseId: string, workStatus: CaseWorkStatus): { profile: CaseProfile; rootPath: string } {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  if (!VALID_WORK_STATUSES.includes(workStatus)) throw new Error('不支持的案件状态');
  // workingRootPath 是旧版「归档挪目录」遗留字段，绑定的是被移动后的旧位置，一律清除。
  const profile = updateCaseProfile(caseId, { workStatus, workStatusManuallySet: true, workingRootPath: undefined });
  if (!profile) throw new Error('案件不存在');
  return { profile, rootPath: row.rootPath };
}

export interface BulkUpdateCaseWorkStatusResult {
  ok: true;
  workStatus: 'archived';
  updated: Array<{ caseId: string; caseName: string; rootPath: string; profile: CaseProfile }>;
  skipped: Array<{ caseId: string; reason: string }>;
  failed: Array<{ caseId: string; caseName?: string; error: string }>;
}

/**
 * 通用批量「结案并归档」：只复用单案状态标签写入，不填结案日期、不办结节点、
 * 不删除日志/会话/材料，也绝不移动目录。单案失败不影响其他案件，最后只同步一次台账。
 */
export function bulkUpdateCaseWorkStatus(
  caseIds: string[],
  workStatus: 'archived'
): BulkUpdateCaseWorkStatusResult {
  const uniqueIds = Array.from(new Set((caseIds || [])
    .filter((caseId): caseId is string => typeof caseId === 'string' && Boolean(caseId.trim()))
    .map((caseId) => caseId.trim())));
  if (!uniqueIds.length) throw new Error('没有要归档的案件');
  if (uniqueIds.length > BULK_STATUS_LIMIT) throw new Error(`单次最多归档 ${BULK_STATUS_LIMIT} 个案件`);
  if (workStatus !== 'archived') throw new Error('批量状态操作仅支持归档');

  const result: BulkUpdateCaseWorkStatusResult = {
    ok: true,
    workStatus,
    updated: [],
    skipped: [],
    failed: []
  };

  for (const caseId of uniqueIds) {
    const existing = getCaseRow(caseId);
    if (!existing) {
      result.skipped.push({ caseId, reason: '案件不存在（可能已移出）' });
      continue;
    }
    try {
      const updated = updateCaseWorkStatus(caseId, workStatus);
      result.updated.push({
        caseId,
        caseName: updated.profile.caseName,
        rootPath: updated.rootPath,
        profile: updated.profile
      });
    } catch (error) {
      result.failed.push({
        caseId,
        caseName: existing.profile.caseName,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  // 单案 updateCaseWorkStatus 不同步台账；无论部分失败或全部跳过，本批量入口至多统一同步这一次。
  syncLedgerFiles();
  return result;
}
