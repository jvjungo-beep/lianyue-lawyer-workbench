import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Settings2,
  Users,
  X
} from 'lucide-react';
import type {
  CaseSummary,
  DashboardData,
  DeadlineRecord,
  StandaloneTodoRecord,
  TeamTodoItem,
  TeamTodoOverview
} from '@litigation/shared';
import { ApiError, api } from '../api';
import { isHearingScheduleItem } from '../dashboardReview';
import {
  ACTING_COMPLETE_CONFIRM_MESSAGE,
  applyTeamTodoMutation,
  buildTeamTodoEventRequest,
  canAcceptTeamTodo,
  canCreateTeamTodo,
  createTeamTodoOverviewGuard,
  getAvailableTeamTodoOperator,
  getTeamTodoEventActionText,
  getTeamTodoSourceLabel,
  getTeamTodoTakeoverBadgeLabel,
  isActingForOtherAssignee,
  groupTeamTodosByAssignee,
  hasTeamTodoConflict,
  hasTeamTodoDirectoryDegradation,
  hasTeamTodoOverviewConflict,
  reuseTeamTodoCreateRequest,
  subscribeTeamTodoSettingsChanged,
  reuseTeamTodoEventRequest,
  teamTodoColumnKey,
  teamTodoMemberName,
  type AddTeamTodoEventInput,
  type TeamScheduleErrorChannels,
  type TeamTodoCreateRequestRef,
  type TeamTodoEventDraft
} from '../teamTodo';
import { isTeamTodoConflictError } from '../teamTodoApi';
import { buildScheduleMonthCells } from '../scheduleCalendar';
import { businessDateOf, projectSchedule, splitCellEntries, type ScheduleEntry } from '../scheduleProjection';
import { StandaloneTodoActions } from './StandaloneTodoActions';
import { useModalDialog } from '../useModalDialog';
import { canAssertScheduleEmpty, deriveScheduleSources, filterDashboardDeadlinesForSources, scheduleEmptyMessage, scheduleSourceNotice, type ScheduleSourceKey, type ScheduleSources } from '../scheduleSources';

type ScheduleViewMode = 'people' | 'week' | 'month';
type ScheduleTypeFilter = 'all' | 'hearing_preservation' | 'team';

export interface TeamScheduleFailedEvent {
  todo: TeamTodoItem;
  actionKey: string;
  draft: TeamTodoEventDraft;
}

interface TeamSchedulePageProps {
  cases: CaseSummary[];
  dashboardData: DashboardData | null;
  loadingDashboard: boolean;
  dashboardError?: string;
  dashboardUpdatedAt?: string;
  sources?: ScheduleSources;
  onBack: () => void;
  onEnterCase: (caseId: string, tab?: 'deadlines', deadlineId?: string) => void;
  onOpenTodoDocument: (todo: StandaloneTodoRecord) => void;
  onOpenSyncModal: () => void;
  onOpenTeamTodosModal: () => void;
  onRefreshDashboard: () => Promise<void | boolean>;
  /** 将权威团队任务快照回传首页，避免返回工作台后仍显示旧负责人或未结任务。 */
  onTeamOverviewChange?: (
    overview: TeamTodoOverview | null,
    meta?: { updatedAt?: string; error?: string; errorStatus?: number }
  ) => void;
  /** 父级（TeamTodoPanel 等外部改动）刷新信号：只触发本页单点重读团队概览。 */
  refreshKey?: number;
  /** SSR/测试可注入权威快照；浏览器挂载后仍重新读取。 */
  initialTeamOverview?: TeamTodoOverview;
  initialErrorChannels?: TeamScheduleErrorChannels;
  initialFailedEvents?: Record<string, TeamScheduleFailedEvent>;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function startOfWeek(base: Date): Date {
  const copy = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const day = copy.getDay(); // 0=Sun
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function isKeyMilestone(item: DeadlineRecord): boolean {
  if (item.eventType === '法院文书' || item.title.startsWith('处理法院文书')) return false;
  return isHearingScheduleItem(item) || /保全|续封|查封/.test(`${item.eventType} ${item.title}`);
}

export const TeamSchedulePage: React.FC<TeamSchedulePageProps> = ({
  cases,
  dashboardData,
  loadingDashboard,
  dashboardError = '',
  dashboardUpdatedAt,
  sources: inputSources,
  onBack,
  onEnterCase,
  onOpenTodoDocument,
  onOpenSyncModal,
  onOpenTeamTodosModal,
  onRefreshDashboard,
  onTeamOverviewChange,
  refreshKey,
  initialTeamOverview,
  initialErrorChannels,
  initialFailedEvents
}) => {
  const [viewMode, setViewMode] = useState<ScheduleViewMode>('people');
  const [typeFilter, setTypeFilter] = useState<ScheduleTypeFilter>('all');
  const [showEmptyLanes, setShowEmptyLanes] = useState(false);
  const [weekAnchor, setWeekAnchor] = useState<Date>(() => new Date());
  const [monthAnchor, setMonthAnchor] = useState<Date>(() => new Date());
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [actionStandaloneId, setActionStandaloneId] = useState<string | null>(null);
  const [standaloneDetailError, setStandaloneDetailError] = useState('');
  const [standaloneActionBusy, setStandaloneActionBusy] = useState(false);
  const actionDialogRef = useModalDialog(Boolean(actionStandaloneId), () => {
    if (standaloneActionBusy) return;
    setStandaloneActionBusy(false);
    setActionStandaloneId(null);
    setStandaloneDetailError('');
  }, { busy: standaloneActionBusy });
  const [teamOverview, setTeamOverview] = useState<TeamTodoOverview | null>(initialTeamOverview ?? null);
  const teamOverviewRef = useRef<TeamTodoOverview | null>(initialTeamOverview ?? null);
  const onTeamOverviewChangeRef = useRef(onTeamOverviewChange);
  useEffect(() => { onTeamOverviewChangeRef.current = onTeamOverviewChange; }, [onTeamOverviewChange]);
  const [teamLoading, setTeamLoading] = useState(!initialTeamOverview);
  const [teamUpdatedAt, setTeamUpdatedAt] = useState<string | undefined>(undefined);
  const [teamErrorStatus, setTeamErrorStatus] = useState<number>();
  const [errorChannels, setErrorChannels] = useState<TeamScheduleErrorChannels>(
    initialErrorChannels ?? { readError: '', operationError: '' }
  );
  const teamError = errorChannels.readError;
  const operationError = errorChannels.operationError;
  const setReadError = (value: string) => setErrorChannels((current) => ({ ...current, readError: value }));
  const setOperationError = (value: string) => setErrorChannels((current) => ({ ...current, operationError: value }));
  const [draggingTodoId, setDraggingTodoId] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [localConflictIds, setLocalConflictIds] = useState<Set<string>>(new Set());
  const [failedEvents, setFailedEvents] = useState<Record<string, TeamScheduleFailedEvent>>(initialFailedEvents ?? {});
  const overviewGuard = useRef(createTeamTodoOverviewGuard());
  const eventRequestsRef = useRef<Record<string, AddTeamTodoEventInput>>({});
  const createRequestRef = useRef<TeamTodoCreateRequestRef | null>(null);
  const createSessionRef = useRef(0);

  // Inline create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [newAssignee, setNewAssignee] = useState('');
  const [newDueAt, setNewDueAt] = useState('');
  const [newCaseId, setNewCaseId] = useState('');
  const [creating, setCreating] = useState(false);
  const [reassignTodoId, setReassignTodoId] = useState<string | null>(null);
  const [reassignTarget, setReassignTarget] = useState('');
  const createDialogRef = useModalDialog<HTMLFormElement>(createOpen, () => { if (!creating) setCreateOpen(false); }, { busy: creating });
  const reassignDialogRef = useModalDialog<HTMLFormElement>(Boolean(reassignTodoId), () => {
    if (mutatingId) return;
    setReassignTodoId(null);
    setReassignTarget('');
  }, { busy: Boolean(mutatingId) });

  const invalidateCreateRetry = () => {
    if (!createRequestRef.current) return;
    createRequestRef.current = null;
    setOperationError('表单已修改，将作为新请求创建；上一未确认请求如可能已执行，请保留原内容并核实。');
  };

  const caseMap = useMemo(() => new Map(cases.map((item) => [item.id, item.name])), [cases]);
  const today = dashboardData?.today || toIsoDate(new Date());

  const loadTeamOverview = useCallback(async (options?: { preserveConflicts?: boolean }): Promise<boolean> => {
    const token = overviewGuard.current.beginRead();
    setTeamLoading(true);
    try {
      const overview = await api.getTeamTodoOverview();
      if (!overviewGuard.current.isCurrent(token)) return false;
      teamOverviewRef.current = overview;
      setTeamOverview(overview);
      const updatedAt = new Date().toISOString();
      setTeamUpdatedAt(updatedAt);
      setReadError('');
      setTeamErrorStatus(undefined);
      if (!options?.preserveConflicts) setLocalConflictIds(new Set());
      onTeamOverviewChangeRef.current?.(overview, { updatedAt, error: '', errorStatus: undefined });
      return true;
    } catch (err) {
      if (overviewGuard.current.isCurrent(token)) {
        const status = err instanceof ApiError ? err.status : undefined;
        if (status === 401 || status === 403) {
          setTeamOverview(null);
          teamOverviewRef.current = null;
          setTeamUpdatedAt(undefined);
        }
        setTeamErrorStatus(status);
        const message = err instanceof Error ? err.message : String(err);
        setReadError(message);
        onTeamOverviewChangeRef.current?.(status === 401 || status === 403 ? null : teamOverviewRef.current, {
          ...(status === 401 || status === 403 ? { updatedAt: '' } : {}),
          error: message,
          errorStatus: status
        });
      }
      return false;
    } finally {
      if (overviewGuard.current.isCurrent(token)) setTeamLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTeamOverview();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadTeamOverview({ preserveConflicts: true });
    }, 15000);
    return () => {
      window.clearInterval(timer);
      overviewGuard.current.invalidateReads();
    };
  }, [loadTeamOverview]);
  const externalRefreshRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === undefined || externalRefreshRef.current === refreshKey) return;
    externalRefreshRef.current = refreshKey;
    void loadTeamOverview({ preserveConflicts: true });
  }, [refreshKey, loadTeamOverview]);

  const refreshAll = useCallback(async (options?: { preserveConflicts?: boolean }): Promise<boolean> => {
    const [dashboard, team] = await Promise.allSettled([
      onRefreshDashboard(),
      loadTeamOverview(options)
    ]);
    const dashboardOk = dashboard.status === 'fulfilled' && dashboard.value !== false;
    const teamOk = team.status === 'fulfilled' && team.value !== false;
    return dashboardOk && teamOk;
  }, [onRefreshDashboard, loadTeamOverview]);
  const refreshAllStrict = useCallback(async (options?: { preserveConflicts?: boolean }): Promise<void> => {
    const ok = await refreshAll(options);
    if (!ok) throw new Error('列表刷新失败，请重读清单核对');
  }, [refreshAll]);
  const refreshAllRef = useRef(refreshAll);
  useEffect(() => {
    refreshAllRef.current = refreshAll;
  }, [refreshAll]);

  // P2-A：操作人在团队任务面板/设置中切换后，排期页自动刷新当前操作人与任务状态；
  // 监听只在挂载/卸载时注册与移除，内部用 inflight 防止同一事件并发重复请求。
  useEffect(() => {
    let disposed = false;
    let inflight: Promise<unknown> | null = null;
    const unsubscribe = subscribeTeamTodoSettingsChanged(() => {
      if (disposed || inflight) return;
      inflight = refreshAllRef.current({ preserveConflicts: true }).finally(() => { inflight = null; });
    });
    return () => {
      disposed = true;
      inflight = null;
      unsubscribe();
    };
  }, []);

  const sources = useMemo<ScheduleSources>(() => {
    const derived = deriveScheduleSources({
      dashboard: dashboardData, dashboardError, dashboardLoading: loadingDashboard, dashboardUpdatedAt,
      team: teamOverview, teamError, teamErrorStatus, teamLoading, teamUpdatedAt
    });
    return {
      local: inputSources?.local || derived.local,
      shared: inputSources?.shared || derived.shared,
      standalone: inputSources?.standalone || derived.standalone,
      team: derived.team
    };
  }, [inputSources, dashboardData, dashboardError, loadingDashboard, dashboardUpdatedAt, teamOverview, teamError, teamErrorStatus, teamLoading, teamUpdatedAt]);
  const allDeadlines = useMemo(() => {
    const overdue = dashboardData?.overdueItems || [];
    const upcoming = dashboardData?.upcomingDeadlines || [];
    const unscheduled = dashboardData?.unscheduledItems || [];
    return filterDashboardDeadlinesForSources([...overdue, ...upcoming, ...unscheduled], sources);
  }, [dashboardData, sources.shared.state]);
  // 与首页月历、摘要共用同一统一投影（来源+稳定 ID，纯日期/带时区时刻分开归日）。
  const scheduleProjection = useMemo(() => projectSchedule({
    deadlines: allDeadlines,
    teamTodos: sources.team.state === 'forbidden' ? [] : teamOverview?.activeItems || [],
    standaloneTodos: dashboardData?.standaloneTodos || [],
    members: teamOverview?.members || [],
    caseMap,
    today,
    deadlineStatus: {
      ok: !['error', 'forbidden', 'stale'].includes(sources.local.state) && !['error', 'forbidden', 'stale'].includes(sources.shared.state),
      error: sources.shared.state === 'forbidden' ? '共享台账未授权或登录已过期' : ['error', 'stale'].includes(sources.shared.state) ? '共享台账未载入' : ['error', 'stale'].includes(sources.local.state) ? '本地日程读取失败' : undefined,
      updatedAt: dashboardUpdatedAt
    },
    teamStatus: {
      ok: !['error', 'forbidden', 'stale'].includes(sources.team.state),
      error: ['error', 'stale', 'forbidden'].includes(sources.team.state) ? (teamError || '团队任务读取失败') : undefined,
      updatedAt: teamUpdatedAt
    },
    standaloneStatus: {
      ok: !['error', 'forbidden', 'stale'].includes(sources.standalone.state),
      error: ['error', 'stale', 'forbidden'].includes(sources.standalone.state) ? '未立项日程读取失败' : undefined,
      updatedAt: dashboardData?.sourceStatus?.standalone.asOf
    }
  }), [allDeadlines, teamOverview, caseMap, today, sources, dashboardUpdatedAt, teamError, teamLoading, teamUpdatedAt]);

  const entryMatchesTypeFilter = useCallback((entry: ScheduleEntry): boolean => {
    if (typeFilter === 'all') return true;
    if (typeFilter === 'hearing_preservation') {
      return entry.source === 'deadline' && Boolean(entry.deadline) && isKeyMilestone(entry.deadline!);
    }
    return entry.source === 'team';
  }, [typeFilter]);

  const keyMilestones = useMemo(() => {
    const base = new Date(`${today}T00:00:00`);
    base.setDate(base.getDate() + 30);
    const limit = toIsoDate(base);
    return allDeadlines
      .filter((item) => item.eventDate >= today && item.eventDate <= limit && isKeyMilestone(item))
      .slice(0, 3);
  }, [allDeadlines, today]);
  const keyMilestoneEmptyMessage = useMemo(() => {
    if (canAssertScheduleEmpty(sources, [], false, ['local', 'shared'])) {
      return '未来 30 天内暂无已登记的开庭或保全关键节点';
    }
    const states = [sources.local.state, sources.shared.state];
    if (states.some((state) => state === 'idle' || state === 'loading')) {
      return '正在读取开庭与保全节点来源，暂不能确认未来 30 天内有无关键节点';
    }
    return '部分节点来源未读取，暂不能确认未来 30 天内有无关键节点';
  }, [sources]);

  const standaloneTodos = sources.standalone.state === 'forbidden' ? [] : dashboardData?.standaloneTodos || [];
  const actionStandalone = actionStandaloneId
    ? standaloneTodos.find((todo) => todo.id === actionStandaloneId) || null
    : null;
  useEffect(() => {
    if (!actionStandaloneId || !actionStandalone) setStandaloneActionBusy(false);
  }, [actionStandaloneId, actionStandalone]);
  const emptyMessage = (entries: ScheduleEntry[]) => {
    const keys: ScheduleSourceKey[] | undefined = typeFilter === 'team'
      ? ['team']
      : typeFilter === 'hearing_preservation' ? ['local', 'shared'] : undefined;
    return scheduleEmptyMessage(sources, entries, typeFilter !== 'all', keys);
  };

  const groupedTeam = useMemo(() => {
    if (!teamOverview) return { columns: [], allColumns: [], emptyCount: 0, hiddenCount: 0, canToggleEmpty: false, unassigned: [] as TeamTodoItem[] };
    const deduped = groupTeamTodosByAssignee(teamOverview.activeItems, teamOverview.members)
      .filter((column) => teamTodoColumnKey(column).trim())
      .sort((a, b) => b.items.length - a.items.length
        || a.name.localeCompare(b.name, 'zh-CN')
        || teamTodoColumnKey(a).localeCompare(teamTodoColumnKey(b)));
    const hasItems = (col: typeof deduped[number]) => {
      const hasTodo = typeFilter !== 'hearing_preservation' && col.items.length > 0;
      // 成员归属按稳定标识精确匹配，不再按「姓名包含关系」串人。
      const hasDeadline = typeFilter !== 'team'
        && scheduleProjection.entries.some((entry) => entry.source === 'deadline' && entry.ownerKey === `member:${teamTodoColumnKey(col)}`);
      return hasTodo || hasDeadline;
    };
    const nonEmpty = deduped.filter(hasItems);
    const emptyCount = deduped.length - nonEmpty.length;
    const unassigned = teamOverview.activeItems.filter((item) => !item.assignee?.trim());
    const visibleCols = showEmptyLanes || deduped.length <= 4 ? deduped : (nonEmpty.length > 0 ? nonEmpty : deduped.slice(0, 3));
    const hiddenCount = deduped.length - visibleCols.length;
    return {
      columns: visibleCols,
      allColumns: deduped,
      emptyCount,
      hiddenCount,
      // 小团队（≤4 人）默认全显：两种状态一致时隐藏无效开关，不宣称已折叠。
      canToggleEmpty: deduped.length > 4 && emptyCount > 0,
      unassigned
    };
  }, [teamOverview, showEmptyLanes, typeFilter, scheduleProjection]);

  const operatorKey = getAvailableTeamTodoOperator(teamOverview);
  const degraded = teamOverview ? hasTeamTodoDirectoryDegradation(teamOverview) : false;
  const conflictPending = teamOverview ? hasTeamTodoOverviewConflict(teamOverview, localConflictIds) : false;
  const canWriteTeam = Boolean(teamOverview && canCreateTeamTodo(teamOverview, operatorKey, localConflictIds));

  function acceptUpdated(updated: TeamTodoItem) {
    overviewGuard.current.invalidateReads();
    setTeamLoading(false);
    const previous = teamOverviewRef.current;
    const next = previous ? applyTeamTodoMutation(previous, updated) : previous;
    teamOverviewRef.current = next;
    setTeamOverview(next);
    if (next) {
      onTeamOverviewChangeRef.current?.(next, { updatedAt: new Date().toISOString(), error: '', errorStatus: undefined });
    }
    setLocalConflictIds((previous) => {
      const next = new Set(previous);
      if (updated.status === 'conflict') next.add(updated.todoId);
      else next.delete(updated.todoId);
      return next;
    });
  }

  function openCreate(assignee: string) {
    if (!canWriteTeam) return;
    createSessionRef.current += 1;
    createRequestRef.current = null;
    setNewAssignee(assignee);
    setOperationError('');
    setCreateOpen(true);
  }

  async function runEvent(todo: TeamTodoItem, input: TeamTodoEventDraft, retryActionKey?: string): Promise<boolean> {
    const conflict = hasTeamTodoConflict(todo, localConflictIds);
    if (!canWriteTeam || conflict || mutatingId) {
      if (conflict) setOperationError('该任务状态待核对，已禁用办结、改派、拖拽与回复，请刷新读取权威记录。');
      return false;
    }
    const actionKey = retryActionKey || JSON.stringify([todo.todoId, input.type, input.content || '', input.assigneePersonKey || '']);
    const reusable = reuseTeamTodoEventRequest(eventRequestsRef.current, actionKey, () =>
      buildTeamTodoEventRequest(todo, input, operatorKey, `sched-${input.type}-${todo.todoId}-${crypto.randomUUID()}`)
    );
    eventRequestsRef.current = reusable.requests;
    const request = reusable.request;
    overviewGuard.current.invalidateReads();
    setTeamLoading(false);
    setMutatingId(todo.todoId);
    setNotice('');
    setOperationError('');
    try {
      const updated = await api.addTeamTodoEvent(todo.todoId, request);
      acceptUpdated(updated);
      const remaining = { ...eventRequestsRef.current };
      delete remaining[actionKey];
      eventRequestsRef.current = remaining;
      setFailedEvents((previous) => {
        const next = { ...previous };
        delete next[todo.todoId];
        return next;
      });
      setNotice(input.type === 'reassigned'
        ? `已将任务改派给「${teamTodoMemberName(teamOverview?.members || [], input.assigneePersonKey)}」`
        : input.type === 'accepted'
          ? '已确认接手该任务'
          : input.type === 'completed'
            ? '已办结该任务'
            : '已记录回复');
      return true;
    } catch (err) {
      const isConflict = isTeamTodoConflictError(err);
      if (isConflict) {
        setLocalConflictIds((previous) => new Set(previous).add(todo.todoId));
        const remaining = { ...eventRequestsRef.current };
        delete remaining[actionKey];
        eventRequestsRef.current = remaining;
        setFailedEvents((previous) => {
          const next = { ...previous };
          delete next[todo.todoId];
          return next;
        });
        await loadTeamOverview();
        setOperationError('任务已在其他成员处变更，已刷新权威概览；请依据最新状态重新操作。');
      } else {
        setFailedEvents((previous) => ({ ...previous, [todo.todoId]: { todo, actionKey, draft: input } }));
        setOperationError(`${getTeamTodoEventActionText(input.type)}失败：${err instanceof Error ? err.message : String(err)}；重试将复用完整原请求与防重复标识。`);
      }
      return false;
    } finally {
      setMutatingId(null);
      setDraggingTodoId(null);
      setDragOverKey(null);
    }
  }

  const handleReassignTodo = async (todo: TeamTodoItem, targetAssigneeKey: string): Promise<boolean> => {
    if (!targetAssigneeKey || todo.assignee === targetAssigneeKey) return false;
    return runEvent(todo, { type: 'reassigned', assigneePersonKey: targetAssigneeKey });
  };

  const openReassign = (todo: TeamTodoItem) => {
    if (!canWriteTeam || hasTeamTodoConflict(todo, localConflictIds)) return;
    setReassignTodoId(todo.todoId);
    setReassignTarget('');
    setOperationError('');
  };

  const handleCompleteTodo = async (todo: TeamTodoItem) => {
    if (isActingForOtherAssignee(todo, operatorKey)) {
      const assigneeName = teamTodoMemberName(teamOverview?.members || [], todo.assignee);
      const message = `${ACTING_COMPLETE_CONFIRM_MESSAGE}\n负责人：${assigneeName}\n确认代为办结吗？`;
      if (typeof window !== 'undefined' && !window.confirm(message)) return;
    }
    await runEvent(todo, { type: 'completed' });
  };

  const handleCreateTodo = async (event: React.FormEvent) => {
    event.preventDefault();
    const content = newContent.trim();
    if (!content || !canWriteTeam || creating) return;
    const reusable = reuseTeamTodoCreateRequest(createRequestRef.current, createSessionRef.current, () => {
      const pickedCase = cases.find((item) => item.id === newCaseId);
      return {
        content,
        recordedByPersonKey: operatorKey,
        assigneePersonKey: newAssignee || operatorKey,
        dueAt: newDueAt || undefined,
        caseId: pickedCase?.id,
        caseNameSnapshot: pickedCase?.name,
        source: 'workbench',
        operationId: `sched-create-${crypto.randomUUID()}`
      };
    });
    createRequestRef.current = reusable;
    const request = reusable.request;
    overviewGuard.current.invalidateReads();
    setTeamLoading(false);
    setCreating(true);
    setOperationError('');
    try {
      const created = await api.createTeamTodo(request);
      acceptUpdated(created);
      createRequestRef.current = null;
      setCreateOpen(false);
      setNewContent('');
      setNewDueAt('');
      setNewCaseId('');
      setNotice('已创建并指派团队任务');
    } catch (err) {
      if (isTeamTodoConflictError(err)) {
        createRequestRef.current = null;
        await loadTeamOverview();
        setOperationError('创建时检测到并发变化，已刷新权威概览；请核对后重新创建。');
      } else {
        setOperationError(`创建任务失败：${err instanceof Error ? err.message : String(err)}；重试将复用完整原请求与防重复标识。`);
      }
    } finally {
      setCreating(false);
    }
  };

  // Deadlines grouped by attorney (fallback when team todo root is unconfigured)
  const deadlineLanes = useMemo(() => {
    const map = new Map<string, ScheduleEntry[]>();
    for (const entry of scheduleProjection.entries) {
      if (entry.source !== 'deadline') continue;
      if (!entryMatchesTypeFilter(entry)) continue;
      // 用稳定归属键分泳道：匹配到成员用成员显示名，未匹配/同名歧义统一进「待核对」。
      const lane = entry.ownerState === 'matched'
        ? entry.owner
        : entry.ownerState === 'unassigned'
          ? '待分配'
          : '待核对';
      const list = map.get(lane) || [];
      list.push(entry);
      map.set(lane, list);
    }
    return Array.from(map.entries()).sort((a, b) => {
      const rank = (name: string) => (name === '待分配' ? 2 : name === '待核对' ? 1 : 0);
      return rank(a[0]) - rank(b[0]) || b[1].length - a[1].length;
    });
  }, [scheduleProjection, entryMatchesTypeFilter]);

  // Week timeline data：统一投影按业务时区归日，纯日期与带时区时刻分轨处理。
  const weekDays = useMemo(() => {
    const start = startOfWeek(weekAnchor);
    const labels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const iso = toIsoDate(d);
      const dayEntries = (scheduleProjection.byDate.get(iso) || []).filter(entryMatchesTypeFilter);
      return { iso, label: labels[i], day: `${d.getMonth() + 1}/${d.getDate()}`, entries: dayEntries };
    });
  }, [weekAnchor, scheduleProjection, entryMatchesTypeFilter]);

  // Month grid data：与首页迷你月历共用同一投影、本地时区与周一起始的月格算法。
  const monthCells = useMemo(() => buildScheduleMonthCells(monthAnchor).map((cell) => {
    if (!cell) return null;
    const { iso, dayNum } = cell;
    const entries = (scheduleProjection.byDate.get(iso) || []).filter(entryMatchesTypeFilter);
    const dayDeadlines = entries.filter((entry) => entry.deadline).map((entry) => entry.deadline!);
    const dayTodos = entries.filter((entry) => entry.todo).map((entry) => entry.todo!);
    return { iso, dayNum, deadlines: dayDeadlines, todos: dayTodos, entries };
  }), [monthAnchor, scheduleProjection, entryMatchesTypeFilter]);
  const undatedEntries = useMemo(
    () => scheduleProjection.undated.filter(entryMatchesTypeFilter),
    [scheduleProjection, entryMatchesTypeFilter]
  );
  /** 人员视图右侧池：未分配或归属待核对的案件庭期/提醒，绝不因没有承办人列而消失。 */
  const poolDeadlineEntries = useMemo(
    () => scheduleProjection.entries.filter((entry) => entry.source === 'deadline'
      && (entry.ownerKey === 'unassigned' || entry.ownerKey === 'needs_review')
      && entryMatchesTypeFilter(entry)),
    [scheduleProjection, entryMatchesTypeFilter]
  );

  const weekLabel = `${weekDays[0]?.day} — ${weekDays[6]?.day}`;
  const monthLabel = `${monthAnchor.getFullYear()}年${monthAnchor.getMonth() + 1}月`;

  const avatarColor = (idx: number) => {
    const colors = ['bg-[#17243a]', 'bg-[#0369a1]', 'bg-[#047857]', 'bg-[#6d28d9]', 'bg-[#b42343]'];
    return colors[idx % colors.length];
  };

  const todoDueLabel = (todo: TeamTodoItem): string => {
    const entry = scheduleProjection.entries.find((item) => item.source === 'team' && item.rawId === todo.todoId);
    if (entry?.date) return entry.time ? `${entry.date} ${entry.time}` : entry.date;
    if (todo.dueAt) return todo.dueAt;
    const created = businessDateOf(todo.createdAt);
    return created ? created.slice(5) : '日期待核实';
  };

  const openScheduleEntry = (entry: ScheduleEntry) => {
    if (entry.standalone) {
      setStandaloneDetailError('');
      setActionStandaloneId(entry.standalone.id);
      return;
    }
    if (entry.source === 'team') { onOpenTeamTodosModal(); return; }
    if (entry.caseId) onEnterCase(entry.caseId, 'deadlines', entry.deadline?.id);
  };

  const renderDayEntry = (entry: ScheduleEntry) => (
    <button
      key={entry.id}
      type="button"
      disabled={!entry.caseId && !entry.standalone && entry.source !== 'team'}
      onClick={() => openScheduleEntry(entry)}
      className="flex w-full items-start justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1.5 text-left text-[11.5px] hover:border-[#d9aab7] cursor-pointer disabled:cursor-default"
    >
      <span className="min-w-0">
        <span className="font-medium tabular-nums text-[#b42343]">{entry.time || '时间待定'}</span>
        <span className="ml-1.5 rounded bg-[#f9edf0] px-1 text-[10px] text-[#9f1e3a]">{entry.kindLabel}</span>
        {entry.needsReview && <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-800">待核实</span>}
        <span className="ml-1.5 text-slate-800">{entry.title}</span>
        <span className="block text-[10.5px] text-slate-500">{entry.caseName} · 承办人：{entry.owner}</span>
      </span>
      {entry.overdue && <span className="shrink-0 text-[10px] text-rose-600">逾期</span>}
    </button>
  );

  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-[#f6f7f9]">
      <div className="mx-auto max-w-[1440px] space-y-5 px-8 py-6">
        {/* 页面导航与低频操作下沉栏 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className="btn-secondary flex h-8 items-center gap-1.5 px-3 text-xs cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回工作台
            </button>
            <span className="text-slate-300">/</span>
            <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#17243a]">日程与团队任务排期</h1>
            <div className="ml-2 inline-flex rounded-lg bg-[#eaeef3] p-0.5 text-xs" role="tablist" aria-label="排期视图切换">
              {([
                ['people', '按人员排布', Users],
                ['week', '本周时间轴', Calendar],
                ['month', '月历视图', Calendar]
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === key}
                  onClick={() => setViewMode(key)}
                  className={`rounded-md px-3 py-1.5 font-medium transition cursor-pointer ${
                    viewMode === key ? 'bg-white text-[#17243a] shadow-sm' : 'text-slate-600 hover:text-[#17243a]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="排期类型筛选"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value as ScheduleTypeFilter)}
              className="field-control h-8 rounded-md border border-[#dfe4eb] bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="all">全部类型</option>
              <option value="hearing_preservation">仅看开庭与保全</option>
              <option value="team">仅看团队任务</option>
            </select>
            <button
              type="button"
              onClick={onOpenSyncModal}
              className="btn-secondary flex h-8 items-center gap-1.5 px-3 text-xs cursor-pointer"
              title="从业务总控 deadlines.json 或开庭/保全排期表格同步"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-[#a61e3c]" />
              导入总控排期
            </button>
            <button
              type="button"
              onClick={onOpenTeamTodosModal}
              className="btn-secondary flex h-8 items-center gap-1.5 px-3 text-xs cursor-pointer"
              title="打开完整团队任务设置、历史回复与冲突核对"
            >
              <Settings2 className="h-3.5 w-3.5" />
              团队任务设置
            </button>
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="btn-secondary flex h-8 items-center px-2.5 text-xs cursor-pointer"
              title="刷新"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingDashboard || teamLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              disabled={!canWriteTeam}
              onClick={() => openCreate(operatorKey)}
              className="brand-primary flex h-8 items-center gap-1.5 px-3.5 text-xs font-semibold text-white cursor-pointer disabled:opacity-45"
                      title={degraded ? '团队目录不可用，当前仅展示离线快照' : conflictPending ? '存在状态待核对任务，请先刷新核对' : teamOverview?.configured ? '新增并指派任务' : '请先在「团队任务设置」中配置团队目录'}
            >
              <Plus className="h-3.5 w-3.5" />
              新增任务
            </button>
          </div>
        </div>

        {notice && (
          <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="hover:underline cursor-pointer">关闭</button>
          </div>
        )}
        {teamError && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
            {teamError}
          </div>
        )}
        {(operationError || Object.keys(failedEvents).length > 0) && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
            {operationError && <p>{operationError}</p>}
            {Object.entries(failedEvents).map(([todoId, failed]) => (
              <button
                key={todoId}
                type="button"
                disabled={!canWriteTeam || mutatingId === todoId || hasTeamTodoConflict(failed.todo, localConflictIds)}
                onClick={() => void runEvent(failed.todo, failed.draft, failed.actionKey)}
                className="mt-1 font-medium underline cursor-pointer disabled:opacity-45"
              >重试原操作：{failed.todo.content.slice(0, 30)}</button>
            ))}
          </div>
        )}
        {conflictPending && (
          <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800">
            存在状态待核对的团队任务，已禁用创建、办结、改派、拖拽与回复；请刷新并先核对权威时间线。
          </div>
        )}
        {Boolean(teamOverview?.issues.length) && (
          <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800">
            <strong>{degraded ? '团队目录不可用，当前仅展示最近一次离线快照，已禁用全部写入。' : '团队记录存在待核对问题，请先刷新确认。'}</strong>
            {teamOverview?.issues.map((issue, index) => <p key={`${issue.code}-${issue.todoId || index}`} className="mt-1">{issue.message}</p>)}
          </div>
        )}
        {(scheduleProjection.gapNotices.length > 0 || scheduleSourceNotice(sources)) && (
          <div role={loadingDashboard && !dashboardData ? 'status' : 'alert'} className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
            <div>{scheduleSourceNotice(sources) || scheduleProjection.gapNotices.join('；')}</div>
            {!loadingDashboard && <div className="mt-1">存在来源缺口，不能据此认定当天没有安排。</div>}
            <button type="button" onClick={() => void refreshAll({ preserveConflicts: true })} className="mt-1.5 rounded border border-amber-300 bg-white px-2 py-1 text-[11px] cursor-pointer">重试读取</button>
          </div>
        )}
        {undatedEntries.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[11.5px] text-amber-900 space-y-1.5">
            <div className="font-semibold">日期待核实（{undatedEntries.length} 项，无日期不静默隐藏）</div>
            <div className="space-y-1">{undatedEntries.map(renderDayEntry)}</div>
          </div>
        )}

        {/* 近期关键庭期 / 保全横条 */}
        <section className="flex flex-wrap items-center gap-5 rounded-xl border border-[#e6e9f0] bg-white px-5 py-3.5">
          <div className="border-r border-[#edf0f5] pr-5">
            <div className="text-[12.5px] font-semibold text-[#17243a]">开庭与保全关键节点</div>
            <div className="text-[11px] text-slate-400">未来 30 天内 · 团队任务见下方排期</div>
          </div>
          {keyMilestones.length === 0 ? (
            <div className="text-xs text-slate-400">{keyMilestoneEmptyMessage}</div>
          ) : (
            <div className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-3">
              {keyMilestones.map((item) => {
                const isPres = /保全|续封|查封/.test(`${item.eventType} ${item.title}`);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onEnterCase(item.caseId, 'deadlines', item.id)}
                    className="flex min-w-0 items-center gap-3 text-left hover:opacity-80 cursor-pointer"
                  >
                    <span className={`shrink-0 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold tabular-nums ${
                      isPres ? 'bg-amber-50 text-amber-700' : 'bg-[#fdf4f6] text-[#a61e3c]'
                    }`}>
                      {item.eventDate.slice(5).replace('-', '/')}{item.eventTime ? ` ${item.eventTime}` : ''}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-[#17243a]">{item.title}</div>
                      <div className="truncate text-[11.5px] text-slate-500">
                        {caseMap.get(item.caseId) || item.caseId}{item.place ? ` · ${item.place}` : ''}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* 主视图 1：按人员排布 */}
        {viewMode === 'people' && (
          <section className="space-y-3">
            {teamOverview?.configured && (groupedTeam.columns.length > 0 || groupedTeam.unassigned.length > 0 || standaloneTodos.length > 0) ? (
              <>
                {groupedTeam.canToggleEmpty && (
                  <div className="flex items-center justify-end gap-2 text-xs text-slate-500">
                    <span>
                      {groupedTeam.hiddenCount > 0
                        ? `已自动折叠 ${groupedTeam.hiddenCount} 个暂无任务的成员列`
                        : `已展开全部 ${groupedTeam.allColumns.length} 个成员列`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowEmptyLanes((prev) => !prev)}
                      className="font-medium text-[#9f1e3a] hover:underline cursor-pointer"
                    >
                      {showEmptyLanes ? '隐藏空列' : '展开全部成员'}
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4 items-start">
                {groupedTeam.columns.map((col, idx) => {
                  const columnKey = teamTodoColumnKey(col);
                  const isDropTarget = dragOverKey === columnKey;
                  const memberEntries = typeFilter === 'team'
                    ? []
                    : scheduleProjection.entries.filter((entry) => entry.source === 'deadline'
                      && entry.ownerKey === `member:${columnKey}`
                      && entryMatchesTypeFilter(entry));
                  return (
                    <div
                      key={columnKey}
                      data-member-key={columnKey}
                      onDragOver={(e) => { if (canWriteTeam) { e.preventDefault(); setDragOverKey(columnKey); } }}
                      onDragLeave={() => setDragOverKey((cur) => (cur === columnKey ? null : cur))}
                      onDrop={(e) => {
                        e.preventDefault();
                        const todoId = e.dataTransfer.getData('text/team-todo-id') || draggingTodoId;
                        const found = teamOverview.activeItems.find((t) => t.todoId === todoId);
                        if (found) void handleReassignTodo(found, col.personKey);
                        setDragOverKey(null);
                      }}
                      className={`rounded-xl p-3.5 space-y-3 transition-colors ${
                        isDropTarget ? 'bg-[#f9edf0] ring-2 ring-[#b42343]/40' : 'bg-[#eef1f5]'
                      }`}
                    >
                      <div className="flex items-center justify-between px-1">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white ${avatarColor(idx)}`}>
                            {col.name.slice(0, 1)}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[13.5px] font-semibold text-[#17243a]">{col.name}</div>
                            <div className="text-[11px] text-slate-500">团队成员</div>
                          </div>
                        </div>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 tabular-nums">
                          {(typeFilter === 'hearing_preservation' ? 0 : col.items.length) + memberEntries.length} 项
                        </span>
                      </div>

                      {typeFilter !== 'hearing_preservation' && col.items.map((todo) => {
                        const conflict = hasTeamTodoConflict(todo, localConflictIds);
                        const badge = getTeamTodoTakeoverBadgeLabel(todo, localConflictIds);
                        const badgeClass = badge === '已接手'
                          ? 'bg-emerald-50 text-emerald-700'
                          : badge === '待核对'
                            ? 'bg-rose-50 text-rose-700'
                            : badge === '待接手'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-slate-100 text-slate-600';
                        const canAccept = canAcceptTeamTodo(todo, operatorKey, localConflictIds) && canWriteTeam;
                        const completeLabel = isActingForOtherAssignee(todo, operatorKey) ? '代为办结' : '办结';
                        return (
                          <article
                            key={todo.todoId}
                            draggable={canWriteTeam && !conflict}
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/team-todo-id', todo.todoId);
                              setDraggingTodoId(todo.todoId);
                            }}
                            onDragEnd={() => { setDraggingTodoId(null); setDragOverKey(null); }}
                            className="cursor-grab rounded-xl border border-[#e4e8ef] bg-white p-3.5 shadow-[0_1px_3px_rgba(23,36,58,0.03)] active:cursor-grabbing space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <div className="flex items-center gap-1.5">
                                <span className={`rounded px-2 py-0.5 font-medium ${badgeClass}`} data-takeover-badge={badge}>{badge}</span>
                                {todo.source !== 'workbench' && (
                                  <span className="rounded bg-[#f5f7fa] px-2 py-0.5 font-medium text-slate-500">
                                    {getTeamTodoSourceLabel(todo)}
                                  </span>
                                )}
                              </div>
                              <span className="text-slate-400 tabular-nums">{todoDueLabel(todo)}</span>
                            </div>
                            <p className="text-[13px] font-medium leading-5 text-[#17243a]">{todo.content}</p>
                            {todo.caseNameSnapshot && (
                              <p className="truncate text-[11.5px] text-slate-500">{todo.caseNameSnapshot}</p>
                            )}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#f2f4f8] pt-2 text-[11.5px]">
                              <div className="flex items-center gap-2">
                                {canAccept && (
                                  <button
                                    type="button"
                                    title="确认接手该任务"
                                    disabled={mutatingId === todo.todoId || !canWriteTeam}
                                    onClick={() => void runEvent(todo, { type: 'accepted' })}
                                    className="inline-flex items-center gap-1 rounded bg-[#fdf4f6] px-2 py-1 font-medium text-[#9f1e3a] hover:bg-[#f7e6eb] cursor-pointer disabled:opacity-45"
                                  >
                                    确认接手
                                  </button>
                                )}
                                {todo.caseId ? (
                                  <button type="button" onClick={() => onEnterCase(todo.caseId!, 'deadlines')} className="text-slate-500 hover:text-[#17243a] hover:underline cursor-pointer">
                                    进入案件
                                  </button>
                                ) : !canAccept && <span className="text-slate-400">可拖拽或点改派</span>}
                              </div>
                              <div className="flex items-center gap-2.5">
                                <button
                                  type="button"
                                  disabled={mutatingId === todo.todoId || !canWriteTeam || conflict}
                                  onClick={() => openReassign(todo)}
                                  className="font-medium text-slate-600 hover:text-[#17243a] hover:underline cursor-pointer disabled:opacity-45"
                                >
                                  改派
                                </button>
                                <button
                                  type="button"
                                  disabled={mutatingId === todo.todoId || !canWriteTeam || conflict}
                                  onClick={() => void handleCompleteTodo(todo)}
                                  className="inline-flex items-center gap-1 font-medium text-[#9f1e3a] hover:underline cursor-pointer disabled:opacity-45"
                                >
                                  <Check className="h-3 w-3" />{completeLabel}
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}

                      {memberEntries.map((entry) => (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => openScheduleEntry(entry)}
                          className={`w-full rounded-xl border border-[#e4e8ef] bg-white p-3.5 text-left shadow-[0_1px_3px_rgba(23,36,58,0.03)] hover:border-[#d8aaba] cursor-pointer space-y-1.5 ${
                            entry.overdue ? 'border-l-[3px] border-l-rose-600' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className={`rounded px-2 py-0.5 font-medium ${entry.overdue ? 'bg-rose-50 text-rose-700' : 'bg-[#f9edf0] text-[#9f1e3a]'}`}>
                              {entry.overdue ? '逾期' : entry.kindLabel}
                            </span>
                            <span className="text-slate-400 tabular-nums">{entry.date || '日期待核实'}{entry.time ? ` ${entry.time}` : ''}</span>
                          </div>
                          <div className="text-[13px] font-medium text-[#17243a]">{entry.title}</div>
                          <div className="truncate text-[11.5px] text-slate-500">{entry.caseName}</div>
                        </button>
                      ))}

                      {canWriteTeam && (
                        <button
                          type="button"
                          onClick={() => openCreate(col.personKey)}
                          className="w-full rounded-lg border border-dashed border-slate-300 py-2 text-center text-xs text-slate-500 hover:border-[#b42343] hover:text-[#9f1e3a] cursor-pointer"
                        >
                          + 给 {col.name} 新增任务
                        </button>
                      )}
                    </div>
                  );
                })}

                {/* 右侧：待分配 / 未立项池 */}
                <div className="rounded-xl border border-dashed border-[#e2cfa9] bg-[#faf6ee] p-3.5 space-y-3">
                  <div className="flex items-center justify-between px-1">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-700 text-xs font-semibold text-white">待</span>
                      <div>
                        <div className="text-[13.5px] font-semibold text-[#17243a]">待分配 / 未立项</div>
                        <div className="text-[11px] text-slate-500">可拖入左侧人员列</div>
                      </div>
                    </div>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 tabular-nums">
                      {(typeFilter === 'hearing_preservation' ? 0 : groupedTeam.unassigned.length) + (typeFilter === 'all' ? standaloneTodos.length : 0) + poolDeadlineEntries.length} 项
                    </span>
                  </div>

                  {poolDeadlineEntries.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => openScheduleEntry(entry)}
                      className={`w-full rounded-xl border border-[#ebdcb8] bg-white p-3.5 text-left hover:border-[#d8aaba] cursor-pointer space-y-1.5 ${entry.overdue ? 'border-l-[3px] border-l-rose-600' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="rounded bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                          案件{entry.ownerState === 'unassigned' ? '待分配' : '归属待核实'}
                        </span>
                        <span className="text-slate-400 tabular-nums">{entry.date || '日期待核实'}{entry.time ? ` ${entry.time}` : ''}</span>
                      </div>
                      <div className="text-[13px] font-medium text-[#17243a]">{entry.title}</div>
                      <div className="truncate text-[11.5px] text-slate-500">{entry.caseName} · {entry.kindLabel}{entry.overdue ? ' · 逾期' : ''}</div>
                    </button>
                  ))}

                  {typeFilter === 'all' && standaloneTodos.map((todo) => (
                    <article key={todo.id} className="rounded-xl border border-[#ebdcb8] bg-white p-3.5 space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="rounded bg-amber-50 px-2 py-0.5 font-medium text-amber-800">未立项待办</span>
                        <span className="text-slate-400 tabular-nums">{todo.eventDate}</span>
                      </div>
                      <p className="text-[13px] font-medium text-[#17243a]">{todo.title}</p>
                      {todo.notes && <p className="line-clamp-2 text-[11.5px] text-slate-500">{todo.notes}</p>}
                      <div className="border-t border-[#f4ebd8] pt-2 text-[11.5px]">
                        <StandaloneTodoActions todo={todo} onChanged={() => refreshAllStrict({ preserveConflicts: true })} onRefresh={() => refreshAllStrict({ preserveConflicts: true })} onOpenDocument={todo.source === 'intake' && todo.sourceIntakeId ? onOpenTodoDocument : undefined} onError={setOperationError} />
                        {todo.source === 'intake' && todo.sourceIntakeId && (
                          <button type="button" onClick={() => onOpenTodoDocument(todo)} className="mt-1 font-medium text-[#9f1e3a] hover:underline cursor-pointer">
                            查看原件并归档
                          </button>
                        )}
                      </div>
                    </article>
                  ))}

                  {typeFilter !== 'hearing_preservation' && groupedTeam.unassigned.map((todo) => (
                    <article
                      key={todo.todoId}
                      draggable={canWriteTeam && !hasTeamTodoConflict(todo, localConflictIds)}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/team-todo-id', todo.todoId);
                        setDraggingTodoId(todo.todoId);
                      }}
                      className="cursor-grab rounded-xl border border-[#ebdcb8] bg-white p-3.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="rounded bg-[#f5f7fa] px-2 py-0.5 text-slate-600">{getTeamTodoSourceLabel(todo)}</span>
                        <span className="text-slate-400 tabular-nums">{todoDueLabel(todo)}</span>
                      </div>
                      <p className="text-[13px] font-medium text-[#17243a]">{todo.content}</p>
                      <div className="flex items-center justify-between gap-2 border-t border-[#f4ebd8] pt-2 text-[11.5px]">
                        {todo.caseId ? (
                          <button type="button" onClick={() => onEnterCase(todo.caseId!, 'deadlines')} className="text-slate-500 hover:text-[#17243a] hover:underline cursor-pointer">进入案件</button>
                        ) : <span className="text-slate-400">待分配</span>}
                        <button
                          type="button"
                          disabled={mutatingId === todo.todoId || !canWriteTeam || hasTeamTodoConflict(todo, localConflictIds)}
                          onClick={() => openReassign(todo)}
                          className="font-medium text-slate-600 hover:text-[#17243a] hover:underline cursor-pointer disabled:opacity-45"
                        >
                          改派
                        </button>
                      </div>
                    </article>
                  ))}

                  {(typeFilter === 'all' ? groupedTeam.unassigned.length + standaloneTodos.length : typeFilter === 'team' ? groupedTeam.unassigned.length : 0) === 0 && poolDeadlineEntries.length === 0 && (
                    <div className="rounded-lg border border-dashed border-[#e2cfa9] bg-white/60 py-8 text-center text-xs text-slate-400">
                      {emptyMessage([])}
                    </div>
                  )}
                </div>
                </div>
              </>
            ) : (
              /* 未配置坚果云团队待办目录时的优雅降级：展示真实案件排期按承办人分组 + 配置引导 */
              <div className="space-y-4">
                {!teamLoading && !teamOverview?.configured && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900">
                    <span>尚未配置「团队任务」共享目录；以下暂按案件节点的承办人展示排期。配置后可启用跨机派单、拖拽或按钮改派与多机同步。</span>
                    <button type="button" onClick={onOpenTeamTodosModal} className="btn-secondary shrink-0 px-3 py-1.5 text-xs cursor-pointer">
                      前往配置团队任务
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4 items-start">
                  {deadlineLanes.map(([owner, items], idx) => (
                    <div key={owner} className="rounded-xl bg-[#eef1f5] p-3.5 space-y-3">
                      <div className="flex items-center justify-between px-1">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white ${avatarColor(idx)}`}>
                            {owner.slice(0, 1)}
                          </span>
                          <div className="truncate text-[13.5px] font-semibold text-[#17243a]">{owner}</div>
                        </div>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 tabular-nums">{items.length} 项</span>
                      </div>
                      {items.map((entry) => (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => openScheduleEntry(entry)}
                          className={`w-full rounded-xl border border-[#e4e8ef] bg-white p-3.5 text-left hover:border-[#d8aaba] cursor-pointer space-y-1.5 ${
                            entry.overdue ? 'border-l-[3px] border-l-rose-600' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className={`rounded px-2 py-0.5 font-medium ${entry.overdue ? 'bg-rose-50 text-rose-700' : 'bg-[#f9edf0] text-[#9f1e3a]'}`}>
                              {entry.overdue ? '逾期' : entry.kindLabel}
                            </span>
                            <span className="text-slate-400 tabular-nums">{entry.date || '日期待核实'}{entry.time ? ` ${entry.time}` : ''}</span>
                          </div>
                          <div className="text-[13px] font-medium text-[#17243a]">{entry.title}</div>
                          <div className="truncate text-[11.5px] text-slate-500">{entry.caseName} · 承办人：{entry.owner}</div>
                        </button>
                      ))}
                    </div>
                  ))}
                  <div className="rounded-xl border border-dashed border-[#e2cfa9] bg-[#faf6ee] p-3.5 space-y-3">
                    <div className="flex items-center justify-between px-1">
                      <div className="text-[13.5px] font-semibold text-[#17243a]">未立项待办</div>
                      <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 tabular-nums">{typeFilter === 'all' ? standaloneTodos.length : 0} 项</span>
                    </div>
                    {typeFilter !== 'all' || standaloneTodos.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-[#e2cfa9] bg-white/60 py-8 text-center text-xs text-slate-400">{emptyMessage([])}</div>
                    ) : standaloneTodos.map((todo) => (
                      <div key={todo.id} className="rounded-xl border border-[#ebdcb8] bg-white p-3.5 space-y-2">
                        <div className="text-[13px] font-medium text-[#17243a]">{todo.title}</div>
                        <div className="text-[11.5px] text-slate-400">{todo.eventDate}</div>
                        <StandaloneTodoActions todo={todo} onChanged={() => refreshAllStrict({ preserveConflicts: true })} onRefresh={() => refreshAllStrict({ preserveConflicts: true })} onOpenDocument={todo.source === 'intake' && todo.sourceIntakeId ? onOpenTodoDocument : undefined} onError={setOperationError} />
                        {todo.source === 'intake' && todo.sourceIntakeId && (
                          <button type="button" onClick={() => onOpenTodoDocument(todo)} className="text-[11.5px] font-medium text-[#9f1e3a] hover:underline cursor-pointer">
                            查看原件并归档
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* 主视图 2：本周时间轴 */}
        {viewMode === 'week' && (
          <section className="space-y-3">
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={() => setWeekAnchor((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7))} className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-xs cursor-pointer"><ChevronLeft className="h-3.5 w-3.5" />上一周</button>
              <span className="min-w-[120px] text-center text-xs font-semibold text-[#17243a] tabular-nums">{weekLabel}</span>
              <button type="button" onClick={() => setWeekAnchor((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7))} className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-xs cursor-pointer">下一周<ChevronRight className="h-3.5 w-3.5" /></button>
            </div>
            <div className="grid grid-cols-7 gap-3">
              {weekDays.map((day) => {
                const isToday = day.iso === today;
                return (
                  <div key={day.iso} className={`min-h-[260px] rounded-xl border p-3 space-y-2 ${isToday ? 'border-[#e2bdc8] bg-[#fff9fa]' : 'border-[#e6e9f0] bg-white'}`}>
                    <div className="flex items-center justify-between border-b border-[#edf0f5] pb-2">
                      <span className={`text-xs font-semibold ${isToday ? 'text-[#b42343]' : 'text-[#17243a]'}`}>{day.label}</span>
                      <span className={`text-xs tabular-nums ${isToday ? 'font-semibold text-[#b42343]' : 'text-slate-400'}`}>{day.day}</span>
                    </div>
                    {day.entries.length === 0 && (
                      <div className="text-[11px] text-slate-400">{emptyMessage([])}</div>
                    )}
                    {day.entries.map((entry) => (
                      <div key={entry.id}>{renderDayEntry(entry)}</div>
                    ))}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 主视图 3：月历视图（统一投影：每格两条 + 另有 N 项，可点击或用键盘展开当天全部） */}
        {viewMode === 'month' && (
          <section className="space-y-3">
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={() => setMonthAnchor((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))} className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-xs cursor-pointer"><ChevronLeft className="h-3.5 w-3.5" />上月</button>
              <span className="min-w-[100px] text-center text-xs font-semibold text-[#17243a] tabular-nums">{monthLabel}</span>
              <button type="button" onClick={() => setMonthAnchor((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))} className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-xs cursor-pointer">下月<ChevronRight className="h-3.5 w-3.5" /></button>
            </div>
            {selectedDay && (
              <div className="rounded-xl border border-[#e3bac4] bg-white p-3 space-y-2" aria-label={`${selectedDay} 当天全部事项`}>
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#17243a]">
                    {selectedDay} · 全部事项（{(scheduleProjection.byDate.get(selectedDay) || []).filter(entryMatchesTypeFilter).length} 项）
                  </h3>
                  <button type="button" onClick={() => setSelectedDay(null)} className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] cursor-pointer">返回月历</button>
                </div>
                {(() => {
                  const entries = (scheduleProjection.byDate.get(selectedDay) || []).filter(entryMatchesTypeFilter);
                  const timed = entries.filter((entry) => entry.time);
                  const untimed = entries.filter((entry) => !entry.time);
                  if (!entries.length) {
                    return <div className="text-[11px] text-slate-400">{emptyMessage([])}</div>;
                  }
                  return (
                    <div className="space-y-1.5">
                      {timed.map(renderDayEntry)}
                      {untimed.length > 0 && (
                        <>
                          <h4 className="pt-1 text-[11px] font-semibold text-slate-600">时间待定</h4>
                          {untimed.map(renderDayEntry)}
                        </>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}
            <div className="overflow-hidden rounded-xl border border-[#e6e9f0] bg-white">
              <div className="grid grid-cols-7 border-b border-[#edf0f5] bg-[#fafbfc] text-center text-xs font-medium text-slate-500">
                {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
                  <div key={w} className="py-2">周{w}</div>
                ))}
              </div>
              <div className="grid grid-cols-7 divide-x divide-y divide-[#edf0f5]">
                {monthCells.map((cell, i) => {
                  if (!cell) return <div key={i} className="min-h-[100px] bg-[#fafbfc] p-2" />;
                  const { visible, remaining } = splitCellEntries(cell.entries, 2);
                  return (
                    <div key={i} className={`min-h-[100px] p-2 ${cell.iso === today ? 'bg-[#fff9fa]' : 'bg-white'}`}>
                      <div className="space-y-1">
                        <button
                          type="button"
                          onClick={() => setSelectedDay(cell.iso)}
                          aria-label={`${cell.iso}，${cell.entries.length} 项安排；展开当天全部事项`}
                          className={`block w-full rounded text-right text-[11.5px] tabular-nums cursor-pointer hover:underline ${cell.iso === today ? 'font-bold text-[#b42343]' : 'text-slate-500'}`}
                        >
                          {cell.dayNum}
                        </button>
                        {visible.map((entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            disabled={!entry.caseId && !entry.standalone && entry.source !== 'team'}
                            onClick={() => (entry.caseId || entry.standalone || entry.source === 'team' ? openScheduleEntry(entry) : setSelectedDay(cell.iso))}
                            className="block w-full truncate rounded bg-[#f9edf0] px-1.5 py-0.5 text-left text-[10.5px] font-medium text-[#9f1e3a] hover:bg-[#f4e1e6] cursor-pointer disabled:cursor-default"
                          >
                            {entry.time || '待定'} · {entry.kindLabel} · {entry.title}
                          </button>
                        ))}
                        {remaining > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedDay(cell.iso)}
                            aria-label={`展开 ${cell.iso} 另有 ${remaining} 项`}
                            className="block w-full text-left text-[10px] font-medium text-[#b42343] hover:underline cursor-pointer"
                          >
                            另有 {remaining} 项
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        <p className="text-center text-[11.5px] text-slate-400">
          提示：拖拽卡片或点击「改派」都可以重新分配负责人；每次变更都会留下时间线记录，多台电脑通过共享目录保持一致。
        </p>
      </div>

      {/* 新增任务弹窗 */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]">
          <form ref={createDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="新增任务" onSubmit={(e) => void handleCreateTodo(e)} className="w-full max-w-md rounded-xl border border-[#dfe4eb] bg-white p-5 shadow-xl space-y-4 outline-none">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[#17243a]">新增任务</h2>
              <button type="button" aria-label="关闭新增任务弹窗" onClick={() => { if (!creating) setCreateOpen(false); }} className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"><X className="h-4 w-4" /></button>
            </div>
            <label className="block space-y-1 text-xs text-slate-600">
              <span>任务内容</span>
              <textarea required rows={3} value={newContent} onChange={(e) => { invalidateCreateRetry(); setNewContent(e.target.value); }} placeholder="例如：整理补充证据目录并核对签收页码" className="field-control w-full px-3 py-2 text-xs" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1 text-xs text-slate-600">
                <span>负责人</span>
                <select value={newAssignee} onChange={(e) => { invalidateCreateRetry(); setNewAssignee(e.target.value); }} className="field-control w-full px-2.5 py-1.5 text-xs">
                  {(teamOverview?.members || []).map((m) => (
                    <option key={m.personKey} value={m.personKey}>{m.name}</option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 text-xs text-slate-600">
                <span>截止日期（可选）</span>
                <input type="date" value={newDueAt} onChange={(e) => { invalidateCreateRetry(); setNewDueAt(e.target.value); }} className="field-control w-full px-2.5 py-1.5 text-xs" />
              </label>
            </div>
            <label className="block space-y-1 text-xs text-slate-600">
              <span>关联案件（可选）</span>
              <select value={newCaseId} onChange={(e) => { invalidateCreateRetry(); setNewCaseId(e.target.value); }} className="field-control w-full px-2.5 py-1.5 text-xs">
                <option value="">不关联特定案件</option>
                {cases.filter((c) => !c.excluded).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
            {createRequestRef.current && (
              <p role="status" className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-[11px] leading-5 text-amber-900">
                正在重试上次未确认的原请求：{createRequestRef.current.request.content}
                {createRequestRef.current.request.dueAt ? ` · 截止 ${createRequestRef.current.request.dueAt}` : ''}
                {createRequestRef.current.request.caseNameSnapshot ? ` · 关联 ${createRequestRef.current.request.caseNameSnapshot}` : ''}
                。修改任意字段后将作为新请求创建，原请求需另行核实。
              </p>
            )}
            {operationError && <p role="alert" className="rounded-md bg-rose-50 p-3 text-xs leading-5 text-rose-700">{operationError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="btn-secondary px-3.5 py-1.5 text-xs cursor-pointer">取消</button>
              <button type="submit" disabled={creating || !newContent.trim() || !canWriteTeam} className="brand-primary px-4 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50">
                {creating ? '保存中…' : createRequestRef.current ? '重试原请求' : '创建任务'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 显式改派弹窗（拖拽保留为快捷方式，不再是唯一路径） */}
      {reassignTodoId && (() => {
        const todo = teamOverview?.activeItems.find((item) => item.todoId === reassignTodoId);
        if (!todo) return null;
        const candidates = (teamOverview?.members || []).filter((member) => member.available && member.personKey !== todo.assignee);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]">
            <form
              ref={reassignDialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label="改派任务"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!reassignTarget) return;
                const ok = await handleReassignTodo(todo, reassignTarget);
                if (ok) { setReassignTodoId(null); setReassignTarget(''); }
              }}
              className="w-full max-w-sm rounded-xl border border-[#dfe4eb] bg-white p-5 shadow-xl space-y-4 outline-none"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-semibold text-[#17243a]">改派任务</h2>
                <button type="button" onClick={() => setReassignTodoId(null)} aria-label="关闭改派弹窗" className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"><X className="h-4 w-4" /></button>
              </div>
              <p className="text-xs leading-5 text-slate-600">任务：{todo.content}</p>
              <p className="text-[11px] text-slate-500">当前负责人：{teamTodoMemberName(teamOverview?.members || [], todo.assignee)}</p>
              <label className="block space-y-1 text-xs text-slate-600">
                <span>新负责人</span>
                <select aria-label="选择新负责人" value={reassignTarget} onChange={(e) => setReassignTarget(e.target.value)} className="field-control w-full px-2.5 py-1.5 text-xs">
                  <option value="">请选择新负责人</option>
                  {candidates.map((member) => <option key={member.personKey} value={member.personKey}>{member.name}</option>)}
                </select>
              </label>
              {operationError && <p role="alert" className="rounded-md bg-rose-50 p-3 text-xs leading-5 text-rose-700">{operationError}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setReassignTodoId(null)} className="btn-secondary px-3.5 py-1.5 text-xs cursor-pointer">取消</button>
                <button type="submit" disabled={!reassignTarget || mutatingId === todo.todoId || !canWriteTeam || hasTeamTodoConflict(todo, localConflictIds)} className="brand-primary px-4 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50">确认改派</button>
              </div>
            </form>
          </div>
        );
      })()}
      {actionStandaloneId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4" role="dialog" aria-modal="true" aria-label={actionStandalone ? `未立项待办：${actionStandalone.title}` : '未立项待办已变化'}>
          <div ref={actionDialogRef} tabIndex={-1} className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
            {actionStandalone ? (
              <>
                <div className="mb-3 flex items-center justify-between"><div><h2 className="text-sm font-semibold">{actionStandalone.title}</h2><p className="mt-1 text-xs text-slate-500">未立项 · {actionStandalone.eventDate} {actionStandalone.eventTime || '时间待定'}</p></div><button type="button" aria-label="关闭未立项详情" disabled={standaloneActionBusy} onClick={() => { setStandaloneActionBusy(false); setActionStandaloneId(null); setStandaloneDetailError(''); }} className="cursor-pointer p-1 text-slate-400 disabled:opacity-50"><X className="h-4 w-4" /></button></div>
                {standaloneDetailError && <p role="alert" className="mb-3 rounded-md bg-rose-50 p-2.5 text-xs leading-5 text-rose-700">{standaloneDetailError}</p>}
                <StandaloneTodoActions
                  todo={actionStandalone}
                  onChanged={async () => {
                    await refreshAllStrict({ preserveConflicts: true });
                    setActionStandaloneId(null);
                    setStandaloneDetailError('');
                  }}
                  onRefresh={() => refreshAllStrict({ preserveConflicts: true })}
                  onOpenDocument={actionStandalone.source === 'intake' && actionStandalone.sourceIntakeId ? onOpenTodoDocument : undefined}
                  onError={setStandaloneDetailError}
                  onBusyChange={setStandaloneActionBusy}
                />
              </>
            ) : (
              <>
                <h2 className="text-sm font-semibold">未立项事项已变化</h2>
                <p role="alert" className="mt-2 rounded-md bg-amber-50 p-2.5 text-xs leading-5 text-amber-900">该未立项事项已不存在、已办结或当前无权查看；已保留刷新入口，请重读清单核对。</p>
                {standaloneDetailError && <p role="alert" className="mt-2 rounded-md bg-rose-50 p-2.5 text-xs leading-5 text-rose-700">{standaloneDetailError}</p>}
                <div className="mt-3 flex justify-end gap-2">
                  <button type="button" onClick={() => { setActionStandaloneId(null); setStandaloneDetailError(''); }} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer">关闭</button>
                  <button type="button" onClick={() => { setStandaloneDetailError(''); void refreshAllStrict({ preserveConflicts: true }).catch((error) => setStandaloneDetailError(error instanceof Error ? error.message : String(error))); }} className="brand-primary px-3 py-1.5 text-xs font-medium text-white cursor-pointer">重读清单</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
