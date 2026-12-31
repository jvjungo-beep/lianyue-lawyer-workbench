import React, { useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import type { CaseLogEntry } from '@litigation/shared';
import { buildScheduleMonthCells, shiftScheduleMonth } from '../scheduleCalendar';
import { splitCellEntries, type ScheduleEntry } from '../scheduleProjection';
import { scheduleEmptyMessage, type ScheduleSources } from '../scheduleSources';

interface DashboardMiniCalendarProps {
  monthAnchor: Date;
  today: string;
  selectedDate: string | null;
  /** 统一投影后的当天全部事项（含开庭、保全到期、普通待办与团队任务）。 */
  itemsByDate: Map<string, ScheduleEntry[]>;
  /** 无日期事项：列在「日期待核实」，不静默隐藏。 */
  undatedItems?: ScheduleEntry[];
  /** 来源缺口提示：有缺口时不宣称「今天没有安排」。 */
  sourceNotice?: string;
  caseMap: Map<string, string>;
  logs: CaseLogEntry[];
  logsLoading: boolean;
  logsError: string;
  onMonthChange: (next: Date) => void;
  onSelectDate: (date: string) => void;
  onBack: () => void;
  onEnterCase: (caseId: string, tab: 'deadlines' | 'logs', deadlineId?: string) => void;
  onOpenStandalone?: (entry: ScheduleEntry) => void;
  onOpenTeamTodos?: () => void;
  sources?: ScheduleSources;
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

function entryAriaLabel(entry: ScheduleEntry): string {
  return `打开事项：${entry.kindLabel} ${entry.title}`;
}

export const DashboardMiniCalendar: React.FC<DashboardMiniCalendarProps> = ({
  monthAnchor,
  today,
  selectedDate,
  itemsByDate,
  undatedItems = [],
  sourceNotice = '',
  caseMap,
  logs,
  logsLoading,
  logsError,
  onMonthChange,
  onSelectDate,
  onBack,
  onEnterCase,
  onOpenStandalone,
  onOpenTeamTodos,
  sources
}) => {
  const [allUndated, setAllUndated] = useState(false);
  const openEntry = (entry: ScheduleEntry) => {
    if (entry.standalone || entry.source === 'standalone') { onOpenStandalone?.(entry); return; }
    if (entry.source === 'team') { onOpenTeamTodos?.(); return; }
    if (entry.caseId) onEnterCase(entry.caseId, 'deadlines', entry.deadline?.id);
  };
  const entryCanOpen = (entry: ScheduleEntry) => Boolean(entry.caseId || entry.standalone || entry.source === 'team');

  if (selectedDate) {
    const items = itemsByDate.get(selectedDate) || [];
    const timed = items.filter((entry) => entry.time);
    const untimed = items.filter((entry) => !entry.time);
    const label = selectedDateLabel(selectedDate);
    const sourceStates = sources ? Object.values(sources).map((source) => source.state) : [];
    const itemCountLabel = sourceStates.some((state) => state === 'idle' || state === 'loading')
      ? '— 项安排'
      : sourceStates.some((state) => state === 'error' || state === 'stale' || state === 'forbidden')
        ? `已读取 ${items.length} 项安排`
        : `${items.length} 项安排`;
    const renderEntry = (entry: ScheduleEntry) => (
      <button
        key={entry.id}
        type="button"
        onClick={() => openEntry(entry)}
        disabled={!entryCanOpen(entry)}
        className="block w-full cursor-pointer rounded-lg border border-[#eadde1] bg-white px-2.5 py-2 text-left hover:border-[#d9aab7] hover:bg-[#fff7f9] disabled:cursor-default"
        aria-label={entryAriaLabel(entry)}
      >
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold tabular-nums text-[#b42343]">{entry.time || '时间待定'}</span>
          <span className={`rounded px-1.5 py-0.5 text-[9px] ${
            entry.kind === 'preservation'
              ? 'bg-amber-50 text-amber-700'
              : entry.kind === 'team_todo'
                ? 'bg-slate-100 text-slate-700'
                : 'bg-[#f9edf0] text-[#9f1e3a]'
          }`}>
            {entry.kindLabel}
          </span>
          {entry.needsReview && <span className="rounded bg-amber-100 px-1 text-[9px] text-amber-800">待核实</span>}
          <span className="ml-auto max-w-[120px] truncate text-[9px] text-slate-400">{caseMap.get(entry.caseId || '') || entry.caseName || '案件'}</span>
        </div>
        <div className="mt-1 truncate text-[11px] font-medium text-[#26344a]">{entry.title}</div>
        <div className="mt-0.5 truncate text-[9.5px] text-slate-400">
          {[entry.owner, entry.deadline?.place].filter(Boolean).join(' · ') || '承办人待定'}
        </div>
      </button>
    );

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
            <span className="text-[10px] text-[#9a7d85]">{itemCountLabel} · {logs.length} 条日志</span>
          </div>
          <p className="mt-0.5 text-[10px] text-slate-400">{label.weekday}</p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto thin-scroll px-3 py-2.5">
          {sourceNotice && (
            <p role="alert" className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-[10.5px] text-amber-900">
              {sourceNotice}
            </p>
          )}
          <div className="mb-1.5 flex items-center justify-between">
            <h4 className="text-[10.5px] font-semibold text-[#5b4650]">当日全部事项</h4>
            <span className="text-[9px] text-slate-400">开庭 / 保全到期 / 待办 / 团队任务 / 未立项</span>
          </div>
          {items.length === 0 ? (
            <p role="status" className="rounded-lg border border-dashed border-[#eadde1] bg-white px-2 py-2.5 text-center text-[10.5px] text-slate-400">
              {sources ? scheduleEmptyMessage(sources, items) : (sourceNotice ? '有来源未读取，暂无法确认当天是否还有其他安排' : '当天没有待办理的待办、庭期或团队任务')}
            </p>
          ) : (
            <div className="space-y-1.5">
              {timed.map(renderEntry)}
              {untimed.length > 0 && (
                <>
                  <h5 className="pt-1 text-[10px] font-semibold text-[#5b4650]">时间待定</h5>
                  {untimed.map(renderEntry)}
                </>
              )}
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
          const { visible, remaining } = splitCellEntries(items, 2);
          return (
            <button
              key={cell.iso}
              type="button"
              data-schedule-date={cell.iso}
              data-has-critical={items.length ? 'true' : 'false'}
              onClick={() => onSelectDate(cell.iso)}
              aria-pressed={selected}
              aria-label={items.length
                ? `${cell.iso}，${items.length} 项安排${remaining > 0 ? `，另有 ${remaining} 项` : ''}；点击查看当天事项与日志`
                : `${cell.iso}；点击查看当天事项与日志`}
              className={`relative flex min-h-0 cursor-pointer flex-col items-stretch overflow-hidden rounded-md px-0.5 pt-0.5 transition-colors ${
                selected ? 'bg-[#fff1f4] shadow-[inset_0_0_0_1px_#c45b70]' : 'hover:bg-[#faf3f5]'
              }`}
            >
              <span className={`self-center text-[10px] leading-4 tabular-nums ${isToday ? 'font-bold text-[#b42343]' : 'text-slate-600'}`}>{cell.dayNum}</span>
              {visible.map((entry) => (
                <span key={entry.id} className="block truncate text-left text-[8px] leading-3 text-[#7a5662]">
                  {entry.time || '待定'} {entry.kindLabel} {entry.title}
                </span>
              ))}
              {remaining > 0 && (
                <span data-calendar-more="true" className="block text-left text-[8px] font-medium leading-3 text-[#b42343]">
                  另有 {remaining} 项
                </span>
              )}
            </button>
          );
        })}
      </div>
      {undatedItems.length > 0 && (
        <div className="shrink-0 border-t border-[#f0f2f5] px-2 py-1 text-[9px] text-amber-800">
          <div className={allUndated ? 'max-h-20 overflow-y-auto thin-scroll' : ''}>
          <span className="font-semibold">日期待核实 {undatedItems.length} 项</span>
          {(allUndated ? undatedItems : undatedItems.slice(0, 2)).map((entry) => (
            <button
              key={entry.id}
              type="button"
              disabled={!entryCanOpen(entry)}
              onClick={() => openEntry(entry)}
              className="ml-1 underline disabled:no-underline cursor-pointer"
            >
              {entry.title}
            </button>
          ))}
          </div>
          {undatedItems.length > 2 && (
            <button
              type="button"
              onClick={() => setAllUndated((value) => !value)}
              className="ml-1 underline cursor-pointer"
            >
              {allUndated ? '收起' : `展开全部 ${undatedItems.length} 项`}
            </button>
          )}
        </div>
      )}
      <div className="flex h-7 shrink-0 items-center justify-between border-t border-[#f0f2f5] px-2.5 text-[9px] text-slate-400">
        <span className="inline-flex items-center gap-1"><i className="h-1 w-1 rounded-full bg-[#b42343]" />开庭 / 保全到期 / 待办 / 团队任务 / 未立项</span>
        <span>点击日期或回车查看当天</span>
      </div>
    </section>
  );
};
