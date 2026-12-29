import { exactTask } from '../caseConversationLoad';
import { markSeen } from '../useTaskRun';
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { RefreshCw } from 'lucide-react';
import type { CaseSummary, TaskRunRecord } from '@litigation/shared';
import { api } from '../api';
import type { WorkbenchTaskStore } from '../taskStore';

const STATUS_LABELS: Record<TaskRunRecord['status'], string> = {
  queued: '排队中', running: '运行中', waiting_approval: '待确认', done: '已完成', failed: '失败', cancelled: '已取消'
};

const ACTION_LABELS: Record<string, string> = {
  cancel: '取消任务',
  approve: '进入审批',
  reject: '进入审批',
  retry: '基于原任务续办',
  view_origin: '回到原任务',
  view_only: '旧任务只读'
};

export const TaskCenter: React.FC<{
  cases: CaseSummary[];
  caseId?: string;
  onEnterCase: (id: string) => void;
  onOpenTask?: (task: TaskRunRecord) => void | Promise<void>;
  store: WorkbenchTaskStore;
}> = ({ cases, caseId, onEnterCase, onOpenTask, store }) => {
  const [bucket, setBucket] = useState('all');
  const storeState = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const read = storeState.readStateByBucket[bucket];
  const loading = !read || read.phase === 'loading';
  const visibleTasks = store.getBucketItems(bucket).filter(task => !caseId || task.caseId === caseId);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const caseMap = useMemo(() => new Map(cases.map((c) => [c.id, c.name])), [cases]);
  const caseIds = useMemo(() => new Set(cases.map((c) => c.id)), [cases]);
  useEffect(() => {
    store.setBucket(bucket);
    void store.refresh(bucket);
    return () => { store.setBucket('active'); };
  }, [store, bucket]);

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

  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-stone-50 p-5">
      <div className="max-w-5xl mx-auto rounded-xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <div><h2 className="text-sm font-semibold text-slate-900">任务记录</h2><p className="text-[11px] text-slate-500 mt-0.5">每次运行保留原线程、审批、成果定位与事件序号；返回按序号补查，不跳相邻会话。</p></div>
          <select value={bucket} onChange={e => setBucket(e.target.value)} aria-label="筛选任务">
            <option value="all">全部记录</option><option value="active">AI 工作中</option>
            <option value="unseenDone">已完成未查看</option><option value="failed">失败</option>
          </select>
          <button type="button" aria-label="刷新任务记录" onClick={() => void store.refresh(bucket)} className="p-2 rounded border border-slate-200 cursor-pointer disabled:opacity-50">立即刷新<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
        </div>
        {error && <p role="alert" className="p-3 text-rose-800">{error}</p>}
        {read?.error && <p role="alert" className="bg-rose-50 px-4 py-3 text-xs text-rose-800">
          任务状态未更新，{read.lastSuccessAt ? '上次成功 ' + new Date(read.lastSuccessAt).toLocaleTimeString('zh-CN', { hour12: false }) : '尚未读到任务'} · {read.error}
        </p>}
        {read?.phase === 'partial' && <p role="status">部分来源不可用 · {read.missingSources?.join('、')}</p>}
        {storeState?.slow && <p role="status" className="bg-amber-50 px-4 py-3 text-xs text-amber-800">任务状态更新较慢，仍保留上次成功结果；可点右上角手动刷新。</p>}
        {notice && <p role="status" className="bg-emerald-50 px-4 py-3 text-xs text-emerald-800">{notice}</p>}
        <div className="divide-y divide-slate-100">
          {visibleTasks.map((task) => {
            const legacy = !exactTask(task);
            const caseVisible = caseIds.has(task.caseId);
            const threadId = task.threadId || '未记录';
            return (
              <div key={task.id} className="px-4 py-3">
                <button type="button" disabled={legacy} onClick={() => void openTask(task)} className="w-full text-left cursor-pointer disabled:cursor-not-allowed disabled:opacity-70">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-medium text-slate-800 truncate">{task.title}</span>
                    <span className={`text-[11px] shrink-0 ${task.status === 'failed' ? 'text-rose-600' : task.status === 'done' ? 'text-emerald-700' : 'text-amber-700'}`}>{read?.error && task.status === 'running' ? '上次为运行中' : STATUS_LABELS[task.status]}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1 truncate">
                    {caseMap.get(task.caseId) || task.caseId} · {task.originTab === 'logs' ? '日志' : task.originTab === 'todos' ? '待办' : task.originTab === 'assistant' ? '办案' : '来源未知'} · {task.modelLabel || '模型未记录'} · 任务 {task.taskId || task.id} · 线程 {threadId}
                  </div>
                  {(task.outputSummary || task.errorMessage) && <div className="text-[11px] text-slate-400 mt-1 line-clamp-2">{task.errorMessage || task.outputSummary}</div>}
                  <div className="text-[10px] text-slate-400 font-mono mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>{task.createdAt}</span>
                    <span>事件序号 {task.eventSeq ?? '未知'}</span>
                    <span>进度更新 {task.progressUpdatedAt || task.updatedAt}</span>
                    {task.approvalId && <span>审批 {task.approvalId}</span>}
                    <span>产物 {task.artifactIds?.length ?? 0} 份{task.artifactIds?.length ? `（${task.artifactIds.slice(0, 3).join('、')}${task.artifactIds.length > 3 ? '…' : ''}）` : ''}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-slate-500">
                    {legacy && <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-800">旧任务缺定位，仅只读</span>}
                    {!legacy && !caseVisible && <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-800">原案件不可见/已移出</span>}
                    {(task.allowedActions || []).map((action) => <span key={action} className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5">{ACTION_LABELS[action] || action}</span>)}
                  </div>
                </button>
                {!legacy && task.status === 'done' && task.assistantMessageId && task.revision && <button className="btn-secondary mt-1.5 px-2 py-1 text-xs" onClick={async () => {
                  try { await markSeen(task); setNotice('已标为查看'); }
                  catch { setError('结果已变化或标记失败，请核实后重试'); }
                }}>标为已查看</button>}
                {!legacy && (task.approvalIds || (task.approvalId ? [task.approvalId] : [])).map(focusApprovalId =>
                  <button key={focusApprovalId} onClick={() => window.dispatchEvent(new CustomEvent('litigation:open-approvals', { detail: { focusApprovalId } }))}
                    className="ml-2 underline text-xs">查看审批 {focusApprovalId}</button>)}
                {!legacy && task.allowedActions?.includes('cancel') && (
                  <button type="button" onClick={() => void cancelTask(task)} className="btn-secondary mt-1.5 px-2 py-1 text-[11px] cursor-pointer">取消任务（保留检查点）</button>
                )}
              </div>
            );
          })}
          {read?.data?.nextCursor && <button className="p-3" onClick={() => void store.refresh(bucket, read.data?.nextCursor)}>加载更多</button>}
          {read?.phase === 'ready' && !error && visibleTasks.length === 0 && <div className="p-12 text-center text-xs text-slate-400">暂无任务记录</div>}
        </div>
      </div>
    </div>
  );
};
