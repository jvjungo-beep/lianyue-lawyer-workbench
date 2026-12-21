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

/** 判断是否为真实庭审节点，排除「处理法院文书：开庭传票」类收件待办。 */
export function isHearingScheduleItem(item: Pick<DeadlineRecord, 'eventType' | 'title'>): boolean {
  const type = (item.eventType || '').replace(/[\s·]/g, '');
  const title = (item.title || '').trim();
  if (type === '法院文书' || title.startsWith('处理法院文书')) return false;
  if (/开庭|法庭调查|庭前会议|听证|庭询/.test(type)) return true;
  return title.includes('开庭');
}

/** 同日庭期核对分组：排除文书办理待办，并将同案同时间的重复传票合并为同一场庭审。 */
export function getSameDayHearingConflicts(items: DeadlineRecord[], today: string): DeadlineRecord[][] {
  if (!today) return [];
  const byDate = new Map<string, Map<string, DeadlineRecord>>();
  for (const item of items) {
    if (!item.eventDate || item.eventDate < today) continue;
    if (item.status && item.status !== 'pending') continue;
    if (!isHearingScheduleItem(item)) continue;
    const time = (item.eventTime || '').trim();
    const slotKey = /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
      ? `case:${item.caseId}|time:${time}`
      : `id:${item.id}`;
    const slots = byDate.get(item.eventDate) || new Map<string, DeadlineRecord>();
    if (!slots.has(slotKey)) slots.set(slotKey, item);
    byDate.set(item.eventDate, slots);
  }
  return Array.from(byDate.values())
    .map((slots) => Array.from(slots.values()))
    .filter((group) => group.length > 1);
}
