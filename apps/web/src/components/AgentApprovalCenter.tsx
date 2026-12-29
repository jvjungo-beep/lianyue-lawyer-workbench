import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Loader2, ShieldAlert, X } from 'lucide-react';
import type { AgentApprovalItem } from '@litigation/shared';
import { api } from '../api';
import { ApprovalTargetReview } from './ApprovalTargetReview';

import { approvalAction, approvalFocusFromEvent } from '../approvalReview';
import { useWorkAuthor } from '../workAuthor';

function timeLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false });
}

export function AgentApprovalCenter({ activeCaseId }: { activeCaseId?: string }) {
  const author = useWorkAuthor();
  return <Center key={JSON.stringify([author?.id || 'unattributed', activeCaseId])} />;
}

function Center() {
  const [pendingCount, setPendingCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AgentApprovalItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState('');
  const [countError, setCountError] = useState(false);
  const request = useRef(0);
  const countRequest = useRef(0);
  const [focusedId, setFocusedId] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const mounted = useRef(true);

  const refreshCount = useCallback(async () => {
    const seq = ++countRequest.current;
    try {
      const data = await api.listAgentApprovals('pending');
      if (mounted.current && seq === countRequest.current) { setPendingCount(data.pendingCount); setCountError(false); }
    } catch {
      if (mounted.current && seq === countRequest.current) setCountError(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refreshCount();
    const openHandler = (e: Event) => {
      setFocusedId(approvalFocusFromEvent(e) || '');
      setTab('pending');
      setOpen(true);
      void load('pending');
    };
    window.addEventListener('litigation:open-approvals', openHandler);
    const timer = window.setInterval(() => void refreshCount(), 20000);
    return () => {
      mounted.current = false;
      window.removeEventListener('litigation:open-approvals', openHandler);
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshCount]);

  const load = useCallback(async (nextTab: 'pending' | 'history') => {
    const seq = ++request.current;
    setLoading(true);
    setReadError('');
    setItems([]);
    try {
      if (nextTab === 'pending') {
        const data = await api.listAgentApprovals('pending');
        if (seq !== request.current) return;
        setItems(data.approvals);
        setCountError(false);
        setPendingCount(data.pendingCount);
      } else {
        const [approved, rejected, expired] = await Promise.all([
          api.listAgentApprovals('approved'),
          api.listAgentApprovals('rejected'),
          api.listAgentApprovals('expired')
        ]);
        if (seq !== request.current) return;
        setItems([...approved.approvals, ...rejected.approvals, ...expired.approvals]
          .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50));
      }
    } catch (err) {
      if (seq === request.current) setReadError(`读取审批列表失败。${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }, []);

  const openCenter = useCallback(() => {
    setFocusedId('');
    setOpen(true);
    setTab('pending');
    void load('pending');
  }, [load]);

  useEffect(() => {
    if (!open || !focusedId || loading) return;
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-approval-id="${CSS.escape(focusedId)}"]`);
      target?.scrollIntoView({ block: 'center' });
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, focusedId, items, loading]);

  const visible = focusedId && tab === 'pending' ? items.filter(item => item.id === focusedId) : items;

  return (
    <>
      <button
        type="button"
        onClick={openCenter}
        title={pendingCount > 0 ? `${pendingCount} 条 agent 高危操作待审批` : 'Agent 高危操作审批中心'}
        className={`topbar-glass relative flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs cursor-pointer ${pendingCount > 0 ? 'text-[#9f1e3a]' : ''}`}
      >
        <Bell className={`h-3.5 w-3.5 ${pendingCount > 0 ? 'text-[#a61e3c]' : 'text-slate-400'}`} />
        <span className="hidden md:inline">审批</span>
        {countError ? <span title="审批计数读取失败">—</span> : pendingCount > 0 && (
          <span className="rounded-full bg-[#a61e3c] px-1.5 py-0.5 text-[10px] font-semibold text-white">{pendingCount}</span>
        )}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4" role="dialog" aria-label="Agent 高危操作审批中心">
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[#a61e3c]" />
                <h3 className="text-sm font-semibold text-slate-900">Agent 高危操作审批中心</h3>
              </div>
              <button type="button" aria-label="关闭审批中心" onClick={() => setOpen(false)} className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2 text-xs">
              <button type="button" onClick={() => { setFocusedId(''); setTab('pending'); void load('pending'); }} className={`rounded px-3 py-1.5 cursor-pointer ${tab === 'pending' ? 'bg-[#fdf4f6] font-medium text-[#9f1e3a]' : 'text-slate-500'}`}>
                待审批（{countError ? '—' : pendingCount}）
              </button>
              <button type="button" onClick={() => { setFocusedId(''); setTab('history'); void load('history'); }} className={`rounded px-3 py-1.5 cursor-pointer ${tab === 'history' ? 'bg-[#fdf4f6] font-medium text-[#9f1e3a]' : 'text-slate-500'}`}>
                已处理
              </button>
              <span className="ml-auto text-[11px] text-slate-400">请先核对全部对象和影响，再决定是否执行</span>
            </div>

            {notice && <p role="status" className="border-b border-slate-100 px-4 py-2 text-xs text-slate-600">{notice}</p>}

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {loading ? (
                <p className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />正在读取…</p>
              ) : readError ? (
                <p role="alert">{readError} <button type="button" onClick={() => void load(tab)}>重新读取</button></p>
              ) : visible.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">{tab === 'pending' ? focusedId ? '该审批已处理或不可见' : '没有待审批的高危操作' : '暂无已处理记录'}</p>
              ) : (
                <ul className="space-y-3">
                  {visible.map((item) => (
                    <li key={item.id} data-approval-id={item.id} tabIndex={-1} className={`rounded-lg border p-3 outline-none ${focusedId === item.id ? 'border-[#a61e3c] ring-2 ring-[#f2ccd6]' : 'border-slate-200'}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-semibold text-slate-900">{approvalAction(item.tool)}</span>
                          <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] ${item.risk === 'critical' ? 'bg-rose-100 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{item.risk}</span>
                          <span className="ml-2 text-[11px] text-slate-400">{item.id}</span>
                        </div>
                        <span className="text-[11px] text-slate-400">{timeLabel(item.created_at)}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">来源 {item.session_kind} · {item.summary}</div>
                      {item.error && <p className="mt-1 text-[11px] text-rose-600">{item.error}</p>}
                      {item.status === 'pending' && (
                        <div className="mt-2.5">
                          <ApprovalTargetReview approvalId={item.id} onDecided={async (message) => {
                            setNotice(message);
                            await load(tab);
                            await refreshCount();
                          }} />
                        </div>
                      )}
                      {item.status !== 'pending' && (
                        <p className="mt-2 text-[11px] text-slate-400">
                          {item.status === 'approved' ? (item.executionState === 'committed' ? '已批准并执行' : '已批准，执行结果待核实') : item.status === 'rejected' ? '已拒绝' : '已过期'}
                          {item.decided_at ? ` · ${timeLabel(item.decided_at)}` : ''}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
