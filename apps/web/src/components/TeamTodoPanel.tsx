import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  CalendarDays,
  Check,
  ClipboardList,
  History,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  X
} from 'lucide-react';
import type { CaseSummary, CollabSyncStatus } from '@litigation/shared';
import { useModalDialog } from '../useModalDialog';
import {
  ACTING_COMPLETE_CONFIRM_MESSAGE,
  applyTeamTodoMutation,
  buildTeamTodoEventRequest,
  canAcceptTeamTodo,
  canCreateTeamTodo,
  canWriteTeamTodoEvent,
  collectTeamTodoHistory,
  createTeamTodoOverviewGuard,
  filterTeamTodoHistory,
  getTeamTodoCompleteActionLabel,
  getTeamTodoDisplayStatus,
  getTeamTodoEventLabel,
  getTeamTodoSourceLabel,
  getTeamTodoStatusLabel,
  getTeamTodoTakeoverBadgeLabel,
  getTeamTodoTakeoverState,
  isActingForOtherAssignee,
  getTeamTodoUpdatedAt,
  groupTeamTodosByAssignee,
  hasTeamTodoConflict,
  hasTeamTodoDirectoryDegradation,
  reuseTeamTodoCreateRequest,
  reuseTeamTodoEventRequest,
  subscribeTeamTodoSettingsChanged,
  TEAM_TODO_CONTENT_MAX_LENGTH,
  teamTodoMemberName,
  TEAM_TODO_SETTINGS_CHANGED_EVENT,
  type AddTeamTodoEventInput,
  type TeamTodoConfig,
  type TeamTodoDisplayStatus,
  type TeamTodoEventDraft,
  type TeamTodoItem,
  type TeamTodoCreateRequestRef,
  type TeamTodoOverview
} from '../teamTodo';
import { isTeamTodoConflictError, teamTodoApi } from '../teamTodoApi';
import { api } from '../api';

export interface TeamTodoPanelProps {
  open: boolean;
  onClose: () => void;
  cases?: CaseSummary[];
  /** 建议主 agent 关闭本面板并打开「设置 → 团队任务」。 */
  onOpenSettings?: () => void;
  /** 成功创建或变更后通知外层刷新顶部摘要。 */
  onChanged?: () => void;
}

const EMPTY_OVERVIEW: TeamTodoOverview = {
  configured: false,
  members: [],
  activeItems: [],
  historyItems: [],
  issues: [],
  todoRoot: '',
  workLogRoot: ''
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function newOperationId(): string {
  return crypto.randomUUID();
}

export const TeamTodoPanel: React.FC<TeamTodoPanelProps> = ({
  open,
  cases = [],
  onClose,
  onOpenSettings,
  onChanged
}) => {
  const [overview, setOverview] = useState<TeamTodoOverview>(EMPTY_OVERVIEW);
  const [collabStatus, setCollabStatus] = useState<CollabSyncStatus | null>(null);
  const [config, setConfig] = useState<TeamTodoConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [view, setView] = useState<'current' | 'history'>('current');
  const [selectedPerson, setSelectedPerson] = useState('');
  const [selectedTodoId, setSelectedTodoId] = useState<string | null>(null);
  const [localConflictIds, setLocalConflictIds] = useState<Set<string>>(new Set());
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const busyRef = useRef<Set<string>>(new Set());
  const overviewGuard = useRef(createTeamTodoOverviewGuard());

  const [formAssignee, setFormAssignee] = useState<string | null>(null);
  const [formContent, setFormContent] = useState('');
  const [formDueDate, setFormDueDate] = useState('');
  const [formCaseId, setFormCaseId] = useState('');
  const [formSession, setFormSession] = useState(0);
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const formSessionRef = useRef(0);
  const createRequestRef = useRef<TeamTodoCreateRequestRef | null>(null);
  const eventRequestsRef = useRef<Record<string, AddTeamTodoEventInput>>({});
  const [failedActions, setFailedActions] = useState<Record<string, { actionKey: string; draft: TeamTodoEventDraft }>>({});

  const [historyQuery, setHistoryQuery] = useState('');
  const [historyPerson, setHistoryPerson] = useState('');
  const [historyStatus, setHistoryStatus] = useState<'all' | TeamTodoDisplayStatus>('all');
  const [comment, setComment] = useState('');
  const [reassignee, setReassignee] = useState('');
  const [switchingOperator, setSwitchingOperator] = useState(false);
  const panelModalRef = useModalDialog<HTMLElement>(open, onClose);
  const detailModalRef = useModalDialog<HTMLElement>(Boolean(open && selectedTodoId), () => setSelectedTodoId(null), { busy: Boolean(selectedTodoId && busyIds.has(selectedTodoId)) });
  const formModalRef = useModalDialog<HTMLFormElement>(Boolean(open && formAssignee !== null), () => { if (!creating) setFormAssignee(null); }, { busy: creating, skipAutoFocus: true });

  const load = useCallback(async (options?: { preserveConflicts?: boolean }) => {
    const token = overviewGuard.current.beginRead();
    setLoading(true);
    setError('');
    try {
      const [nextOverview, nextConfig] = await Promise.all([
        teamTodoApi.getOverview(),
        teamTodoApi.getConfig()
      ]);
      if (!overviewGuard.current.isCurrent(token)) return;
      setOverview(nextOverview);
      setConfig(nextConfig);
      setSelectedPerson((current) => current || nextConfig.currentOperatorPersonKey || nextConfig.members[0]?.personKey || nextOverview.activeItems[0]?.assignee || '');
      if (!options?.preserveConflicts) {
        setLocalConflictIds(new Set());
      }
    } catch (err) {
      if (overviewGuard.current.isCurrent(token)) setError(`团队任务读取失败：${errorText(err)}`);
    } finally {
      if (overviewGuard.current.isCurrent(token)) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      overviewGuard.current.invalidateReads();
      setFormAssignee(null);
      setSelectedTodoId(null);
      return;
    }
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden && !busyRef.current.size && !creatingRef.current) void load({ preserveConflicts: true });
    }, 15000);
    return () => {
      window.clearInterval(timer);
      overviewGuard.current.invalidateReads();
    };
  }, [open, load]);

  // 设置页保存成员文件夹排除/纳入后广播事件，面板打开期间立即刷新，无需等待 15 秒轮询。
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let inflight: Promise<void> | null = null;
    const unsubscribe = subscribeTeamTodoSettingsChanged(() => {
      if (disposed || inflight) return;
      inflight = load({ preserveConflicts: true }).finally(() => { inflight = null; });
    });
    return () => {
      disposed = true;
      inflight = null;
      unsubscribe();
    };
  }, [open, load]);

  const members = useMemo(() => config?.members || overview.members || [], [config, overview.members]);
  const columns = useMemo(
    () => groupTeamTodosByAssignee(overview.activeItems, members, localConflictIds),
    [overview.activeItems, members, localConflictIds]
  );
  const history = useMemo(() => collectTeamTodoHistory(overview), [overview]);
  const filteredHistory = useMemo(
    () => filterTeamTodoHistory(history, { query: historyQuery, personKey: historyPerson, status: historyStatus }, members, localConflictIds),
    [history, historyQuery, historyPerson, historyStatus, members, localConflictIds]
  );
  const selectedTodo = history.find((item) => item.todoId === selectedTodoId) || null;
  const configured = Boolean(config?.workLogRoot?.trim() && config?.todoRoot?.trim());
  const degraded = hasTeamTodoDirectoryDegradation(overview);
  const configuredRecorder = config?.currentOperatorPersonKey || '';
  const currentRecorder = members.some((member) => member.personKey === configuredRecorder && member.available) ? configuredRecorder : '';
  const canCreate = canCreateTeamTodo(overview, currentRecorder, localConflictIds);

  useEffect(() => {
    if (columns.some((column) => column.personKey === selectedPerson)) return;
    const fallback = columns.find((column) => column.personKey === currentRecorder) || columns[0];
    setSelectedPerson(fallback?.personKey || '');
  }, [columns, currentRecorder, selectedPerson]);

  useEffect(() => {
    setComment('');
    setReassignee(selectedTodo?.assignee || '');
  }, [selectedTodo?.todoId, selectedTodo?.assignee]);

  function openCreate(assignee: string) {
    if (!canCreate) return;
    const session = formSessionRef.current + 1;
    formSessionRef.current = session;
    createRequestRef.current = null;
    setFormSession(session);
    setFormAssignee(assignee);
    setFormContent('');
    setFormDueDate('');
    setFormCaseId('');
    setCreateError('');
  }

  function acceptUpdated(updated: TeamTodoItem) {
    overviewGuard.current.invalidateReads();
    setLoading(false);
    setOverview((current) => applyTeamTodoMutation(current, updated));
    setLocalConflictIds((current) => {
      const next = new Set(current);
      if (getTeamTodoDisplayStatus(updated) === 'conflict') next.add(updated.todoId);
      else next.delete(updated.todoId);
      return next;
    });
  }

  async function createTodo(event: React.FormEvent) {
    event.preventDefault();
    const content = formContent.trim();
    if (!formAssignee || !content || !currentRecorder || creatingRef.current) return;
    if (!canCreate) {
      setCreateError('团队目录不可用、存在状态待核对记录或配置不完整，已禁用创建；请先刷新核对。');
      return;
    }
    const reusable = reuseTeamTodoCreateRequest(createRequestRef.current, formSession, () => {
      const selectedCase = cases.find((item) => item.id === formCaseId);
      return {
        assigneePersonKey: formAssignee,
        recordedByPersonKey: currentRecorder,
        content,
        operationId: newOperationId(),
        dueAt: formDueDate || undefined,
        caseId: formCaseId || undefined,
        caseNameSnapshot: selectedCase?.name,
        source: 'workbench'
      };
    });
    createRequestRef.current = reusable;
    overviewGuard.current.invalidateReads();
    setLoading(false);
    creatingRef.current = true;
    setCreating(true);
    setCreateError('');
    setNotice('');
    try {
      const updated = await teamTodoApi.createTodo(reusable.request);
      acceptUpdated(updated);
      setFormAssignee(null);
      createRequestRef.current = null;
      setNotice(`已记录到「${teamTodoMemberName(members, reusable.request.assigneePersonKey || formAssignee)}」的当前任务。`);
      onChanged?.();
    } catch (err) {
      if (isTeamTodoConflictError(err)) {
        createRequestRef.current = null;
        await load();
        setCreateError('创建时检测到并发变化，已刷新权威概览；请核对后重新打开表单创建。');
      } else {
        // 保留完整原请求，失败重试不读取已变化的表单、base 或 operationId。
        setCreateError(`提交失败：${errorText(err)}。重试会复用完整原请求与同一防重复标识。`);
      }
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function runEvent(todo: TeamTodoItem, input: TeamTodoEventDraft, retryActionKey?: string): Promise<boolean> {
    if (!canWriteTeamTodoEvent(overview, todo, currentRecorder, localConflictIds)) {
      const conflict = hasTeamTodoConflict(todo, localConflictIds);
      setActionErrors((current) => ({
        ...current,
        [todo.todoId]: conflict
          ? '该事项状态待核对，办结、改派与回复均已禁用；请刷新读取权威历史。'
          : degraded ? '团队目录不可用，已禁用全部写入。' : '请先在设置中选择明确可用的当前操作人。'
      }));
      return false;
    }
    if (busyRef.current.has(todo.todoId)) return false;
    const actionKey = retryActionKey || JSON.stringify([todo.todoId, input.type, input.content || '', input.assigneePersonKey || '']);
    const reusable = reuseTeamTodoEventRequest(eventRequestsRef.current, actionKey, () =>
      buildTeamTodoEventRequest(todo, input, currentRecorder, newOperationId())
    );
    eventRequestsRef.current = reusable.requests;
    const request = reusable.request;
    overviewGuard.current.invalidateReads();
    setLoading(false);
    busyRef.current.add(todo.todoId);
    setBusyIds(new Set(busyRef.current));
    setActionErrors((current) => {
      const next = { ...current };
      delete next[todo.todoId];
      return next;
    });
    setNotice('');
    try {
      const updated = await teamTodoApi.addEvent(todo.todoId, request);
      acceptUpdated(updated);
      const remainingRequests = { ...eventRequestsRef.current };
      delete remainingRequests[actionKey];
      eventRequestsRef.current = remainingRequests;
      setFailedActions((current) => {
        const next = { ...current };
        delete next[todo.todoId];
        return next;
      });
      if (input.type === 'reopened') {
        setView('current');
        setSelectedPerson(updated.assignee || todo.assignee);
      }
      setNotice(input.type === 'completed' ? '已完成并从当前栏移除。' : input.type === 'reopened' ? '已恢复到当前任务。' : input.type === 'accepted' ? '已确认接手该任务。' : input.type === 'comment' ? '回复已记录，任务状态未改变。' : '改派已保存。');
      onChanged?.();
      return true;
    } catch (err) {
      const conflict = isTeamTodoConflictError(err);
      if (conflict) {
        setLocalConflictIds((current) => new Set(current).add(todo.todoId));
        const remainingRequests = { ...eventRequestsRef.current };
        delete remainingRequests[actionKey];
        eventRequestsRef.current = remainingRequests;
        setFailedActions((current) => {
          const next = { ...current };
          delete next[todo.todoId];
          return next;
        });
      } else {
        setFailedActions((current) => ({ ...current, [todo.todoId]: { actionKey, draft: input } }));
      }
      const suffix = conflict ? '已重新读取权威概览；办结、改派与回复均保持禁用，请依据最新记录重新操作。' : '可使用“重试原操作”；完整请求与 base 保持不变。';
      setActionErrors((current) => ({ ...current, [todo.todoId]: `操作失败：${errorText(err)}。${suffix}` }));
      if (conflict) void load();
      return false;
    } finally {
      busyRef.current.delete(todo.todoId);
      setBusyIds(new Set(busyRef.current));
    }
  }

  function openSettings() {
    onClose();
    onOpenSettings?.();
  }

  async function switchOperator(nextKey: string) {
    if (!nextKey || nextKey === currentRecorder || switchingOperator) return;
    setSwitchingOperator(true);
    setError('');
    setNotice('');
    try {
      const updated = await teamTodoApi.updateConfig({ currentOperatorPersonKey: nextKey });
      setConfig(updated);
      setSelectedPerson(nextKey);
      setNotice(`当前操作人已切换为「${teamTodoMemberName(updated.members, nextKey)}」`);
      onChanged?.();
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(TEAM_TODO_SETTINGS_CHANGED_EVENT));
      await load({ preserveConflicts: true });
    } catch (err) {
      setError(`切换当前操作人失败：${errorText(err)}`);
    } finally {
      setSwitchingOperator(false);
    }
  }

  async function handleComplete(todo: TeamTodoItem) {
    if (isActingForOtherAssignee(todo, currentRecorder)) {
      const assigneeName = teamTodoMemberName(members, todo.assignee);
      const message = `${ACTING_COMPLETE_CONFIRM_MESSAGE}\n负责人：${assigneeName}\n确认代为办结吗？`;
      if (typeof window !== 'undefined' && !window.confirm(message)) return;
    }
    await runEvent(todo, { type: 'completed' });
  }

  function renderCard(item: TeamTodoItem) {
    const busy = busyIds.has(item.todoId);
    const conflict = getTeamTodoDisplayStatus(item, localConflictIds) === 'conflict';
    const acting = isActingForOtherAssignee(item, currentRecorder);
    const takeoverBadge = getTeamTodoTakeoverBadgeLabel(item, localConflictIds);
    return (
      <article key={item.todoId} className={`rounded-lg border bg-white p-3 shadow-sm ${conflict ? 'border-amber-300' : 'border-slate-200'}`}>
        <div className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={false}
            disabled={busy || !canCreate || conflict}
            onChange={() => void handleComplete(item)}
            aria-label={`${acting ? '代为办结' : '完成待办'}：${item.content.slice(0, 40)}`}
            title={acting ? '你不是当前负责人，将代为办结该任务' : '完成待办'}
            className="mt-1 h-4 w-4 shrink-0 accent-[#a61e3c] cursor-pointer disabled:cursor-wait"
          />
          <button type="button" onClick={() => setSelectedTodoId(item.todoId)} className="min-w-0 flex-1 text-left cursor-pointer">
            <span className="block whitespace-pre-wrap break-words text-xs leading-5 text-slate-800">{item.content}</span>
          </button>
          {busy && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-slate-400" />}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-[10px] text-slate-500">
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{takeoverBadge}</span>
          <span>派活人：{teamTodoMemberName(members, item.recordedBy)}</span>
          {item.dueAt && <span className="inline-flex items-center gap-1"><CalendarDays className="h-3 w-3" />{item.dueAt}</span>}
          {(item.caseNameSnapshot || item.caseId) && <span className="max-w-full truncate">案件：{item.caseNameSnapshot || item.caseId}</span>}
          {item.source !== 'workbench' && <span>来源：{getTeamTodoSourceLabel(item)}</span>}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2 pl-6">
          <button type="button" onClick={() => setSelectedTodoId(item.todoId)} className="text-[10px] text-slate-400 hover:text-[#9f1e3a] cursor-pointer">详情与时间线</button>
          <div className="flex items-center gap-1.5">
            {canAcceptTeamTodo(item, currentRecorder, localConflictIds) && canCreate && (
              <button type="button" disabled={busy} onClick={() => void runEvent(item, { type: 'accepted' })} className="rounded bg-[#fdf4f6] px-1.5 py-0.5 text-[10px] font-medium text-[#9f1e3a] hover:bg-[#f7e6eb] cursor-pointer disabled:opacity-40">确认接手</button>
            )}
            {conflict && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">状态待核对</span>}
          </div>
        </div>
        {actionErrors[item.todoId] && (
          <div role="alert" className="mt-2 ml-6 rounded bg-rose-50 p-2 text-[10px] leading-4 text-rose-700">
            {actionErrors[item.todoId]}
            {failedActions[item.todoId] && !conflict && (
              <button
                type="button"
                disabled={busy || !canCreate}
                onClick={() => {
                  const failed = failedActions[item.todoId];
                  void runEvent(item, failed.draft, failed.actionKey);
                }}
                className="ml-1 font-medium underline cursor-pointer"
              >重试原操作</button>
            )}
          </div>
        )}
      </article>
    );
  }

  if (!open) return null;

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4">
      <section ref={panelModalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="team-todo-title" className="relative flex h-[92vh] w-full max-w-[1500px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-[#f7f8fa] shadow-2xl outline-none">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <div className="min-w-0">
            <h2 id="team-todo-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900"><ClipboardList className="h-4 w-4 text-[#a61e3c]" />团队任务<span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-normal text-slate-500">共享目录团队任务 · 与本案文件夹分开</span></h2>
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-slate-500">
              <label className="inline-flex items-center gap-1" title="快速切换当前操作人，选中即保存">
                <span>当前操作人：</span>
                <select
                  aria-label="快速切换当前操作人"
                  value={currentRecorder}
                  disabled={loading || switchingOperator || !members.some((member) => member.available)}
                  onChange={(event) => void switchOperator(event.target.value)}
                  className="max-w-[160px] rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-700 cursor-pointer disabled:opacity-50"
                >
                  {!currentRecorder && <option value="">请选择</option>}
                  {members.filter((member) => member.available).map((member) => (
                    <option key={member.personKey} value={member.personKey}>{member.name}</option>
                  ))}
                </select>
              </label>
              {switchingOperator && <Loader2 className="h-3 w-3 animate-spin" />}
              {config?.todoRoot && <span className="truncate">· {config.todoRoot}</span>}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenSettings && <button type="button" onClick={openSettings} className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-xs cursor-pointer"><Settings className="h-3.5 w-3.5" /><span className="hidden sm:inline">任务设置</span></button>}
            <button type="button" onClick={() => void load()} disabled={loading} className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-xs cursor-pointer disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新</button>
            <button type="button" onClick={onClose} aria-label="关闭团队任务" className="cursor-pointer rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" /></button>
          </div>
        </header>

        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2">
          <div className="flex rounded-md bg-slate-100 p-0.5">
            <button type="button" onClick={() => setView('current')} className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs cursor-pointer ${view === 'current' ? 'bg-white font-medium text-[#9f1e3a] shadow-sm' : 'text-slate-500'}`}><ClipboardList className="h-3.5 w-3.5" />当前任务（{columns.reduce((sum, column) => sum + column.items.length, 0)}）</button>
            <button type="button" onClick={() => setView('history')} className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs cursor-pointer ${view === 'history' ? 'bg-white font-medium text-[#9f1e3a] shadow-sm' : 'text-slate-500'}`}><History className="h-3.5 w-3.5" />历史与回复</button>
          </div>
          {view === 'current' && currentRecorder && configured && canCreate && (
            <button type="button" title="负责人固定为当前操作人；如需派给他人，请使用成员栏顶部的「给 X 新增任务」" onClick={() => openCreate(currentRecorder)} className="brand-primary flex h-8 items-center gap-1 px-3 text-xs text-white cursor-pointer"><Plus className="h-3.5 w-3.5" />记录自己的任务</button>
          )}
        </div>

        {notice && <div role="status" className="shrink-0 border-b border-emerald-100 bg-emerald-50 px-4 py-2 text-xs text-emerald-800">{notice}</div>}
        {error && <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-700"><span>{error}</span><button type="button" onClick={() => void load()} className="shrink-0 underline cursor-pointer">重试</button></div>}
        {overview.issues.length > 0 && <div role="alert" className="max-h-28 shrink-0 overflow-y-auto border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800"><strong>有 {overview.issues.length} 项状态待核对，未用本地内容覆盖服务端记录。</strong>{overview.issues.map((issue, index) => <div key={`${issue.code}-${issue.todoId || issue.path || index}`} className="mt-1">{issue.message}{issue.path ? `（${issue.path}）` : ''}</div>)}</div>}

        <div className="min-h-0 flex-1 overflow-y-auto thin-scroll p-4">
          {loading && !config ? (
            <div className="flex h-full items-center justify-center text-xs text-slate-400"><Loader2 className="mr-2 h-4 w-4 animate-spin" />正在读取团队任务…</div>
          ) : !config ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-xs text-slate-500"><AlertCircle className="mb-2 h-7 w-7 text-slate-300" />暂时无法读取配置，请先处理上方错误。</div>
          ) : !configured ? (
            <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
              <Settings className="h-8 w-8 text-slate-300" />
              <h3 className="mt-3 text-sm font-medium text-slate-800">先选择团队目录</h3>
              <p className="mt-2 text-xs leading-6 text-slate-500">尚未同时配置工作日志目录与待办目录。请前往「设置 → 团队任务」选择本机目录、确认当前操作人，再返回查看真实任务。</p>
              {onOpenSettings && <button type="button" onClick={openSettings} className="brand-primary mt-4 px-4 py-2 text-xs text-white cursor-pointer">打开设置后选择团队任务</button>}
            </div>
          ) : view === 'current' ? (
            members.length === 0 && columns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center"><ClipboardList className="h-8 w-8 text-slate-300" /><p className="mt-3 text-xs text-slate-500">{degraded ? '团队目录不可用，无法核实成员与当前任务；请处理上方目录问题。' : '目录中尚未发现成员，也没有当前任务。'}</p>{onOpenSettings && <button type="button" onClick={openSettings} className="mt-3 text-xs text-[#9f1e3a] underline cursor-pointer">去设置核对目录</button>}</div>
            ) : (
              <>
                {!currentRecorder && <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">请先在「设置 → 团队任务」选择当前操作人，再创建任务。</div>}
                <label className="mb-3 block text-xs font-medium text-slate-600 md:hidden">选择负责人
                  <select value={selectedPerson} onChange={(event) => setSelectedPerson(event.target.value)} className="select-control mt-1 w-full px-3 py-2 text-xs">
                    {columns.map((column) => <option key={column.personKey || '__unassigned'} value={column.personKey}>{column.name}（{column.items.length}）</option>)}
                  </select>
                </label>
                <div className="flex min-h-full flex-col gap-3 md:flex-row md:items-start md:overflow-x-auto md:pb-3">
                  {columns.map((column) => (
                    <section key={column.personKey || '__unassigned'} className={`${selectedPerson === column.personKey ? 'block' : 'hidden'} min-w-0 rounded-lg border border-slate-200 bg-slate-50 md:block md:w-72 md:shrink-0`}>
                      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5">
                        <div className="min-w-0"><h3 className="truncate text-xs font-semibold text-slate-800">{column.name}</h3><p className="mt-0.5 text-[10px] text-slate-400">{column.items.length} 项当前任务{column.personKey === currentRecorder ? ' · 我' : ''}</p></div>
                        <button type="button" disabled={!canCreate || !members.some((member) => member.personKey === column.personKey && member.available)} onClick={() => openCreate(column.personKey)} className="flex shrink-0 items-center gap-1 rounded border border-[#e3cad2] bg-white px-2 py-1 text-[10px] text-[#9f1e3a] cursor-pointer disabled:opacity-40"><Plus className="h-3 w-3" />给{column.name}新增任务</button>
                      </div>
                      <div className="space-y-2 p-2">
                        {column.items.map(renderCard)}
                        {column.items.length === 0 && <p className="px-2 py-8 text-center text-[11px] text-slate-400">{degraded ? '目录不可用，无法核实当前任务' : '暂无当前任务'}</p>}
                      </div>
                    </section>
                  ))}
                </div>
              </>
            )
          ) : (
            <div className="mx-auto max-w-5xl">
              <div className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 md:grid-cols-[1fr_180px_150px]">
                <label className="relative"><Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" /><input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="搜索任务正文、人员、案件或来源" aria-label="搜索团队任务历史" className="w-full rounded border border-slate-200 py-2 pl-8 pr-2 text-xs outline-none focus:border-slate-400" /></label>
                <select aria-label="按人员筛选" value={historyPerson} onChange={(event) => setHistoryPerson(event.target.value)} className="select-control px-2 py-2 text-xs"><option value="">全部人员（负责人或派活人）</option>{members.map((member) => <option key={member.personKey} value={member.personKey}>{teamTodoMemberName(members, member.personKey)}</option>)}</select>
                <select aria-label="按状态筛选" value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value as 'all' | TeamTodoDisplayStatus)} className="select-control px-2 py-2 text-xs"><option value="all">全部状态</option><option value="active">进行中</option><option value="completed">已完成</option><option value="reopened">已恢复</option><option value="cancelled">已取消</option><option value="conflict">状态待核对</option></select>
              </div>
              <div className="mt-3 overflow-hidden rounded-lg border border-slate-200 bg-white">
                {filteredHistory.map((item) => (
                  <button type="button" key={item.todoId} onClick={() => setSelectedTodoId(item.todoId)} className="flex w-full items-start gap-3 border-b border-slate-100 px-4 py-3 text-left last:border-0 hover:bg-slate-50 cursor-pointer">
                    <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] ${getTeamTodoDisplayStatus(item, localConflictIds) === 'completed' ? 'bg-slate-100 text-slate-500' : getTeamTodoDisplayStatus(item, localConflictIds) === 'conflict' || getTeamTodoDisplayStatus(item, localConflictIds) === 'unknown' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-700'}`}>{getTeamTodoStatusLabel(item, localConflictIds)}</span>
                    <span className="min-w-0 flex-1"><span className="block whitespace-pre-wrap break-words text-xs leading-5 text-slate-800">{item.content}</span><span className="mt-1 block text-[10px] text-slate-500">负责人：{teamTodoMemberName(members, item.assignee)} · 派活人：{teamTodoMemberName(members, item.recordedBy)}{item.caseNameSnapshot || item.caseId ? ` · ${item.caseNameSnapshot || item.caseId}` : ''}</span></span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">{formatTime(getTeamTodoUpdatedAt(item))}</span>
                  </button>
                ))}
                {filteredHistory.length === 0 && <p className="p-10 text-center text-xs text-slate-400">{degraded ? '团队目录不可用，无法核实历史记录' : history.length ? '没有符合筛选条件的记录' : '暂无团队任务历史记录'}</p>}
              </div>
            </div>
          )}
        </div>

        {formAssignee !== null && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-900/30 p-4">
            <form ref={formModalRef} tabIndex={-1} onSubmit={(event) => void createTodo(event)} className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-2xl outline-none">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3"><div><h3 className="text-sm font-semibold text-slate-900">新增任务</h3><p className="mt-0.5 text-[11px] text-slate-500">负责人：{teamTodoMemberName(members, formAssignee)} · 派活人：{teamTodoMemberName(members, currentRecorder)}</p></div><button type="button" disabled={creating} onClick={() => setFormAssignee(null)} aria-label="关闭新增任务表单" className="cursor-pointer p-1 text-slate-400 disabled:opacity-40"><X className="h-4 w-4" /></button></div>
              <div className="space-y-3 p-4">
                <label className="block text-xs font-medium text-slate-700">任务内容<textarea autoFocus required maxLength={TEAM_TODO_CONTENT_MAX_LENGTH} rows={6} value={formContent} disabled={creating} onChange={(event) => setFormContent(event.target.value)} placeholder="只写清楚要做什么；负责人无需重复填写" className="field-control mt-1.5 w-full px-3 py-2 text-xs font-normal" /></label>
                <div className="grid gap-3 sm:grid-cols-2"><label className="block text-xs font-medium text-slate-700">日期（可选）<input type="date" value={formDueDate} disabled={creating} onChange={(event) => setFormDueDate(event.target.value)} className="field-control mt-1.5 w-full px-3 py-2 text-xs font-normal" /></label><label className="block text-xs font-medium text-slate-700">关联案件（可选）<select value={formCaseId} disabled={creating} onChange={(event) => setFormCaseId(event.target.value)} className="select-control mt-1.5 w-full px-3 py-2 text-xs font-normal"><option value="">不关联案件</option>{cases.map((item) => <option key={item.id} value={item.id}>{item.name}{item.caseNumber ? `（${item.caseNumber}）` : ''}</option>)}</select></label></div>
                {createError && <p role="alert" className="rounded-md bg-rose-50 p-3 text-xs leading-5 text-rose-700">{createError}</p>}
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50 px-4 py-3"><span className="text-[10px] text-slate-400">连续点击不会重复提交；失败重试复用防重复标识</span><div className="flex gap-2"><button type="button" disabled={creating} onClick={() => setFormAssignee(null)} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-40">取消</button><button type="submit" disabled={creating || !formContent.trim() || !canCreate} className="brand-primary flex items-center gap-1.5 px-4 py-1.5 text-xs text-white cursor-pointer disabled:opacity-50">{creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}{creating ? '提交中…' : createError ? '重试提交' : '创建任务'}</button></div></div>
            </form>
          </div>
        )}

        {selectedTodo && (
          <div className="absolute inset-0 z-10 flex justify-end bg-slate-900/20">
            <aside ref={detailModalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="团队任务详情" className="thin-scroll h-full w-full max-w-xl overflow-y-auto border-l border-slate-200 bg-white shadow-2xl outline-none">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3"><div><h3 className="text-sm font-semibold text-slate-900">任务详情与时间线</h3><p className="mt-0.5 text-[11px] text-slate-500">编号：<span className="font-mono">{selectedTodo.todoId}</span></p></div><button type="button" onClick={() => setSelectedTodoId(null)} aria-label="关闭任务详情" className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button></div>
              <div className="space-y-4 p-4">
                <section className="rounded-lg border border-slate-200 bg-slate-50 p-4"><div className="flex items-center justify-between gap-2"><span className="rounded bg-slate-200 px-2 py-0.5 text-[10px] text-slate-700">{getTeamTodoTakeoverBadgeLabel(selectedTodo, localConflictIds)}</span>{busyIds.has(selectedTodo.todoId) && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}</div><p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-slate-900">{selectedTodo.content}</p><dl className="mt-3 grid grid-cols-2 gap-2 text-[11px] text-slate-600"><div><dt className="text-slate-400">负责人</dt><dd className="mt-0.5">{teamTodoMemberName(members, selectedTodo.assignee)}</dd></div><div><dt className="text-slate-400">派活人</dt><dd className="mt-0.5">{teamTodoMemberName(members, selectedTodo.recordedBy)}</dd></div><div><dt className="text-slate-400">日期</dt><dd className="mt-0.5">{selectedTodo.dueAt || '未设置'}</dd></div><div><dt className="text-slate-400">案件</dt><dd className="mt-0.5 break-all">{selectedTodo.caseNameSnapshot || selectedTodo.caseId || '未关联'}</dd></div><div><dt className="text-slate-400">来源</dt><dd className="mt-0.5">{getTeamTodoSourceLabel(selectedTodo)}</dd></div><div><dt className="text-slate-400">最近更新</dt><dd className="mt-0.5">{formatTime(getTeamTodoUpdatedAt(selectedTodo))}</dd></div></dl>
                  {collabStatus && (
                    <p className="mt-2 rounded border border-slate-200 bg-white px-2 py-1 text-[10px] leading-5 text-slate-500">
                      同步核对：{collabStatus.mode === 'remote' ? '中央团队' : '仅本机私有'} · 保护级别 {collabStatus.protectionLevel === 'team_central' ? '中央团队（需核权）' : collabStatus.protectionLevel === 'local_private' ? '本机私有' : '未知'} · 状态 {collabStatus.accessState === 'verified' ? '已验证' : collabStatus.accessState === 'degraded' ? '降级/待核实' : collabStatus.accessState === 'local_only' ? '仅本机' : '待验证'} · 授权至 {collabStatus.effectiveAuthorizationUntil ? new Date(collabStatus.effectiveAuthorizationUntil).toLocaleString('zh-CN') : '未知'} · 同步截至 {collabStatus.watermarkThrough !== undefined ? `H=${collabStatus.watermarkThrough}` : '未知'} · 案件映射 {collabStatus.caseMappings?.length ?? 0} 条 · 逐条回执 {collabStatus.receipts?.length ?? 0} 条 · 设备版本 {collabStatus.deviceVersionConfirmed ? '已确认' : '未知'}
                    </p>
                  )}
                </section>
                {localConflictIds.has(selectedTodo.todoId) && <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">状态待核对：本次操作未覆盖现有内容，请刷新后依据最新时间线重试。</p>}
                {actionErrors[selectedTodo.todoId] && <div role="alert" className="rounded-md bg-rose-50 p-3 text-xs leading-5 text-rose-700"><p>{actionErrors[selectedTodo.todoId]}</p>{failedActions[selectedTodo.todoId] && !hasTeamTodoConflict(selectedTodo, localConflictIds) && <button type="button" disabled={busyIds.has(selectedTodo.todoId) || !canCreate} onClick={() => { const failed = failedActions[selectedTodo.todoId]; void runEvent(selectedTodo, failed.draft, failed.actionKey); }} className="mt-2 font-medium underline cursor-pointer">重试原操作</button>}</div>}

                <section className="rounded-lg border border-slate-200 p-3"><h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-800"><MessageSquare className="h-3.5 w-3.5 text-[#a61e3c]" />回复</h4><textarea rows={3} maxLength={TEAM_TODO_CONTENT_MAX_LENGTH} value={comment} disabled={!canCreate || hasTeamTodoConflict(selectedTodo, localConflictIds)} onChange={(event) => setComment(event.target.value)} placeholder="补充进展或说明；回复不会改变完成状态" className="field-control mt-2 w-full px-3 py-2 text-xs" /><div className="mt-2 flex justify-end"><button type="button" disabled={!comment.trim() || busyIds.has(selectedTodo.todoId) || !canWriteTeamTodoEvent(overview, selectedTodo, currentRecorder, localConflictIds)} onClick={() => void runEvent(selectedTodo, { type: 'comment', content: comment.trim() }).then((ok) => { if (ok) setComment(''); })} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-40">提交回复</button></div></section>

                <section className="rounded-lg border border-slate-200 p-3"><h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-800"><ArrowRightLeft className="h-3.5 w-3.5 text-[#a61e3c]" />改派负责人</h4><div className="mt-2 flex gap-2"><select aria-label="改派负责人" disabled={!canCreate || hasTeamTodoConflict(selectedTodo, localConflictIds)} value={reassignee} onChange={(event) => setReassignee(event.target.value)} className="select-control min-w-0 flex-1 px-2 py-2 text-xs">{!members.some((member) => member.personKey === reassignee) && reassignee && <option value={reassignee}>{teamTodoMemberName(members, reassignee)}</option>}{members.map((member) => <option key={member.personKey} value={member.personKey}>{teamTodoMemberName(members, member.personKey)}</option>)}</select><button type="button" disabled={!reassignee || reassignee === selectedTodo.assignee || busyIds.has(selectedTodo.todoId) || !canCreate || hasTeamTodoConflict(selectedTodo, localConflictIds)} onClick={() => void runEvent(selectedTodo, { type: 'reassigned', assigneePersonKey: reassignee })} className="btn-secondary shrink-0 px-3 py-1.5 text-xs cursor-pointer disabled:opacity-40">确认改派</button></div></section>

                {selectedTodo.active && selectedTodo.status === 'pending' && getTeamTodoTakeoverState(selectedTodo) !== 'accepted' && (
                  <section className="rounded-lg border border-slate-200 p-3 text-xs">
                    {canAcceptTeamTodo(selectedTodo, currentRecorder, localConflictIds) ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="font-semibold text-slate-800">接手确认</h4>
                          <p className="mt-0.5 text-[11px] text-slate-500">你是当前负责人；确认接手只确认收到任务，不办结，改派后需重新确认。</p>
                        </div>
                        <button type="button" disabled={busyIds.has(selectedTodo.todoId) || !canCreate} onClick={() => void runEvent(selectedTodo, { type: 'accepted' })} className="btn-secondary shrink-0 px-3 py-1.5 text-xs cursor-pointer disabled:opacity-40">确认接手</button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">等待 {teamTodoMemberName(members, selectedTodo.assignee)} 接手，可改派给其他负责人。</p>
                    )}
                  </section>
                )}

                <div className="flex justify-end">{selectedTodo.status === 'completed' || selectedTodo.status === 'cancelled' ? <button type="button" disabled={busyIds.has(selectedTodo.todoId) || !canCreate || hasTeamTodoConflict(selectedTodo, localConflictIds)} onClick={() => void runEvent(selectedTodo, { type: 'reopened' })} className="btn-secondary flex items-center gap-1.5 px-3 py-2 text-xs cursor-pointer disabled:opacity-40"><RotateCcw className="h-3.5 w-3.5" />恢复到当前任务</button> : <button type="button" disabled={busyIds.has(selectedTodo.todoId) || !canCreate || hasTeamTodoConflict(selectedTodo, localConflictIds)} onClick={() => void handleComplete(selectedTodo)} className="brand-primary flex items-center gap-1.5 px-3 py-2 text-xs text-white cursor-pointer disabled:opacity-40"><Check className="h-3.5 w-3.5" />{getTeamTodoCompleteActionLabel(selectedTodo, currentRecorder)}</button>}</div>

                <section><h4 className="text-xs font-semibold text-slate-800">时间线</h4><div className="mt-3 space-y-0">{selectedTodo.events.map((event, index) => <div key={event.eventId || `${event.createdAt}-${index}`} className="relative border-l border-slate-200 pb-4 pl-4 last:pb-0"><span className="absolute -left-[3px] top-1 h-1.5 w-1.5 rounded-full bg-slate-400" /><div className="flex flex-wrap items-center justify-between gap-2 text-[11px]"><span className="font-medium text-slate-700">{getTeamTodoEventLabel(event)}</span><time className="font-mono text-[10px] text-slate-400">{formatTime(event.createdAt)}</time></div><p className="mt-1 text-[10px] text-slate-500">{teamTodoMemberName(members, event.operator)}{event.type === 'reassigned' && event.assigneePersonKey ? ` · 改派给 ${teamTodoMemberName(members, event.assigneePersonKey)}` : ''}</p>{event.content && <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-slate-700">{event.content}</p>}</div>)}{selectedTodo.events.length === 0 && <p className="text-xs text-slate-400">暂无事件明细；创建、回复、完成、恢复和改派记录会显示在这里。</p>}</div></section>
              </div>
            </aside>
          </div>
        )}
      </section>
    </div>
  );
};
