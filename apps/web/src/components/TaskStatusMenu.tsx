import type { CaseSummary, TaskRunRecord } from '@litigation/shared';
import { exactTask } from '../caseConversationLoad';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CircleAlert, Loader2, RefreshCw, X } from 'lucide-react';
import type { WorkbenchTaskStore } from '../taskStore';
import { compactTaskStatus } from '../taskStatusMenuModel';
import { formatNoticeTime, SESSION_EXPIRED_GUIDE } from '../workbenchSessionNotice';
import { formatTaskDateTime, formatTaskElapsedSeconds, taskStatusLabel } from '../taskDisplay';
import { WorkbenchSessionCard } from './WorkbenchSessionCard';

type Bucket = 'active' | 'pendingApprovals' | 'unseenDone' | 'failed';

const BUCKET_LABELS: Record<Bucket, string> = {
  active: 'AI 工作中',
  pendingApprovals: '待确认',
  unseenDone: '已完成未查看',
  failed: '失败'
};

const PANEL_BUCKET_ORDER: Bucket[] = ['active', 'unseenDone', 'failed', 'pendingApprovals'];

export const TaskStatusMenu: React.FC<{
  store: WorkbenchTaskStore;
  onOpenTasks: () => void;
  cases: CaseSummary[];
  onOpenTask?: (task: TaskRunRecord) => Promise<void>;
  onOpenApprovals?: (focusApprovalId?: string) => void;
}> = ({ store, cases, onOpenTask, onOpenTasks, onOpenApprovals }) => {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [panelOpen, setPanelOpen] = useState(false);
  const [sessionPanel, setSessionPanel] = useState(false);
  const [openBucket, setOpenBucket] = useState<Bucket>('active');
  const [refreshing, setRefreshing] = useState(false);
  const refreshLock = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const phase = state.readState.phase;
  const isForbidden = phase === 'forbidden';
  const retryableError = !isForbidden && (phase === 'stale' || phase === 'error');
  const counts = state.counts || state.overview?.counts;
  const compact = counts ? compactTaskStatus(counts) : undefined;

  useEffect(() => {
    if (!isForbidden && sessionPanel) setSessionPanel(false);
  }, [isForbidden, sessionPanel]);

  useEffect(() => {
    if (!panelOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setPanelOpen(false);
        setSessionPanel(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPanelOpen(false);
        setSessionPanel(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [panelOpen]);

  const closePanel = () => {
    setPanelOpen(false);
    setSessionPanel(false);
  };

  const runRefresh = async (bucket?: string, cursor?: string) => {
    if (refreshLock.current) return;
    refreshLock.current = true;
    setRefreshing(true);
    try {
      await store.refresh(bucket, cursor);
      if (store.getState().readState.phase !== 'forbidden') setSessionPanel(false);
    } finally {
      refreshLock.current = false;
      setRefreshing(false);
    }
  };

  const selectBucketInPanel = (bucket: Bucket) => {
    setOpenBucket(bucket);
    void store.refresh(bucket);
  };

  const openBucketFromTrigger = (bucket: Bucket) => {
    if (panelOpen && !sessionPanel && openBucket === bucket) {
      closePanel();
      return;
    }
    setOpenBucket(bucket);
    setSessionPanel(false);
    setPanelOpen(true);
    void store.refresh(bucket);
  };

  const toggleSessionPanel = () => {
    if (panelOpen && sessionPanel) {
      closePanel();
      return;
    }
    setSessionPanel(true);
    setPanelOpen(true);
  };

  const items = sessionPanel ? [] : store.getBucketItems(openBucket);
  const bucketRead = sessionPanel ? undefined : state.readStateByBucket[openBucket];
  const approvals = openBucket === 'pendingApprovals' && !sessionPanel ? (bucketRead?.data?.approvals || []) : [];

  const capsuleTone: Record<'active' | 'unseenDone' | 'failed', string> = {
    active: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100',
    unseenDone: 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
    failed: 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
  };

  const renderCapsule = (bucket: 'active' | 'unseenDone' | 'failed') => {
    const value = counts?.[bucket] ?? 0;
    if (value <= 0) return null;
    return (
      <button
        key={bucket}
        type="button"
        onClick={() => openBucketFromTrigger(bucket)}
        title={`查看${BUCKET_LABELS[bucket]}（点击展开明细与刷新）`}
        aria-label={`${BUCKET_LABELS[bucket]} ${value}`}
        aria-expanded={panelOpen && !sessionPanel && openBucket === bucket}
        className={`inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer ${capsuleTone[bucket]}`}
      >
        {BUCKET_LABELS[bucket]} <span className="tabular-nums">{value}</span>
      </button>
    );
  };

  const slowRefreshGroup = (
    <div className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50/80 py-0.5 pl-2 pr-1 text-[11px] text-amber-800">
      <span className="whitespace-nowrap">更新较慢</span>
      <button
        type="button"
        data-testid="task-status-slow-refresh"
        disabled={refreshing}
        onClick={() => void runRefresh(state.activeBucket)}
        className="inline-flex h-6 items-center gap-1 rounded border border-amber-300 bg-white px-2 text-[11px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />{refreshing ? '刷新中…' : '刷新'}
      </button>
    </div>
  );

  return (
    <div ref={rootRef} className="relative flex shrink-0 items-center gap-1.5" aria-label="AI 工作状态">
      {isForbidden ? (
        <button
          type="button"
          data-testid="task-status-session-trigger"
          onClick={toggleSessionPanel}
          aria-expanded={panelOpen && sessionPanel}
          title={SESSION_EXPIRED_GUIDE}
          className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer"
        >
          <CircleAlert className="h-3.5 w-3.5" />会话已失效 · 查看恢复方法
        </button>
      ) : retryableError ? (
        <div
          data-testid="task-status-retryable"
          title={`${state.readState.error || '任务状态读取失败'}（${formatNoticeTime(state.readState.lastSuccessAt)}）`}
          className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50/70 py-0.5 pl-2 pr-1 text-[11px] text-rose-700"
        >
          <button
            type="button"
            onClick={() => openBucketFromTrigger(openBucket)}
            aria-expanded={panelOpen && !sessionPanel}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded px-0.5 py-0.5 hover:underline cursor-pointer"
          >
            <CircleAlert className="h-3 w-3" />状态未更新
          </button>
          <button
            type="button"
            data-testid="task-status-refresh-button"
            disabled={refreshing}
            onClick={() => void runRefresh(state.activeBucket)}
            className="inline-flex h-6 items-center gap-1 rounded border border-rose-300 bg-white px-2 text-[11px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />{refreshing ? '刷新中…' : '刷新'}
          </button>
        </div>
      ) : !counts ? (
        <>
          <span role="status" className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[11px] text-slate-500">
            <Loader2 className="h-3 w-3 animate-spin text-slate-400" />同步状态…
          </span>
          {state.slow && slowRefreshGroup}
        </>
      ) : (
        <>
          {compact?.idle ? (
            <button
              type="button"
              data-testid="task-status-idle"
              onClick={() => openBucketFromTrigger(openBucket)}
              aria-expanded={panelOpen && !sessionPanel}
              title="AI 当前空闲，点击展开 4 类状态计数与手动刷新"
              className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200/80 bg-slate-50/70 px-2 text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/80" aria-hidden="true" />AI 空闲
            </button>
          ) : (
            <>
              {renderCapsule('active')}
              {renderCapsule('unseenDone')}
              {renderCapsule('failed')}
              {!counts.active && !counts.unseenDone && !counts.failed && (
                <button
                  type="button"
                  onClick={() => openBucketFromTrigger('pendingApprovals')}
                  aria-expanded={panelOpen && !sessionPanel}
                  className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200/80 bg-slate-50/70 px-2 text-[11px] text-slate-600 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
                >
                  AI 状态
                </button>
              )}
            </>
          )}
          {state.slow && slowRefreshGroup}
          {phase === 'loading' && <Loader2 className="h-3 w-3 animate-spin text-slate-400" aria-label="正在更新" />}
        </>
      )}

      {panelOpen && (
        <div
          role="region"
          aria-label={sessionPanel ? '工作台会话恢复指引' : 'AI 工作状态详情'}
          className="absolute left-0 top-9 z-50 max-h-[72vh] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 text-xs shadow-xl"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-800">{sessionPanel ? '工作台会话恢复' : 'AI 工作状态'}</span>
            <div className="flex items-center gap-1.5">
              {!sessionPanel && (
                <button
                  type="button"
                  onClick={() => void runRefresh(openBucket)}
                  disabled={refreshing}
                  className="btn-secondary inline-flex h-7 items-center gap-1 px-2 text-[11px] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />{refreshing ? '刷新中…' : '刷新'}
                </button>
              )}
              <button
                type="button"
                aria-label="关闭状态面板"
                onClick={closePanel}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {sessionPanel ? (
            <div className="space-y-2.5">
              <WorkbenchSessionCard compact busy={refreshing} onRetry={() => void runRefresh(state.activeBucket)} />
              <p className="text-[11px] leading-5 text-slate-500">会话恢复前已暂停后台自动轮询；点击上方「重新检测」仅发起一次手动检测。</p>
              <button
                type="button"
                onClick={() => { closePanel(); onOpenTasks(); }}
                className="btn-secondary inline-flex items-center px-3 py-1.5 text-xs cursor-pointer"
              >
                打开任务记录
              </button>
            </div>
          ) : (
            <>
              <div className="mb-2.5 grid grid-cols-2 gap-1.5">
                {PANEL_BUCKET_ORDER.map(bucket => {
                  const selected = openBucket === bucket;
                  return (
                    <button
                      key={bucket}
                      type="button"
                      onClick={() => selectBucketInPanel(bucket)}
                      aria-pressed={selected}
                      className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 text-[11px] cursor-pointer ${
                        selected
                          ? 'border-[#d99aad] bg-[#fdf4f6] font-medium text-[#9f1e3a]'
                          : 'border-slate-200 bg-slate-50/60 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      <span>{BUCKET_LABELS[bucket]}</span>
                      <span className="tabular-nums font-semibold">{counts?.[bucket] ?? '—'}</span>
                    </button>
                  );
                })}
              </div>

              {bucketRead?.error && bucketRead.phase !== 'forbidden' && (
                <div role="status" className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                  <span className="min-w-0 flex-1">{bucketRead.phase === 'stale' ? '列表未更新，保留上次结果' : '列表读取失败'} · {bucketRead.error}</span>
                  <button
                    type="button"
                    onClick={() => void runRefresh(openBucket)}
                    disabled={refreshing}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-white px-2 py-1 font-medium text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />重新读取
                  </button>
                </div>
              )}
              {bucketRead?.phase === 'forbidden' && (
                <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-5 text-amber-900">
                  {SESSION_EXPIRED_GUIDE}
                </p>
              )}
              {bucketRead?.phase === 'loading' && (
                <p role="status" className="flex items-center gap-1.5 px-1 py-2 text-[11px] text-slate-500">
                  <Loader2 className="h-3 w-3 animate-spin" />正在读取…
                </p>
              )}

              {bucketRead?.phase !== 'forbidden' && (
                <>
                  {openBucket === 'pendingApprovals' && approvals.length > 0 && (
                    <div className="mb-1.5 space-y-1">
                      {approvals.map((approval) => (
                        <button
                          key={approval.approvalId}
                          type="button"
                          onClick={() => { closePanel(); onOpenApprovals?.(approval.approvalId); }}
                          className="block w-full truncate rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-left text-[11px] text-rose-800 hover:bg-rose-100 cursor-pointer"
                        >
                          {approval.summary} · {approval.approvalId}
                        </button>
                      ))}
                    </div>
                  )}
                  {openBucket !== 'pendingApprovals' && items.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => {
                        if (onOpenTask && exactTask(task)) void onOpenTask(task);
                        else onOpenTasks();
                        closePanel();
                      }}
                      className="mb-1 block w-full truncate rounded-md px-2 py-1.5 text-left text-[11px] text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <span className="block truncate">{cases.find(c => c.id === task.caseId)?.name || task.caseId} · {task.title}</span>
                      <span className="block truncate text-slate-500">
                        {task.originTab === 'logs' ? '日志' : task.originTab === 'todos' ? '待办' : task.originTab === 'assistant' ? '办案' : '旧任务只读'}
                        {' · '}{taskStatusLabel(task.status, { staleRunning: Boolean(bucketRead?.error) })}
                        {' · '}{(() => { const elapsed = formatTaskElapsedSeconds(task.createdAt, task.completedAt || bucketRead?.lastSuccessAt || task.updatedAt); return elapsed === '耗时未知' ? elapsed : `已用 ${elapsed}`; })()}
                        {' · '}{formatTaskDateTime(task.progressUpdatedAt || task.updatedAt)} · {exactTask(task) ? '回到原任务' : '查看记录'}
                      </span>
                    </button>
                  ))}
                  {bucketRead?.data?.nextCursor && (
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={() => void store.refresh(openBucket, bucketRead.data?.nextCursor)}
                      className="btn-secondary mt-1.5 block w-full px-3 py-1.5 text-center text-xs cursor-pointer disabled:opacity-50"
                    >
                      加载更多
                    </button>
                  )}
                  {(bucketRead?.phase === 'ready' || bucketRead?.phase === 'partial') && items.length === 0 && approvals.length === 0 && (
                    <div className="rounded-md bg-slate-50 px-3 py-4 text-center text-[11px] text-slate-400">当前分类暂无事项</div>
                  )}
                </>
              )}

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                <button
                  type="button"
                  onClick={() => { closePanel(); onOpenTasks(); }}
                  className="btn-secondary px-2.5 py-1 text-[11px] cursor-pointer"
                >
                  打开任务记录
                </button>
                {onOpenApprovals && (
                  <button
                    type="button"
                    onClick={() => { closePanel(); onOpenApprovals(); }}
                    className="inline-flex items-center rounded-md border border-[#e7c9d2] bg-[#fdf6f8] px-2.5 py-1 text-[11px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] cursor-pointer"
                  >
                    前往审批中心
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
