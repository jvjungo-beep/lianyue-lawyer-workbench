import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useModalDialog } from '../useModalDialog';
import type { CaseLogEntry, ConvertDeadlineToLogResult, DeadlineRecord } from '@litigation/shared';
import { api } from '../api';
import { toScheduleIsoDate } from '../scheduleCalendar';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import {
  buildToLogRequest,
  clearToLogPending,
  formatDeadlineAsLogContent,
  interpretToLogLookup,
  isPendingLockingError,
  isUnknownToLogError,
  readToLogPending,
  saveToLogPending,
  type ToLogLookupView,
  type ToLogPendingRecord
} from '../toLogFlow';

export interface ToLogConfirmDialogProps {
  caseId: string;
  caseName: string;
  deadline: DeadlineRecord;
  author: { id: string; name: string } | null;
  /** 是否已有同源日志（已转记录/已有待核实记录）。 */
  converted: boolean;
  existingLogs: CaseLogEntry[];
  initialIntent?: 'default' | 'new';
  onClose: () => void;
  onCompleted: (result: ConvertDeadlineToLogResult) => void;
  /** 回查确认日志已保存后刷新父级列表（不伪造完整结果对象）。 */
  onRefreshed?: () => void;
  onNotify: (message: string) => void;
  onViewLog?: (logId: string) => void;
}

/**
 * 「记为日志」首次确认：明确日期、内容、署名、来源与是否同时办结。
 * 一次意图一个操作号；结果未知只提供「核对结果」，不重发、不自动改写原输入。
 */
export const ToLogConfirmDialog: React.FC<ToLogConfirmDialogProps> = ({
  caseId,
  caseName,
  deadline,
  author,
  converted,
  existingLogs,
  initialIntent,
  onClose,
  onCompleted,
  onRefreshed,
  onNotify,
  onViewLog
}) => {
  const ownerKey = author?.id || 'local:default';
  const [intent, setIntent] = useState<'default' | 'new'>(initialIntent || (converted ? 'new' : 'default'));
  const [date, setDate] = useState(() => toScheduleIsoDate(new Date()));
  const [content, setContent] = useState(() => formatDeadlineAsLogContent(deadline));
  const [completeDeadline, setCompleteDeadline] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ConvertDeadlineToLogResult | null>(null);
  const [lookup, setLookup] = useState<ToLogLookupView | null>(null);
  const [pending, setPending] = useState<ToLogPendingRecord | null>(() => readToLogPending(ownerKey, caseId, deadline.id));
  const dialogRef = useModalDialog<HTMLDivElement>(true, onClose, { busy });
  const requestIdentity = useRef<{ key: string; operationId: string } | null>(null);
  const subjectKey = draftSubjectKey({ caseId, deadlineId: deadline.id, formKind: 'to-log', authorId: ownerKey });
  const toLogDraft = useProtectedDraft({
    kind: 'to-log-form',
    subjectKey,
    editorId: 'to-log-confirm',
    initialPayload: {
      intent: initialIntent || (converted ? 'new' : 'default'),
      date: toScheduleIsoDate(new Date()),
      content: formatDeadlineAsLogContent(deadline),
      completeDeadline: true
    }
  });
  const draftRestoredRef = useRef(false);
  const formTouchedRef = useRef(false);
  useEffect(() => {
    if (!toLogDraft.loaded || draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    const saved = toLogDraft.payload;
    if (pending || formTouchedRef.current || toLogDraft.state.localRevision > 0 || toLogDraft.state.savedVersion === 0) return;
    if (saved.intent === 'default' || saved.intent === 'new') setIntent(saved.intent);
    if (typeof saved.date === 'string' && saved.date) setDate(saved.date);
    if (typeof saved.content === 'string') setContent(saved.content);
    if (typeof saved.completeDeadline === 'boolean') setCompleteDeadline(saved.completeDeadline);
  }, [toLogDraft.loaded, pending]);
  useEffect(() => {
    if (!toLogDraft.loaded || !draftRestoredRef.current || pending || result || lookup?.logSaved) return;
    toLogDraft.update({ intent, date, content, completeDeadline });
  }, [toLogDraft.loaded, intent, date, content, completeDeadline, pending, result, lookup?.logSaved]);

  const draftKey = useMemo(
    () => JSON.stringify([intent, date, content, completeDeadline, author?.id ?? null, deadline.updatedAt]),
    [intent, date, content, completeDeadline, author?.id, deadline.updatedAt]
  );
  // 同一请求重试复用操作号；内容、日期、意图、署名或所见版本改变后必须换新操作号。
  if (!requestIdentity.current || requestIdentity.current.key !== draftKey) {
    const sameAsPending = Boolean(pending
      && pending.request.date === date
      && pending.request.content === content.trim()
      && pending.request.completeDeadline === completeDeadline
      && pending.request.authorId === (author?.id ?? null)
      && pending.request.expectedUpdatedAt === deadline.updatedAt
      && pending.request.intent === intent);
    const existing = sameAsPending ? pending!.operationId : '';
    requestIdentity.current = {
      key: draftKey,
      operationId: existing || `to-log:${crypto.randomUUID()}`
    };
  }

  const applyPending = (record: ToLogPendingRecord) => {
    setIntent(record.request.intent);
    setDate(record.request.date);
    setContent(record.request.content);
    setCompleteDeadline(record.request.completeDeadline);
  };

  useEffect(() => {
    let active = true;
    const restoredLocal = readToLogPending(ownerKey, caseId, deadline.id);
    if (restoredLocal) {
      setPending(restoredLocal);
      applyPending(restoredLocal);
    }
    void api.listPendingIntents({ ownerKey, caseId, sourceKind: 'deadline', sourceId: deadline.id }).then(({ intents }) => {
      if (!active) return;
      const record = intents.find((item) =>
        item.caseId === caseId && item.sourceKind === 'deadline' && item.sourceId === deadline.id);
      if (!record) {
        clearToLogPending(ownerKey, caseId, deadline.id);
        setPending(null);
        return;
      }
      let request: ToLogPendingRecord['request'] | null = null;
      try { request = JSON.parse(record.requestJson) as ToLogPendingRecord['request']; } catch { request = null; }
      if (!request || typeof request.date !== 'string' || typeof request.content !== 'string') return;
      const restored: ToLogPendingRecord = {
        operationId: record.operationId,
        ownerKey,
        request: {
          date: request.date,
          content: request.content,
          completeDeadline: Boolean(request.completeDeadline),
          authorId: request.authorId ?? null,
          expectedUpdatedAt: String(request.expectedUpdatedAt || ''),
          intent: request.intent === 'new' ? 'new' : 'default'
        },
        state: record.state,
        createdAt: record.createdAt
      };
      setPending(restored);
      applyPending(restored);
      saveToLogPending(ownerKey, caseId, deadline.id, restored);
    }).catch(() => {
      // 本机私有层不可用时保留网页缓存或内存输入；提交前会再次强制持久化校验。
    });
    return () => { active = false; };
  }, [ownerKey, caseId, deadline.id]);

  const submit = async () => {
    if (busy) return;
    if (pending) {
      setError('存在未决请求：请先点「核对结果」，确认已保存或明确未执行前不能重复提交。');
      return;
    }
    const trimmed = content.trim();
    if (!trimmed) {
      setError('请填写日志内容');
      return;
    }
    setBusy(true);
    setError('');
    setLookup(null);
    const baseRequest = buildToLogRequest({
      date,
      content: trimmed,
      completeDeadline,
      authorId: author?.id ?? null,
      expectedUpdatedAt: deadline.updatedAt,
      intent
    });
    // 操作号以本次冻结的请求为准，同一请求重试沿用同一号。
    const operationId = requestIdentity.current?.key === draftKey
      ? requestIdentity.current.operationId
      : baseRequest.operationId;
    const request = { ...baseRequest, operationId };
    const record: ToLogPendingRecord = {
      operationId,
      ownerKey,
      request: {
        date: request.date || date,
        content: trimmed,
        completeDeadline,
        authorId: author?.id ?? null,
        expectedUpdatedAt: deadline.updatedAt,
        intent
      },
      state: 'processing',
      createdAt: new Date().toISOString()
    };
    try {
      // 同一意图先持久化到本机私有层并读回成功，才允许提交；网页缓存仅作加速。
      await api.savePendingIntent({
        operationId,
        ownerKey,
        scope: 'private',
        workspaceId: 'local',
        epoch: 0,
        caseId,
        sourceKind: 'deadline',
        sourceId: deadline.id,
        intent,
        request: record.request,
        state: 'processing'
      });
    } catch (saveErr) {
      setError(`未决状态无法保存到本机私有层：${saveErr instanceof Error ? saveErr.message : String(saveErr)}；当前输入已保留，可复制后重试，未发出转日志请求。`);
      setBusy(false);
      return;
    }
    saveToLogPending(ownerKey, caseId, deadline.id, record);
    setPending(record);
    try {
      const res = await api.convertDeadlineToLog(caseId, deadline.id, { ...request, operationId });
      await api.clearPendingIntent(operationId, ownerKey).catch(() => undefined);
      clearToLogPending(ownerKey, caseId, deadline.id);
      setPending(null);
      setResult(res);
      void toLogDraft.discard().catch(() => undefined);
      onNotify(
        res.completionWarning
          ? `日志已保存；${res.completionWarning}`
          : res.completed
            ? `已将「${deadline.title}」记为日志并办结原待办`
            : `已将「${deadline.title}」记为日志`
      );
      onCompleted(res);
    } catch (err) {
      if (isUnknownToLogError(err) || isPendingLockingError(err)) {
        const unknownState: ToLogPendingRecord = { ...record, state: 'unknown' };
        await api.savePendingIntent({
          operationId,
          ownerKey,
          scope: 'private',
          workspaceId: 'local',
          epoch: 0,
          caseId,
          sourceKind: 'deadline',
          sourceId: deadline.id,
          intent,
          request: record.request,
          state: 'unknown'
        }).catch(() => undefined);
        saveToLogPending(ownerKey, caseId, deadline.id, unknownState);
        setPending(unknownState);
        setError(isUnknownToLogError(err)
          ? '发送结果待核实：可能已经保存。请点「核对结果」，不要重复提交。'
          : `权限不足或已撤权（${err instanceof Error ? err.message : String(err)}），结果待核实；已保留原操作号，不会自动重发。`);
      } else {
        await api.clearPendingIntent(operationId, ownerKey).catch(() => undefined);
        clearToLogPending(ownerKey, caseId, deadline.id);
        setPending(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const recheck = async () => {
    if (!pending) return;
    if (pending.ownerKey && pending.ownerKey !== ownerKey) {
      setError('该未决请求归属其他主体，已隔离；当前身份不能核对或解除。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await api.getCollabOperation(pending.operationId);
      const view = interpretToLogLookup(response);
      setLookup(view);
      if (view.logSaved) {
        // 日志已有权威回执即解除本机未决锁（办结冲突/人工核对由 lookup 警示呈现），并刷新列表。
        await api.clearPendingIntent(pending.operationId, ownerKey).catch(() => undefined);
        clearToLogPending(ownerKey, caseId, deadline.id);
        setPending(null);
        void toLogDraft.discard().catch(() => undefined);
        onRefreshed?.();
      } else if (view.canRetry) {
        // 只有同主体权威端明确 not_found 才解除 pending；撤权/无权限/网络异常保持锁定。
        await api.clearPendingIntent(pending.operationId, ownerKey).catch(() => undefined);
        clearToLogPending(ownerKey, caseId, deadline.id);
        setPending(null);
      }
    } catch (err) {
      setError(`核对失败：${err instanceof Error ? err.message : String(err)}；未解除未决状态，不会自动重发。`);
    } finally {
      setBusy(false);
    }
  };

  const copyCurrentInput = async () => {
    try {
      await navigator.clipboard.writeText(content);
      onNotify('已复制当前日志内容');
    } catch {
      // 剪贴板不可用时保留输入框原文供手工复制
    }
  };

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 outline-none" role="dialog" aria-modal="true" aria-label="记为日志确认">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 text-xs shadow-xl space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#17243a]">{intent === 'new' ? '另记一条' : '记为日志'}</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 cursor-pointer">关闭</button>
        </div>

        <div className="rounded-md bg-stone-50 p-3 space-y-1 leading-5 text-slate-600">
          <div><span className="text-slate-400">案件</span> · {caseName}</div>
          <div><span className="text-slate-400">来源</span> · 待办「{deadline.title}」（{deadline.eventType} · {deadline.eventDate}{deadline.eventTime ? ` ${deadline.eventTime}` : ''}）</div>
          <div><span className="text-slate-400">署名</span> · {author?.name || '未署名'}</div>
        </div>

        {(converted || pending) && intent === 'default' ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-amber-900 space-y-1.5">
            <div>该待办已有转日志记录或待核实请求。默认转换只会保留一条；如另有实际工作，请选择「另记一条」。</div>
            {existingLogs.length > 0 && (
              <div className="space-y-1">
                <div className="font-medium">现有记录：</div>
                {existingLogs.slice(0, 3).map((log) => (
                  <div key={log.id} className="rounded bg-white/70 px-2 py-1">
                    {log.date} · {log.authorName || '未署名'} · {log.content.slice(0, 60)}
                    {onViewLog && <button type="button" onClick={() => onViewLog(log.id)} className="ml-2 underline cursor-pointer">查看日志</button>}
                  </div>
                ))}
              </div>
            )}
            <button
              type="button"
              disabled={Boolean(pending)}
              onClick={() => { formTouchedRef.current = true; setIntent('new'); }}
              className="rounded border border-amber-300 bg-white px-2 py-1 cursor-pointer disabled:opacity-50"
            >
              另记一条
            </button>
          </div>
        ) : intent === 'new' && existingLogs.length > 0 ? (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-2.5 space-y-1">
            <div className="font-medium text-slate-700">现有记录（另记一条会新建独立日志，不覆盖以上记录）</div>
            {existingLogs.slice(0, 3).map((log) => (
              <div key={log.id} className="text-slate-600">{log.date} · {log.authorName || '未署名'} · {log.content.slice(0, 60)}</div>
            ))}
          </div>
        ) : null}

        <fieldset disabled={Boolean(pending)} className="space-y-3 disabled:opacity-70">
        <div className="grid grid-cols-2 gap-3">
          <label className="text-slate-600">
            日志日期
            <input type="date" value={date} disabled={Boolean(pending)} onChange={(e) => { formTouchedRef.current = true; setDate(e.target.value); }} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5" />
          </label>
          <label className="flex items-start gap-2 pt-5 text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={completeDeadline}
              disabled={Boolean(pending)}
              onChange={(e) => { formTouchedRef.current = true; setCompleteDeadline(e.target.checked); }}
              className="mt-0.5 accent-[#b42343]"
            />
            <span>同时办结原待办{deadline.status !== 'pending' ? '（原待办已非待办状态）' : ''}</span>
          </label>
        </div>
        <label className="block text-slate-600">
          日志内容（可修改）
          <textarea
            rows={4}
            value={content}
            disabled={Boolean(pending)}
            onChange={(e) => { formTouchedRef.current = true; setContent(e.target.value); }}
            className="mt-1 w-full rounded border border-slate-200 px-2.5 py-2 leading-5"
          />
        </label>
        </fieldset>

        {pending && !lookup && (
          <div role="alert" className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-amber-900">
            存在未决请求：请先点「核对结果」，确认前不能重复提交；已保留原操作号 {pending.operationId}。
          </div>
        )}
        {error && <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-2.5 py-2 text-rose-700">{error}</div>}
        {lookup && (
          <div className={`rounded border px-2.5 py-2 ${lookup.logSaved ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
            {lookup.message}
            {lookup.logSaved && onViewLog && lookup.logId && (
              <button type="button" onClick={() => onViewLog(lookup.logId!)} className="ml-2 underline cursor-pointer">查看日志</button>
            )}
            {lookup.warning && <div className="mt-1">{lookup.warning}</div>}
          </div>
        )}
        {result && (
          <div className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-emerald-800 space-y-1">
            <div>
              {result.completionWarning
                ? `日志已保存；${result.completionWarning}`
                : result.completed
                  ? '日志已保存，原待办已办结。'
                  : '日志已保存；原待办按选择保留。'}
            </div>
            {onViewLog && (
              <button type="button" onClick={() => onViewLog(result.log.id)} className="underline cursor-pointer">查看日志</button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {pending && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void recheck()}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 cursor-pointer disabled:opacity-50"
            >
              核对结果
            </button>
          )}
          <button type="button" onClick={() => void copyCurrentInput()} className="rounded border border-slate-300 bg-white px-3 py-1.5 cursor-pointer">复制当前输入</button>
          <button type="button" onClick={onClose} disabled={busy} className="rounded border border-slate-300 bg-white px-3 py-1.5 cursor-pointer disabled:opacity-50">取消</button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || Boolean(result) || Boolean(pending) || Boolean(lookup?.logSaved)}
            className="brand-primary px-3 py-1.5 text-white cursor-pointer disabled:opacity-50"
          >
            {busy ? '正在处理…' : lookup?.logSaved ? '日志已保存' : pending ? '结果待核实' : intent === 'new' ? '确认另记一条' : '确认记为日志'}
          </button>
        </div>
      </div>
    </div>
  );
};
