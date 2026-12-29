import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useWorkAuthor } from '../workAuthor';
import { commandDraftOwnerKey } from '../commandDraft';
import { approvalAction, canConfirmApproval, confirmationLabel, type ApprovalReview } from '../approvalReview';

interface Props {
  approvalId: string;
  decidedBy?: string;
  caseId?: string;
  onDecided: (message: string) => void | Promise<void>;
}

/** 全局和内联入口共享本次核对，切换对象或署名后重新读取并领取短效凭证。 */
export function ApprovalTargetReview(props: Props) {
  const author = useWorkAuthor();
  const owner = author?.id || 'unattributed';
  return <Review key={JSON.stringify([owner, props.caseId, props.approvalId, props.decidedBy])}
    {...props} owner={owner} decidedBy={props.decidedBy || author?.name || '律师'} />;
}

function Review({ approvalId, caseId, decidedBy, owner, onDecided }: Props & { owner: string }) {
  const [review, setReview] = useState<ApprovalReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [receipt, setReceipt] = useState('');
  const pending = useRef(false);
  const active = useRef(true);
  const cancel = () => { setReview(null); setReason(''); };
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (!review?.expiresAt) return;
    const timer = window.setTimeout(() => {
      if (!pending.current) { cancel(); setError('核对已过期，请重新核对对象'); }
    }, Math.max(0, Date.parse(review.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [review]);

  async function run(action: 'review' | 'approve' | 'reject') {
    if (pending.current || owner !== commandDraftOwnerKey()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      if (action === 'review') {
        const fresh = await api.getAgentApproval(approvalId);
        if (!active.current || owner !== commandDraftOwnerKey()) return;
        if (fresh.approval.id !== approvalId || (caseId && fresh.targets.some(t => t.caseId && t.caseId !== caseId))) {
          throw new Error('审批对象与当前案件不一致，请回审批中心核查');
        }
        setReview(fresh);
        return;
      }
      if (!review || review.approval.status !== 'pending') return;
      if (action === 'approve') {
        if (!canConfirmApproval(review, approvalId, Date.now())) throw new Error('无法核实全部对象或凭证已过期');
        const result = await api.approveAgentApproval(approvalId, decidedBy, {
          targetDigest: review.targetDigest, confirmationToken: review.confirmationToken!
        });
        if (result.executionState !== 'committed') throw new Error('执行结果待核实，请查看原单');
      } else {
        await api.rejectAgentApproval(approvalId, reason.trim(), decidedBy);
      }
      if (!active.current || owner !== commandDraftOwnerKey()) return;
      cancel();
      const message = (action === 'approve' ? '已执行' : '已拒绝') + ' · ' + approvalAction(review.approval.tool) + '（' + review.targets.length + ' 项）';
      setReceipt(message);
      try { await onDecided(message); } catch { setError('决定已记录，刷新失败，请重新读取'); }
    } catch (cause) {
      cancel();
      setError((action === 'review' ? '核对失败。' : '请重新读取原单核实。') + (cause instanceof Error ? cause.message : String(cause)));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const enabled = !!review && canConfirmApproval(review, approvalId, Date.now());
  return <div className="w-full min-w-0 text-xs">
    {error && <p role="alert" className="mb-2 text-rose-700">{error}</p>}
    {receipt ? <p role="status">{receipt}</p> : !review ?
      <button type="button" disabled={busy} onClick={() => void run('review')} className="btn-secondary px-3 py-1.5">{busy ? '读取中…' : '核对对象'}</button>
      : <section className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-left" role="alertdialog"
        aria-label="核对审批对象" onKeyDown={e => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); cancel(); } }}>
        <strong className="text-amber-950">{approvalAction(review.approval.tool)} · 共 {review.targets.length} 项</strong>
        <p className="mt-1 text-slate-600">{review.approval.session_kind} · {new Date(review.approval.created_at).toLocaleString('zh-CN')}</p>
        <ol className="my-2 list-decimal space-y-1 pl-5 text-slate-800">
          {review.targets.map(t => <li key={t.kind + ':' + t.id} className="break-words rounded border border-amber-200 bg-white p-2">
            <strong>{t.caseName || '未立项'} · {t.title}</strong>
            <div className="mt-1 break-all text-[11px] text-slate-600">{[t.date, t.relPath, t.id, '版本 ' + t.version].filter(Boolean).join(' · ')}</div>
            <div className="mt-1 text-rose-700">{t.impact}</div>
          </li>)}
        </ol>
        {!enabled && <p role="alert" className="my-2 text-rose-700">{review.blockedReason || '无法核实全部对象，不能批准'}</p>}
        {review.approval.status === 'pending' && <input className="w-full rounded border border-slate-300 bg-white px-2 py-1.5"
          aria-label="拒绝原因" placeholder="拒绝原因（选填）" value={reason} maxLength={200} onChange={e => setReason(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} disabled={busy} />}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus disabled={busy} onClick={cancel} className="btn-secondary px-3 py-1.5">取消</button>
          {review.approval.status === 'pending' && <button type="button" disabled={busy} onClick={() => void run('reject')} className="btn-secondary px-3 py-1.5">拒绝</button>}
          {enabled && <button type="button" disabled={busy} onClick={() => void run('approve')}
            className="brand-primary px-3 py-1.5 text-white disabled:opacity-45">{busy ? '处理中…' : confirmationLabel(review)}</button>}
        </div>
      </section>}
  </div>;
}
