import { exactTask } from '../caseConversationLoad';
import { markSeen } from '../useTaskRun';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Clock3, ListFilter, Loader2, RefreshCw } from 'lucide-react';
import type { CaseSummary, TaskRunRecord } from '@litigation/shared';
import { api } from '../api';
import type { WorkbenchTaskStore } from '../taskStore';
import { formatNoticeTime } from '../workbenchSessionNotice';
import { formatTaskDateTime, taskStatusLabel } from '../taskDisplay';
import { WorkbenchSessionCard } from './WorkbenchSessionCard';

const BUCKET_LABELS: Record<string, string> = {
  all: '全部记录',
  active: 'AI 工作中',
  unseenDone: '已完成未查看',
  failed: '失败'
};

const SOURCE_LABELS: Record<string, string> = {
  pendingApprovals: '待审批来源'
};

export const TaskCenter: React.FC<{
  cases: CaseSummary[];
  caseId?: string;
  onEnterCase: (id: string) => void;
  onOpenTask?: (task: TaskRunRecord) => void | Promise<void>;
  onBackToWorkbench?: () => void | Promise<void>;
  store: WorkbenchTaskStore;
}> = ({ cases, caseId, onEnterCase, onOpenTask, onBackToWorkbench, store }) => {
  const [bucket, setBucket] = useState('all');
  const storeState = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const read = storeState.readStateByBucket[bucket];
  const isForbidden = read?.phase === 'forbidden' || (!read && storeState.readState.phase === 'forbidden');
  const refreshingRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const loading = (!read || read.phase === 'loading') && !isForbidden;
  const busy = loading || refreshing;
  const visibleTasks = store.getBucketItems(bucket).filter(task => !caseId || task.caseId === caseId);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [expandedTaskSummaryId, setExpandedTaskSummaryId] = useState<string | null>(null);
  const caseMap = useMemo(() => new Map(cases.map((c) => [c.id, c.name])), [cases]);
  const caseIds = useMemo(() => new Set(cases.map((c) => c.id)), [cases]);
  useEffect(() => {
    store.setBucket(bucket);
    void store.refresh(bucket);
    return () => { store.setBucket('active'); };
  }, [store, bucket]);

  const refreshTasks = async (targetBucket = bucket, cursor?: string) => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await store.refresh(targetBucket, cursor);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  };

  const openTask = async (task: TaskRunRecord) => {
    setNotice('');
    setError('');
    if (!exactTask(task)) {
      setError('该旧任务缺少原线程/操作号定位，只能只读查看，不会跳到相邻会话或猜测成果。');
      return;
    }
    if (!caseIds.has(task.caseId)) {
      setError('原案件已移出、无权访问或不存在；任务记录仍只读保留，未跳转到其他案件。');
      return;
    }
    if (onOpenTask) await onOpenTask(task);
    else onEnterCase(task.caseId);
  };

  const cancelTask = async (task: TaskRunRecord) => {
    if (!task.allowedActions?.includes('cancel')) return;
    setNotice('');
    setError('');
    try {
      const result = await api.cancelTask(task.id);
      setNotice(`任务取消：${result.status || '已受理'}${result.message ? ` · ${result.message}` : ''}；已保持原检查点，未自动删除成果。`);
      await store.refresh(bucket);
    } catch (err) {
      setError(`取消任务失败：${err instanceof Error ? err.message : String(err)}；原状态保持不变，请刷新核对。`);
    }
  };

  const errorWithoutData = !isForbidden && read?.phase === 'error' && visibleTasks.length === 0;
  const showEmpty = !isForbidden && !errorWithoutData && !loading && visibleTasks.length === 0;

  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-stone-50 p-5">
      <div className="mx-auto max-w-5xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">任务记录</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">汇总案件内 AI 对话与后台处理的运行记录，支持定位回原会话。</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <select
              value={bucket}
              onChange={e => setBucket(e.target.value)}
              aria-label="筛选任务"
              className="select-control h-8 text-xs text-slate-700"
            >
              <option value="all">全部记录</option><option value="active">AI 工作中</option>
              <option value="unseenDone">已完成未查看</option><option value="failed">失败</option>
            </select>
            <button
              type="button"
              aria-label="刷新任务记录"
              disabled={busy}
              onClick={() => void refreshTasks(bucket)}
              className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />{busy ? '刷新中…' : '刷新'}
            </button>
          </div>
        </div>

        {error && !isForbidden && (
          <p role="alert" className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</p>
        )}
        {notice && !isForbidden && (
          <p role="status" className="mx-4 mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{notice}</p>
        )}

        {isForbidden ? (
          <div className="px-5 py-8">
            <WorkbenchSessionCard busy={refreshing} onRetry={() => void refreshTasks(bucket)} />
          </div>
        ) : errorWithoutData ? (
          <div className="px-5 py-12">
            <div data-testid="task-center-error-card" className="mx-auto max-w-lg rounded-xl border border-rose-200 bg-rose-50/70 p-5 text-center">
              <p className="text-sm font-semibold text-rose-800">读取任务记录失败</p>
              <p className="mt-1.5 text-xs leading-5 text-rose-700">{read?.error || '服务暂时不可用，请稍后重试。'}</p>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void refreshTasks(bucket)}
                className="btn-secondary mt-4 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />重新读取
              </button>
            </div>
          </div>
        ) : (
          <>
            {read?.phase === 'stale' && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-100 bg-amber-50 px-4 py-2.5 text-xs text-amber-900" data-testid="task-center-stale-banner">
                <span className="min-w-0 flex-1">
                  任务状态未更新，以下保留上次成功结果（{formatNoticeTime(read.lastSuccessAt)}）{read.error ? `：${read.error}` : ''}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void refreshTasks(bucket)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />立即刷新
                </button>
              </div>
            )}
            {read?.phase === 'partial' && (
              <p role="status" className="border-b border-amber-100 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
                部分来源暂不可用（{(read.missingSources || []).map(key => SOURCE_LABELS[key] || key).join('、') || '待审批来源'}），已展示其余可用任务记录。
              </p>
            )}
            {storeState.slow && read?.phase !== 'stale' && (
              <p role="status" className="border-b border-amber-100 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">任务状态更新较慢，当前展示已读取结果；可点击右上角「刷新」手动重读。</p>
            )}

            <div className="divide-y divide-slate-100">
              {loading && visibleTasks.length === 0 && (
                <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500" role="status">
                  <Loader2 className="h-4 w-4 animate-spin text-slate-400" />正在读取任务记录…
                </div>
              )}

              {showEmpty && (
                <div className="flex flex-col items-center justify-center px-6 py-14 text-center" data-testid="task-center-empty">
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-50 text-slate-300">
                    {bucket === 'all' ? <Clock3 className="h-5 w-5" /> : <ListFilter className="h-5 w-5" />}
                  </div>
                  {bucket === 'all' ? (
                    <>
                      <p className="mt-3 text-sm font-medium text-slate-700">暂无 AI 任务记录</p>
                      <p className="mt-1.5 max-w-md text-xs leading-5 text-slate-500">
                        在任意案件内使用 AI 办案、待办/日志 AI 助手发起处理后，运行状态、产物与定位会自动汇总于此。
                      </p>
                      {onBackToWorkbench && (
                        <button
                          type="button"
                          onClick={() => void onBackToWorkbench()}
                          className="btn-secondary mt-4 px-3.5 py-1.5 text-xs cursor-pointer"
                        >
                          返回工作台
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="mt-3 text-sm font-medium text-slate-700">当前筛选「{BUCKET_LABELS[bucket] || bucket}」下暂无记录</p>
                      <p className="mt-1.5 text-xs text-slate-500">可切换回全部记录查看其他状态的运行历史。</p>
                      <button
                        type="button"
                        onClick={() => setBucket('all')}
                        className="btn-secondary mt-4 px-3.5 py-1.5 text-xs cursor-pointer"
                      >
                        查看全部记录
                      </button>
                    </>
                  )}
                </div>
              )}

              {visibleTasks.map((task) => {
                const legacy = task.locationState === 'legacy_readonly' || !exactTask(task);
                const caseVisible = caseIds.has(task.caseId);
                const threadId = task.threadId || '未记录';
                return (
                  <div key={task.id} className="px-4 py-3.5">
                    <div className="w-full text-left">
                      <div className="flex items-center justify-between gap-3">
                        {legacy ? (
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800" title={task.title}>{task.title}</span>
                        ) : (
                          <button type="button" onClick={() => void openTask(task)} className="min-w-0 flex-1 cursor-pointer truncate text-left text-xs font-medium text-slate-800" title={task.title}>
                            {task.title}
                          </button>
                        )}
                        <span className={`shrink-0 text-[11px] ${task.status === 'failed' ? 'text-rose-600' : task.status === 'done' ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {taskStatusLabel(task.status, { staleRunning: Boolean(read?.error) })}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-[11px] text-slate-500">
                        {caseMap.get(task.caseId) || task.caseId} · {task.originTab === 'logs' ? '日志' : task.originTab === 'todos' ? '待办' : task.originTab === 'assistant' ? '办案' : (legacy ? '历史/外部通道' : '来源未知')} · {task.modelLabel || '模型未记录'} · 任务 {task.taskId || task.id} · 线程 {threadId}
                      </div>
                      {(() => {
                        const summary = task.errorMessage || task.outputSummary || '';
                        if (!summary) return null;
                        const expandable = summary.length > 80 || summary.includes('\n');
                        const expanded = expandedTaskSummaryId === task.id;
                        return (
                          <div className="mt-1">
                            <div className={`whitespace-pre-wrap break-words text-xs leading-5 text-slate-600 ${expanded ? '' : 'line-clamp-2'}`} title={summary}>{summary}</div>
                            {expandable && (
                              <button
                                type="button"
                                onClick={() => setExpandedTaskSummaryId((current) => current === task.id ? null : task.id)}
                                className="mt-0.5 text-[11px] font-medium text-[#9f1e3a] hover:underline cursor-pointer"
                              >{expanded ? '收起' : '展开全文'}</button>
                            )}
                          </div>
                        );
                      })()}
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-500">
                        <span title={task.createdAt}>创建 {formatTaskDateTime(task.createdAt)}</span>
                        <span>事件序号 {task.eventSeq ?? '未知'}</span>
                        <span title={task.progressUpdatedAt || task.updatedAt}>进度更新 {formatTaskDateTime(task.progressUpdatedAt || task.updatedAt)}</span>
                        {task.approvalId && <span>审批 {task.approvalId}</span>}
                        <span>产物 {task.artifactIds?.length ?? 0} 份{task.artifactIds?.length ? `（${task.artifactIds.slice(0, 3).join('、')}${task.artifactIds.length > 3 ? '…' : ''}）` : ''}</span>
                      </div>
                    </div>
                    {(legacy || (!legacy && !caseVisible) || (!legacy && task.status === 'done' && task.assistantMessageId && task.revision) || task.approvalIds?.length || task.approvalId || (!legacy && task.allowedActions?.includes('cancel')) || (!legacy && exactTask(task))) ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {legacy && <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800">旧任务缺定位，仅只读</span>}
                        {!legacy && !caseVisible && <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800">原案件不可见/已移出</span>}
                        {!legacy && exactTask(task) && (
                          <button
                            type="button"
                            onClick={() => void openTask(task)}
                            className="btn-secondary px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            回到原任务
                          </button>
                        )}
                        {!legacy && task.status === 'done' && task.assistantMessageId && task.revision && (
                          <button type="button" className="btn-secondary px-2 py-1 text-[11px] cursor-pointer" onClick={async () => {
                            try { await markSeen(task); setNotice('已标为查看'); }
                            catch { setError('结果已变化或标记失败，请核实后重试'); }
                          }}>标为已查看</button>
                        )}
                        {!legacy && (task.approvalIds || (task.approvalId ? [task.approvalId] : [])).map(focusApprovalId =>
                          <button
                            key={focusApprovalId}
                            type="button"
                            title={focusApprovalId}
                            onClick={() => window.dispatchEvent(new CustomEvent('litigation:open-approvals', { detail: { focusApprovalId } }))}
                            className="btn-secondary px-2 py-1 text-[11px] cursor-pointer"
                          >查看审批</button>)}
                        {!legacy && task.allowedActions?.includes('cancel') && (
                          <button type="button" onClick={() => void cancelTask(task)} className="btn-secondary px-2.5 py-1 text-[11px] cursor-pointer">取消任务（保留检查点）</button>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {read?.data?.nextCursor && (
                <div className="flex justify-center px-4 py-3">
                  <button
                    type="button"
                    onClick={() => void refreshTasks(bucket, read.data?.nextCursor)}
                    className="btn-secondary px-4 py-1.5 text-xs cursor-pointer"
                  >
                    加载更多
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
