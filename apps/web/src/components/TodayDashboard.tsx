import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CalendarClock, ClipboardList, FileSpreadsheet, FileWarning, FolderSync, Inbox, MessageCircle, RefreshCw, ScanSearch } from 'lucide-react';
import type { BulkDismissResult, CaseSummary, DashboardData, DeadlineRecord, StandaloneTodoRecord } from '@litigation/shared';
import { api } from '../api';
import { getOverduePendingItems, getPendingReviewCases } from '../dashboardReview';
import { filterMainCaseListByStatus } from '../mainCaseList';
import type { BulkUpdateCaseWorkStatusResult } from '../bulkCaseActions';
import { BusinessControlSyncModal } from './BusinessControlSyncModal';
import { CaseCardGrid } from './CaseCardGrid';
import { DailyCaseLog } from './DailyCaseLog';
import { PendingReviewModal } from './PendingReviewModal';
import { StandaloneTodoDocumentModal } from './StandaloneTodoDocumentModal';
import { WechatConversationModal } from './WechatConversationModal';

import type { LegacyCaseWorkspaceTab } from '../caseWorkspace';

interface TodayDashboardProps {
  cases: CaseSummary[];
  onEnterCase: (caseId: string, tab?: LegacyCaseWorkspaceTab, deadlineId?: string) => void;
  onOpenIntakeItem: (intakeId: string) => void;
  /** 案卷待复核定位：主 agent 接 focusInbox / focusDocId。 */
  onEnterPendingReviewCase?: (caseId: string, docId?: string) => void;
  dashboardRefreshKey?: number;
  onOpenCreateCase: () => void;
  onOpenLocalScan: () => void;
  onOpenManualRegister?: () => void;
  onOpenSuspectAudit: () => void;
  onBulkDismiss?: (caseIds: string[]) => Promise<BulkDismissResult>;
  onBulkClose?: (caseIds: string[]) => Promise<BulkUpdateCaseWorkStatusResult>;
  onCasesChanged?: () => unknown | Promise<unknown>;
  incrementalCandidateCount?: number;
  onOpenIncrementalScan?: () => void;
  onOpenTeamTodos?: () => void;
  onOpenSyncManager?: () => void;
  /** 例如“5 项进行中 · 1 项待核对”，由外层读取真实 overview 后提供。 */
  teamTodoSummary?: string;
  onReconcileCases: () => Promise<{
    checkedCount: number;
    removed: Array<{ id: string; name: string; rootPath: string }>;
    unmountedSkipped: number;
  }>;
}

interface DeadlineSectionProps {
  id: string;
  title: string;
  subtitle: string;
  items: DeadlineRecord[];
  empty: string;
  attention?: boolean;
  headerAction?: React.ReactNode;
  emptyAction?: React.ReactNode;
  loading: boolean;
  error: string;
  caseMap: Map<string, string>;
  onEnterCase: TodayDashboardProps['onEnterCase'];
}

const DeadlineSection: React.FC<DeadlineSectionProps> = ({
  id,
  title,
  subtitle,
  items,
  empty,
  attention = false,
  headerAction,
  emptyAction,
  loading,
  error,
  caseMap,
  onEnterCase
}) => (
  <section id={id} className="scroll-mt-5 overflow-hidden rounded-lg border border-[#e0e4ea] bg-white">
    <div className="flex items-center justify-between gap-3 border-b border-[#edf0f3] px-4 py-3">
      <h2 className="text-[13px] font-semibold text-[#17243a]">{title}</h2>
      <div className="flex items-center gap-2.5">
        <span className="text-[10px] text-slate-400">{subtitle}</span>
        {headerAction}
      </div>
    </div>
    <div className="divide-y divide-[#edf0f3]">
      {!loading && !error && items.map((item) => (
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
      {loading ? (
        <div className="p-7 text-center text-xs text-slate-400">正在读取事项…</div>
      ) : error ? (
        <div className="p-7 text-center text-xs text-rose-600">事项读取失败，请点击右上角“刷新”重试</div>
      ) : items.length === 0 ? (
        <div className="p-7 text-center text-xs text-slate-400">
          <div>{empty}</div>
          {emptyAction && <div className="mt-2.5">{emptyAction}</div>}
        </div>
      ) : null}
    </div>
  </section>
);

export const TodayDashboard: React.FC<TodayDashboardProps> = ({
  cases,
  onEnterCase,
  onOpenIntakeItem,
  onEnterPendingReviewCase,
  dashboardRefreshKey = 0,
  onOpenCreateCase,
  onOpenLocalScan,
  onOpenManualRegister,
  onOpenSuspectAudit,
  onBulkDismiss,
  onBulkClose,
  onCasesChanged,
  incrementalCandidateCount = 0,
  onOpenIncrementalScan,
  onOpenTeamTodos,
  onOpenSyncManager,
  teamTodoSummary,
  onReconcileCases
}) => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');
  const [pendingReviewOpen, setPendingReviewOpen] = useState(false);
  const [todoDocument, setTodoDocument] = useState<StandaloneTodoRecord>();
  const [wechatHistoryOpen, setWechatHistoryOpen] = useState(false);
  const caseMap = useMemo(() => new Map(cases.map((item) => [item.id, item.name])), [cases]);
  const pendingReviewCases = useMemo(() => getPendingReviewCases(cases), [cases]);
  const activeCaseCount = useMemo(() => filterMainCaseListByStatus(cases, 'active').length, [cases]);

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
  useEffect(() => { void load(); }, [dashboardRefreshKey]);

  const completeStandaloneTodo = async (id: string) => {
    try {
      await api.completeStandaloneTodo(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const today = data?.today || '';
  const todayItems = data ? (data.upcomingDeadlines || []).filter((item) => item.eventDate === today) : [];
  const futureItems = data ? (data.upcomingDeadlines || []).filter((item) => item.eventDate > today) : [];
  const backlog = getOverduePendingItems(data?.overdueItems || [], today);
  const hearingsByDate = new Map<string, DeadlineRecord[]>();
  for (const item of data?.hearingSchedule || []) {
    const list = hearingsByDate.get(item.eventDate) || [];
    list.push(item);
    hearingsByDate.set(item.eventDate, list);
  }
  const sameDay = Array.from(hearingsByDate.values()).filter((list) => list.length > 1 && list[0].eventDate >= today);

  const cards = [
    { label: '在办案件', value: activeCaseCount, icon: CalendarClock, action: () => document.getElementById('workbench-cases')?.scrollIntoView({ behavior: 'smooth' }) },
    { label: '案卷待复核', value: pendingReviewCases.length, icon: Inbox, action: () => setPendingReviewOpen(true) },
    { label: '逾期待办', value: data && !error ? backlog.length : '—', icon: FileWarning, action: () => document.getElementById('backlog-deadlines')?.scrollIntoView({ behavior: 'smooth' }) },
    { label: '同日庭期需核对', value: data && !error ? sameDay.length : '—', icon: AlertTriangle, action: () => document.getElementById('same-day')?.scrollIntoView({ block: 'center' }) }
  ];

  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-[#f7f8fa]">
      <div className="mx-auto max-w-[1440px] px-8 py-7">
        <div className="flex items-start justify-between gap-6">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[#17243a]">工作台</h1>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {onOpenIncrementalScan && incrementalCandidateCount > 0 && (
              <button type="button" onClick={onOpenIncrementalScan} className="brand-primary flex h-9 items-center gap-1.5 px-3 text-xs text-white cursor-pointer">
                <ScanSearch className="h-3.5 w-3.5" />发现 {incrementalCandidateCount} 个新增案件
              </button>
            )}
            {onOpenSyncManager && (
              <button
                type="button"
                onClick={onOpenSyncManager}
                className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs cursor-pointer"
                title="管理自动检查的同步文件夹、排除范围与恢复显示"
              >
                <FolderSync className="h-3.5 w-3.5 text-[#a61e3c]" />同步管理
              </button>
            )}
            {onOpenTeamTodos && (
              <button type="button" onClick={onOpenTeamTodos} className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs cursor-pointer" title="打开团队待办、历史回复与人员分栏">
                <ClipboardList className="h-3.5 w-3.5 text-[#a61e3c]" />团队待办{teamTodoSummary && <span className="rounded bg-[#f9edf0] px-1.5 py-0.5 text-[10px] text-[#9f1e3a]">{teamTodoSummary}</span>}
              </button>
            )}
            <button type="button" onClick={() => setWechatHistoryOpen(true)}
              className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs">
              <MessageCircle className="h-3.5 w-3.5 text-[#a61e3c]" />微信 Bot 记录
            </button>
            <button
              type="button"
              onClick={() => setSyncOpen(true)}
              className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs cursor-pointer"
              title="从业务总控 deadlines.json 或开庭/保全排期表格同步行程"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-[#a61e3c]" />同步总控排期
            </button>
            <button onClick={() => void load()} className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs cursor-pointer">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </button>
          </div>
        </div>

        {syncNotice && (
          <div className="mt-4 flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
            <span>{syncNotice}</span>
            <button type="button" onClick={() => setSyncNotice('')} className="text-emerald-700 hover:underline cursor-pointer">关闭</button>
          </div>
        )}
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
            const needsAttention = index > 0 && typeof card.value === 'number' && card.value > 0;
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
          <DeadlineSection id="backlog-deadlines" title="逾期待办" subtitle="昨天及更早且仍待办理，办结或取消前持续提醒" items={backlog} empty="没有逾期待办" attention loading={loading} error={error} caseMap={caseMap} onEnterCase={onEnterCase} />
          <DeadlineSection id="today-deadlines" title="今天要办" subtitle={today} items={todayItems} empty="今天没有已确认的节点，可核对未来行程" loading={loading} error={error} caseMap={caseMap} onEnterCase={onEnterCase} />
        </div>
        <div className="mt-4">
          <DeadlineSection
            id="future-deadlines"
            title="未来事项"
            subtitle="按日期和时间排列"
            items={futureItems}
            empty="暂无已登记的未来事项"
            loading={loading}
            error={error}
            caseMap={caseMap}
            onEnterCase={onEnterCase}
            headerAction={
              <button
                type="button"
                onClick={() => setSyncOpen(true)}
                className="rounded border border-[#e3cad2] bg-[#fff8fa] px-2 py-0.5 text-[10px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] cursor-pointer"
              >
                导入总控表格
              </button>
            }
            emptyAction={
              <button
                type="button"
                onClick={() => setSyncOpen(true)}
                className="inline-flex items-center gap-1 rounded border border-[#e3cad2] bg-[#fff8fa] px-3 py-1.5 text-[11px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />从业务总控 / 排期表格同步
              </button>
            }
          />
        </div>

        {(data?.standaloneTodos?.length || 0) > 0 && (
          <div className="mt-4">
            <section id="standalone-todos" className="scroll-mt-5 overflow-hidden rounded-lg border border-[#e3d2b8] bg-white">
              <div className="flex items-center justify-between gap-3 border-b border-[#f0e8da] px-4 py-3">
                <h2 className="text-[13px] font-semibold text-[#17243a]">未立项待办</h2>
                <span className="text-[10px] text-slate-400">尚未关联到正式案件</span>
              </div>
              <div className="divide-y divide-[#f0e8da]">
                {data!.standaloneTodos.map((todo) => (
                  <div key={todo.id} className="flex items-center gap-3 px-4 py-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-xs font-medium text-slate-800">{todo.title}</span>
                        <span className="text-[11px] text-slate-500">{todo.eventDate}{todo.eventTime ? ` ${todo.eventTime}` : ''}</span>
                        {todo.place && <span className="text-[11px] text-slate-500">· {todo.place}</span>}
                      </div>
                      {todo.notes && (
                        <div className="mt-0.5 truncate text-[11px] text-slate-500" title={todo.notes}>{todo.notes}</div>
                      )}
                    </div>
                    {todo.source === 'intake' && todo.sourceIntakeId && <button
                      type="button"
                      onClick={() => setTodoDocument(todo)}
                      className="btn-secondary shrink-0 px-2.5 py-1 text-[11px]"
                    >查看原件并归档</button>}
                    <button
                      type="button"
                      onClick={() => void completeStandaloneTodo(todo.id)}
                      className="shrink-0 rounded border border-[#d9c7a8] bg-[#fffaf1] px-2.5 py-1 text-[11px] font-medium text-[#8a5a16] hover:bg-[#fdf1df] cursor-pointer"
                    >
                      完成
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        <div className="my-5"><DailyCaseLog cases={cases} onOpenCase={(caseId) => onEnterCase(caseId, 'logs')} /></div>
        <CaseCardGrid cases={cases} onEnterCase={(id) => onEnterCase(id)} onOpenCreateCase={onOpenCreateCase} onOpenLocalScan={onOpenLocalScan} onOpenManualRegister={onOpenManualRegister} onOpenSuspectAudit={onOpenSuspectAudit} onOpenIncrementalScan={() => onOpenIncrementalScan?.()} onReconcileCases={onReconcileCases} onBulkDismiss={onBulkDismiss} onBulkClose={onBulkClose} onCasesChanged={onCasesChanged} />
      </div>

      {todoDocument && <StandaloneTodoDocumentModal key={todoDocument.id} todo={todoDocument} cases={cases}
        onClose={() => setTodoDocument(undefined)}
        onOpenIntakeItem={id => { setTodoDocument(undefined); onOpenIntakeItem(id); }}
        onArchived={() => void load()}
        onOpenCase={id => { setTodoDocument(undefined); onEnterCase(id, 'deadlines'); }} />}
      {wechatHistoryOpen && <WechatConversationModal onClose={() => setWechatHistoryOpen(false)} />}

      <PendingReviewModal
        open={pendingReviewOpen}
        cases={cases}
        onClose={() => setPendingReviewOpen(false)}
        onEnterCase={(caseId, docId) => {
          setPendingReviewOpen(false);
          if (onEnterPendingReviewCase) onEnterPendingReviewCase(caseId, docId);
          else onEnterCase(caseId, 'assistant');
        }}
      />

      <BusinessControlSyncModal
        open={syncOpen}
        cases={cases}
        onClose={() => setSyncOpen(false)}
        onSynced={async (message) => {
          setSyncNotice(message);
          await load();
        }}
      />
    </div>
  );
};
