import fs from 'node:fs';
import path from 'node:path';
import type { CaseProfile, CaseWorkStatus } from '@litigation/shared';
import { getCaseRow, saveCaseRow, updateCaseRootPath } from './db.js';
import { closeCaseWatcher, updateCaseProfile, watchCaseDirectory, writeCaseProfileFile } from './caseManager.js';
import { normalizeWorkStatus, syncCaseProfileToSummary } from './caseSummary.js';

function archivedRootFor(rootPath: string): string {
  return path.join(path.dirname(rootPath), '已归档', path.basename(rootPath));
}

export async function updateCaseWorkStatus(caseId: string, workStatus: CaseWorkStatus): Promise<{ profile: CaseProfile; rootPath: string }> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  if (!['preparing', 'active', 'pending_archive', 'archived'].includes(workStatus)) throw new Error('不支持的案件状态');
  const currentStatus = normalizeWorkStatus(row.profile);
  if (currentStatus === workStatus) {
    const profile = updateCaseProfile(caseId, { workStatus });
    if (!profile) throw new Error('案件不存在');
    return { profile, rootPath: row.rootPath };
  }

  let targetRoot = row.rootPath;
  let workingRootPath = row.profile.workingRootPath || '';
  if (workStatus === 'archived') {
    targetRoot = archivedRootFor(row.rootPath);
    workingRootPath = row.rootPath;
  } else if (currentStatus === 'archived') {
    targetRoot = row.profile.workingRootPath || path.join(path.dirname(path.dirname(row.rootPath)), path.basename(row.rootPath));
    workingRootPath = '';
  }

  const updated: CaseProfile = {
    ...row.profile,
    workStatus,
    workingRootPath: workingRootPath || undefined,
    updatedAt: new Date().toISOString()
  };
  const mustMove = path.resolve(targetRoot) !== path.resolve(row.rootPath);
  let moved = false;
  await closeCaseWatcher(caseId);
  try {
    if (mustMove) {
      if (fs.existsSync(targetRoot)) throw new Error(`归档目标已存在，未覆盖：${targetRoot}`);
      fs.mkdirSync(path.dirname(targetRoot), { recursive: true });
      fs.renameSync(row.rootPath, targetRoot);
      moved = true;
    }
    if (fs.existsSync(path.join(targetRoot, '01_基础信息与代理手续'))) {
      writeCaseProfileFile(targetRoot, updated);
    }
    syncCaseProfileToSummary(targetRoot, updated);
    updateCaseRootPath(caseId, targetRoot);
    saveCaseRow(updated, targetRoot, false);
    watchCaseDirectory(caseId, targetRoot);
    return { profile: updated, rootPath: targetRoot };
  } catch (error) {
    if (moved && fs.existsSync(targetRoot) && !fs.existsSync(row.rootPath)) {
      try { fs.renameSync(targetRoot, row.rootPath); } catch { /* Report the original failure; never delete either directory. */ }
    }
    updateCaseRootPath(caseId, row.rootPath);
    watchCaseDirectory(caseId, row.rootPath);
    throw error;
  }
}
