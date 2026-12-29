import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Check, Loader2, ShieldAlert, X, XCircle } from 'lucide-react';
import type { AgentApprovalItem } from '@litigation/shared';
import { api } from '../api';
import { ApprovalTargetReview } from './ApprovalTargetReview';
import { approvalFocusFromEvent } from '../approvalReview';

const TOOL_LABELS: Record<string, string> = {
  dismiss_case: '移出平台（只删登记与索引）',
  bulk_dismiss_cases: '批量移出平台（只删登记与索引）',
  delete_case: '删除案件登记',
  delete_document: '删除案卷文件',
  delete_deadline: '删除待办节点'
};

function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] || tool;
}

function prettyArgs(argsJson: string): string {
  try {
    return JSON.stringify(JSON.parse(argsJson), null, 2);
  } catch {
    return argsJson;
  }
}

function timeLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false });
}

export function AgentApprovalCenter() {
  const [pendingCount, setPendingCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AgentApprovalItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const [focusApprovalId, setFocusApprovalId] = useState<string>();
  const mounted = useRef(true);

  const refreshCount = useCallback(async () => {
    try {
      const data = await api.listAgentApprovals('pending');
      if (mounted.current) setPendingCount(data.pendingCount);
    } catch {
      // 计数失败不打断页面；打开审批中心时会再读一次。
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refreshCount();
    const openHandler = (event: Event) => {
      setFocusApprovalId(approvalFocusFromEvent(event));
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
    setLoading(true);
    try {
      if (nextTab === 'pending') {
        const data = await api.listAgentApprovals('pending');
        setItems(data.approvals);
        setPendingCount(data.pendingCount);
      } else {
        const [approved, rejected, expired] = await Promise.all([
          api.listAgentApprovals('approved'),
          api.listAgentApprovals('rejected'),
          api.listAgentApprovals('expired')
        ]);
        setItems([...approved.approvals, ...rejected.approvals, ...expired.approvals]
          .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50));
      }
    } catch (err) {
      setNotice(`读取审批列表失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  const openCenter = useCallback(() => {
    setFocusApprovalId(undefined);
    setOpen(true);
    setTab('pending');
    void load('pending');
  }, [load]);

  useEffect(() => {
    if (!open || !focusApprovalId || loading) return;
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-approval-id="${CSS.escape(focusApprovalId)}"]`);
      target?.scrollIntoView({ block: 'center' });
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, focusApprovalId, items, loading]);

  const decide = useCallback(async (item: AgentApprovalItem) => {
    if (busyId) return;
    setBusyId(item.id);
    setNotice('');
    try {
      await api.rejectAgentApproval(item.id);
      setNotice(`已拒绝：${toolLabel(item.tool)}（${item.id}）`);
      await load(tab);
      await refreshCount();
    } catch (err) {
      setNotice(`拒绝失败：${err instanceof Error ? err.message : String(err)}`);
      await load(tab);
    } finally {
      setBusyId(null);
    }
  }, [busyId, load, refreshCount, tab]);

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
        {pendingCount > 0 && (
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
              <button type="button" onClick={() => { setTab('pending'); void load('pending'); }} className={`rounded px-3 py-1.5 cursor-pointer ${tab === 'pending' ? 'bg-[#fdf4f6] font-medium text-[#9f1e3a]' : 'text-slate-500'}`}>
                待审批（{pendingCount}）
              </button>
              <button type="button" onClick={() => { setTab('history'); void load('history'); }} className={`rounded px-3 py-1.5 cursor-pointer ${tab === 'history' ? 'bg-[#fdf4f6] font-medium text-[#9f1e3a]' : 'text-slate-500'}`}>
                已处理
              </button>
              <span className="ml-auto text-[11px] text-slate-400">高危动作由 agent 发起时才需审批；批准即按原参数执行</span>
            </div>

            {notice && <p role="status" className="border-b border-slate-100 px-4 py-2 text-xs text-slate-600">{notice}</p>}

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {loading ? (
                <p className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />正在读取…</p>
              ) : items.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">{tab === 'pending' ? '没有待审批的高危操作' : '暂无已处理记录'}</p>
              ) : (
                <ul className="space-y-3">
                  {items.map((item) => (
                    <li key={item.id} data-approval-id={item.id} tabIndex={-1} className={`rounded-lg border p-3 outline-none ${focusApprovalId === item.id ? 'border-[#a61e3c] ring-2 ring-[#f2ccd6]' : 'border-slate-200'}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-semibold text-slate-900">{toolLabel(item.tool)}</span>
                          <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] ${item.risk === 'critical' ? 'bg-rose-100 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{item.risk}</span>
                          <span className="ml-2 text-[11px] text-slate-400">{item.id}</span>
                        </div>
                        <span className="text-[11px] text-slate-400">{timeLabel(item.created_at)}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">来源：{item.session_kind}{item.session_key ? ` · ${item.session_key}` : ''}</div>
                      <pre className="mt-2 max-h-48 overflow-auto rounded bg-slate-50 p-2 text-[11px] leading-5 text-slate-700 thin-scroll">{prettyArgs(item.args_json)}</pre>
                      {item.error && <p className="mt-1 text-[11px] text-rose-600">{item.error}</p>}
                      {item.status === 'approved' && item.result_json && (
                        <pre className="mt-2 max-h-40 overflow-auto rounded bg-emerald-50 p-2 text-[11px] leading-5 text-emerald-800 thin-scroll">{prettyArgs(item.result_json)}</pre>
                      )}
                      {item.status === 'pending' && (
                        <div className="mt-2.5 flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => void decide(item)}
                            className="btn-secondary flex items-center gap-1 px-3 py-1.5 text-xs cursor-pointer disabled:opacity-40"
                          >
                            <XCircle className="h-3.5 w-3.5" />拒绝
                          </button>
                          <ApprovalTargetReview approvalId={item.id} onDecided={async (message) => {
                            setNotice(message);
                            await load(tab);
                            await refreshCount();
                          }} />
                        </div>
                      )}
                      {item.status !== 'pending' && (
                        <p className="mt-2 text-[11px] text-slate-400">
                          {item.status === 'approved' ? '已批准执行' : item.status === 'rejected' ? '已拒绝' : '已过期'}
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
