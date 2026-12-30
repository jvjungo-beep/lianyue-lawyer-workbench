import React, { useEffect, useRef, useState } from 'react';
import { CalendarClock, Check, FileText, Loader2, Trash2 } from 'lucide-react';
import type { StandaloneTodoRecord } from '@litigation/shared';
import { api } from '../api';
import {
  runStandaloneTodoActionAndRefresh,
  shouldRefreshStandaloneTodoAfterFailure,
  standaloneTodoActionFailureMessage,
  type StandaloneTodoAction
} from '../standaloneTodoActions';

export const StandaloneTodoActions: React.FC<{
  todo: StandaloneTodoRecord;
  onChanged: () => void | Promise<void>;
  onRefresh?: () => void | Promise<void>;
  onOpenDocument?: (todo: StandaloneTodoRecord) => void;
  onNotify?: (message: string) => void;
  onError?: (message: string) => void;
}> = ({ todo, onChanged, onRefresh, onOpenDocument, onNotify, onError }) => {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [eventDate, setEventDate] = useState(todo.eventDate);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const lock = useRef(false);

  useEffect(() => {
    setEventDate(todo.eventDate);
    setConfirmDelete(false);
  }, [todo.id, todo.updatedAt, todo.eventDate]);

  const run = async (action: StandaloneTodoAction, confirmed = false) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const outcome = await runStandaloneTodoActionAndRefresh({ action, todo, eventDate, confirmed }, {
        complete: (id, version) => api.completeStandaloneTodo(id, version),
        reschedule: (id, date, version) => api.rescheduleStandaloneTodo(id, date, version),
        remove: (id, version) => api.deleteStandaloneTodo(id, version)
      }, onChanged);
      setEditing(false);
      setConfirmDelete(false);
      if (outcome.refreshError) {
        onError?.('操作已完成，列表未更新；请重读清单核对，不会自动重发。');
      } else {
        onNotify?.(action === 'complete' ? '未立项待办已完成。' : action === 'reschedule' ? `已延期至 ${eventDate}。` : '已删除未立项提醒；收件箱原件未删除。');
      }
    } catch (error) {
      if (shouldRefreshStandaloneTodoAfterFailure(error)) {
        try { await (onRefresh || onChanged)(); } catch { /* 保留原操作错误与重读入口 */ }
      }
      onError?.(standaloneTodoActionFailureMessage(action, error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const iconButton = 'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45';
  const neutralButton = `${iconButton} border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-[#17243a]`;

  return (
    <div className="space-y-2" data-standalone-todo-actions={todo.id}>
      <div className="flex flex-wrap gap-1">
        <button type="button" title="完成" aria-label={`办结未立项待办：${todo.title}`} disabled={busy} onClick={() => void run('complete')} className={`${iconButton} border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800`}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}</button>
        <button type="button" title="改期" aria-label={`改期未立项待办：${todo.title}`} aria-expanded={editing} disabled={busy} onClick={() => { setEditing((value) => !value); setConfirmDelete(false); }} className={editing ? `${iconButton} border-[#e2bdc8] bg-[#f9edf0] text-[#9f1e3a]` : neutralButton}><CalendarClock className="h-3.5 w-3.5" /></button>
        {onOpenDocument && <button type="button" title="查看原件" aria-label={`查看未立项原件：${todo.title}`} disabled={busy} onClick={() => onOpenDocument(todo)} className={neutralButton}><FileText className="h-3.5 w-3.5" /></button>}
        <button type="button" title="删除（需二次确认）" aria-label={`删除未立项待办：${todo.title}`} aria-pressed={confirmDelete} disabled={busy} onClick={() => { setConfirmDelete(true); setEditing(false); }} className={confirmDelete ? `${iconButton} border-rose-300 bg-rose-50 text-rose-700` : `${iconButton} border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700`}><Trash2 className="h-3.5 w-3.5" /></button>
      </div>
      {editing && <div className="flex gap-1"><input aria-label={`未立项待办新日期：${todo.title}`} type="date" value={eventDate} onChange={(event) => setEventDate(event.target.value)} className="field-control px-1 py-0.5 text-[11px]" /><button type="button" disabled={busy} onClick={() => void run('reschedule')} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">保存日期</button></div>}
      {confirmDelete && <div role="alertdialog" className="rounded border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800"><p>确认删除未立项提醒《{todo.title}》（{todo.eventDate}）？收件箱原件不会删除。</p><div className="mt-1 flex gap-1"><button type="button" disabled={busy} onClick={() => void run('delete', true)} className="rounded bg-rose-700 px-2 py-1 text-white cursor-pointer">确认删除</button><button type="button" disabled={busy} onClick={() => setConfirmDelete(false)} className="btn-secondary px-2 py-1 cursor-pointer">保留</button></div></div>}
    </div>
  );
};
