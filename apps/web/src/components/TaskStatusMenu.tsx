import React, { useSyncExternalStore, useState } from 'react';
import { CircleAlert, Loader2 } from 'lucide-react';
import type { WorkbenchTaskStore } from '../taskStore';

type Bucket = 'active' | 'pendingApprovals' | 'unseenDone' | 'failed';

const BUCKET_LABELS: Record<Bucket, string> = {
  active: 'AI 工作中',
  pendingApprovals: '待确认',
  unseenDone: '已完成未查看',
  failed: '失败'
};

export const TaskStatusMenu: React.FC<{
  store: WorkbenchTaskStore;
  onOpenTasks: () => void;
  onOpenApprovals?: () => void;
}> = ({ store, onOpenTasks, onOpenApprovals }) => {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [openBucket, setOpenBucket] = useState<Bucket | null>(null);
  const counts = state.counts || state.overview?.counts;
  const stale = state.readState.phase === 'stale' || state.readState.phase === 'error' || state.readState.phase === 'forbidden';
  const visibleBucketCount = counts
    ? [counts.active, counts.pendingApprovals, counts.unseenDone, counts.failed].filter((value) => (value ?? 0) > 0).length
    : 0;
  const open = (bucket: Bucket) => {
    if (openBucket === bucket) { setOpenBucket(null); return; }
    setOpenBucket(bucket);
    store.setBucket(bucket);
    void store.refresh(bucket);
  };
  const items = openBucket ? store.getBucketItems(openBucket) : [];
  const approvals = openBucket === 'pendingApprovals' ? (state.overview?.approvals || []) : [];
  const renderButton = (bucket: Bucket, tone: string) => (
    <button
      type="button"
      onClick={() => open(bucket)}
      className={`rounded px-1.5 py-1 text-[11px] ${tone} cursor-pointer`}
      title={`查看${BUCKET_LABELS[bucket]}列表`}
      aria-label={`${BUCKET_LABELS[bucket]} ${counts?.[bucket] ?? '—'}`}
    >
      {BUCKET_LABELS[bucket]} {counts?.[bucket] ?? '—'}
    </button>
  );
  return (
    <div className="relative flex min-w-0 items-center gap-1" aria-label="AI 工作状态">
      {counts ? (
        <>
          <span className="hidden min-[1400px]:contents">
            {renderButton('active', 'text-amber-700 hover:bg-amber-50')}
            {renderButton('pendingApprovals', 'text-slate-600 hover:bg-slate-50')}
            {renderButton('unseenDone', 'text-emerald-700 hover:bg-emerald-50')}
            {(counts.failed ?? 0) > 0 && renderButton('failed', 'text-rose-600 hover:bg-rose-50')}
          </span>
          <button
            type="button"
            onClick={() => open('active')}
            className="min-[1400px]:hidden rounded px-1.5 py-1 text-[11px] text-amber-700 hover:bg-amber-50 cursor-pointer"
            aria-label="AI 工作状态"
          >
            AI 工作中 {counts.active ?? '—'} · 另有 {Math.max(0, visibleBucketCount - ((counts.active ?? 0) > 0 ? 1 : 0))} 类状态
          </button>
          {openBucket && (
            <div className="absolute left-0 top-8 z-40 w-80 max-w-[80vw] rounded-lg border border-slate-200 bg-white p-2 text-xs shadow-lg">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-semibold text-slate-700">{BUCKET_LABELS[openBucket]}（{counts[openBucket] ?? '—'}）</span>
                <button type="button" onClick={() => setOpenBucket(null)} className="cursor-pointer text-slate-400">关闭</button>
              </div>
              {openBucket === 'pendingApprovals' && approvals.length > 0 && (
                <div className="mb-1.5 space-y-1">
                  {approvals.slice(0, 8).map((approval) => (
                    <button
                      key={approval.approvalId}
                      type="button"
                      onClick={() => { setOpenBucket(null); onOpenApprovals?.(); }}
                      className="block w-full rounded border border-rose-200 bg-rose-50 px-2 py-1 text-left text-[11px] text-rose-800 hover:bg-rose-100 cursor-pointer"
                    >
                      {approval.summary} · {approval.approvalId}
                    </button>
                  ))}
                </div>
              )}
              {items.slice(0, 8).map((task) => (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => { setOpenBucket(null); onOpenTasks(); }}
                  className="block w-full truncate rounded px-2 py-1 text-left text-[11px] text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {task.title} · {task.status}
                </button>
              ))}
              {items.length === 0 && approvals.length === 0 && <div className="px-2 py-1 text-[11px] text-slate-400">暂无事项</div>}
              <div className="mt-1.5 flex justify-end gap-1.5 border-t border-slate-100 pt-1.5">
                {openBucket === 'pendingApprovals' && <button type="button" onClick={() => { setOpenBucket(null); onOpenApprovals?.(); }} className="rounded border border-rose-300 px-2 py-0.5 text-[11px] text-rose-800 cursor-pointer">前往审批中心</button>}
                <button type="button" onClick={() => { setOpenBucket(null); onOpenTasks(); }} className="rounded border border-slate-300 px-2 py-0.5 text-[11px] cursor-pointer">打开任务记录</button>
              </div>
            </div>
          )}
        </>
      ) : <span className="text-[11px] text-slate-400">{state.readState.phase === 'loading' ? '正在读取任务状态' : '尚未读到任务'}</span>}
      {stale && (
        <button type="button" role="alert" onClick={() => void store.refresh(state.activeBucket)} className="flex items-center gap-1 rounded bg-rose-50 px-1.5 py-1 text-[10px] text-rose-700 cursor-pointer" title={state.readState.error}>
          <CircleAlert className="h-3 w-3" />状态未更新{state.readState.lastSuccessAt ? ` · 上次 ${new Date(state.readState.lastSuccessAt).toLocaleTimeString('zh-CN', { hour12: false }) }` : ''}
        </button>
      )}
      {state.readState.phase === 'loading' && <Loader2 className="h-3 w-3 animate-spin text-slate-400" aria-label="正在更新" />}
    </div>
  );
};
