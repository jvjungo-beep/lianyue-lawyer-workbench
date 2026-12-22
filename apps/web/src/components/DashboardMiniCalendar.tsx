import React from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import type { CaseLogEntry, DeadlineRecord } from '@litigation/shared';
import { isConfirmedHearingScheduleItem, isPreservationExpiryScheduleItem } from '../dashboardReview';
import { buildScheduleMonthCells, shiftScheduleMonth } from '../scheduleCalendar';

interface DashboardMiniCalendarProps {
  monthAnchor: Date;
  today: string;
  selectedDate: string | null;
  itemsByDate: Map<string, DeadlineRecord[]>;
  caseMap: Map<string, string>;
  logs: CaseLogEntry[];
  logsLoading: boolean;
  logsError: string;
  onMonthChange: (next: Date) => void;
  onSelectDate: (date: string) => void;
  onBack: () => void;
  onEnterCase: (caseId: string, tab: 'deadlines' | 'logs', deadlineId?: string) => void;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function selectedDateLabel(date: string): { date: string; weekday: string } {
  const [year, month, day] = date.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  return {
    date: `${month}月${day}日`,
    weekday: `${year}年${month}月${day}日 · 周${['日', '一', '二', '三', '四', '五', '六'][parsed.getDay()]}`
  };
}

export const DashboardMiniCalendar: React.FC<DashboardMiniCalendarProps> = ({
  monthAnchor,
  today,
  selectedDate,
  itemsByDate,
  caseMap,
  logs,
  logsLoading,
  logsError,
  onMonthChange,
  onSelectDate,
  onBack,
  onEnterCase
}) => {
  if (selectedDate) {
    const items = itemsByDate.get(selectedDate) || [];
    const label = selectedDateLabel(selectedDate);
    return (
      <section
        aria-label={`${selectedDate} 当天事项与工作日志`}
        className="flex h-[282px] flex-col overflow-hidden rounded-xl border border-[#e7c9d2] bg-[#fffafb]"
        style={{ animation: 'dashboardAgendaIn 180ms ease-out' }}
      >
        <div className="border-b border-[#f0e4e8] px-3 pb-2.5 pt-2.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[#7a5662] hover:text-[#9f1e3a]"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-[#b42343]" />返回月历
          </button>
          <div className="mt-1.5 flex items-baseline justify-between gap-3">
            <h3 className="font-serif text-[19px] font-semibold text-[#17243a]">{label.date}</h3>
            <span className="text-[10px] text-[#9a7d85]">{items.length} 项关键事项 · {logs.length} 条日志</span>
          </div>
          <p className="mt-0.5 text-[10px] text-slate-400">{label.weekday}</p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto thin-scroll px-3 py-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <h4 className="text-[10.5px] font-semibold text-[#5b4650]">开庭与保全到期</h4>
            <span className="text-[9px] text-slate-400">仅显示当天</span>
          </div>
          {items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[#eadde1] bg-white px-2 py-2.5 text-center text-[10.5px] text-slate-400">
              当天没有待办理的开庭或保全到期事项
            </p>
          ) : (
            <div className="space-y-1.5">
              {items.map((item) => {
                const hearing = isConfirmedHearingScheduleItem(item);
                const preservation = isPreservationExpiryScheduleItem(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onEnterCase(item.caseId, 'deadlines', item.id)}
                    className="block w-full cursor-pointer rounded-lg border border-[#eadde1] bg-white px-2.5 py-2 text-left hover:border-[#d9aab7] hover:bg-[#fff7f9]"
                    aria-label={`打开事项：${item.title}`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-semibold tabular-nums text-[#b42343]">{item.eventTime || '时间待定'}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[9px] ${preservation && !hearing ? 'bg-amber-50 text-amber-700' : 'bg-[#f9edf0] text-[#9f1e3a]'}`}>
                        {hearing ? '开庭' : '保全到期'}
                      </span>
                      <span className="ml-auto max-w-[120px] truncate text-[9px] text-slate-400">{caseMap.get(item.caseId) || '案件'}</span>
                    </div>
                    <div className="mt-1 truncate text-[11px] font-medium text-[#26344a]">{item.title}</div>
                    {(item.place || item.owner) && (
                      <div className="mt-0.5 truncate text-[9.5px] text-slate-400">{[item.place, item.owner].filter(Boolean).join(' · ')}</div>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <div className="mb-1.5 mt-3 flex items-center justify-between border-t border-[#f0e4e8] pt-2.5">
            <h4 className="text-[10.5px] font-semibold text-[#5b4650]">当日工作日志</h4>
            <span className="text-[9px] text-slate-400">按日志登记日期</span>
          </div>
          {logsLoading ? (
            <p role="status" className="py-2.5 text-center text-[10.5px] text-slate-400">正在读取当日日志…</p>
          ) : logsError ? (
            <p role="alert" className="rounded-lg bg-rose-50 px-2 py-2 text-[10.5px] text-rose-700">{logsError}</p>
          ) : logs.length === 0 ? (
            <p className="py-2 text-center text-[10.5px] text-slate-400">当天暂无已登记工作日志</p>
          ) : (
            <div className="space-y-1.5">
              {logs.map((log) => {
                const canOpen = Boolean(log.caseId && !log.caseRemoved);
                const content = (
                  <>
                    <div className="flex items-center gap-2 text-[9px] text-slate-400">
                      <span className="truncate">{log.caseName}</span>
                      <span className="ml-auto shrink-0">{log.authorName || '未署名'}</span>
                    </div>
                    <div className="mt-1 whitespace-pre-wrap break-words text-[10.5px] leading-relaxed text-[#3f4b5e]">{log.content}</div>
                  </>
                );
                return canOpen ? (
                  <button
                    key={log.id}
                    type="button"
                    onClick={() => onEnterCase(log.caseId!, 'logs')}
                    className="block w-full cursor-pointer rounded-lg bg-white px-2.5 py-2 text-left hover:bg-[#fff3f6]"
                    aria-label={`打开日志所属案件：${log.caseName}`}
                  >{content}</button>
                ) : (
                  <div key={log.id} className="rounded-lg bg-white px-2.5 py-2">{content}</div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    );
  }

  const cells = buildScheduleMonthCells(monthAnchor);
  return (
    <section aria-label="开庭与保全迷你月历" className="flex h-[282px] flex-col overflow-hidden rounded-xl border border-[#e6e9f0] bg-white">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#edf0f5] bg-[#fafbfc] px-2">
        <button
          type="button"
          onClick={() => onMonthChange(shiftScheduleMonth(monthAnchor, -1))}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-500 hover:bg-white hover:text-[#17243a]"
          aria-label="上月"
        ><ChevronLeft className="h-3.5 w-3.5" /></button>
        <h3 className="font-serif text-[12px] font-semibold text-[#17243a]">{monthAnchor.getFullYear()}年{monthAnchor.getMonth() + 1}月</h3>
        <button
          type="button"
          onClick={() => onMonthChange(shiftScheduleMonth(monthAnchor, 1))}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-500 hover:bg-white hover:text-[#17243a]"
          aria-label="下月"
        ><ChevronRight className="h-3.5 w-3.5" /></button>
      </div>
      <div className="grid shrink-0 grid-cols-7 px-2 pb-0.5 pt-1.5">
        {WEEKDAYS.map((day, index) => <span key={day} className={`text-center text-[9px] ${index >= 5 ? 'text-[#a48b91]' : 'text-slate-400'}`}>{day}</span>)}
      </div>
      <div className="grid min-h-0 flex-1 auto-rows-fr grid-cols-7 px-2 pb-1">
        {cells.map((cell, index) => {
          if (!cell) return <span key={`empty-${index}`} aria-hidden="true" />;
          const items = itemsByDate.get(cell.iso) || [];
          const selected = selectedDate === cell.iso;
          const isToday = today === cell.iso;
          return (
            <button
              key={cell.iso}
              type="button"
              data-schedule-date={cell.iso}
              data-has-critical={items.length ? 'true' : 'false'}
              onClick={() => onSelectDate(cell.iso)}
              aria-pressed={selected}
              aria-label={items.length
                ? `${cell.iso}，${items.length} 项开庭或保全到期事项；点击查看当天事项与日志`
                : `${cell.iso}；点击查看当天事项与日志`}
              className={`relative flex min-h-0 cursor-pointer flex-col items-center rounded-md pt-0.5 transition-colors ${
                selected ? 'bg-[#fff1f4] shadow-[inset_0_0_0_1px_#c45b70]' : 'hover:bg-[#faf3f5]'
              }`}
            >
              <span className={`text-[10px] leading-4 tabular-nums ${isToday ? 'font-bold text-[#b42343]' : 'text-slate-600'}`}>{cell.dayNum}</span>
              {items.length > 0 && <span data-calendar-dot="true" aria-hidden="true" className="mt-0.5 h-1 w-1 rounded-full bg-[#b42343]" />}
            </button>
          );
        })}
      </div>
      <div className="flex h-7 shrink-0 items-center justify-between border-t border-[#f0f2f5] px-2.5 text-[9px] text-slate-400">
        <span className="inline-flex items-center gap-1"><i className="h-1 w-1 rounded-full bg-[#b42343]" />开庭 / 保全到期</span>
        <span>点击日期查看当天</span>
      </div>
    </section>
  );
}
