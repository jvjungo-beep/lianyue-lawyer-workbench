import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CircleAlert, Loader2, RefreshCw, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { AgentApprovalItem } from '@litigation/shared';
import { api } from '../api';
import { ApprovalTargetReview } from './ApprovalTargetReview';

import { approvalAction, approvalFocusFromEvent } from '../approvalReview';
import { useWorkAuthor } from '../workAuthor';
import { isWorkbenchSessionRequiredError } from '../workbenchSessionNotice';
import { WorkbenchSessionCard } from './WorkbenchSessionCard';

function timeLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false });
}

type CountState = 'ok' | 'session_required' | 'error';
type ApprovalReadError = { kind: 'session_required' | 'error'; message: string } | null;

export function AgentApprovalCenter({ activeCaseId }: { activeCaseId?: string }) {
  const author = useWorkAuthor();
  return <Center key={JSON.stringify([author?.id || 'unattributed', activeCaseId])} />;
}

function Center() {
  const [pendingCount, setPendingCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AgentApprovalItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState<ApprovalReadError>(null);
  const [countState, setCountState] = useState<CountState>('ok');
  const countStateRef = useRef<CountState>('ok');
  const request = useRef(0);
  const countRequest = useRef(0);
  const [focusedId, setFocusedId] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const mounted = useRef(true);

  const updateCountState = (next: CountState) => {
    countStateRef.current = next;
    setCountState(next);
  };

  const refreshCount = useCallback(async () => {
    const seq = ++countRequest.current;
    try {
      const data = await api.listAgentApprovals('pending');
      if (mounted.current && seq === countRequest.current) {
        setPendingCount(data.pendingCount);
        updateCountState('ok');
      }
    } catch (err) {
      if (mounted.current && seq === countRequest.current) {
        updateCountState(isWorkbenchSessionRequiredError(err) ? 'session_required' : 'error');
      }
    }
  }, []);

  const load = useCallback(async (nextTab: 'pending' | 'history') => {
    const seq = ++request.current;
    setLoading(true);
    setReadError(null);
    setItems([]);
    try {
      if (nextTab === 'pending') {
        const data = await api.listAgentApprovals('pending');
        if (seq !== request.current) return;
        setItems(data.approvals);
        setPendingCount(data.pendingCount);
        updateCountState('ok');
      } else {
        const [approved, rejected, expired] = await Promise.all([
          api.listAgentApprovals('approved'),
          api.listAgentApprovals('rejected'),
          api.listAgentApprovals('expired')
        ]);
        if (seq !== request.current) return;
        setItems([...approved.approvals, ...rejected.approvals, ...expired.approvals]
          .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50));
        setPendingCount(approved.pendingCount);
        updateCountState('ok');
      }
    } catch (err) {
      if (seq === request.current) {
        if (isWorkbenchSessionRequiredError(err)) {
          setReadError({ kind: 'session_required', message: '' });
          updateCountState('session_required');
        } else {
          setReadError({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
          if (nextTab === 'pending') updateCountState('error');
        }
      }
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }, []);

  const triggerRef = useRef<HTMLElement | null>(null);
  const dialogPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mounted.current = true;
    void refreshCount();
    const openHandler = (e: Event) => {
      triggerRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setFocusedId(approvalFocusFromEvent(e) || '');
      setTab('pending');
      setOpen(true);
      void load('pending');
    };
    window.addEventListener('litigation:open-approvals', openHandler);
    const timer = window.setInterval(() => {
      // 会话未建立时不再每 20s 重复打失败请求；用户点开弹窗、点重新检测或窗口重新聚焦时单次探测。
      if (countStateRef.current === 'session_required') return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshCount();
    }, 20000);
    const onFocus = () => {
      if (countStateRef.current === 'session_required' || countStateRef.current === 'error') void refreshCount();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      mounted.current = false;
      window.removeEventListener('litigation:open-approvals', openHandler);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [refreshCount, load]);

  const openCenter = useCallback(() => {
    triggerRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFocusedId('');
    setOpen(true);
    setTab('pending');
    void load('pending');
  }, [load]);

  useEffect(() => {
    if (open) return;
    const trigger = triggerRef.current;
    if (trigger?.isConnected) {
      triggerRef.current = null;
      window.setTimeout(() => { if (trigger.isConnected) trigger.focus({ preventScroll: true }); }, 0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      // 内部对象核对框优先自行消费 Escape（取消核对），不连带关闭整个审批中心。
      if (target?.closest?.('[role="alertdialog"][aria-label="核对审批对象"]')) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      if (focusedId && !loading) {
        const target = document.querySelector<HTMLElement>(`[data-approval-id="${CSS.escape(focusedId)}"]`);
        if (target) {
          target.scrollIntoView({ block: 'center' });
          target.focus();
          return;
        }
      }
      const panel = dialogPanelRef.current;
      if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, focusedId, items, loading]);

  const visible = focusedId && tab === 'pending' ? items.filter(item => item.id === focusedId) : items;
  const buttonTone = countState === 'session_required'
    ? 'flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50/80 px-2.5 text-xs text-amber-800 hover:bg-amber-100 cursor-pointer whitespace-nowrap'
    : countState === 'error'
      ? 'flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 text-xs text-rose-700 hover:bg-rose-100 cursor-pointer whitespace-nowrap'
      : pendingCount > 0
        ? 'flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-[#e7c9d2] bg-[#fdf6f8] px-2.5 text-xs text-[#9f1e3a] hover:bg-[#f9edf0] cursor-pointer whitespace-nowrap'
        : 'topbar-glass flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs cursor-pointer whitespace-nowrap';
  const buttonTitle = countState === 'session_required'
    ? '工作台会话已失效，点击查看恢复方法'
    : countState === 'error'
      ? '审批状态读取失败，点击重试'
      : pendingCount > 0
        ? `AI 高危操作审批中心：${pendingCount} 条待审批`
        : 'AI 高危操作审批中心：当前 0 条待审批';

  return (
    <>
      <button
        type="button"
        onClick={openCenter}
        title={buttonTitle}
        className={buttonTone}
      >
        <Bell className={`h-3.5 w-3.5 ${countState === 'session_required' ? 'text-amber-600' : countState === 'error' ? 'text-rose-500' : pendingCount > 0 ? 'text-[#a61e3c]' : 'text-slate-400'}`} />
        <span>审批</span>
        {countState === 'session_required' || countState === 'error' ? (
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-white ${countState === 'session_required' ? 'bg-amber-500' : 'bg-rose-500'}`}
          ><CircleAlert className="h-2.5 w-2.5" strokeWidth={2.6} /></span>
        ) : pendingCount > 0 ? (
          <span className="rounded-full bg-[#b42343] px-1.5 py-0.5 text-[10px] font-semibold text-white">{pendingCount}</span>
        ) : null}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Agent 高危操作审批中心"
          onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}
        >
          <div ref={dialogPanelRef} tabIndex={-1} className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-slate-200 bg-white shadow-2xl outline-none">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[#a61e3c]" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Agent 高危操作审批中心</h3>
                  <p className="mt-0.5 text-[11px] text-slate-500">AI 助手与微信代理申请高危动作时的逐项核对入口</p>
                </div>
              </div>
              <button type="button" aria-label="关闭审批中心" onClick={() => setOpen(false)} className="cursor-pointer rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2 text-xs">
              <button type="button" onClick={() => { setFocusedId(''); setTab('pending'); void load('pending'); }} className={`cursor-pointer rounded-md px-3 py-1.5 ${tab === 'pending' ? 'bg-[#fdf4f6] font-medium text-[#9f1e3a]' : 'text-slate-500 hover:bg-slate-50'}`}>
                待审批（{countState === 'ok' ? pendingCount : '—'}）
              </button>
              <button type="button" onClick={() => { setFocusedId(''); setTab('history'); void load('history'); }} className={`cursor-pointer rounded-md px-3 py-1.5 ${tab === 'history' ? 'bg-[#fdf4f6] font-medium text-[#9f1e3a]' : 'text-slate-500 hover:bg-slate-50'}`}>
                已处理
              </button>
              <span className="ml-auto text-[11px] text-slate-500">请先核对全部对象和影响，再决定是否执行</span>
            </div>

            {notice && <p role="status" className="border-b border-slate-100 bg-emerald-50/50 px-4 py-2 text-xs text-emerald-800">{notice}</p>}

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {loading ? (
                <p className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />正在读取…</p>
              ) : readError?.kind === 'session_required' ? (
                <WorkbenchSessionCard busy={loading} onRetry={() => void load(tab)} />
              ) : readError?.kind === 'error' ? (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800">
                  <p className="font-semibold text-rose-900">读取审批列表失败</p>
                  <p className="mt-1 leading-5">{readError.message || '服务暂时不可用，请稍后重试。'}</p>
                  <button
                    type="button"
                    onClick={() => void load(tab)}
                    className="btn-secondary mt-3 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />重新读取
                  </button>
                </div>
              ) : visible.length === 0 ? (
                tab === 'pending' && !focusedId ? (
                  <div data-testid="approval-empty-pending" className="flex flex-col items-center justify-center px-4 py-12 text-center">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-50 text-slate-300">
                      <ShieldCheck className="h-6 w-6" />
                    </div>
                    <p className="mt-3 text-sm font-medium text-slate-700">当前没有待审批的 AI 高危操作</p>
                    <p className="mt-2 max-w-lg text-xs leading-5 text-slate-500">
                      仅当 AI 助手或微信代理申请删除案卷文件、待办、日志或移出案件等高危操作时，才会在此等待您的确认；您的常规手动操作无需经过此处。
                    </p>
                    <button
                      type="button"
                      onClick={() => { setFocusedId(''); setTab('history'); void load('history'); }}
                      className="btn-secondary mt-5 inline-flex items-center px-3.5 py-1.5 text-xs cursor-pointer"
                    >
                      查看已处理记录
                    </button>
                  </div>
                ) : tab === 'pending' ? (
                  <div className="flex flex-col items-center justify-center py-12 text-center">
                    <p className="text-xs text-slate-500">该审批已处理或不可见</p>
                    <button
                      type="button"
                      onClick={() => setFocusedId('')}
                      className="btn-secondary mt-3 px-3 py-1.5 text-xs cursor-pointer"
                    >
                      查看全部待审批
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center py-12 text-center">
                    <p className="text-xs text-slate-500">暂无已处理的审批记录</p>
                    <button
                      type="button"
                      onClick={() => { setTab('pending'); void load('pending'); }}
                      className="btn-secondary mt-3 px-3 py-1.5 text-xs cursor-pointer"
                    >
                      返回待审批
                    </button>
                  </div>
                )
              ) : (
                <ul className="space-y-3">
                  {visible.map((item) => (
                    <li key={item.id} data-approval-id={item.id} tabIndex={-1} className={`rounded-lg border p-3 outline-none ${focusedId === item.id ? 'border-[#a61e3c] ring-2 ring-[#f2ccd6]' : 'border-slate-200'}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-semibold text-slate-900">{approvalAction(item.tool)}</span>
                          <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] ${item.risk === 'critical' ? 'bg-rose-100 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{item.risk}</span>
                          <span className="ml-2 text-[11px] text-slate-500">{item.id}</span>
                        </div>
                        <span className="text-[11px] text-slate-500">{timeLabel(item.created_at)}</span>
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
                        <p className="mt-2 text-xs leading-5 text-slate-600">
                          {item.status === 'approved' ? (item.executionState === 'committed' ? '已批准并执行' : '已批准，执行结果待核实') : item.status === 'rejected' ? '已拒绝' : '已过期'}
                          {item.decided_at ? <span className="ml-1 text-[11px] text-slate-500">· {timeLabel(item.decided_at)}</span> : null}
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
