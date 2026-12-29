import React, { useState } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { api } from '../api';

export const ApprovalTargetReview: React.FC<{
  approvalId: string;
  decidedBy?: string;
  onDecided: (message: string) => void | Promise<void>;
}> = ({ approvalId, decidedBy = '律师', onDecided }) => {
  const [review, setReview] = useState<Awaited<ReturnType<typeof api.getAgentApproval>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true);
    setError('');
    try { setReview(await api.getAgentApproval(approvalId)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setLoading(false); }
  };
  const approve = async () => {
    if (!review?.canApprove || !review.confirmationToken || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.approveAgentApproval(approvalId, decidedBy, {
        targetDigest: review.targetDigest, confirmationToken: review.confirmationToken
      });
      await onDecided(`已确认并执行：${result.executionState || 'committed'}`);
      setReview(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  if (!review) return <button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-45">{loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '核对对象'}</button>;
  return (
    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3" role="alertdialog" aria-label={`核对审批对象 ${approvalId}`}>
      <div className="flex items-start gap-2 text-xs text-amber-950"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><div>请逐项核对实际对象、数量和影响。取消不会发送决定。</div></div>
      <ul className="mt-2 space-y-1 text-xs text-slate-800">
        {review.targets.map((target) => <li key={`${target.kind}:${target.id}`} className="rounded border border-amber-200 bg-white p-2">
          <strong>{target.caseName || '未立项'} · {target.title}</strong>
          <div className="mt-0.5 text-[11px] text-slate-500">{target.kind} · {target.date || '日期未记录'} · 版本 {target.version}</div>
          {target.relPath && <div className="text-[11px] text-slate-500">{target.relPath}</div>}
          <div className="mt-0.5 text-[11px] text-rose-700">{target.impact}</div>
        </li>)}
      </ul>
      {!review.canApprove && <p role="alert" className="mt-2 text-xs text-rose-700">{review.blockedReason || '无法核实对象，不能批准'}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" autoFocus disabled={busy} onClick={() => setReview(null)} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer">取消</button>
        <button type="button" disabled={!review.canApprove || busy} onClick={() => void approve()} className="brand-primary px-3 py-1.5 text-xs text-white cursor-pointer disabled:opacity-45">{busy ? '正在执行…' : `确认执行 ${review.targets.length} 项`}</button>
      </div>
    </div>
  );
};
