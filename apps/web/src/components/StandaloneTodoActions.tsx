import React, { useRef, useState } from 'react';
import { CalendarClock, Check, FileText, Loader2, Trash2 } from 'lucide-react';
import type { StandaloneTodoRecord } from '@litigation/shared';
import { api } from '../api';
import { runStandaloneTodoAction } from '../standaloneTodoActions';

export const StandaloneTodoActions: React.FC<{
  todo: StandaloneTodoRecord;
  onChanged: () => void | Promise<void>;
  onOpenDocument?: (todo: StandaloneTodoRecord) => void;
  onError?: (message: string) => void;
}> = ({ todo, onChanged, onOpenDocument, onError }) => {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [eventDate, setEventDate] = useState(todo.eventDate);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const lock = useRef(false);
  const run = async (action: 'complete' | 'reschedule' | 'delete', confirmed = false) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await runStandaloneTodoAction({ action, todo, eventDate, confirmed }, {
        complete: (id, version) => api.completeStandaloneTodo(id, version),
        reschedule: (id, date, version) => api.rescheduleStandaloneTodo(id, date, version),
        remove: (id, version) => api.deleteStandaloneTodo(id, version)
      });
      setEditing(false);
      setConfirmDelete(false);
      await onChanged();
    } catch (error) {
      onError?.(error instanceof Error ? `${error.message}；请重读原事项后核对，不会自动重发` : String(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2" data-standalone-todo-actions={todo.id}>
      <div className="flex flex-wrap gap-1">
        <button type="button" aria-label={`办结未立项待办：${todo.title}`} disabled={busy} onClick={() => void run('complete')} className="rounded border border-emerald-200 bg-emerald-50 p-1.5 text-emerald-700 cursor-pointer disabled:opacity-45">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}</button>
        <button type="button" aria-label={`改期未立项待办：${todo.title}`} disabled={busy} onClick={() => { setEditing((value) => !value); setConfirmDelete(false); }} className="rounded border border-slate-200 bg-white p-1.5 text-slate-600 cursor-pointer disabled:opacity-45"><CalendarClock className="h-3.5 w-3.5" /></button>
        {onOpenDocument && <button type="button" aria-label={`查看未立项原件：${todo.title}`} disabled={busy} onClick={() => onOpenDocument(todo)} className="rounded border border-slate-200 bg-white p-1.5 text-slate-600 cursor-pointer disabled:opacity-45"><FileText className="h-3.5 w-3.5" /></button>}
        <button type="button" aria-label={`删除未立项待办：${todo.title}`} disabled={busy} onClick={() => { setConfirmDelete(true); setEditing(false); }} className="rounded border border-rose-200 bg-white p-1.5 text-rose-600 cursor-pointer disabled:opacity-45"><Trash2 className="h-3.5 w-3.5" /></button>
      </div>
      {editing && <div className="flex gap-1"><input aria-label={`未立项待办新日期：${todo.title}`} type="date" value={eventDate} onChange={(event) => setEventDate(event.target.value)} className="field-control px-1 py-0.5 text-[11px]" /><button type="button" disabled={busy} onClick={() => void run('reschedule')} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">保存日期</button></div>}
      {confirmDelete && <div role="alertdialog" className="rounded border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800"><p>确认删除未立项提醒《{todo.title}》（{todo.eventDate}）？收件箱原件不会删除。</p><div className="mt-1 flex gap-1"><button type="button" disabled={busy} onClick={() => void run('delete', true)} className="rounded bg-rose-700 px-2 py-1 text-white cursor-pointer">确认删除</button><button type="button" disabled={busy} onClick={() => setConfirmDelete(false)} className="btn-secondary px-2 py-1 cursor-pointer">保留</button></div></div>}
    </div>
  );
};
