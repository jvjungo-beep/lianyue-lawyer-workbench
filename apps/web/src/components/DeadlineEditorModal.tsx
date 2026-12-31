import React, { useEffect, useRef, useState } from 'react';
import { useModalDialog } from '../useModalDialog';
import { Loader2, Save, X } from 'lucide-react';
import type { DeadlineEditInput, DeadlineRecord } from '@litigation/shared';
import { api } from '../api';
import { deadlineActionFailureMessage, shouldRefreshAfterDeadlineFailure } from '../deadlineActions';
import { useProtectedDraft } from '../useProtectedDraft';

interface DeadlineEditorModalProps {
  deadline: DeadlineRecord;
  focusDate?: boolean;
  onClose: () => void;
  onSaved: (deadline: DeadlineRecord) => void;
  onRefresh: () => void;
  onNotify: (message: string) => void;
}

function mutationFailure(error: unknown): { message: string; refresh?: boolean } {
  const refresh = shouldRefreshAfterDeadlineFailure(error);
  return {
    message: deadlineActionFailureMessage('修改', error),
    ...(refresh ? { refresh: true } : {})
  };
}

export function parseRemindBeforeDays(value: string): number[] {
  const parts = value.split(/[、,，\s]+/).filter(Boolean);
  const days = parts.map(Number);
  if (days.some((day) => !Number.isInteger(day) || day <= 0 || day > 365)) {
    throw new Error('提前提醒天数需为 1 至 365 的整数');
  }
  return days;
}

export function buildDeadlineEditPayload(deadline: DeadlineRecord, form: {
  title: string; eventType: string; eventDate: string; eventTime: string; place: string; owner: string;
  notes: string; remindBeforeDays: string; propertySummary: string; preservationCourt: string;
}): DeadlineEditInput {
  const shared = deadline.sourceKind === 'shared';
  return {
    expectedUpdatedAt: deadline.updatedAt,
    title: form.title.trim(), eventType: form.eventType.trim(),
    ...(shared ? {} : { eventDate: form.eventDate, eventTime: form.eventTime || null }),
    place: form.place.trim() || null, owner: form.owner.trim() || null,
    notes: form.notes.trim() || null,
    remindBeforeDays: parseRemindBeforeDays(form.remindBeforeDays),
    propertySummary: form.propertySummary.trim() || null, preservationCourt: form.preservationCourt.trim() || null
  };
}

export const DeadlineEditorModal: React.FC<DeadlineEditorModalProps> = ({ deadline, focusDate = false, onClose, onSaved, onRefresh, onNotify }) => {
  const [saving, setSaving] = useState(false);
  const dialogRef = useModalDialog<HTMLDivElement>(true, onClose, { busy: saving });
  const initialForm = {
    title: deadline.title, eventType: deadline.eventType, eventDate: deadline.eventDate,
    eventTime: deadline.eventTime || '', place: deadline.place || '', owner: deadline.owner || '',
    notes: deadline.notes || '', remindBeforeDays: deadline.remindBeforeDays?.join('、') || '',
    propertySummary: deadline.propertySummary || '', preservationCourt: deadline.preservationCourt || ''
  };
  const draft = useProtectedDraft({
    kind: 'deadline-edit',
    subjectKey: `${deadline.caseId}:${deadline.id}:${deadline.updatedAt}`,
    editorId: 'deadline-editor',
    initialPayload: { form: initialForm }
  });
  const [form, setForm] = useState(initialForm);
  const restoredRef = useRef(false);
  const [failure, setFailure] = useState<ReturnType<typeof mutationFailure>>();
  const blocked = saving || failure?.refresh;

  useEffect(() => {
    if (!draft.loaded || restoredRef.current) return;
    restoredRef.current = true;
    const saved = draft.payload.form as Partial<typeof initialForm> | undefined;
    if (saved && typeof saved === 'object') setForm(previous => ({ ...previous, ...saved }));
  }, [draft.loaded]);

  const update = (key: keyof typeof form, value: string) => setForm(previous => {
    const next = { ...previous, [key]: value };
    draft.update({ form: next });
    return next;
  });
  const shared = deadline.sourceKind === 'shared';

  const save = async () => {
    if (!form.title.trim() || !form.eventType.trim() || (!shared && !form.eventDate)) {
      onNotify('请填写待办名称、类型和日期'); return;
    }
    setSaving(true);
    setFailure(undefined);
    let saved: DeadlineRecord;
    try {
      ({ deadline: saved } = await api.editDeadline(deadline.id, buildDeadlineEditPayload(deadline, form)));
    } catch (error) {
      setFailure(mutationFailure(error));
      return;
    } finally {
      setSaving(false);
    }
    void draft.discard();
    onSaved(saved);
    onNotify(deadline.sourceKind === 'shared' ? '已保存到工作台本地视图' : '待办已修改，后续表格同步会保留人工修改');
  };

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-4 outline-none" role="dialog" aria-modal="true" aria-label="修改待办事项">
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">修改待办事项</h2>
            <p className="mt-1 text-[11px] text-slate-500">修改仅作用于工作台；业务总控源文件始终保持只读。删除请使用待办上的删除图标并二次确认。</p>
          </div>
          <button type="button" disabled={saving} onClick={onClose} aria-label="关闭" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 cursor-pointer disabled:opacity-50"><X className="h-4 w-4" /></button>
        </div>
        {shared && <div className="mx-5 mt-4 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">日期、时间以案件总控为准，请在总控改期。其余修改仅影响本机显示。{deadline.legacyScheduleOverride ? ` 原本机日期 ${deadline.legacyScheduleOverride.eventDate || '未填'} ${deadline.legacyScheduleOverride.eventTime || ''}，现按总控 ${deadline.eventDate} ${deadline.eventTime || ''}，请核对。` : ''}</div>}
        <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2">
          <label className="text-xs text-slate-600 sm:col-span-2">待办名称
            <input autoFocus={!focusDate} value={form.title} onChange={event => update('title', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600">事项类型
            <input value={form.eventType} onChange={event => update('eventType', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600">负责人
            <input value={form.owner} onChange={event => update('owner', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600">日期
            <input autoFocus={focusDate} type="date" value={form.eventDate} readOnly={shared} disabled={shared} onChange={event => update('eventDate', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600">时间
            <input type="time" value={form.eventTime} readOnly={shared} disabled={shared} onChange={event => update('eventTime', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600 sm:col-span-2">地点／法院
            <input value={form.place} onChange={event => update('place', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600">提前提醒天数（顿号分隔）
            <input value={form.remindBeforeDays} onChange={event => update('remindBeforeDays', event.target.value)} className="field-control mt-1 w-full" placeholder="例如 7、1" />
            <span className="mt-1 block text-[11px] font-normal text-slate-500">提前天数仅作工作台记录和查看。目前不保证桌面通知或定时推送，请另行安排提醒。</span>
          </label>
          <label className="text-xs text-slate-600">保全法院
            <input value={form.preservationCourt} onChange={event => update('preservationCourt', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600 sm:col-span-2">财产摘要
            <input value={form.propertySummary} onChange={event => update('propertySummary', event.target.value)} className="field-control mt-1 w-full" />
          </label>
          <label className="text-xs text-slate-600 sm:col-span-2">备注
            <textarea rows={4} value={form.notes} onChange={event => update('notes', event.target.value)} className="field-control mt-1 w-full" />
          </label>
        </div>
        {failure && (
          <div role="alert" className="mx-5 mb-4 flex flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <span>{failure.message}</span>
            {failure.refresh && <button type="button" onClick={onRefresh} className="cursor-pointer underline">刷新待办清单</button>}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-4">
          <button type="button" disabled={saving} onClick={onClose} className="btn-secondary px-4 py-2 text-xs cursor-pointer disabled:opacity-50">取消</button>
          <button type="button" disabled={blocked} onClick={() => void save()} className="brand-primary flex items-center gap-1.5 px-4 py-2 text-xs text-white cursor-pointer disabled:opacity-50">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}保存修改
          </button>
        </div>
      </div>
    </div>
  );
};
