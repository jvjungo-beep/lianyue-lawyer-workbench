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
  onChanged: () => unknown | Promise<unknown>;
  onRefresh?: () => unknown | Promise<unknown>;
  onOpenDocument?: (todo: StandaloneTodoRecord) => void;
  onNotify?: (message: string) => void;
  onError?: (message: string) => void;
  onBusyChange?: (busy: boolean) => void;
}> = ({ todo, onChanged, onRefresh, onOpenDocument, onNotify, onError, onBusyChange }) => {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [eventDate, setEventDate] = useState(todo.eventDate);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refreshBlocked, setRefreshBlocked] = useState(false);
  const lock = useRef(false);

  useEffect(() => {
    setConfirmDelete(false);
    setRefreshBlocked(false);
  }, [todo.id, todo.updatedAt, todo.eventDate]);
  useEffect(() => { setEventDate(todo.eventDate); }, [todo.id]);
  useEffect(() => { if (!editing) setEventDate(todo.eventDate); }, [todo.eventDate, editing]);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => { onBusyChange?.(false); }, [onBusyChange]);

  const refreshList = async () => {
    const result = await (onRefresh || onChanged)();
    if (result === false) throw new Error('列表刷新失败');
  };

  const retryRefresh = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    onError?.('');
    try {
      await refreshList();
      setRefreshBlocked(false);
      onError?.('');
      onNotify?.('已重读清单，请按最新内容核对后再操作。');
    } catch (error) {
      onError?.(`清单重读失败：${error instanceof Error ? error.message : String(error)}；仍冻结重复操作。`);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const run = async (action: StandaloneTodoAction, confirmed = false) => {
    if (lock.current || refreshBlocked) return;
    lock.current = true;
    setBusy(true);
    setConfirmDelete(false);
    onError?.('');
    try {
      const outcome = await runStandaloneTodoActionAndRefresh({ action, todo, eventDate, confirmed }, {
        complete: (id, version) => api.completeStandaloneTodo(id, version),
        reschedule: (id, date, version) => api.rescheduleStandaloneTodo(id, date, version),
        remove: (id, version) => api.deleteStandaloneTodo(id, version)
      }, onChanged);
      setEditing(false);
      if (outcome.refreshError) {
        // 写入已确认成功但列表未刷新：冻结重复操作，避免用旧版本再次提交。
        setRefreshBlocked(true);
        onError?.('操作已在服务端确认完成，但列表刷新失败；已冻结重复操作，请重读清单核对，不会自动重发。');
      } else {
        onNotify?.(action === 'complete' ? '未立项待办已完成。' : action === 'reschedule' ? `已延期至 ${eventDate}。` : '已删除未立项提醒；收件箱原件未删除。');
      }
    } catch (error) {
      let refreshFailed = false;
      if (shouldRefreshStandaloneTodoAfterFailure(error)) {
        try {
          await refreshList();
        } catch {
          refreshFailed = true;
        }
      }
      if (refreshFailed) {
        setRefreshBlocked(true);
        onError?.(`${standaloneTodoActionFailureMessage(action, error)} 列表重读也失败，已冻结操作；请先重读清单核实。`);
      } else {
        onError?.(standaloneTodoActionFailureMessage(action, error));
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const iconButton = 'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45';
  const neutralButton = `${iconButton} border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-[#17243a]`;
  const disabled = busy || refreshBlocked;

  return (
    <div className="space-y-2" data-standalone-todo-actions={todo.id} data-refresh-blocked={refreshBlocked ? 'true' : 'false'}>
      <div className="flex flex-wrap gap-1">
        <button type="button" title="完成" aria-label={`办结未立项待办：${todo.title}`} disabled={disabled} onClick={() => void run('complete')} className={`${iconButton} border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800`}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}</button>
        <button type="button" title="改期" aria-label={`改期未立项待办：${todo.title}`} aria-expanded={editing} disabled={disabled} onClick={() => { setEditing((value) => !value); setConfirmDelete(false); }} className={editing ? `${iconButton} border-[#e2bdc8] bg-[#f9edf0] text-[#9f1e3a]` : neutralButton}><CalendarClock className="h-3.5 w-3.5" /></button>
        {onOpenDocument && <button type="button" title="查看原件" aria-label={`查看未立项原件：${todo.title}`} disabled={disabled} onClick={() => onOpenDocument(todo)} className={neutralButton}><FileText className="h-3.5 w-3.5" /></button>}
        <button type="button" title="删除（需二次确认）" aria-label={`删除未立项待办：${todo.title}`} aria-pressed={confirmDelete} disabled={disabled} onClick={() => { setConfirmDelete(true); setEditing(false); }} className={confirmDelete ? `${iconButton} border-rose-300 bg-rose-50 text-rose-700` : `${iconButton} border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700`}><Trash2 className="h-3.5 w-3.5" /></button>
      </div>
      {refreshBlocked && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
          <span>列表待刷新：已冻结重复操作，请先重读核对。</span>
          <button type="button" disabled={busy} onClick={() => void retryRefresh()} className="rounded border border-amber-300 bg-white px-2 py-0.5 font-medium cursor-pointer disabled:opacity-50">重读清单</button>
        </div>
      )}
      {editing && <div className="flex gap-1"><input aria-label={`未立项待办新日期：${todo.title}`} type="date" value={eventDate} onChange={(event) => setEventDate(event.target.value)} disabled={disabled} className="field-control px-1 py-0.5 text-[11px]" /><button type="button" disabled={disabled} onClick={() => void run('reschedule')} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">保存日期</button></div>}
      {confirmDelete && <div role="alertdialog" className="rounded border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800"><p>确认删除未立项提醒《{todo.title}》（{todo.eventDate}）？收件箱原件不会删除。</p><div className="mt-1 flex gap-1"><button type="button" disabled={disabled} onClick={() => void run('delete', true)} className="rounded bg-rose-700 px-2 py-1 text-white cursor-pointer">确认删除</button><button type="button" disabled={disabled} onClick={() => setConfirmDelete(false)} className="btn-secondary px-2 py-1 cursor-pointer">保留</button></div></div>}
    </div>
  );
};
