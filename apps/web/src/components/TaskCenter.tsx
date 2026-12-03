import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { CaseSummary, TaskRunRecord } from '@litigation/shared';
import { api } from '../api';

const STATUS_LABELS: Record<TaskRunRecord['status'], string> = {
  queued: '排队中', running: '运行中', waiting_approval: '待确认', done: '已完成', failed: '失败', cancelled: '已取消'
};

export const TaskCenter: React.FC<{ cases: CaseSummary[]; caseId?: string; onEnterCase: (id: string) => void }> = ({ cases, caseId, onEnterCase }) => {
  const [tasks, setTasks] = useState<TaskRunRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const caseMap = useMemo(() => new Map(cases.map((c) => [c.id, c.name])), [cases]);
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listTasks(caseId);
      setTasks(res.tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [caseId]);
  return (
    <div className="flex-1 overflow-y-auto thin-scroll bg-stone-50 p-5">
      <div className="max-w-5xl mx-auto rounded-xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <div><h2 className="text-sm font-semibold text-slate-900">任务记录</h2><p className="text-[11px] text-slate-500 mt-0.5">每次运行都保留实际模型、状态和结果摘要</p></div>
          <button type="button" aria-label="刷新任务记录" onClick={() => void load()} disabled={loading} className="p-2 rounded border border-slate-200 cursor-pointer disabled:opacity-50"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
        </div>
        {error && <p role="alert" className="bg-rose-50 px-4 py-3 text-xs text-rose-800">任务记录读取失败：{error}。请刷新重试。</p>}
        <div className="divide-y divide-slate-100">
          {tasks.map((task) => (
            <button key={task.id} onClick={() => onEnterCase(task.caseId)} className="w-full px-4 py-3 text-left hover:bg-stone-50 cursor-pointer">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-slate-800 truncate">{task.title}</span>
                <span className={`text-[11px] shrink-0 ${task.status === 'failed' ? 'text-rose-600' : task.status === 'done' ? 'text-emerald-700' : 'text-amber-700'}`}>{STATUS_LABELS[task.status]}</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1 truncate">{caseMap.get(task.caseId) || task.caseId} · {task.modelLabel || '模型未记录'}</div>
              {(task.outputSummary || task.errorMessage) && <div className="text-[11px] text-slate-400 mt-1 line-clamp-2">{task.errorMessage || task.outputSummary}</div>}
              <div className="text-[10px] text-slate-400 font-mono mt-1">{task.createdAt} · {task.id}</div>
            </button>
          ))}
          {!loading && !error && tasks.length === 0 && <div className="p-12 text-center text-xs text-slate-400">暂无任务记录</div>}
        </div>
      </div>
    </div>
  );
};
