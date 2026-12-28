import type { CaseProfile, CaseWorkStatus } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { ensureCaseIdentityBinding } from './caseIdentity.js';
import { mergePortableProfile, portableIdFromProfile, readPortableCaseMetadata } from './casePortableMetadata.js';
import { persistCaseProfile, updateCaseProfile } from './caseManager.js';
import { isFormallyArchivedProfile, resolveInheritedFolderStatus } from './caseFolderMarkers.js';

// 结案与归档是两个独立动作。真实归档尚未上线，结案仅写案件文件夹中的
// case_profile.json；严禁移动目录、整理 PDF 或把结案当作已归档。
const VALID_WORK_STATUSES: readonly CaseWorkStatus[] = ['preparing', 'active', 'pending_archive'];
const BULK_STATUS_LIMIT = 1000;
const ARCHIVED_STATUS_LOCKED_MESSAGE = '案件已正式归档，旧状态入口不能改写；请通过正式归档记录办理重开';

function archivedStatusLockedError(archiveNo: string): Error {
  return Object.assign(new Error(`${ARCHIVED_STATUS_LOCKED_MESSAGE}（归档编号：${archiveNo}）`), {
    statusCode: 409,
    code: 'CASE_ARCHIVED_USE_REOPEN'
  });
}

export function updateCaseWorkStatus(caseId: string, workStatus: CaseWorkStatus): { profile: CaseProfile; rootPath: string } {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  // 正式归档案件只能经 formal-archive/reopen 二次确认/操作号/理由重开，旧状态入口零写入拒绝。
  if (isFormallyArchivedProfile(row.profile)) throw archivedStatusLockedError(row.profile.archiveNo || '');
  if (workStatus === 'archived') throw new Error('归档功能尚未上线，请先只做结案处理');
  if (!VALID_WORK_STATUSES.includes(workStatus)) throw new Error('不支持的案件状态');
  const inherited = resolveInheritedFolderStatus(row.profile, row.rootPath);
  if (inherited.workStatus && workStatus !== inherited.workStatus) {
    const reason = inherited.source === 'closed'
      ? '该案卷位于已结案母文件夹下，状态跟随为结案待归档；如需恢复在办，请先移出或将母文件夹改名去除已结案标记'
      : '该案卷位于未收案母文件夹下，状态跟随为准备立案；如需设为在办，请先移出或将母文件夹改名去除未收案标记';
    throw new Error(reason);
  }
  if (workStatus === 'pending_archive') {
    const disk = readPortableCaseMetadata(row.rootPath);
    const portableId = ensureCaseIdentityBinding(caseId, portableIdFromProfile(disk?.profile));
    const merged = mergePortableProfile(row.profile, disk?.profile);
    const profile: CaseProfile = {
      ...merged,
      caseId,
      workStatus,
      workStatusManuallySet: true,
      workingRootPath: undefined,
      updatedAt: new Date().toISOString()
    };
    // 只写案卷 JSON，不写 SQLite/摘要/台账（v0.89 语义保持不变）。
    persistCaseProfile(row.rootPath, { ...profile, caseId: portableId });
    return { profile, rootPath: row.rootPath };
  }
  // workingRootPath 是旧版「归档挪目录」遗留字段，绑定的是被移动后的旧位置，一律清除。
  const profile = updateCaseProfile(caseId, { workStatus, workStatusManuallySet: true, workingRootPath: undefined });
  if (!profile) throw new Error('案件不存在');
  return { profile, rootPath: row.rootPath };
}

export interface BulkUpdateCaseWorkStatusResult {
  ok: true;
  workStatus: 'pending_archive';
  updated: Array<{ caseId: string; caseName: string; rootPath: string; profile: CaseProfile }>;
  skipped: Array<{ caseId: string; reason: string }>;
  failed: Array<{ caseId: string; caseName?: string; error: string }>;
}

/**
 * 批量结案：只写各案件文件夹的 case_profile.json，不填结案日期、不办结节点、
 * 不删除日志/会话/材料、不写 SQLite/案件摘要/台账，也绝不整理或移动 PDF。
 */
export function bulkUpdateCaseWorkStatus(
  caseIds: string[],
  workStatus: 'pending_archive'
): BulkUpdateCaseWorkStatusResult {
  const uniqueIds = Array.from(new Set((caseIds || [])
    .filter((caseId): caseId is string => typeof caseId === 'string' && Boolean(caseId.trim()))
    .map((caseId) => caseId.trim())));
  if (!uniqueIds.length) throw new Error('没有要结案处理的案件');
  if (uniqueIds.length > BULK_STATUS_LIMIT) throw new Error(`单次最多结案处理 ${BULK_STATUS_LIMIT} 个案件`);
  if (workStatus !== 'pending_archive') throw new Error('批量状态操作仅支持结案处理');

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
    if (isFormallyArchivedProfile(existing.profile)) {
      result.skipped.push({
        caseId,
        reason: `${ARCHIVED_STATUS_LOCKED_MESSAGE}（归档编号：${existing.profile.archiveNo || ''}）`
      });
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

  return result;
}
