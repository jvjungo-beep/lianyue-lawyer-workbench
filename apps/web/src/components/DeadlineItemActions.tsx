import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarClock, Check, ChevronDown, Loader2, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import type { DeadlineRecord } from '@litigation/shared';
import { api } from '../api';
import { ApiError } from '../api/client';
import {
  buildConfirmedDeadlineDelete,
  deadlineActionFailureMessage,
  shouldRefreshAfterDeadlineFailure,
  type DeadlineActionVerb
} from '../deadlineActions';
import { DeadlineEditorModal } from './DeadlineEditorModal';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { buildDeadlineCompletion, deadlineCompletionReceiptMessage, isDeadlineCompletionReceiptVerified, type DeadlineCompletionReceipt } from '../deadlineCompletion';

type ActionPanel = 'reschedule' | 'more' | 'delete' | 'restore';
type BusyKey = 'complete' | 'reschedule' | 'moreComplete' | 'cancel' | 'delete' | 'restore';
type DeadlineDeletePreview = Awaited<ReturnType<typeof api.previewDeadlineDelete>>;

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
  /** 工具栏水平对齐：案件内列表默认靠右，首页日程与待办传 'start' 与未立项 Tab 对齐。 */
  toolbarAlign?: 'start' | 'end';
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
    rescheduleRequest,
    toolbarAlign = 'end'
  } = options;
  const [panel, setPanel] = useState<ActionPanel | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<BusyKey | null>(null);
  const busyRef = useRef(false);
  const [reschedule, setReschedule] = useState({ date: deadline.eventDate, time: deadline.eventTime || '' });
  const [resultDraft, setResultDraft] = useState('');
  const [nextDraft, setNextDraft] = useState({ title: '', eventDate: '' });
  const [completionVerification, setCompletionVerification] = useState<{ operationId: string; message: string } | null>(null);
  const [deletePreview, setDeletePreview] = useState<DeadlineDeletePreview | null>(null);
  const [deletePreviewError, setDeletePreviewError] = useState('');
  const nextDateRef = useRef<HTMLInputElement>(null);
  const moreCompleteButtonRef = useRef<HTMLButtonElement>(null);
  const completionOperationRef = useRef<{ key: string; operationId: string; nextRequested: boolean } | null>(null);
  const rescheduleDraft = useProtectedDraft({
    kind: 'deadline-form',
    subjectKey: draftSubjectKey({ caseId: deadline.caseId, deadlineId: deadline.id, formKind: 'reschedule' }),
    editorId: 'deadline-reschedule',
    initialPayload: { date: reschedule.date, time: reschedule.time },
    enabled: panel === 'reschedule'
  });
  const moreDraft = useProtectedDraft({
    kind: 'deadline-form',
    subjectKey: draftSubjectKey({ caseId: deadline.caseId, deadlineId: deadline.id, formKind: 'actions' }),
    editorId: 'deadline-actions',
    initialPayload: { resultDraft, nextTitle: nextDraft.title, nextEventDate: nextDraft.eventDate },
    enabled: panel === 'more'
  });
  const rescheduleRestoredRef = useRef(false);
  const moreRestoredRef = useRef(false);
  const rescheduleTouchedRef = useRef(false);
  const moreTouchedRef = useRef(false);
  useEffect(() => {
    if (panel !== 'reschedule') {
      rescheduleRestoredRef.current = false;
      rescheduleTouchedRef.current = false;
      return;
    }
    if (!rescheduleDraft.loaded || rescheduleRestoredRef.current) return;
    rescheduleRestoredRef.current = true;
    if (rescheduleTouchedRef.current || rescheduleDraft.state.localRevision > 0 || rescheduleDraft.state.savedVersion === 0) return;
    const saved = rescheduleDraft.payload;
    setReschedule(prev => ({
      date: typeof saved.date === 'string' && saved.date ? saved.date : prev.date,
      time: typeof saved.time === 'string' ? saved.time : prev.time
    }));
  }, [panel, rescheduleDraft.loaded, deadline.id]);
  useEffect(() => {
    if (panel === 'reschedule' && rescheduleDraft.loaded && rescheduleRestoredRef.current && rescheduleTouchedRef.current) {
      rescheduleDraft.update({ date: reschedule.date, time: reschedule.time });
    }
  }, [panel, rescheduleDraft.loaded, reschedule.date, reschedule.time]);
  useEffect(() => {
    if (panel !== 'more') {
      moreRestoredRef.current = false;
      moreTouchedRef.current = false;
      return;
    }
    if (!moreDraft.loaded || moreRestoredRef.current) return;
    moreRestoredRef.current = true;
    if (moreTouchedRef.current || moreDraft.state.localRevision > 0 || moreDraft.state.savedVersion === 0) return;
    const saved = moreDraft.payload;
    setResultDraft(typeof saved.resultDraft === 'string' ? saved.resultDraft : '');
    setNextDraft({
      title: typeof saved.nextTitle === 'string' ? saved.nextTitle : '',
      eventDate: typeof saved.nextEventDate === 'string' ? saved.nextEventDate : ''
    });
  }, [panel, moreDraft.loaded, deadline.id]);
  useEffect(() => {
    if (panel === 'more' && moreDraft.loaded && moreRestoredRef.current && moreTouchedRef.current) {
      moreDraft.update({ resultDraft, nextTitle: nextDraft.title, nextEventDate: nextDraft.eventDate });
    }
  }, [panel, moreDraft.loaded, resultDraft, nextDraft.title, nextDraft.eventDate]);

  const callbacksRef = useRef({ onChanged: options.onChanged, onNotify: options.onNotify, onError: options.onError });
  callbacksRef.current = { onChanged: options.onChanged, onNotify: options.onNotify, onError: options.onError };
  const expandedChangeRef = useRef(onExpandedChange);
  expandedChangeRef.current = onExpandedChange;

  const expanded = editing || panel !== null || completionVerification !== null;
  useEffect(() => {
    expandedChangeRef.current?.(expanded);
    return () => {
      if (expanded) expandedChangeRef.current?.(false);
    };
  }, [expanded]);

  useEffect(() => {
    if (deadline.status !== 'pending' && panel && panel !== 'delete' && panel !== 'restore') setPanel(null);
  }, [deadline.status, panel]);

  useEffect(() => {
    setDeletePreview(null);
    setDeletePreviewError('');
    setCompletionVerification(null);
    completionOperationRef.current = null;
    setPanel((current) => current === 'delete' ? null : current);
  }, [deadline.id, deadline.updatedAt]);

  const rescheduleToken = rescheduleRequest?.token;
  useEffect(() => {
    if (!rescheduleRequest) return;
    if (deadline.status !== 'pending' || shared) return;
    rescheduleTouchedRef.current = true;
    setReschedule({ date: rescheduleRequest.date, time: rescheduleRequest.time });
    setPanel('reschedule');
  }, [rescheduleToken]);

  const reportFailure = async (action: DeadlineActionVerb, error: unknown) => {
    let message = deadlineActionFailureMessage(action, error);
    if (shouldRefreshAfterDeadlineFailure(error)) {
      try { await callbacksRef.current.onChanged(); }
      catch { message += '；清单刷新失败，请手动重读，不会自动重发'; }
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

  const acceptCompletionReceipt = async (receipt: DeadlineCompletionReceipt, operationId: string) => {
    const nextRequested = Boolean(completionOperationRef.current?.nextRequested);
    const verified = isDeadlineCompletionReceiptVerified(receipt, deadline.id);
    if (receipt.state === 'unknown' || receipt.state === 'running' || !verified) {
      const message = deadlineCompletionReceiptMessage({ ...receipt, operationId, state: 'unknown' }, Boolean(resultDraft.trim()));
      setCompletionVerification({ operationId, message });
      callbacksRef.current.onNotify(message);
      return;
    }
    const message = nextRequested && !receipt.next
      ? '当前项已办结，下一节点待到总控核实'
      : deadlineCompletionReceiptMessage({ ...receipt, operationId }, Boolean(resultDraft.trim()));
    setPanel(null);
    setResultDraft('');
    setNextDraft({ title: '', eventDate: '' });
    void moreDraft.discard().catch(() => undefined);
    completionOperationRef.current = null;
    setCompletionVerification(null);
    try {
      await callbacksRef.current.onChanged();
      callbacksRef.current.onNotify(message);
    } catch {
      callbacksRef.current.onNotify(`${message}；列表未更新，请重试读取`);
    }
  };

  const verifyCompletion = async (operationId: string) => {
    try {
      const receipt = await api.getDeadlineCompletion(deadline.id, operationId);
      await acceptCompletionReceipt({ ...receipt, operationId }, operationId);
    } catch (error) {
      const message = `办结结果待核实，只读回查未完成：${error instanceof Error ? error.message : String(error)}；操作号 ${operationId}，不会自动重发`;
      setCompletionVerification({ operationId, message });
      callbacksRef.current.onNotify(message);
    }
  };

  const complete = async (withDrafts: boolean) => {
    if (panel === 'reschedule') {
      callbacksRef.current.onNotify('请先确认或取消当前改期草稿，再办结；不会清空改期内容');
      return;
    }
    if (completionVerification) {
      callbacksRef.current.onNotify(completionVerification.message);
      return;
    }
    const hasDraft = Boolean(resultDraft.trim() || nextDraft.title.trim() || nextDraft.eventDate.trim());
    if (!withDrafts && hasDraft) {
      setPanel('more');
      window.requestAnimationFrame(() => moreCompleteButtonRef.current?.focus());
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
      window.requestAnimationFrame(() => nextDateRef.current?.focus());
      callbacksRef.current.onNotify(error instanceof Error ? error.message : String(error));
      return;
    }
    if (prepared.kind === 'review' || !prepared.payload) {
      setPanel('more');
      window.requestAnimationFrame(() => nextDateRef.current?.focus());
      callbacksRef.current.onNotify(prepared.reason || '请核对办结内容');
      return;
    }
    const payloadWithoutOperation = { ...prepared.payload };
    const key = JSON.stringify(payloadWithoutOperation);
    if (completionOperationRef.current?.key !== key) {
      completionOperationRef.current = {
        key,
        operationId: `complete:${crypto.randomUUID()}`,
        nextRequested: Boolean(payloadWithoutOperation.next)
      };
    }
    const operationId = completionOperationRef.current.operationId;
    await runBusy(withDrafts ? 'moreComplete' : 'complete', async () => {
      try {
        const response = await api.completeDeadline(deadline.id, { ...payloadWithoutOperation, operationId });
        await acceptCompletionReceipt(response, operationId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 400) {
          setPanel('more');
          if (error.field?.includes('eventDate')) window.requestAnimationFrame(() => nextDateRef.current?.focus());
          callbacksRef.current.onNotify(`${error.message}${error.field ? `（字段 ${error.field}）` : ''}`);
        } else if (shouldRefreshAfterDeadlineFailure(error)) {
          await reportFailure('办结', error);
        } else {
          await verifyCompletion(operationId);
        }
      }
    });
  };

  const submitReschedule = async () => {
    if (shared || deadline.sourceKind === 'shared') {
      callbacksRef.current.onNotify('共享节点日期和时间以案件总控为准，请在总控改期；本次未写入。');
      return;
    }
    if (!reschedule.date) {
      callbacksRef.current.onNotify('请选择新的日期');
      return;
    }
    await runBusy('reschedule', async () => {
      try {
        await api.rescheduleDeadline(deadline.id, reschedule.date, reschedule.time, deadline.updatedAt);
        setPanel(null);
        void rescheduleDraft.discard().catch(() => undefined);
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
        setResultDraft('');
        setNextDraft({ title: '', eventDate: '' });
        void moreDraft.discard().catch(() => undefined);
        callbacksRef.current.onNotify('节点已取消');
        await callbacksRef.current.onChanged();
      } catch (error) {
        await reportFailure('取消节点', error);
      }
    });
  };

  const openDeletePanel = async () => {
    if (panel === 'delete') { setPanel(null); return; }
    setPanel('delete');
    setDeletePreview(null);
    setDeletePreviewError('');
    await runBusy('delete', async () => {
      try {
        const preview = await api.previewDeadlineDelete(deadline.id, deadline.updatedAt);
        if (preview.targets.length === 0) {
          setDeletePreviewError('未读到可核对的删除对象，确认条已作废，请重读待办清单');
          return;
        }
        setDeletePreview(preview);
      } catch (error) {
        setDeletePreviewError(deadlineActionFailureMessage('删除', error));
      }
    });
  };

  const remove = async () => {
    if (!deletePreview) return;
    let payload: ReturnType<typeof buildConfirmedDeadlineDelete>;
    try {
      payload = buildConfirmedDeadlineDelete(deletePreview, deadline.updatedAt);
    } catch (error) {
      setDeletePreview(null);
      setDeletePreviewError(error instanceof Error ? error.message : String(error));
      return;
    }
    await runBusy('delete', async () => {
      try {
        await api.deleteDeadline(deadline.id, payload);
        setPanel(null);
        setDeletePreview(null);
        const message = shared ? '已在工作台隐藏该共享待办，业务总控源文件未修改。' : '待办已删除，案卷文件未受影响。';
        try {
          await callbacksRef.current.onChanged();
          callbacksRef.current.onNotify(message);
        } catch {
          callbacksRef.current.onNotify(`${message}；列表未更新，请重试读取`);
        }
      } catch (error) {
        setDeletePreview(null);
        setDeletePreviewError(deadlineActionFailureMessage('删除', error));
        if (shouldRefreshAfterDeadlineFailure(error)) {
          try { await callbacksRef.current.onChanged(); } catch { /* 保留重新核对入口 */ }
        }
      }
    });
  };

  const restoreNode = async () => {
    await runBusy('restore', async () => {
      try {
        await api.updateDeadline(deadline.id, { status: 'pending', expectedUpdatedAt: deadline.updatedAt });
        setPanel(null);
        const message = '已恢复为待办，原日志和后续节点保留；过期日期未改，可另行改期';
        try {
          await callbacksRef.current.onChanged();
          callbacksRef.current.onNotify(message);
        } catch {
          callbacksRef.current.onNotify(`${message}；列表未更新，请重试读取`);
        }
      } catch (error) {
        if (!(error instanceof ApiError) || ![400, 401, 403, 404, 409].includes(error.status)) {
          try { await callbacksRef.current.onChanged(); } catch { /* 恢复结果保留待核实 */ }
          callbacksRef.current.onNotify('恢复结果待核实：已请求重读原节点，不会自动重发');
          return;
        }
        await reportFailure('恢复', error);
      }
    });
  };

  const pending = deadline.status === 'pending';
  const hasCompletionDraft = Boolean(resultDraft.trim() || nextDraft.title.trim() || nextDraft.eventDate.trim());
  const iconButton = 'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45';
  const neutralButton = `${iconButton} border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:bg-slate-50 hover:text-[#17243a]`;
  const toggledButton = `${iconButton} border-[#e2bdc8] bg-[#f9edf0] text-[#9f1e3a]`;
  const completeButton = `${iconButton} border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800`;
  const completeDraftButton = `${iconButton} border-amber-300 bg-amber-50 text-amber-700 hover:border-amber-400 hover:bg-amber-100 hover:text-amber-800`;

  const toolbar = (
    <div
      role="group"
      aria-label={`待办操作：${deadline.title}`}
      data-deadline-actions={deadline.id}
      className={`flex flex-wrap items-center gap-1 ${toolbarAlign === 'start' ? 'justify-start' : 'justify-end'}`}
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
            title={hasCompletionDraft ? '核对并办结' : '直接办结（无需填写具体情况）'}
            aria-label={`${hasCompletionDraft ? '核对并办结' : '办结待办'}：${deadline.title}`}
            data-deadline-action="complete"
            className={hasCompletionDraft ? completeDraftButton : completeButton}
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
        onClick={() => void openDeletePanel()}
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
      {completionVerification && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-950">
          <p>{completionVerification.message}</p>
          <button type="button" disabled={busy !== null} onClick={() => void runBusy('complete', () => verifyCompletion(completionVerification.operationId))} className="mt-2 rounded border border-amber-300 bg-white px-2.5 py-1 cursor-pointer disabled:opacity-45">核实结果</button>
        </div>
      )}
      {pending && panel === 'reschedule' && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-xs" data-deadline-panel="reschedule">
          <input
            aria-label="新日期"
            type="date"
            value={reschedule.date}
            onChange={(event) => { rescheduleTouchedRef.current = true; setReschedule((prev) => ({ ...prev, date: event.target.value })); }}
            className="field-control"
          />
          <input
            aria-label="新时间"
            type="time"
            value={reschedule.time}
            onChange={(event) => { rescheduleTouchedRef.current = true; setReschedule((prev) => ({ ...prev, time: event.target.value })); }}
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
            onChange={(event) => { moreTouchedRef.current = true; setResultDraft(event.target.value); }}
            placeholder="办理备注（可选，不填也可直接点上方「办结」）"
            className="w-full rounded border border-slate-200 p-2 text-xs"
            rows={2}
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              aria-label="下一节点标题"
              placeholder={/保全|续封/.test(deadline.eventType) ? '下一次到期节点标题（可选）' : '下一节点标题（可选）'}
              value={nextDraft.title}
              onChange={(event) => { moreTouchedRef.current = true; setNextDraft((prev) => ({ ...prev, title: event.target.value })); }}
              className="rounded border border-slate-200 p-2 text-xs"
            />
            <input
              ref={nextDateRef}
              aria-label="下一节点日期"
              type="date"
              value={nextDraft.eventDate}
              onChange={(event) => { moreTouchedRef.current = true; setNextDraft((prev) => ({ ...prev, eventDate: event.target.value })); }}
              className="rounded border border-slate-200 p-2 text-xs"
            />
          </div>
          {nextDraft.eventDate && <p className="text-[11px] text-slate-600">下一节点：{nextDraft.title.trim() || (/保全|续封/.test(deadline.eventType) ? '下一次保全到期' : '后续跟进')} · {nextDraft.eventDate}</p>}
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
              ref={moreCompleteButtonRef}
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
          {deletePreviewError && (
            <div role="alert" className="mt-2 rounded bg-white/70 p-2 text-[11px] text-rose-800">
              <p>{deletePreviewError}</p>
              <button type="button" disabled={busy !== null} onClick={() => { setPanel(null); window.requestAnimationFrame(() => void openDeletePanel()); }} className="mt-1 underline cursor-pointer">重新核对影响清单</button>
            </div>
          )}
          {deletePreview && (
            <div className="mt-2 rounded bg-white/70 p-2 text-[11px] text-rose-950">
              <p className="font-medium">本次影响 {deletePreview.targets.length} 条记录：</p>
              <ul className="mt-1 space-y-1">
                {deletePreview.targets.map((target) => (
                  <li key={target.id}>《{target.title}》 · {target.eventDate} {target.eventTime || ''} · {shared ? '仅从工作台隐藏，业务总控源文件不变' : '删除待办，案卷文件不会删除'}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy !== null || !deletePreview}
              onClick={() => void remove()}
              className="cursor-pointer rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-45"
            >
              {busy === 'delete' && !deletePreview ? '读取影响…' : busy === 'delete' ? '删除中…' : '确认删除'}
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
