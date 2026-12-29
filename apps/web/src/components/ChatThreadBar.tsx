import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Download,
  MoreHorizontal,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import type { ChatThreadRecord } from '@litigation/shared';
import { resolveThreadRename } from '../chatThreadSelection';

interface ChatThreadBarProps {
  title: string;
  subtitle?: string;
  scopeBadge?: string;
  threads: ChatThreadRecord[];
  activeThreadId: string;
  messageCount: number;
  disabled?: boolean;
  onSelectThread: (threadId: string) => void;
  onNewThread: () => void;
  onRenameThread: (threadId: string, title: string) => Promise<void>;
  onClearThread: (threadId: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
  onExportThread?: () => void;
}

function formatShortTime(iso: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export const ChatThreadBar: React.FC<ChatThreadBarProps> = ({
  title,
  subtitle,
  scopeBadge,
  threads,
  activeThreadId,
  messageCount,
  disabled = false,
  onSelectThread,
  onNewThread,
  onRenameThread,
  onClearThread,
  onDeleteThread,
  onExportThread
}) => {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  useEffect(() => { setConfirmAction(null); setHistoryOpen(false); setMenuOpen(false); }, [activeThreadId]);
  const [confirmAction, setConfirmAction] = useState<{ kind: 'clear' | 'delete'; threadId: string } | null>(null);
  const [operationError, setOperationError] = useState('');
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (disabled) {
      setHistoryOpen(false);
      setMenuOpen(false);
      setConfirmAction(null);
      setRenaming(false);
      setRenamingThreadId(null);
      return;
    }
    if (!historyOpen && !menuOpen && !renaming && !confirmAction) return;
    const onDocClick = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setHistoryOpen(false);
        setMenuOpen(false);
        setConfirmAction(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setHistoryOpen(false);
        setMenuOpen(false);
        setConfirmAction(null);
        setRenaming(false);
        setRenamingThreadId(null);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [historyOpen, menuOpen, renaming, confirmAction, disabled]);

  useEffect(() => {
    setRenaming(false);
    setRenamingThreadId(null);
    setConfirmAction(null);
    setOperationError('');
  }, [activeThreadId]);

  const submitRename = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!renamingThreadId || busy || disabled) return;
    setBusy(true);
    setOperationError('');
    try {
      const target = resolveThreadRename(renamingThreadId, renameDraft);
      await onRenameThread(target.threadId, target.title);
      setRenaming(false);
      setRenamingThreadId(null);
      setMenuOpen(false);
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const runConfirmed = async (kind: 'clear' | 'delete') => {
    if (busy || disabled || !confirmAction) return;
    const target = confirmAction;
    setBusy(true);
    setOperationError('');
    try {
      if (kind === 'clear') await onClearThread(target.threadId);
      else await onDeleteThread(target.threadId);
      setConfirmAction(null);
      setMenuOpen(false);
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const rounds = Math.ceil(messageCount / 2);

  return (
    <div
      ref={rootRef}
      className="relative flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#e6eaf0] bg-white px-3.5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-md border border-[#e7c9d2] bg-[#f9edf0] text-[#9f1e3a]">
          <Sparkles className="h-3 w-3" />
        </span>
        {renaming ? (
          <form onSubmit={(e) => void submitRename(e)} className="flex min-w-0 items-center gap-1">
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              aria-label="新对话标题"
              className="field-control h-7 w-48 px-2 text-xs text-slate-800"
            />
            <button
              type="submit"
              disabled={busy || !renameDraft.trim()}
              className="cursor-pointer rounded border border-[#e7c9d2] bg-[#f9edf0] p-1 text-[#9f1e3a] hover:bg-[#f4e1e6] disabled:opacity-40"
              title="保存标题"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setRenaming(false);
                setRenamingThreadId(null);
              }}
              className="cursor-pointer rounded border border-slate-200 p-1 text-slate-500"
              title="取消"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        ) : (
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate text-[13px] font-semibold text-[#17243a]" title={title}>
              {title}
            </span>
            <span className="shrink-0 text-[11px] text-slate-400">
              {subtitle || (rounds > 0 ? `· ${rounds} 轮` : '· 全新上下文')}
            </span>
          </div>
        )}
        {scopeBadge && (
          <span
            data-testid="todos-logs-case-scope-badge"
            className="hidden shrink-0 rounded border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-600 lg:inline-flex"
          >
            {scopeBadge}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => {
            setMenuOpen(false);
            setConfirmAction(null);
            setHistoryOpen((v) => !v);
          }}
          aria-expanded={historyOpen}
          className={`flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap ${
            historyOpen
              ? 'border-slate-400 bg-slate-100 text-slate-900'
              : 'border-[#d7dde7] bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <span>历史 ({threads.length})</span>
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${historyOpen ? 'rotate-180' : ''}`} />
        </button>

        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => {
            setHistoryOpen(false);
            setMenuOpen(false);
            onNewThread();
          }}
          className="flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#e7c9d2] bg-[#fdf2f4] px-2.5 text-xs font-semibold text-[#9f1e3a] hover:bg-[#f9e5ea] disabled:opacity-45 whitespace-nowrap"
          title="开启干净的新对话（自动保留全部历史）"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>新对话</span>
        </button>

        <button
          type="button"
          aria-label="对话操作菜单"
          aria-expanded={menuOpen}
          disabled={disabled || busy}
          onClick={() => {
            setHistoryOpen(false);
            setConfirmAction(null);
            setMenuOpen((v) => !v);
          }}
          className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border ${
            menuOpen
              ? 'border-slate-400 bg-slate-100 text-slate-900'
              : 'border-[#d7dde7] bg-white text-slate-500 hover:bg-slate-50'
          }`}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </div>

      {historyOpen && (
        <div
          role="dialog"
          aria-label="本案历史对话"
          className="absolute right-3.5 top-12 z-40 w-[340px] overflow-hidden rounded-xl border border-[#d5dce6] bg-white shadow-[0_16px_38px_rgba(15,23,42,0.14)]"
        >
          <div className="flex items-center justify-between border-b border-slate-100 bg-[#fafbfc] px-3.5 py-2.5 text-xs">
            <span className="font-semibold text-[#17243a]">本案历史对话（{threads.length}）</span>
            <span className="text-[11px] text-slate-400">仅限当前案件</span>
          </div>
          <div className="max-h-72 overflow-y-auto thin-scroll divide-y divide-slate-100">
            {threads.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                还没有历史对话，发送首条消息即自动保存
              </div>
            ) : (
              threads.map((item) => {
                const isActive = item.id === activeThreadId;
                const itemRounds = Math.ceil(item.messageCount / 2);
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={disabled || busy}
                    onClick={() => {
                      onSelectThread(item.id);
                      setHistoryOpen(false);
                    }}
                    className={`flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-2.5 text-left hover:bg-slate-50 ${
                      isActive ? 'bg-[#f8fafc]' : ''
                    }`}
                  >
                    <span
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                        isActive ? 'bg-[#b42343]' : 'bg-slate-300'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-[#17243a]">{item.title}</span>
                        {isActive && (
                          <span className="shrink-0 rounded bg-[#f9edf0] px-1.5 py-0.5 text-[10px] font-semibold text-[#9f1e3a]">
                            当前
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                        {itemRounds > 0 ? `${itemRounds} 轮` : '空白'} · {formatShortTime(item.lastMessageAt || item.updatedAt)}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 bg-[#fafbfc] px-3.5 py-2 text-[11px] text-slate-500">
            <span>切换对话不丢失任何历史</span>
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => {
                setHistoryOpen(false);
                onNewThread();
              }}
              className="cursor-pointer font-semibold text-[#9f1e3a] hover:underline disabled:opacity-40"
            >
              + 新对话
            </button>
          </div>
        </div>
      )}

      {menuOpen && (
        <div
          role="menu"
          className="absolute right-3.5 top-12 z-40 w-56 rounded-xl border border-[#d5dce6] bg-white p-1.5 shadow-[0_14px_32px_rgba(15,23,42,0.14)]"
        >
          {confirmAction ? (
            <div className="space-y-2 p-2 text-xs">
              <p className="font-medium text-rose-800">
                {confirmAction.kind === 'clear'
                  ? '确认清空本条对话的全部消息？其他历史对话不受影响。'
                  : '确认删除本条对话及其全部消息？删除后不可恢复。'}
              </p>
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAction(null)}
                  className="btn-secondary cursor-pointer px-2.5 py-1 text-[11px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busy || disabled}
                  onClick={() => void runConfirmed(confirmAction.kind)}
                  className="cursor-pointer rounded bg-rose-700 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                >
                  {busy ? '处理中…' : confirmAction.kind === 'clear' ? '确认清空' : '确认删除'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                disabled={disabled || busy || messageCount === 0}
                onClick={() => {
                  setRenameDraft(title);
                  setRenamingThreadId(activeThreadId);
                  setOperationError('');
                  setRenaming(true);
                  setMenuOpen(false);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <span className="flex items-center gap-2"><Pencil className="h-3.5 w-3.5 text-slate-400" />重命名对话</span>
              </button>
              {onExportThread && (
                <button
                  type="button"
                  disabled={disabled || busy || messageCount === 0}
                  onClick={() => {
                    onExportThread();
                    setMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <span className="flex items-center gap-2"><Download className="h-3.5 w-3.5 text-slate-400" />导出对话记录</span>
                  <span className="text-[10.5px] text-slate-400">MD</span>
                </button>
              )}
              <div className="my-1 h-px bg-slate-100" />
              <button
                type="button"
                disabled={disabled || busy || messageCount === 0}
                onClick={() => setConfirmAction({ kind: 'clear', threadId: activeThreadId })}
                className="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs text-rose-700 hover:bg-rose-50 disabled:opacity-40"
              >
                <span className="flex items-center gap-2"><Trash2 className="h-3.5 w-3.5" />清空本条对话</span>
                <span className="text-[10.5px] text-rose-400">需确认</span>
              </button>
              {threads.some((t) => t.id === activeThreadId) && (
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => setConfirmAction({ kind: 'delete', threadId: activeThreadId })}
                  className="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs text-rose-700 hover:bg-rose-50 disabled:opacity-40"
                >
                  <span className="flex items-center gap-2"><Trash2 className="h-3.5 w-3.5" />删除本条对话</span>
                  <span className="text-[10.5px] text-rose-400">需确认</span>
                </button>
              )}
            </>
          )}
        </div>
      )}

      {operationError && (
        <div role="alert" className="absolute right-3.5 top-12 z-50 max-w-sm rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-800 shadow-lg">
          {operationError}
        </div>
      )}
    </div>
  );
};
