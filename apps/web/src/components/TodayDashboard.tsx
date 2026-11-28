import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CalendarClock, FileWarning, Inbox, ListTodo, RefreshCw } from 'lucide-react';
import type { CaseSummary, DashboardData } from '@litigation/shared';
import { api } from '../api';

interface TodayDashboardProps {
  cases: CaseSummary[];
  onEnterCase: (caseId: string, tab?: 'assistant' | 'deadlines' | 'artifacts' | 'info', deadlineId?: string) => void;
  onOpenIntake: () => void;
  onOpenPendingCases: () => void;
  onOpenTasks: () => void;
  onOpenCases: () => void;
}

export const TodayDashboard: React.FC<TodayDashboardProps> = ({
  cases,
  onEnterCase,
  onOpenIntake,
  onOpenPendingCases,
  onOpenTasks,
  onOpenCases
}) => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const caseMap = useMemo(() => new Map(cases.map((c) => [c.id, c.name])), [cases]);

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

  const allDeadlines = [...(data?.overdueItems || []), ...(data?.upcomingDeadlines || [])];
  const hearingsByDate = new Map<string, typeof allDeadlines>();
  for (const d of data?.hearingSchedule || allDeadlines) {
    if (d.eventType.includes('开庭') || d.title.includes('开庭')) {
      const list = hearingsByDate.get(d.eventDate) || [];
      list.push(d);
      hearingsByDate.set(d.eventDate, list);
    }
  }
  const sameDay = Array.from(hearingsByDate.values()).filter(list => list.length > 1 && list[0].eventDate >= (data?.today || ''));
  const scrollToDeadlines = () => document.getElementById('today-deadlines')?.scrollIntoView({ behavior: 'smooth' });

  const cards = [
    { label: '在册案件', value: data?.totalCases ?? 0, icon: CalendarClock, action: onOpenCases },
    {
      label: '待确认材料',
      value: data?.pendingDocuments ?? 0,
      icon: Inbox,
      action: (data?.pendingDocuments ?? 0) > 0 ? onOpenPendingCases : onOpenIntake
    },
    {
      label: '逾期／待回填',
      value: data?.overdueDeadlines ?? 0,
      icon: FileWarning,
      action: data?.overdueItems[0] ? () => onEnterCase(data.overdueItems[0].caseId, 'deadlines', data.overdueItems[0].id) : scrollToDeadlines
    },
    {
      label: '同日庭期需核对',
      value: sameDay.length,
      icon: AlertTriangle,
      action: () => document.getElementById('same-day')?.scrollIntoView({block:'center'})
    }
  ];

  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-[#f7f8fa]">
      <div className="mx-auto max-w-[1280px] px-8 py-7">
        <div className="flex items-start justify-between gap-6">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[#17243a]">今日总控</h1>
            <p className="mt-1.5 text-xs text-slate-500">先处理期限、冲突和异常，再处理等待确认的材料与文书。</p>
          </div>
          <button onClick={() => void load()} className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>

        {error && <div className="mt-4 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}

        {sameDay.length > 0 && <section id="same-day" className="mt-4 rounded border bg-white p-3 text-xs">
          {sameDay.map(group => <div key={group[0].eventDate} className="mb-2">
            <strong>{group[0].eventDate} · {group.some((d,i)=>d.eventTime && group.some((other,j)=>i!==j && other.eventTime===d.eventTime))?'开庭时间重合':'同日庭期，请核对行程'}</strong>
            {group.map(d=><button className="ml-3 underline" key={d.id} onClick={()=>onEnterCase(d.caseId,'deadlines',d.id)}>{d.eventTime || '时间待核'} {caseMap.get(d.caseId)} {d.place}</button>)}
          </div>)}
        </section>}
        {data?.sharedWarning && <p className="mt-3 text-xs text-amber-800">共享节点未载入 · {data.sharedWarning}</p>}
        <div className="mt-6 grid grid-cols-4 border-y border-[#e3e6eb]" aria-live="polite">
          {cards.map((card, index) => {
            const Icon = card.icon;
            const needsAttention = index > 1 && card.value > 0;
            return (
              <button
                key={card.label}
                onClick={card.action}
                className={`flex items-center justify-between gap-4 px-5 py-4 text-left hover:bg-white cursor-pointer ${index > 0 ? 'border-l border-[#e3e6eb]' : ''}`}
              >
                <div>
                  <div className={`text-[22px] font-semibold leading-none ${needsAttention ? 'text-[#a61e3c]' : 'text-[#17243a]'}`}>{card.value}</div>
                  <div className="mt-2 text-[11px] text-slate-500">{card.label}</div>
                </div>
                <Icon className={`h-4 w-4 ${needsAttention ? 'text-[#a61e3c]' : 'text-slate-400'}`} />
              </button>
            );
          })}
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-3">
          <section id="today-deadlines" className="overflow-hidden rounded-lg border border-[#e0e4ea] bg-white xl:col-span-2">
            <div className="flex items-center justify-between border-b border-[#edf0f3] px-4 py-3">
              <h2 className="text-[13px] font-semibold text-[#17243a]">节点与期限</h2>
              <span className="font-mono text-[10px] text-slate-400">{data?.today}</span>
            </div>
            <div className="divide-y divide-[#edf0f3]">
              {[...(data?.overdueItems || []), ...(data?.upcomingDeadlines || [])].map((d) => (
                <button key={d.id} onClick={() => onEnterCase(d.caseId, 'deadlines', d.id)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-[#fafbfc] cursor-pointer">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${d.eventDate < (data?.today || '') ? 'bg-[#b42343]' : 'bg-[#536b8a]'}`} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-800">{d.title}</div>
                    <div className="mt-1 truncate text-[11px] text-slate-500">{caseMap.get(d.caseId) || d.caseId} · {d.eventType}{d.place ? ` · ${d.place}` : ''}</div>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-slate-500">{d.eventDate}{d.eventTime ? ` ${d.eventTime}` : ''}</span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </button>
              ))}
              {!loading && (data?.overdueItems.length || 0) + (data?.upcomingDeadlines.length || 0) === 0 && (
                <div className="p-10 text-center text-xs text-slate-400">暂无待办节点。进入具体案件即可新增开庭、举证、上诉或缴费节点。</div>
              )}
            </div>
          </section>

          <section className="overflow-hidden rounded-lg border border-[#e0e4ea] bg-white">
            <div className="flex items-center justify-between border-b border-[#edf0f3] px-4 py-3">
              <h2 className="text-[13px] font-semibold text-[#17243a]">后台处理记录</h2>
              <button onClick={onOpenTasks} className="text-[11px] text-[#a61e3c] hover:underline cursor-pointer">查看全部</button>
            </div>
            <div className="divide-y divide-[#edf0f3]">
              {(data?.recentTasks || []).slice(0, 8).map((task) => (
                <button key={task.id} onClick={() => onEnterCase(task.caseId, 'assistant')} className="w-full px-4 py-3.5 text-left hover:bg-[#fafbfc] cursor-pointer">
                  <div className="truncate text-xs text-slate-800">{task.title}</div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                    <span className="truncate">{caseMap.get(task.caseId) || '当前案件'}</span>
                    <span className={task.status === 'failed' ? 'text-rose-600' : task.status === 'done' ? 'text-emerald-700' : 'text-amber-700'}>
                      {task.status === 'done' ? '已完成' : task.status === 'failed' ? '需重试' : task.status === 'running' ? '处理中' : '待处理'}
                    </span>
                  </div>
                </button>
              ))}
              {!loading && !(data?.recentTasks.length) && <div className="p-10 text-center text-xs text-slate-400">暂无后台处理记录</div>}
            </div>
          </section>
        </div>

        <button onClick={onOpenTasks} className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-[#cfd5df] py-3 text-xs text-slate-500 hover:bg-white cursor-pointer">
          <ListTodo className="h-4 w-4" />查看处理状态与结果摘要
        </button>
      </div>
    </div>
  );
};
