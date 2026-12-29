import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Check, ChevronDown, ClipboardList, FilePenLine, FileSpreadsheet, FolderSync, Loader2, MessageCircle, RefreshCw, ScanSearch, Trash2 } from 'lucide-react';
import type { BulkDismissResult, CaseLogEntry, CaseSummary, DashboardData, DeadlineRecord, StandaloneTodoRecord, TeamTodoOverview } from '@litigation/shared';
import { ApiError, api } from '../api';
import { contractReviewFileError } from '../contractReviewEntry';
import { getOverduePendingItems, getPendingReviewCases, isHearingScheduleItem } from '../dashboardReview';
import { filterMainCaseListByStatus } from '../mainCaseList';
import type { BulkUpdateCaseWorkStatusResult } from '../bulkCaseActions';
import { BusinessControlSyncModal } from './BusinessControlSyncModal';
import { CaseCardGrid } from './CaseCardGrid';
import { DailyCaseLog } from './DailyCaseLog';
import { useDeadlineItemActions } from './DeadlineItemActions';
import { PendingReviewModal } from './PendingReviewModal';
import { StandaloneTodoDocumentModal } from './StandaloneTodoDocumentModal';
import { TeamSchedulePage } from './TeamSchedulePage';
import { WechatConversationModal } from './WechatConversationModal';
import { DashboardMiniCalendar } from './DashboardMiniCalendar';
import { ToLogConfirmDialog } from './ToLogConfirmDialog';
import { useWorkAuthor } from '../workAuthor';
import { getDashboardScheduleItems } from '../scheduleCalendar';
import { businessDateOf, getSameDayGroups, getTimeOverlapGroups, projectSchedule, type ScheduleEntry } from '../scheduleProjection';
import { deriveScheduleSources, scheduleSourceNotice } from '../scheduleSources';
import { StandaloneTodoActions } from './StandaloneTodoActions';

import type { LegacyCaseWorkspaceTab } from '../caseWorkspace';
import type { UniversalIntakeRequest } from '../universalInput';

interface TodayDashboardProps {
  cases: CaseSummary[];
  onEnterCase: (caseId: string, tab?: LegacyCaseWorkspaceTab, deadlineId?: string) => void;
  onOpenIntakeItem: (intakeId: string) => void;
  onOpenUniversalIntake: (request: UniversalIntakeRequest) => void;
  /** 案卷待复核定位：主 agent 接 focusInbox / focusDocId。 */
  onEnterPendingReviewCase?: (caseId: string, docId?: string) => void;
  dashboardRefreshKey?: number;
  onOpenCreateCase: () => void;
  onOpenLocalScan: () => void;
  /** 基线（docs/architecture/modules.md 模块 4 方案 B）：顶栏独立视图 + 首页快捷拖入卡片。 */
  onOpenContractReview?: (file?: File) => void;
  onOpenManualRegister?: () => void;
  onOpenSuspectAudit: () => void;
  onBulkDismiss?: (caseIds: string[]) => Promise<BulkDismissResult>;
  onBulkClose?: (caseIds: string[]) => Promise<BulkUpdateCaseWorkStatusResult>;
  onCasesChanged?: () => unknown | Promise<unknown>;
  incrementalCandidateCount?: number;
  onOpenIncrementalScan?: () => void;
  onOpenTeamTodos?: () => void;
  onOpenSyncManager?: () => void;
  /** 模块 6 入口预配置：A 侧决定放「更多工具」时由 App 传入；默认不传，不显示任何入口。 */
  onOpenCaseFactWorkbench?: () => void;
  /** 例如“5 项进行中 · 1 项待核对”，由外层读取真实 overview 后提供。 */
  teamTodoSummary?: string;
  onNotify?: (message: string) => void;
  onReconcileCases: () => Promise<{
    checkedCount: number;
    removed: Array<{ id: string; name: string; rootPath: string }>;
    unmountedSkipped: number;
    items: import('@litigation/shared').CaseReconcileItem[];
    checkedAt: string;
  }>;
}

type ScheduleDeleteTarget = {
  id: string;
  title: string;
  expectedUpdatedAt: string;
};

function tagForDeadline(item: DeadlineRecord, today: string) {
  if (today && item.eventDate && item.eventDate < today) return { label: '逾期', cls: 'bg-rose-50 text-rose-700' };
  if (item.eventType === '法院文书' || item.title.startsWith('处理法院文书')) return { label: '文书', cls: 'bg-amber-50 text-amber-800' };
  if (isHearingScheduleItem(item)) return { label: '开庭', cls: 'bg-[#f9edf0] text-[#9f1e3a]' };
  if (/保全|续封|查封/.test(`${item.eventType} ${item.title}`)) return { label: '保全', cls: 'bg-amber-50 text-amber-700' };
  if (today && item.eventDate === today) return { label: '今日', cls: 'bg-sky-50 text-sky-700' };
  return { label: item.eventType || '待办', cls: 'bg-[#f5f7fa] text-slate-600' };
}

interface DashboardDeadlineRowProps {
  item: DeadlineRecord;
  caseName: string;
  today: string;
  converting: boolean;
  converted: boolean;
  onEnterCase: (caseId: string, tab?: LegacyCaseWorkspaceTab, deadlineId?: string) => void;
  onConvertToLog: (deadline: DeadlineRecord) => Promise<void> | void;
  onChanged: () => Promise<void> | void;
  onNotify: (message: string) => void;
  onError: (message: string) => void;
}

/** 首页日程待办行：与案件内待办共用同一套图标按钮与删除二次确认。 */
const DashboardDeadlineRow: React.FC<DashboardDeadlineRowProps> = ({
  item,
  caseName,
  today,
  converting,
  converted,
  onEnterCase,
  onConvertToLog,
  onChanged,
  onNotify,
  onError
}) => {
  const isOverdue = Boolean(today && item.eventDate && item.eventDate < today);
  const isToday = Boolean(today && item.eventDate === today);
  const tag = tagForDeadline(item, today);
  const actions = useDeadlineItemActions(item, {
    shared: item.sourceKind === 'shared',
    converting,
    converted,
    onConvertToLog,
    onChanged,
    onNotify,
    onError
  });
  return (
    <div className="border-b border-[#f2f4f8] py-3" data-dashboard-deadline-id={item.id}>
      <div className="flex items-start gap-3">
        <div className={`w-[54px] shrink-0 rounded-lg py-1.5 text-center tabular-nums ${
          isOverdue ? 'bg-[#fdf2f4] text-[#b42343]' : isToday ? 'bg-sky-50 text-sky-700' : 'bg-[#f5f7fa] text-slate-600'
        }`}>
          <div className="text-[12.5px] font-semibold leading-tight">
            {isToday ? '今天' : item.eventDate ? item.eventDate.slice(5).replace('-', '/') : '待定'}
          </div>
          <div className="mt-0.5 text-[10.5px] opacity-85">
            {item.eventTime || (isOverdue ? '逾期' : '全天')}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            aria-label={`打开案件待办：${item.title}`}
            onClick={() => onEnterCase(item.caseId, 'deadlines', item.id)}
            className="block w-full cursor-pointer text-left"
          >
            <div className="truncate text-[13px] font-medium text-[#17243a] hover:text-[#9f1e3a]">{item.title}</div>
            <div className="mt-0.5 truncate text-[11.5px] text-slate-400">
              {caseName}{item.place ? ` · ${item.place}` : ''}
            </div>
          </button>
          <div className="mt-2">{actions.toolbar}</div>
          {actions.expanded && <div className="mt-2 space-y-2">{actions.panels}</div>}
        </div>
        <span className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium ${tag.cls}`}>
          {tag.label}
        </span>
      </div>
    </div>
  );
};

export const TodayDashboard: React.FC<TodayDashboardProps> = ({
  cases,
  onEnterCase,
  onOpenIntakeItem,
  onOpenUniversalIntake,
  onEnterPendingReviewCase,
  dashboardRefreshKey = 0,
  onOpenCreateCase,
  onOpenLocalScan,
  onOpenContractReview,
  onOpenManualRegister,
  onOpenSuspectAudit,
  onBulkDismiss,
  onBulkClose,
  onCasesChanged,
  incrementalCandidateCount = 0,
  onOpenIncrementalScan,
  onOpenTeamTodos,
  onOpenSyncManager,
  onOpenCaseFactWorkbench,
  teamTodoSummary,
  onNotify,
  onReconcileCases
}) => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [teamOverview, setTeamOverview] = useState<TeamTodoOverview | null>(null);
  const [teamError, setTeamError] = useState('');
  const [teamLoading, setTeamLoading] = useState(true);
  const [dashboardUpdatedAt, setDashboardUpdatedAt] = useState('');
  const [teamUpdatedAt, setTeamUpdatedAt] = useState('');
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');
  const [pendingReviewOpen, setPendingReviewOpen] = useState(false);
  const [todoDocument, setTodoDocument] = useState<StandaloneTodoRecord>();
  const [wechatHistoryOpen, setWechatHistoryOpen] = useState(false);
  const [scheduleDetailOpen, setScheduleDetailOpen] = useState(false);
  const [calendarMonthAnchor, setCalendarMonthAnchor] = useState<Date | null>(() => {
    // 以业务时区当前月初始化：即使首屏 dashboard 读取失败，迷你月历仍应显示。
    const iso = businessDateOf(new Date().toISOString());
    const [year, month] = (iso || '').split('-').map(Number);
    return year && month ? new Date(year, month - 1, 1) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  });
  const [selectedCalendarDate, setSelectedCalendarDate] = useState<string | null>(null);
  const [calendarLogs, setCalendarLogs] = useState<CaseLogEntry[]>([]);
  const [calendarLogsLoading, setCalendarLogsLoading] = useState(false);
  const [calendarLogsError, setCalendarLogsError] = useState('');
  const calendarLogRequest = useRef(0);
  const [scheduleTab, setScheduleTab] = useState<'recent' | 'future' | 'standalone'>('recent');
  const [showAllStandalone, setShowAllStandalone] = useState(false);
  const [moreToolsOpen, setMoreToolsOpen] = useState(false);
  const [manualScanRunning, setManualScanRunning] = useState(false);
  const [contractReviewDropActive, setContractReviewDropActive] = useState(false);
  const [contractReviewDropError, setContractReviewDropError] = useState('');
  const author = useWorkAuthor();
  const [toLogPrompt, setToLogPrompt] = useState<{
    caseId: string;
    caseName: string;
    deadline: DeadlineRecord;
    existingLogs: CaseLogEntry[];
    converted: boolean;
  } | null>(null);
  const [logLoadingId, setLogLoadingId] = useState<string | null>(null);
  const [convertedDeadlineIds, setConvertedDeadlineIds] = useState<Set<string>>(new Set());
  const logRequestSeq = useRef(0);
  const [deleteTarget, setDeleteTarget] = useState<ScheduleDeleteTarget | null>(null);
  const [standalonePostpone, setStandalonePostpone] = useState<{ todo: StandaloneTodoRecord; eventDate: string } | null>(null);
  const [miniStandalone, setMiniStandalone] = useState<StandaloneTodoRecord | null>(null);
  const [mutatingId, setMutatingId] = useState('');
  const mutationLock = useRef(false);
  const [operationError, setOperationError] = useState('');
  const [operationMessage, setOperationMessage] = useState('');
  const caseMap = useMemo(() => new Map(cases.map((item) => [item.id, item.name])), [cases]);
  const pendingReviewCases = useMemo(() => getPendingReviewCases(cases), [cases]);
  const activeCaseCount = useMemo(() => filterMainCaseListByStatus(cases, 'active').length, [cases]);

  const load = async () => {
    setLoading(true);
    setTeamLoading(true);
    setError('');
    // 同一查询时点拉取两份来源，供统一投影使用。
    const startedAt = new Date().toISOString();
    const [dashboardResult, teamResult] = await Promise.allSettled([
      api.getDashboard(),
      api.getTeamTodoOverview()
    ]);
    if (dashboardResult.status === 'fulfilled') {
      setData(dashboardResult.value);
      setDashboardUpdatedAt(startedAt);
    } else {
      setError(dashboardResult.reason instanceof Error ? dashboardResult.reason.message : String(dashboardResult.reason));
    }
    if (teamResult.status === 'fulfilled') {
      setTeamOverview(teamResult.value);
      setTeamUpdatedAt(startedAt);
      setTeamError('');
    } else {
      setTeamError(teamResult.reason instanceof Error ? teamResult.reason.message : String(teamResult.reason));
    }
    setLoading(false);
    setTeamLoading(false);
  };
  useEffect(() => { void load(); }, [dashboardRefreshKey]);

  const handleManualAutoReconcile = async () => {
    if (manualScanRunning) return;
    setMoreToolsOpen(false);
    setManualScanRunning(true);
    try {
      const status = await api.runAutoReconcile();
      await onCasesChanged?.();
      await load();
      const changed = status.lastRunChangeCount || 0;
      const pending = status.pendingReview.length;
      const suffix = pending > 0 ? `，${pending} 条待人工核对` : '';
      const message = changed > 0
        ? `手动扫描完成：已同步 ${changed} 条案卷变更${suffix}`
        : `手动扫描完成：未发现需要同步的变更${suffix}`;
      if (onNotify) onNotify(message);
      else setSyncNotice(message);
    } catch (error) {
      const message = `手动扫描失败：${error instanceof Error ? error.message : String(error)}`;
      if (onNotify) onNotify(message);
      else setError(message);
    } finally {
      setManualScanRunning(false);
    }
  };

  useEffect(() => {
    if (!data?.today) return;
    setCalendarMonthAnchor((current) => {
      if (current) return current;
      const [year, month] = data.today.split('-').map(Number);
      return new Date(year, month - 1, 1);
    });
  }, [data?.today]);

  useEffect(() => {
    const requestId = ++calendarLogRequest.current;
    if (!selectedCalendarDate) {
      setCalendarLogs([]);
      setCalendarLogsError('');
      setCalendarLogsLoading(false);
      return;
    }
    setCalendarLogsLoading(true);
    setCalendarLogsError('');
    void api.getDailyCaseLogs(selectedCalendarDate).then((result) => {
      if (calendarLogRequest.current !== requestId) return;
      setCalendarLogs(result.logs);
      setCalendarLogsLoading(false);
    }).catch((error: unknown) => {
      if (calendarLogRequest.current !== requestId) return;
      setCalendarLogs([]);
      setCalendarLogsError(`当日日志读取失败：${error instanceof Error ? error.message : String(error)}`);
      setCalendarLogsLoading(false);
    });
    return () => {
      if (calendarLogRequest.current === requestId) calendarLogRequest.current += 1;
    };
  }, [selectedCalendarDate, dashboardRefreshKey]);

  const runScheduleMutation = async (id: string, successMessage: string, action: () => Promise<unknown>) => {
    if (mutationLock.current) return;
    mutationLock.current = true;
    setMutatingId(id);
    setOperationError('');
    setOperationMessage('');
    try {
      await action();
      setDeleteTarget((current) => current?.id === id ? null : current);
      setStandalonePostpone((current) => current?.todo.id === id ? null : current);
      await load();
      setOperationMessage(successMessage);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        await load();
        setOperationError(err.status === 409 ? '该事项已在其他页面变更，已刷新清单，请重新核对后再操作。' : '该事项已不存在，已刷新清单。');
      } else {
        setOperationError(`操作失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      mutationLock.current = false;
      setMutatingId('');
    }
  };

  const completeStandaloneTodo = async (todo: StandaloneTodoRecord) => {
    await runScheduleMutation(todo.id, '未立项待办已完成。', () => api.completeStandaloneTodo(todo.id, todo.updatedAt));
  };

  const removeScheduleItem = async () => {
    const target = deleteTarget;
    if (!target || mutationLock.current) return;
    await runScheduleMutation(target.id, '已删除未立项提醒；收件箱原件未删除。', () =>
      api.deleteStandaloneTodo(target.id, target.expectedUpdatedAt));
  };

  const openDeadlineToLog = async (deadline: DeadlineRecord) => {
    const seq = ++logRequestSeq.current;
    const caseId = deadline.caseId;
    const caseName = caseMap.get(caseId) || caseId;
    setLogLoadingId(deadline.id);
    setOperationError('');
    try {
      const { logs } = await api.listCaseLogs(caseId);
      if (seq !== logRequestSeq.current) return;
      const convertedIds = logs
        .map((log) => log.sourceDeadlineId)
        .filter((id): id is string => Boolean(id));
      if (convertedIds.length > 0) {
        setConvertedDeadlineIds((previous) => {
          const next = new Set(previous);
          for (const id of convertedIds) next.add(id);
          return next;
        });
      }
      const existingLogs = logs.filter((log) => log.sourceDeadlineId === deadline.id);
      setToLogPrompt({ caseId, caseName, deadline, existingLogs, converted: existingLogs.length > 0 });
    } catch (error) {
      if (seq !== logRequestSeq.current) return;
      setOperationError(`读取案件日志失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (seq === logRequestSeq.current) setLogLoadingId(null);
    }
  };

  const today = data?.today || '';
  const todayItems = data ? (data.upcomingDeadlines || []).filter((item) => item.eventDate === today) : [];
  const futureItems = data ? (data.upcomingDeadlines || []).filter((item) => item.eventDate > today) : [];
  const backlog = getOverduePendingItems(data?.overdueItems || [], today);
  const standaloneTodos = data?.standaloneTodos || [];
  // 统一投影：首页月历、摘要与团队排期共用，ID 集合一致。
  const sources = useMemo(() => deriveScheduleSources({
    dashboard: data, dashboardError: error, dashboardLoading: loading, dashboardUpdatedAt,
    team: teamOverview, teamError, teamLoading, teamUpdatedAt
  }), [data, error, loading, dashboardUpdatedAt, teamOverview, teamError, teamLoading, teamUpdatedAt]);
  const schedule = useMemo(() => projectSchedule({
    deadlines: getDashboardScheduleItems(data),
    teamTodos: teamOverview?.activeItems || [],
    standaloneTodos,
    members: teamOverview?.members || [],
    caseMap,
    today,
    deadlineStatus: {
      ok: sources.local.state === 'ready' && (sources.shared.state === 'ready' || sources.shared.state === 'not_configured'),
      error: sources.shared.state === 'forbidden' ? '共享台账未授权或登录已过期' : sources.shared.state === 'error' ? '共享台账未载入' : sources.local.state === 'error' ? '本地日程读取失败' : undefined,
      updatedAt: dashboardUpdatedAt || undefined
    },
    teamStatus: {
      ok: sources.team.state === 'ready' || sources.team.state === 'not_configured',
      error: sources.team.state === 'error' ? (teamError || '团队任务读取失败') : undefined,
      updatedAt: teamUpdatedAt || undefined
    },
    standaloneStatus: {
      ok: sources.standalone.state === 'ready',
      error: sources.standalone.state === 'error' ? '未立项日程读取失败' : undefined,
      updatedAt: dashboardUpdatedAt || undefined
    }
  }), [data, teamOverview, caseMap, today, sources, dashboardUpdatedAt, teamUpdatedAt, teamError]);
  const sameDayGroups = useMemo(() => getSameDayGroups(schedule), [schedule]);
  const timeOverlapGroups = useMemo(() => getTimeOverlapGroups(schedule), [schedule]);
  const sameDay = sameDayGroups;
  const recentSchedule = useMemo(() => {
    const merged = [...backlog, ...todayItems, ...futureItems];
    return merged.slice(0, 5);
  }, [backlog, todayItems, futureItems]);
  const recentScheduleTotal = backlog.length + todayItems.length + futureItems.length;
  const todayEntryCount = (schedule.byDate.get(today) || []).length;

  const scheduleRows: Array<
    | { kind: 'deadline'; item: DeadlineRecord }
    | { kind: 'standalone'; item: StandaloneTodoRecord }
  > = scheduleTab === 'standalone'
    ? (showAllStandalone ? standaloneTodos : standaloneTodos.slice(0, 5)).map((item) => ({ kind: 'standalone', item }))
    : (scheduleTab === 'future' ? futureItems.slice(0, 5) : recentSchedule).map((item) => ({ kind: 'deadline', item }));

  if (scheduleDetailOpen) {
    return (
      <>
        <TeamSchedulePage
          cases={cases}
          dashboardData={data}
          loadingDashboard={loading}
          dashboardError={error}
          dashboardUpdatedAt={dashboardUpdatedAt}
          sources={sources}
          initialTeamOverview={teamOverview || undefined}
          onBack={() => setScheduleDetailOpen(false)}
          onEnterCase={(caseId, tab, deadlineId) => {
            setScheduleDetailOpen(false);
            onEnterCase(caseId, tab, deadlineId);
          }}
          onOpenTodoDocument={(todo) => setTodoDocument(todo)}
          onOpenSyncModal={() => setSyncOpen(true)}
          onOpenTeamTodosModal={() => onOpenTeamTodos?.()}
          onRefreshDashboard={load}
        />
        {todoDocument && (
          <StandaloneTodoDocumentModal
            key={todoDocument.id}
            todo={todoDocument}
            cases={cases}
            onClose={() => setTodoDocument(undefined)}
            onOpenIntakeItem={(id) => { setTodoDocument(undefined); onOpenIntakeItem(id); }}
            onArchived={() => void load()}
            onOpenCase={(id) => { setTodoDocument(undefined); setScheduleDetailOpen(false); onEnterCase(id, 'deadlines'); }}
          />
        )}
        <BusinessControlSyncModal
          open={syncOpen}
          cases={cases}
          onClose={() => setSyncOpen(false)}
          onSynced={async (message) => {
            setSyncNotice(message);
            await load();
          }}
        />
      </>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-[#f6f7f9]" onClick={() => { if (moreToolsOpen) setMoreToolsOpen(false); }}>
      <div className="mx-auto max-w-[1440px] space-y-6 px-8 py-6">
        {/* 轻量工作台页头：标题 + 内联指标摘要 + 低频工具收拢 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-5">
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#17243a]">工作台</h1>
            <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-slate-500" aria-live="polite">
              <button
                type="button"
                onClick={() => document.getElementById('workbench-cases')?.scrollIntoView({ behavior: 'smooth' })}
                className="cursor-pointer hover:text-[#17243a]"
              >
                在办案件<strong className="ml-1 font-semibold text-[#17243a] tabular-nums">{activeCaseCount}</strong>
              </button>
              <button
                type="button"
                onClick={() => setPendingReviewOpen(true)}
                className="cursor-pointer hover:text-[#17243a]"
              >
                案卷待复核<strong className={`ml-1 font-semibold tabular-nums ${pendingReviewCases.length > 0 ? 'text-[#b42343]' : 'text-[#17243a]'}`}>{pendingReviewCases.length}</strong>
              </button>
              <button
                type="button"
                onClick={() => setScheduleTab('recent')}
                className="cursor-pointer hover:text-[#17243a]"
              >
                逾期待办<strong className={`ml-1 font-semibold tabular-nums ${backlog.length > 0 ? 'text-[#b42343]' : 'text-[#17243a]'}`}>{data && !error ? backlog.length : '—'}</strong>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (sameDay.length > 0) document.getElementById('same-day')?.scrollIntoView({ block: 'center' });
                  else setScheduleDetailOpen(true);
                }}
                className="cursor-pointer hover:text-[#17243a]"
              >
                同日多项 / 同一时刻<strong className={`ml-1 font-semibold tabular-nums ${(sameDay.length + timeOverlapGroups.length) > 0 ? 'text-[#b42343]' : 'text-[#17243a]'}`}>{data && !error ? `${sameDay.length} 天 / ${timeOverlapGroups.length} 组` : '—'}</strong>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onOpenTeamTodos && (
              <button
                type="button"
                onClick={onOpenTeamTodos}
                className="btn-secondary flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] font-medium cursor-pointer"
                title="打开团队任务、历史回复与人员分栏"
              >
                <ClipboardList className="h-3.5 w-3.5 text-[#a61e3c]" />
                团队任务
                {teamTodoSummary && (
                  <span className="rounded-full bg-[#f9edf0] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#9f1e3a]">
                    {teamTodoSummary}
                  </span>
                )}
              </button>
            )}
            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                aria-expanded={moreToolsOpen}
                onClick={() => setMoreToolsOpen((open) => !open)}
                className="btn-secondary flex h-8 items-center gap-1 rounded-lg px-3 text-[12.5px] font-medium cursor-pointer"
              >
                更多工具
                {incrementalCandidateCount > 0 && (
                  <span className="rounded-full bg-[#f9edf0] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#9f1e3a] tabular-nums">
                    {incrementalCandidateCount}
                  </span>
                )}
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>
              {moreToolsOpen && (
                <div className="absolute right-0 top-9 z-30 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg space-y-0.5 text-xs">
                  {onOpenCaseFactWorkbench && (
                    <button
                      type="button"
                      data-testid="case-fact-more-tools-entry"
                      onClick={() => { setMoreToolsOpen(false); onOpenCaseFactWorkbench(); }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <FilePenLine className="h-3.5 w-3.5 text-[#a61e3c]" />案件事实整理
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={manualScanRunning}
                    onClick={() => void handleManualAutoReconcile()}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                  >
                    {manualScanRunning
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#a61e3c]" />
                      : <ScanSearch className="h-3.5 w-3.5 text-[#a61e3c]" />}
                    {manualScanRunning ? '正在扫描案卷…' : '手动扫描案卷（改名/移动）'}
                  </button>
                  {onOpenIncrementalScan && incrementalCandidateCount > 0 && (
                    <button
                      type="button"
                      onClick={() => { setMoreToolsOpen(false); onOpenIncrementalScan(); }}
                      className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[#9f1e3a] font-medium hover:bg-[#fdf4f6] cursor-pointer"
                    >
                      <span className="flex items-center gap-2"><ScanSearch className="h-3.5 w-3.5" />发现新增案件</span>
                      <span className="tabular-nums">{incrementalCandidateCount}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setMoreToolsOpen(false); setSyncOpen(true); }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-[#a61e3c]" />同步总控排期
                  </button>
                  {onOpenSyncManager && (
                    <button
                      type="button"
                      onClick={() => { setMoreToolsOpen(false); onOpenSyncManager(); }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <FolderSync className="h-3.5 w-3.5 text-[#a61e3c]" />同步管理
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setMoreToolsOpen(false); setWechatHistoryOpen(true); }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <MessageCircle className="h-3.5 w-3.5 text-[#a61e3c]" />微信 Bot 记录
                  </button>
                  <div className="my-1 border-t border-slate-100" />
                  <button
                    type="button"
                    onClick={() => { setMoreToolsOpen(false); void load(); }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新工作台数据
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {syncNotice && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
            <span>{syncNotice}</span>
            <button type="button" onClick={() => setSyncNotice('')} className="text-emerald-700 hover:underline cursor-pointer">关闭</button>
          </div>
        )}
        {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
        {schedule.gapNotices.length > 0 && (
          <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
            {schedule.gapNotices.map((notice) => <div key={notice}>{notice}</div>)}
            <div className="mt-1 text-[11px]">存在来源缺口，不能据此认定“今天没有安排”。</div>
          </div>
        )}
        {sameDayGroups.length > 0 && (
          <section id="same-day" aria-label="同日多场" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs">
            <div className="mb-1 font-medium text-slate-800">同日多场（同一天多项安排）</div>
            {sameDayGroups.map((group) => (
              <div key={group.date} className="mb-1.5 last:mb-0">
                <strong>{group.date} · 共 {group.entries.length} 项</strong>
                {group.entries.map((entry) => (
                  <button
                    className="ml-3 underline cursor-pointer"
                    key={entry.id}
                    onClick={() => entry.caseId && onEnterCase(entry.caseId, 'deadlines', entry.deadline?.id)}
                  >{entry.time || '时间待定'} {entry.caseName} {entry.kindLabel} {entry.title}</button>
                ))}
              </div>
            ))}
          </section>
        )}
        {timeOverlapGroups.length > 0 && (
          <section id="time-overlap" aria-label="已知时间相同" className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700">
            <div className="mb-1 font-medium text-slate-800">已知时间相同（仅按明确开始时刻提示，不推断实际冲突）</div>
            {timeOverlapGroups.map((group) => (
              <div key={`${group.date}-${group.time}`} className="mb-1.5 last:mb-0">
                <strong>{group.date} {group.time} · {group.entries.length} 项</strong>
                {group.entries.map((entry) => (
                  <button
                    className="ml-3 underline cursor-pointer"
                    key={entry.id}
                    onClick={() => entry.caseId && onEnterCase(entry.caseId, 'deadlines', entry.deadline?.id)}
                  >{entry.caseName} {entry.kindLabel} {entry.title}</button>
                ))}
              </div>
            ))}
          </section>
        )}
        {data?.sharedWarning && <p className="text-xs text-amber-800">共享节点未载入 · {data.sharedWarning}</p>}

        {/* 模块 4 方案 B 的首页快捷拖入卡片：点击进入顶栏合同审查主视图；拖入 .docx 则带入主视图待提交。 */}
        {onOpenContractReview && (
          <section
            aria-label="合同审查快捷入口"
            data-testid="contract-review-quick-entry"
            onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setContractReviewDropActive(true); }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setContractReviewDropActive(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setContractReviewDropActive(false);
              const dropped = event.dataTransfer.files?.[0];
              if (!dropped) return;
              const problem = contractReviewFileError(dropped);
              if (problem) { setContractReviewDropError(problem); return; }
              setContractReviewDropError('');
              onOpenContractReview(dropped);
            }}
            className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-3.5 shadow-[0_2px_10px_rgba(23,36,58,0.03)] transition-colors ${
              contractReviewDropActive ? 'border-[#a61e3c] bg-rose-50' : 'border-[#e6e9f0] bg-white'
            }`}
          >
            <button
              type="button"
              onClick={() => { setContractReviewDropError(''); onOpenContractReview(); }}
              aria-label="从首页快捷入口进入合同审查"
              className="group flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#fdf6f8] text-[#a61e3c]">
                <FilePenLine className="h-4 w-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-[14px] font-semibold text-[#17243a]">合同审查</span>
                <span className="mt-0.5 block text-[11.5px] text-slate-500">拖入 .docx 合同，或点击进入：LLM 按主审协议审查并起草，确有可执行修订时生成真修订版 / 清洁版，否则交付审查底稿（临时项目，不自动建案）</span>
              </span>
            </button>
            <span className="flex shrink-0 items-center gap-2">
              <span className="hidden text-[11px] text-slate-400 sm:inline">{contractReviewDropActive ? '松开以带入这份合同' : '支持拖入 .docx'}</span>
              <span className="rounded-lg border border-[#e7c9d2] bg-[#fdf6f8] px-3 py-1.5 text-[12px] font-semibold text-[#9f1e3a] group-hover:bg-[#f9edf0]">进入合同审查 →</span>
            </span>
          </section>
        )}
        {contractReviewDropError && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
            {contractReviewDropError}
          </div>
        )}

        {/* 上层主视觉：左 60% 高频「记录工作日志」Hero + 右 40% 紧凑「日程与待办」 */}
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.56fr)_minmax(350px,1fr)]">
          <DailyCaseLog variant="hero" cases={cases} onOpenCase={(caseId) => onEnterCase(caseId, 'logs')} onOpenIntake={onOpenUniversalIntake} onOpenStagedIntake={onOpenIntakeItem} />

          <section
            id="key-schedule-calendar"
            aria-label="本月关键日程"
            className="rounded-2xl border border-[#e6e9f0] bg-white px-5 pb-4 pt-5 shadow-[0_2px_10px_rgba(23,36,58,0.03)]"
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-[15.5px] font-semibold text-[#17243a]">本月关键日程</h2>
                <p className="mt-1 text-[11px] text-slate-400">同日全部事项（开庭、保全到期、待办与团队任务），超出两行显示另有数量</p>
              </div>
              <span className="inline-flex items-center gap-1.5 text-[10px] text-slate-400"><i className="h-1.5 w-1.5 rounded-full bg-[#b42343]" />有事项</span>
            </div>
            {calendarMonthAnchor && (
              <DashboardMiniCalendar
                monthAnchor={calendarMonthAnchor}
                today={today}
                selectedDate={selectedCalendarDate}
                itemsByDate={schedule.byDate}
                undatedItems={schedule.undated}
                sourceNotice={scheduleSourceNotice(sources) || schedule.gapNotices.join('；')}
                sources={sources}
                onOpenStandalone={(entry: ScheduleEntry) => { if (entry.standalone) setMiniStandalone(entry.standalone); }}
                caseMap={caseMap}
                logs={calendarLogs}
                logsLoading={calendarLogsLoading}
                logsError={calendarLogsError}
                onMonthChange={setCalendarMonthAnchor}
                onSelectDate={setSelectedCalendarDate}
                onBack={() => setSelectedCalendarDate(null)}
                onEnterCase={onEnterCase}
              />
            )}
          </section>
        </div>

        {miniStandalone && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4" role="dialog" aria-modal="true" aria-label={`未立项待办：${miniStandalone.title}`}>
            <div className="w-[360px] rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
              <div className="mb-3 flex items-center justify-between">
                <div><h2 className="text-sm font-semibold">{miniStandalone.title}</h2><p className="mt-1 text-xs text-slate-500">未立项 · {miniStandalone.eventDate} {miniStandalone.eventTime || '时间待定'}</p></div>
                <button type="button" aria-label="关闭未立项详情" onClick={() => setMiniStandalone(null)} className="cursor-pointer p-1 text-slate-400">×</button>
              </div>
              <StandaloneTodoActions
                todo={miniStandalone}
                onChanged={async () => { await load(); setMiniStandalone(null); }}
                onOpenDocument={miniStandalone.source === 'intake' && miniStandalone.sourceIntakeId ? () => { const id = miniStandalone.sourceIntakeId!; setMiniStandalone(null); onOpenIntakeItem(id); } : undefined}
                onError={setOperationError}
              />
            </div>
          </div>
        )}

        <section
          id="schedule-overview"
          className="rounded-2xl border border-[#e6e9f0] bg-white px-5 pb-4 pt-5 shadow-[0_2px_10px_rgba(23,36,58,0.03)]"
        >
            <div className="mb-3 flex items-center justify-between gap-3">
              <div className="flex items-baseline gap-3">
                <h2 className="text-[15.5px] font-semibold text-[#17243a]">日程与待办</h2>
                <p className="text-[11px] text-slate-400">月历看关键点，这里处理具体工作</p>
              </div>
              <button
                type="button"
                onClick={() => setScheduleDetailOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#e7c9d2] bg-[#fdf6f8] px-2.5 py-1 text-[12px] font-semibold text-[#9f1e3a] hover:bg-[#f9edf0]"
              >
                查看详情 →
              </button>
            </div>

            <div className="mb-1.5 flex items-center gap-5 border-b border-[#edf0f5]" role="tablist" aria-label="日程与待办筛选">
              {([
                ['recent', '近期', recentScheduleTotal],
                ['future', '未来事项', futureItems.length],
                ['standalone', '未立项', standaloneTodos.length]
              ] as const).map(([key, label, count]) => {
                const active = scheduleTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setScheduleTab(key)}
                    className={`relative pb-2.5 text-[12.5px] cursor-pointer transition-colors ${
                      active ? 'font-semibold text-[#17243a]' : 'font-medium text-slate-500 hover:text-[#17243a]'
                    }`}
                  >
                    {label}
                    <span className={`ml-1 text-[11.5px] tabular-nums ${active ? 'text-[#b42343]' : 'text-slate-400'}`}>
                      {count}
                    </span>
                    {active && <span className="absolute bottom-[-1px] left-0 right-0 h-[2px] rounded bg-[#b42343]" />}
                  </button>
                );
              })}
            </div>

            {scheduleTab !== 'standalone' && recentScheduleTotal > 5 && (
              <div className="mt-2 text-[11px] text-slate-500">
                摘要显示前 {scheduleTab === 'future' ? Math.min(5, futureItems.length) : 5} 项，另有 {Math.max(0, (scheduleTab === 'future' ? futureItems.length : recentScheduleTotal) - 5)} 项 · 今日共 {todayEntryCount} 项
                <button type="button" onClick={() => setScheduleDetailOpen(true)} className="ml-2 text-[#9f1e3a] hover:underline cursor-pointer">展开全部 →</button>
              </div>
            )}
            {scheduleTab === 'standalone' && standaloneTodos.length > 5 && (
              <div className="mt-2 text-[11px] text-slate-500">已显示 {Math.min(showAllStandalone ? standaloneTodos.length : 5, standaloneTodos.length)} / {standaloneTodos.length} 条
                <button type="button" onClick={() => setShowAllStandalone((value) => !value)} className="ml-2 text-[#9f1e3a] hover:underline cursor-pointer">{showAllStandalone ? '收起摘要' : `查看全部 ${standaloneTodos.length} 条`}</button>
              </div>
            )}
            {operationError && <div role="alert" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] text-rose-700">{operationError}</div>}
            {operationMessage && <div role="status" className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11.5px] text-emerald-800">{operationMessage}</div>}

            <div className="grid grid-cols-1 gap-x-6 lg:grid-cols-2">
              {loading ? (
                <div className="col-span-full py-10 text-center text-xs text-slate-400">正在读取日程与待办…</div>
              ) : error ? (
                <div className="col-span-full py-10 text-center text-xs text-rose-600">读取失败，请在「更多工具」中刷新重试</div>
              ) : scheduleRows.length === 0 ? (
                <div className="col-span-full flex flex-col items-center justify-center gap-2 py-10 text-center text-xs text-slate-400">
                  <span>{scheduleTab === 'standalone' ? '暂无未立项待办' : schedule.hasGap ? '有来源未读取，暂无法确认是否还有安排' : scheduleTab === 'future' ? '暂无已登记的未来事项' : '近期暂无待办节点'}</span>
                  {scheduleTab !== 'standalone' && (
                    <button
                      type="button"
                      onClick={() => setScheduleDetailOpen(true)}
                      className="text-[#9f1e3a] hover:underline cursor-pointer"
                    >
                      前往日程与团队排期管理 →
                    </button>
                  )}
                </div>
              ) : (
                scheduleRows.map((row) => {
                  if (row.kind === 'standalone') {
                    const todo = row.item;
                    return (
                      <div key={todo.id} className="border-b border-[#f2f4f8] py-3">
                        <div className="flex items-start gap-3">
                          <div className="w-[54px] shrink-0 rounded-lg bg-amber-50 py-1.5 text-center text-amber-800 tabular-nums">
                            <div className="text-[12px] font-semibold leading-tight">{todo.eventDate ? todo.eventDate.slice(5).replace('-', '/') : '待定'}</div>
                            <div className="mt-0.5 text-[10.5px] opacity-80">待归档</div>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium text-[#17243a]">{todo.title}</div>
                            <div className="mt-0.5 truncate text-[11.5px] text-slate-400">{todo.notes || '尚未关联到正式案件'}</div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {todo.source === 'intake' && todo.sourceIntakeId && (
                                <button
                                  type="button"
                                  onClick={() => setTodoDocument(todo)}
                                  className="rounded-md border border-[#e7c9d2] bg-[#fdf6f8] px-2 py-1 text-[11px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] cursor-pointer"
                                >
                                  归档
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={`完成未立项待办：${todo.title}`}
                                disabled={Boolean(mutatingId)}
                                onClick={() => void completeStandaloneTodo(todo)}
                                className="flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer disabled:opacity-45"
                              >
                                <Check className="h-3 w-3" />完成
                              </button>
                              <button
                                type="button"
                                aria-label={`延期未立项待办：${todo.title}`}
                                disabled={Boolean(mutatingId)}
                                onClick={() => {
                                  setDeleteTarget(null);
                                  setStandalonePostpone({ todo, eventDate: todo.eventDate });
                                }}
                                className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-45"
                              >
                                <CalendarClock className="h-3 w-3" />延期
                              </button>
                              <button
                                type="button"
                                aria-label={`删除未立项待办：${todo.title}`}
                                disabled={Boolean(mutatingId)}
                                onClick={() => {
                                  setStandalonePostpone(null);
                                  setDeleteTarget({ id: todo.id, title: todo.title, expectedUpdatedAt: todo.updatedAt });
                                }}
                                className="flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-45"
                              >
                                <Trash2 className="h-3 w-3" />删除
                              </button>
                            </div>
                          </div>
                        </div>
                        {standalonePostpone?.todo.id === todo.id && (
                          <form
                            className="ml-[66px] mt-2 flex items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5"
                            onSubmit={(event) => {
                              event.preventDefault();
                              const draft = standalonePostpone;
                              if (!draft.eventDate) return;
                              void runScheduleMutation(todo.id, `已延期至 ${draft.eventDate}。`, () =>
                                api.rescheduleStandaloneTodo(todo.id, draft.eventDate, draft.todo.updatedAt));
                            }}
                          >
                            <label className="min-w-0 flex-1 text-[11px] text-slate-600">选择明确的新日期
                              <input
                                type="date"
                                aria-label={`未立项待办新日期：${todo.title}`}
                                value={standalonePostpone.eventDate}
                                onChange={(event) => setStandalonePostpone((current) => current ? { ...current, eventDate: event.target.value } : current)}
                                className="field-control mt-1 w-full px-2 py-1 text-xs"
                              />
                            </label>
                            <button type="submit" disabled={Boolean(mutatingId) || !standalonePostpone.eventDate} className="brand-primary px-2.5 py-1.5 text-[11px] text-white cursor-pointer disabled:opacity-45">保存日期</button>
                            <button type="button" disabled={Boolean(mutatingId)} onClick={() => setStandalonePostpone(null)} className="btn-secondary px-2.5 py-1.5 text-[11px] cursor-pointer disabled:opacity-45">取消</button>
                          </form>
                        )}
                        {deleteTarget?.id === todo.id && (
                          <div className="ml-[66px] mt-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5" aria-label={`确认删除未立项待办：${todo.title}`}>
                            <p className="text-[11px] leading-5 text-rose-900">确认删除未立项提醒《{deleteTarget.title}》（{todo.eventDate}）？收件箱原件不会删除；保留取消记录以防止重复导入。</p>
                            <div className="mt-2 flex gap-2">
                              <button type="button" disabled={Boolean(mutatingId)} onClick={() => void removeScheduleItem()} className="rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer disabled:opacity-45">确认删除</button>
                              <button type="button" disabled={Boolean(mutatingId)} onClick={() => setDeleteTarget(null)} className="btn-secondary px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-45">保留提醒</button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  }
                  const item = row.item;
                  return (
                    <DashboardDeadlineRow
                      key={item.id}
                      item={item}
                      caseName={caseMap.get(item.caseId) || item.caseId}
                      today={today}
                      converting={logLoadingId === item.id}
                      converted={convertedDeadlineIds.has(item.id)}
                      onEnterCase={onEnterCase}
                      onConvertToLog={openDeadlineToLog}
                      onChanged={load}
                      onNotify={setOperationMessage}
                      onError={setOperationError}
                    />
                  );
                })
              )}
            </div>
        </section>

        {/* 下层：疏朗 3 列案件总览（分类数量写在标题内） */}
        <CaseCardGrid
          cases={cases}
          onEnterCase={(id) => onEnterCase(id)}
          onOpenCreateCase={onOpenCreateCase}
          onOpenLocalScan={onOpenLocalScan}
          onOpenManualRegister={onOpenManualRegister}
          onOpenSuspectAudit={onOpenSuspectAudit}
          onOpenIncrementalScan={() => onOpenIncrementalScan?.()}
          onReconcileCases={onReconcileCases}
          onBulkDismiss={onBulkDismiss}
          onBulkClose={onBulkClose}
          onCasesChanged={onCasesChanged}
        />
      </div>

      {toLogPrompt && (
        <ToLogConfirmDialog
          caseId={toLogPrompt.caseId}
          caseName={toLogPrompt.caseName}
          deadline={toLogPrompt.deadline}
          author={author}
          converted={toLogPrompt.converted}
          existingLogs={toLogPrompt.existingLogs}
          onClose={() => setToLogPrompt(null)}
          onCompleted={() => {
            setConvertedDeadlineIds((previous) => new Set(previous).add(toLogPrompt.deadline.id));
            void load();
          }}
          onRefreshed={() => { void load(); }}
          onNotify={setOperationMessage}
        />
      )}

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
