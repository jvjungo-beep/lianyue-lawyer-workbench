import type { CaseProfile } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { updateCaseProfile } from './caseManager.js';
import {
  NOT_A_CASE_MARKER,
  removeNotACaseMarker,
  writeNotACaseMarker
} from './casePortableMetadata.js';

export { NOT_A_CASE_MARKER };

export function setCaseExcluded(caseId: string, excluded: boolean): CaseProfile {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const previousProfile = row.profile;
  const markedAt = new Date().toISOString();
  const updated = updateCaseProfile(caseId, { excluded, excludedAt: excluded ? markedAt : undefined });
  if (!updated) throw new Error('案件不存在');
  try {
    if (excluded) writeNotACaseMarker(row.rootPath, updated, markedAt);
    else removeNotACaseMarker(row.rootPath);
    return updated;
  } catch (error) {
    updateCaseProfile(caseId, previousProfile);
    throw error;
  }
}
