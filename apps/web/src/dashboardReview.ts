import { INBOX_FOLDER_PATH } from '@litigation/shared';
import type { CaseDocument, CaseSummary, DeadlineRecord } from '@litigation/shared';

/** 案卷待复核按“有材料的案件数”计数，不用材料总数，也不排除已归档等状态。 */
export function getPendingReviewCases(cases: CaseSummary[]): CaseSummary[] {
  return cases.filter((item) => item.inboxCount > 0);
}

export function filterPendingReviewDocuments(documents: CaseDocument[]): CaseDocument[] {
  return documents.filter((doc) => doc.needsReview || doc.folderPath === INBOX_FOLDER_PATH);
}

export function getOverduePendingItems(items: DeadlineRecord[], today: string): DeadlineRecord[] {
  if (!today) return [];
  return items.filter((item) => item.status === 'pending' && Boolean(item.eventDate) && item.eventDate < today);
}
