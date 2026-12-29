import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarClock, Check, ChevronDown, Loader2, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import type { DeadlineRecord } from '@litigation/shared';
import { api } from '../api';
import {
  deadlineActionFailureMessage,
  shouldRefreshAfterDeadlineFailure,
  type DeadlineActionVerb
} from '../deadlineActions';
import { DeadlineEditorModal } from './DeadlineEditorModal';
import { buildDeadlineCompletion } from '../deadlineCompletion';

type ActionPanel = 'reschedule' | 'more' | 'delete' | 'restore';
type BusyKey = 'complete' | 'reschedule' | 'moreComplete' | 'cancel' | 'delete' | 'restore';

export interface DeadlineRescheduleRequest {
  date: string;
  time: string;
  token: number;
}

export interface DeadlineItemActionOptions {
  /** 共享台账（业务总控只读来源）：改期仅可在案件总控操作，删除仅隐藏本地视图。 */
  shared?: boolean;
  converting?: boolean;
  converted?: boolean;
  /** 由外层打开「记为日志」确认弹窗；首页与案件共用同一图标入口。 */
  onConvertToLog?: (deadline: DeadlineRecord) => Promise<void> | void;
  onChanged: () => Promise<void> | void;
  onNotify: (message: string) => void;
  onError?: (message: string) => void;
  onExpandedChange?: (expanded: boolean) => void;
  /** 由 AI 主控解析出的改期预填请求（仅案件待办面板使用）。 */
  rescheduleRequest?: DeadlineRescheduleRequest;
}

export interface DeadlineItemActionElements {
  toolbar: React.ReactNode;
  panels: React.ReactNode;
  expanded: boolean;
}

/**
 * 首页日程待办与案件「待办事项」共用的待办操作逻辑。
 * 统一为一组图标按钮：记为日志、办结、改期、更多（备注/下一节点/取消节点）、编辑、删除；
 * 删除入口直接外露，且无论首页或案件内都必须点击「确认删除」二次确认。
 */
export function useDeadlineItemActions(
  deadline: DeadlineRecord,
  options: DeadlineItemActionOptions
): DeadlineItemActionElements {
  const {
    shared = false,
    converting = false,
    converted = false,
    onConvertToLog,
    onExpandedChange,
    rescheduleRequest
  } = options;
  const [panel, setPanel] = useState<ActionPanel | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<BusyKey | null>(null);
  const busyRef = useRef(false);
  const [reschedule, setReschedule] = useState({ date: deadline.eventDate, time: deadline.eventTime || '' });
  const [resultDraft, setResultDraft] = useState('');
  const [nextDraft, setNextDraft] = useState({ title: '', eventDate: '' });
  const completionOperationRef = useRef<{ key: string; operationId: string } | null>(null);

  const callbacksRef = useRef({ onChanged: options.onChanged, onNotify: options.onNotify, onError: options.onError });
  callbacksRef.current = { onChanged: options.onChanged, onNotify: options.onNotify, onError: options.onError };
  const expandedChangeRef = useRef(onExpandedChange);
  expandedChangeRef.current = onExpandedChange;

  const expanded = editing || panel !== null;
  useEffect(() => {
    expandedChangeRef.current?.(expanded);
    return () => {
      if (expanded) expandedChangeRef.current?.(false);
    };
  }, [expanded]);

  useEffect(() => {
    if (deadline.status !== 'pending' && panel && panel !== 'delete' && panel !== 'restore') setPanel(null);
  }, [deadline.status, panel]);

  const rescheduleToken = rescheduleRequest?.token;
  useEffect(() => {
    if (!rescheduleRequest) return;
    if (deadline.status !== 'pending' || shared) return;
    setReschedule({ date: rescheduleRequest.date, time: rescheduleRequest.time });
    setPanel('reschedule');
  }, [rescheduleToken]);

  const reportFailure = async (action: DeadlineActionVerb, error: unknown) => {
    const message = deadlineActionFailureMessage(action, error);
    if (shouldRefreshAfterDeadlineFailure(error)) {
      await callbacksRef.current.onChanged();
    }
    (callbacksRef.current.onError ?? callbacksRef.current.onNotify)(message);
  };

  const runBusy = async (key: BusyKey, task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      await task();
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const triggerConvert = () => {
    if (!onConvertToLog || busyRef.current) return;
    void onConvertToLog(deadline);
  };

  const complete = async (withDrafts: boolean) => {
    const hasDraft = Boolean(resultDraft.trim() || nextDraft.title.trim() || nextDraft.eventDate.trim());
    if (!withDrafts && hasDraft) {
      setPanel('more');
      callbacksRef.current.onNotify('请核对同一份备注和下一节点，再点「保存并办结」；折叠不会丢失草稿');
      return;
    }
    let prepared: ReturnType<typeof buildDeadlineCompletion>;
    try {
      prepared = buildDeadlineCompletion({
        deadline, result: withDrafts ? resultDraft : '', next: withDrafts ? nextDraft : { title: '', eventDate: '' }, operationId: 'pending'
      });
    } catch (error) {
      setPanel('more');
      callbacksRef.current.onNotify(error instanceof Error ? error.message : String(error));
      return;
    }
    if (prepared.kind === 'review' || !prepared.payload) {
      setPanel('more');
      callbacksRef.current.onNotify(prepared.reason || '请核对办结内容');
      return;
    }
    const payloadWithoutOperation = { ...prepared.payload };
    const key = JSON.stringify(payloadWithoutOperation);
    if (completionOperationRef.current?.key !== key) {
      completionOperationRef.current = { key, operationId: `complete:${crypto.randomUUID()}` };
    }
    const operationId = completionOperationRef.current.operationId;
    await runBusy(withDrafts ? 'moreComplete' : 'complete', async () => {
      try {
        const response = await api.completeDeadline(deadline.id, { ...payloadWithoutOperation, operationId });
        setPanel(null);
        setResultDraft('');
        setNextDraft({ title: '', eventDate: '' });
        completionOperationRef.current = null;
        callbacksRef.current.onNotify([
          '已办结',
          payloadWithoutOperation.result ? '备注已保存' : '',
          response.next ? `已创建下一节点《${response.next.title}》` : ''
        ].filter(Boolean).join('，'));
        await callbacksRef.current.onChanged();
      } catch (error) {
        await reportFailure('办结', error);
      }
    });
  };

  const submitReschedule = async () => {
    if (!reschedule.date) {
      callbacksRef.current.onNotify('请选择新的日期');
      return;
    }
    await runBusy('reschedule', async () => {
      try {
        await api.rescheduleDeadline(deadline.id, reschedule.date, reschedule.time, deadline.updatedAt);
        setPanel(null);
        callbacksRef.current.onNotify('节点日期已更新');
        await callbacksRef.current.onChanged();
      } catch (error) {
        await reportFailure('改期', error);
      }
    });
  };

  const cancelNode = async () => {
    await runBusy('cancel', async () => {
      try {
        await api.updateDeadline(deadline.id, {
          status: 'cancelled',
          result: resultDraft.trim() || '律师确认取消',
          expectedUpdatedAt: deadline.updatedAt
        });
        setPanel(null);
        callbacksRef.current.onNotify('节点已取消');
        await callbacksRef.current.onChanged();
      } catch (error) {
        await reportFailure('取消节点', error);
      }
    });
  };

  const remove = async () => {
    await runBusy('delete', async () => {
      try {
        const preview = shared ? null : await api.previewDeadlineDelete(deadline.id, deadline.updatedAt);
        await api.deleteDeadline(deadline.id, {
          expectedUpdatedAt: deadline.updatedAt,
          ...(preview ? { confirmed: true, targetDigest: preview.targetDigest, confirmationToken: preview.confirmationToken } : {})
        });
        setPanel(null);
        callbacksRef.current.onNotify(shared ? '已在工作台隐藏该共享待办，业务总控源文件未修改。' : '待办已删除，案卷文件未受影响。');
        await callbacksRef.current.onChanged();
      } catch (error) {
        await reportFailure('删除', error);
      }
    });
  };

  const restoreNode = async () => {
    await runBusy('restore', async () => {
      try {
        await api.updateDeadline(deadline.id, { status: 'pending', expectedUpdatedAt: deadline.updatedAt });
        setPanel(null);
        callbacksRef.current.onNotify('已恢复为待办，原日志和后续节点保留；过期日期未改，可另行改期');
        await callbacksRef.current.onChanged();
      } catch (error) {
        await reportFailure('恢复', error);
      }
    });
  };

  const pending = deadline.status === 'pending';
  const iconButton = 'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45';
  const neutralButton = `${iconButton} border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:bg-slate-50 hover:text-[#17243a]`;
  const toggledButton = `${iconButton} border-[#e2bdc8] bg-[#f9edf0] text-[#9f1e3a]`;

  const toolbar = (
    <div
      role="group"
      aria-label={`待办操作：${deadline.title}`}
      data-deadline-actions={deadline.id}
      className="flex flex-wrap items-center justify-end gap-1"
    >
      {onConvertToLog && (
        <button
          type="button"
          disabled={busy !== null || converting}
          onClick={triggerConvert}
          title={converted ? '该待办已有日志；如另有实际工作可另记一条' : '先确认日期、内容与是否同时办结，再记为工作日志'}
          aria-label={`${converted ? '另记一条日志' : '记为日志'}：${deadline.title}`}
          data-deadline-action="log"
          className={`${iconButton} border-[#e7c9d2] bg-[#fdf7f8] text-[#9f1e3a] hover:bg-[#f9edf0]`}
        >
          {converting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
        </button>
      )}
      {pending && (
        <>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void complete(false)}
            title="直接办结（无需填写具体情况）"
            aria-label={`办结待办：${deadline.title}`}
            data-deadline-action="complete"
            className="brand-primary inline-flex h-7 w-7 items-center justify-center cursor-pointer disabled:cursor-not-allowed"
          >
            {busy === 'complete' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            disabled={busy !== null || shared}
            onClick={() => {
              setReschedule({ date: deadline.eventDate, time: deadline.eventTime || '' });
              setPanel(panel === 'reschedule' ? null : 'reschedule');
            }}
            title={shared ? '共享台账请在案件总控改期' : '改期'}
            aria-label={`改期待办：${deadline.title}`}
            aria-pressed={panel === 'reschedule'}
            data-deadline-action="reschedule"
            className={panel === 'reschedule' ? toggledButton : neutralButton}
          >
            <CalendarClock className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => setPanel(panel === 'more' ? null : 'more')}
            title="办理备注、派生下一节点或取消节点"
            aria-label={`更多操作：${deadline.title}`}
            aria-pressed={panel === 'more'}
            data-deadline-action="more"
            className={panel === 'more' ? toggledButton : neutralButton}
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${panel === 'more' ? 'rotate-180' : ''}`} />
          </button>
        </>
      )}
      {!pending && !shared && (
        <button type="button" disabled={busy !== null} onClick={() => setPanel(panel === 'restore' ? null : 'restore')}
          title="恢复为待办（保留原日志和后续节点）" aria-label={`恢复为待办：${deadline.title}`} data-deadline-action="restore" className={neutralButton}>
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      )}
      <button
        type="button"
        disabled={busy !== null}
        onClick={() => setEditing(true)}
        title="编辑待办"
        aria-label={`编辑待办：${deadline.title}`}
        data-deadline-action="edit"
        className={neutralButton}
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={busy !== null}
        onClick={() => setPanel(panel === 'delete' ? null : 'delete')}
        title="删除待办（需二次确认）"
        aria-label={`删除待办：${deadline.title}`}
        aria-pressed={panel === 'delete'}
        data-deadline-action="delete"
        className={panel === 'delete'
          ? `${iconButton} border-rose-300 bg-rose-50 text-rose-700`
          : `${iconButton} border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700`}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  const panels = (
    <>
      {pending && panel === 'reschedule' && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-xs" data-deadline-panel="reschedule">
          <input
            aria-label="新日期"
            type="date"
            value={reschedule.date}
            onChange={(event) => setReschedule((prev) => ({ ...prev, date: event.target.value }))}
            className="field-control"
          />
          <input
            aria-label="新时间"
            type="time"
            value={reschedule.time}
            onChange={(event) => setReschedule((prev) => ({ ...prev, time: event.target.value }))}
            className="field-control"
          />
          <button
            type="button"
            disabled={busy !== null || !reschedule.date}
            onClick={() => void submitReschedule()}
            className="brand-primary cursor-pointer px-3 py-1 text-[11px] text-white disabled:opacity-50"
          >
            {busy === 'reschedule' ? '保存中…' : '确认改期'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => setPanel(null)}
            className="btn-secondary cursor-pointer px-2.5 py-1 text-[11px] disabled:opacity-50"
          >
            取消
          </button>
        </div>
      )}

      {pending && panel === 'more' && (
        <div className="space-y-2 border-t border-slate-100 pt-2.5" data-deadline-panel="more">
          <textarea
            value={resultDraft}
            onChange={(event) => setResultDraft(event.target.value)}
            placeholder="办理备注（可选，不填也可直接点上方「办结」）"
            className="w-full rounded border border-slate-200 p-2 text-xs"
            rows={2}
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              aria-label="下一节点标题"
              placeholder={/保全|续封/.test(deadline.eventType) ? '下一次到期节点标题（可选）' : '下一节点标题（可选）'}
              value={nextDraft.title}
              onChange={(event) => setNextDraft((prev) => ({ ...prev, title: event.target.value }))}
              className="rounded border border-slate-200 p-2 text-xs"
            />
            <input
              aria-label="下一节点日期"
              type="date"
              value={nextDraft.eventDate}
              onChange={(event) => setNextDraft((prev) => ({ ...prev, eventDate: event.target.value }))}
              className="rounded border border-slate-200 p-2 text-xs"
            />
          </div>
          {/保全|续封/.test(deadline.eventType) && nextDraft.eventDate && <p className="text-[11px] text-slate-500">提前天数仅作工作台记录和查看。目前不保证桌面通知或定时推送，请另行安排提醒。</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void cancelNode()}
              className="cursor-pointer rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-500 disabled:opacity-50"
            >
              {busy === 'cancel' ? '取消中…' : '取消节点'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void complete(true)}
              className="brand-primary flex cursor-pointer items-center gap-1 px-3 py-1.5 text-xs text-white disabled:opacity-60"
            >
              <Check className="h-3.5 w-3.5" />{busy === 'moreComplete' ? '办结中…' : '保存并办结'}
            </button>
          </div>
        </div>
      )}

      {!pending && !shared && panel === 'restore' && (
        <div role="alertdialog" aria-label={`恢复待办：${deadline.title}`} className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-950">
          <p>恢复《{deadline.title}》为待办？原日期 {deadline.eventDate || '待定'}，原状态 {deadline.status}，备注 {deadline.result || '无'}。</p>
          <p className="mt-1 text-[11px]">已知派生事项或已转日志会保留，不会撤回下游事实；过期日期将立即显示逾期。</p>
          <div className="mt-2 flex gap-2"><button type="button" disabled={busy !== null} onClick={() => void restoreNode()} className="brand-primary px-2.5 py-1 text-white cursor-pointer">确认恢复为待办</button><button type="button" disabled={busy !== null} onClick={() => setPanel(null)} className="btn-secondary px-2.5 py-1 cursor-pointer">取消</button></div>
        </div>
      )}

      {panel === 'delete' && (
        <div
          role="alertdialog"
          aria-label={`确认删除待办：${deadline.title}`}
          data-deadline-panel="delete"
          className="rounded-lg border border-rose-200 bg-rose-50 p-2.5"
        >
          <p className="text-[11px] leading-5 text-rose-900">
            {shared
              ? `确定从工作台隐藏“${deadline.title}”吗？业务总控源文件不会被修改。`
              : `确定删除“${deadline.title}”这条案件待办吗？案卷文件不会被删除。`}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void remove()}
              className="cursor-pointer rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-45"
            >
              {busy === 'delete' ? '删除中…' : '确认删除'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setPanel(null)}
              className="btn-secondary cursor-pointer px-2.5 py-1 text-[11px] disabled:opacity-45"
            >
              保留待办
            </button>
          </div>
        </div>
      )}

      {editing && (
        <DeadlineEditorModal
          deadline={deadline}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void callbacksRef.current.onChanged();
          }}
          onRefresh={() => {
            setEditing(false);
            void callbacksRef.current.onChanged();
          }}
          onNotify={(message) => callbacksRef.current.onNotify(message)}
        />
      )}
    </>
  );

  return { toolbar, panels, expanded };
}
