import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CalendarClock, FileWarning, Inbox, RefreshCw } from 'lucide-react';
import type { CaseSummary, DashboardData, DeadlineRecord } from '@litigation/shared';
import { api } from '../api';
import { CaseCardGrid } from './CaseCardGrid';

interface TodayDashboardProps {
  cases: CaseSummary[];
  onEnterCase: (caseId: string, tab?: 'assistant' | 'deadlines' | 'artifacts' | 'info', deadlineId?: string) => void;
  onOpenIntake: () => void;
  onOpenTasks: () => void;
  onOpenCreateCase: () => void;
  onOpenLocalScan: () => void;
}

export const TodayDashboard: React.FC<TodayDashboardProps> = ({
  cases,
  onEnterCase,
  onOpenIntake,
  onOpenTasks,
  onOpenCreateCase,
  onOpenLocalScan
}) => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const caseMap = useMemo(() => new Map(cases.map((item) => [item.id, item.name])), [cases]);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.getDashboard());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const today = data?.today || '';
  const todayItems = (data?.upcomingDeadlines || []).filter((item) => item.eventDate === today);
  const next30Days = (data?.upcomingDeadlines || []).filter((item) => item.eventDate > today);
  const backlog = [...(data?.overdueItems || []), ...(data?.unscheduledItems || [])];
  const hearingsByDate = new Map<string, DeadlineRecord[]>();
  for (const item of data?.hearingSchedule || []) {
    const list = hearingsByDate.get(item.eventDate) || [];
    list.push(item);
    hearingsByDate.set(item.eventDate, list);
  }
  const sameDay = Array.from(hearingsByDate.values()).filter((list) => list.length > 1 && list[0].eventDate >= today);

  const cards = [
    { label: '全部登记', value: data?.totalCases ?? 0, icon: CalendarClock, action: () => document.getElementById('workbench-cases')?.scrollIntoView({ behavior: 'smooth' }) },
    { label: '待确认材料', value: data?.pendingDocuments ?? 0, icon: Inbox, action: onOpenIntake },
    { label: '遗留未处理', value: backlog.length, icon: FileWarning, action: () => document.getElementById('backlog-deadlines')?.scrollIntoView({ behavior: 'smooth' }) },
    { label: '同日庭期需核对', value: sameDay.length, icon: AlertTriangle, action: () => document.getElementById('same-day')?.scrollIntoView({ block: 'center' }) }
  ];

  const DeadlineSection: React.FC<{ id: string; title: string; subtitle: string; items: DeadlineRecord[]; empty: string; attention?: boolean }> = ({ id, title, subtitle, items, empty, attention = false }) => (
    <section id={id} className="scroll-mt-5 overflow-hidden rounded-lg border border-[#e0e4ea] bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-[#edf0f3] px-4 py-3">
        <h2 className="text-[13px] font-semibold text-[#17243a]">{title}</h2>
        <span className="text-[10px] text-slate-400">{subtitle}</span>
      </div>
      <div className="divide-y divide-[#edf0f3]">
        {items.map((item) => (
          <button key={item.id} onClick={() => onEnterCase(item.caseId, 'deadlines', item.id)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-[#fafbfc] cursor-pointer">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${attention ? 'bg-[#b42343]' : 'bg-[#536b8a]'}`} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-slate-800">{item.title}</div>
              <div className="mt-1 truncate text-[11px] text-slate-500">
                {caseMap.get(item.caseId) || item.caseId} · {item.eventType}{item.place ? ` · ${item.place}` : ''}{item.preservationCourt ? ` · ${item.preservationCourt}` : ''}{item.propertySummary ? ` · ${item.propertySummary}` : ''}
              </div>
            </div>
            <span className="shrink-0 font-mono text-[11px] text-slate-500">{item.eventDate || '日期待安排'}{item.eventTime ? ` ${item.eventTime}` : ''}</span>
            <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
          </button>
        ))}
        {!loading && items.length === 0 && <div className="p-7 text-center text-xs text-slate-400">{empty}</div>}
      </div>
    </section>
  );

  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-[#f7f8fa]">
      <div className="mx-auto max-w-[1440px] px-8 py-7">
        <div className="flex items-start justify-between gap-6">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[#17243a]">工作台</h1>
            <p className="mt-1.5 text-xs text-slate-500">先清理遗留，再核对今天和未来 30 天；下方直接进入具体案件。</p>
          </div>
          <button onClick={() => void load()} className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>

        {error && <div className="mt-4 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
        {sameDay.length > 0 && (
          <section id="same-day" className="mt-4 rounded border border-amber-200 bg-amber-50 p-3 text-xs">
            {sameDay.map((group) => (
              <div key={group[0].eventDate} className="mb-2 last:mb-0">
                <strong>{group[0].eventDate} · {group.some((item, index) => item.eventTime && group.some((other, otherIndex) => index !== otherIndex && other.eventTime === item.eventTime)) ? '开庭时间重合' : '同日庭期，请核对行程'}</strong>
                {group.map((item) => <button className="ml-3 underline" key={item.id} onClick={() => onEnterCase(item.caseId, 'deadlines', item.id)}>{item.eventTime || '时间待核'} {caseMap.get(item.caseId)} {item.place}</button>)}
              </div>
            ))}
          </section>
        )}
        {data?.sharedWarning && <p className="mt-3 text-xs text-amber-800">共享节点未载入 · {data.sharedWarning}</p>}

        <div className="mt-6 grid grid-cols-2 border-y border-[#e3e6eb] lg:grid-cols-4" aria-live="polite">
          {cards.map((card, index) => {
            const Icon = card.icon;
            const needsAttention = index > 0 && card.value > 0;
            return (
              <button key={card.label} onClick={card.action} className={`flex items-center justify-between gap-4 px-5 py-4 text-left hover:bg-white cursor-pointer ${index > 0 ? 'border-l border-[#e3e6eb]' : ''}`}>
                <div>
                  <div className={`text-[22px] font-semibold leading-none ${needsAttention ? 'text-[#a61e3c]' : 'text-[#17243a]'}`}>{card.value}</div>
                  <div className="mt-2 text-[11px] text-slate-500">{card.label}</div>
                </div>
                <Icon className={`h-4 w-4 ${needsAttention ? 'text-[#a61e3c]' : 'text-slate-400'}`} />
              </button>
            );
          })}
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <DeadlineSection id="backlog-deadlines" title="遗留未处理" subtitle="办结或取消前持续提醒" items={backlog} empty="没有逾期未办或未安排日期的事项" attention />
          <DeadlineSection id="today-deadlines" title="今天要办" subtitle={today} items={todayItems} empty="今天没有已确认的节点，可核对遗留事项和未来行程" />
        </div>
        <div className="mt-4">
          <DeadlineSection id="next-30-days" title="未来 30 天" subtitle="按日期排列的完整行程" items={next30Days} empty="未来 30 天暂无已确认行程" />
        </div>

        <CaseCardGrid cases={cases} onEnterCase={(id) => onEnterCase(id)} onOpenCreateCase={onOpenCreateCase} onOpenLocalScan={onOpenLocalScan} />

        <section className="mt-8 overflow-hidden rounded-lg border border-[#e0e4ea] bg-white">
          <div className="flex items-center justify-between border-b border-[#edf0f3] px-4 py-3">
            <h2 className="text-[13px] font-semibold text-[#17243a]">后台处理记录</h2>
            <button onClick={onOpenTasks} className="text-[11px] text-[#a61e3c] hover:underline cursor-pointer">查看全部</button>
          </div>
          <div className="grid divide-y divide-[#edf0f3] md:grid-cols-2 md:divide-y-0">
            {(data?.recentTasks || []).slice(0, 6).map((task) => (
              <button key={task.id} onClick={() => onEnterCase(task.caseId, 'assistant')} className="w-full border-b border-[#edf0f3] px-4 py-3 text-left hover:bg-[#fafbfc] cursor-pointer md:odd:border-r">
                <div className="truncate text-xs text-slate-800">{task.title}</div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                  <span className="truncate">{caseMap.get(task.caseId) || '当前案件'}</span>
                  <span className={task.status === 'failed' ? 'text-rose-600' : task.status === 'done' ? 'text-emerald-700' : 'text-amber-700'}>
                    {task.status === 'done' ? '已完成' : task.status === 'failed' ? '需重试' : task.status === 'running' ? '处理中' : '待处理'}
                  </span>
                </div>
              </button>
            ))}
            {!loading && !(data?.recentTasks.length) && <div className="p-7 text-center text-xs text-slate-400 md:col-span-2">暂无后台处理记录</div>}
          </div>
        </section>
      </div>
    </div>
  );
};
