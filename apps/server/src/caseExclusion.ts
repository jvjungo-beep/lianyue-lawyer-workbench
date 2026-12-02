import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { updateCaseProfile } from './caseManager.js';
import { NOT_A_CASE_MARKER } from './casePortableMetadata.js';

export { NOT_A_CASE_MARKER };

function markerContent(profile: CaseProfile, markedAt: string): string {
  return `---\n标识类型: 并非案件项目\n原案件ID: ${profile.caseId}\n原案件名称: ${profile.caseName.replace(/[\r\n]+/g, ' ')}\n标记时间: ${markedAt}\n原工作状态: ${profile.workStatus || 'active'}\n---\n\n# 并非案件项目\n\n本目录经律师人工确认属于资料包或其他非案件材料集合，不作为独立案件项目统计。\n\n- 本标识由连越律师工作台生成。\n- 原目录及其中材料未被移动或删除。\n- 如需恢复，请在工作台的「并非案件项目」分类中点击恢复；恢复后本标识文件将被移除。\n`;
}

export function setCaseExcluded(caseId: string, excluded: boolean): CaseProfile {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const markerPath = path.join(row.rootPath, NOT_A_CASE_MARKER);
  const previousProfile = row.profile;
  const markedAt = new Date().toISOString();
  const updated = updateCaseProfile(caseId, { excluded, excludedAt: excluded ? markedAt : undefined });
  if (!updated) throw new Error('案件不存在');
  try {
    if (excluded) {
      const temporaryPath = path.join(row.rootPath, `.not-a-case-marker-${process.pid}-${crypto.randomUUID()}.tmp`);
      try {
        fs.writeFileSync(temporaryPath, markerContent(updated, markedAt), 'utf-8');
        fs.renameSync(temporaryPath, markerPath);
      } finally {
        fs.rmSync(temporaryPath, { force: true });
      }
    } else if (fs.existsSync(markerPath)) {
      fs.unlinkSync(markerPath);
    }
    return updated;
  } catch (error) {
    updateCaseProfile(caseId, previousProfile);
    throw error;
  }
}
