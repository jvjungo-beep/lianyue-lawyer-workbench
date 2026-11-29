import type { CaseProfile, CaseWorkStatus } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { updateCaseProfile } from './caseManager.js';

// 案件工作状态只是一个「标签」：切换状态时仅写入数据库与根目录描述文件
// （_案件摘要.md 的「工作状态/是否结案」字段、01_基础信息与代理手续/case_profile.json），
// 严禁移动或重命名真实案卷目录——目录位置变化会破坏坚果云等同步工具（用户红线）。
const VALID_WORK_STATUSES: readonly CaseWorkStatus[] = ['preparing', 'active', 'pending_archive', 'archived'];

export function updateCaseWorkStatus(caseId: string, workStatus: CaseWorkStatus): { profile: CaseProfile; rootPath: string } {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  if (!VALID_WORK_STATUSES.includes(workStatus)) throw new Error('不支持的案件状态');
  // workingRootPath 是旧版「归档挪目录」遗留字段，绑定的是被移动后的旧位置，一律清除。
  const profile = updateCaseProfile(caseId, { workStatus, workingRootPath: undefined });
  if (!profile) throw new Error('案件不存在');
  return { profile, rootPath: row.rootPath };
}
