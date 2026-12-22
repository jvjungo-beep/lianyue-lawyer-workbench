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

function hasSchedulePreparationIntent(title: string): boolean {
  return /准备|筹备|整理|起草|提交|申请|联系|核对|催促|跟进|提醒|防止|避免/.test(title);
}

/** 首页迷你月历只接受真实庭审，不把“准备开庭材料”等办理工作当成庭期。 */
export function isConfirmedHearingScheduleItem(item: Pick<DeadlineRecord, 'eventType' | 'title'>): boolean {
  const type = (item.eventType || '').replace(/[\s·]/g, '');
  const title = (item.title || '').trim();
  if (type === '法院文书' || title.startsWith('处理法院文书')) return false;
  if (hasSchedulePreparationIntent(title)) return false;
  return isHearingScheduleItem(item);
}

/** 只识别明确的保全到期节点，不把申请、准备材料等保全工作误当期限。 */
export function isPreservationExpiryScheduleItem(item: Pick<DeadlineRecord, 'eventType' | 'title'>): boolean {
  const type = (item.eventType || '').replace(/[\s·]/g, '');
  const title = (item.title || '').trim();
  if (type === '法院文书' || title.startsWith('处理法院文书')) return false;
  if (hasSchedulePreparationIntent(title)) return false;
  if (/保全到期|查封到期|续封到期|续封截止/.test(type)) return true;
  return /保全到期|查封到期|续封到期|续封截止|保全期限届满|查封期限届满/.test(title.replace(/\s/g, ''));
}

export function isHearingOrPreservationExpiryScheduleItem(
  item: Pick<DeadlineRecord, 'eventType' | 'title'>
): boolean {
  return isConfirmedHearingScheduleItem(item) || isPreservationExpiryScheduleItem(item);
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
