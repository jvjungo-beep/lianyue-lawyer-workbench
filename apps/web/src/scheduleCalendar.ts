import type { DashboardData, DeadlineRecord } from '@litigation/shared';
import { isHearingOrPreservationExpiryScheduleItem } from './dashboardReview';

export interface ScheduleMonthCell {
  iso: string;
  dayNum: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function toScheduleIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function shiftScheduleMonth(anchor: Date, offset: number): Date {
  return new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1);
}

/** 周一起始；null 只负责补齐前后空格，不读取其他月份的事项。 */
export function buildScheduleMonthCells(anchor: Date): Array<ScheduleMonthCell | null> {
  if (Number.isNaN(anchor.getTime())) throw new Error('月历日期无效');
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  const first = new Date(year, month, 1);
  const leading = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Array<ScheduleMonthCell | null> = Array.from({ length: leading }, () => null);
  for (let dayNum = 1; dayNum <= daysInMonth; dayNum += 1) {
    cells.push({ iso: `${year}-${pad2(month + 1)}-${pad2(dayNum)}`, dayNum });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** 月历使用完整 pending 集合，而不是首页用于摘要的前五条。 */
export function getDashboardScheduleItems(data: DashboardData | null): DeadlineRecord[] {
  if (!data) return [];
  return [...(data.overdueItems || []), ...(data.upcomingDeadlines || []), ...(data.unscheduledItems || [])];
}

export function groupCriticalScheduleItems(items: DeadlineRecord[]): Map<string, DeadlineRecord[]> {
  const grouped = new Map<string, Map<string, DeadlineRecord>>();
  for (const item of items) {
    if (item.status !== 'pending' || !item.eventDate) continue;
    if (!isHearingOrPreservationExpiryScheduleItem(item)) continue;
    const byId = grouped.get(item.eventDate) || new Map<string, DeadlineRecord>();
    if (!byId.has(item.id)) byId.set(item.id, item);
    grouped.set(item.eventDate, byId);
  }
  return new Map(Array.from(grouped.entries()).map(([date, byId]) => [
    date,
    Array.from(byId.values()).sort((a, b) =>
      (a.eventTime || '99:99').localeCompare(b.eventTime || '99:99') || a.title.localeCompare(b.title, 'zh-CN'))
  ]));
}
