import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Check, GripVertical, RefreshCw, X } from 'lucide-react';
import type { DeadlineParseResult, DeadlineRecord, NaturalDeadlineDraft } from '@litigation/shared';
import { api } from '../api';
import { deadlineDisplayStatus } from '../deadlineActions';
import { businessDateOf } from '../scheduleProjection';
import { DEADLINE_DRAG_MIME } from '../caseWorkspace';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { useDeadlineItemActions, type DeadlineRescheduleRequest } from './DeadlineItemActions';

interface DeadlinesPanelProps {
  focusId?: string;
  onOpenSource: (id: string, page: number) => void;
  caseId: string;
  onNotify: (message: string) => void;
  commandRequest?: { text: string; nonce: number; result?: DeadlineParseResult };
  embedded?: boolean;
  compactColumn?: boolean;
  refreshKey?: number;
  convertedDeadlineIds?: Set<string>;
  onConvertToLog?: (deadline: DeadlineRecord) => Promise<void> | void;
  onDataChanged?: () => void;
}

interface ManualDraftState {
  title: string;
  eventType: string;
  eventDate: string;
  eventTime: string;
  appealReceiptDate?: string;
  appealCriminal?: boolean;
  appealDirectDate?: boolean;
}

function todayLocalIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function addCalendarDays(isoDate: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export const DeadlinesPanel: React.FC<DeadlinesPanelProps> = ({
  caseId,
  onNotify,
  commandRequest,
  focusId,
  onOpenSource,
  embedded = false,
  compactColumn = false,
  refreshKey,
  convertedDeadlineIds,
  onConvertToLog,
  onDataChanged
}) => {
  const [deadlines, setDeadlines] = useState<DeadlineRecord[]>([]);
  const [shared, setShared] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshError, setRefreshError] = useState<string>();
  const latestLoad = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollBodyTop = () => {
    window.requestAnimationFrame(() => bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' }));
  };
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'done' | 'cancelled'>('all');
  const [manual, setManual] = useState<ManualDraftState>();
  const [confirming, setConfirming] = useState(false);
  const [planNotice, setPlanNotice] = useState('');
  const [parsing, setParsing] = useState(false);
  const [drafts, setDrafts] = useState<NaturalDeadlineDraft[]>([]);
  const [confirmDiscardIndex, setConfirmDiscardIndex] = useState<number | null>(null);
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [rescheduleRequest, setRescheduleRequest] = useState<({ id: string } & DeadlineRescheduleRequest)>();
  const rescheduleTokenRef = useRef(0);
  const manualDraft = useProtectedDraft({
    kind: 'deadline-form',
    subjectKey: draftSubjectKey({ caseId, formKind: 'manual' }),
    editorId: 'deadlines-manual',
    initialPayload: { manual: null }
  });
  const manualRestoredRef = useRef(false);
  const manualRef = useRef(manual);
  manualRef.current = manual;
  const previousManualRef = useRef<ManualDraftState | undefined>(undefined);
  useEffect(() => {
    if (!manualDraft.loaded || manualRestoredRef.current) return;
    manualRestoredRef.current = true;
    const saved = manualDraft.payload.manual as ManualDraftState | null | undefined;
    if (saved && typeof saved === 'object' && typeof saved.title === 'string'
      && !manualRef.current && manualDraft.state.savedVersion > 0) {
      setManual(saved);
    }
  }, [manualDraft.loaded, caseId]);
  useEffect(() => {
    if (!manualDraft.loaded || !manualRestoredRef.current) return;
    if (manual === undefined) {
      if (previousManualRef.current !== undefined) void manualDraft.discard().catch(() => undefined);
    } else {
      manualDraft.update({ manual });
    }
    previousManualRef.current = manual;
  }, [manual, manualDraft.loaded]);

  const load = async () => {
    const request = ++latestLoad.current;
    setLoading(true);
    setRefreshError(undefined);
    try {
      const res = await api.listDeadlines(caseId);
      if (request !== latestLoad.current) return;
      setDeadlines(res.deadlines);
      setShared(!!res.shared);
    } catch (err) {
      if (request === latestLoad.current) setRefreshError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  };
  useEffect(() => {
    setDeadlines([]);
    setShared(false);
    setDrafts([]);
    setConfirmDiscardIndex(null);
    setConvertingId(null);
    setRescheduleRequest(undefined);
    setStatusFilter('all');
    manualRestoredRef.current = false;
    setManual(undefined);
  }, [caseId]);

  useEffect(() => {
    void load();
    return () => { latestLoad.current += 1; };
  }, [caseId, refreshKey]);

  useEffect(() => {
    if (focusId && deadlines.length) {
      document.getElementById(`node-${focusId}`)?.scrollIntoView({ block: 'center' });
    }
  }, [focusId, deadlines]);

  const applyPlan = async (result: DeadlineParseResult, sourceText = '', notifyInline = true) => {
    setDrafts(result.drafts);
    setConfirmDiscardIndex(null);
    setRescheduleRequest(undefined);
    setPlanNotice(result.message || '');
    if (result.intent !== 'clarify') {
      setManual(undefined);
    }
    if (result.intent === 'cancel') {
      const msg = '请在下方找到原事项，并在该事项上确认取消。';
      setPlanNotice(msg);
      if (notifyInline) onNotify(msg);
      scrollBodyTop();
      return;
    }
    if (result.intent === 'clarify') {
      const msg = result.message || '请补充明确日期，已在下方打开新增表单。';
      setPlanNotice(msg);
      if (notifyInline) onNotify(msg);
      // 二审/终审/再审判决不自动打开上诉期新增表单，避免误导写入
      if (msg.includes('二审/终审/再审')) {
        setManual(undefined);
        scrollBodyTop();
        return;
      }
      const isAppeal = msg.includes('收到/送达判决书') || /上诉|判决/.test(sourceText);
      const isCriminal = /刑事/.test(sourceText);
      const eventType = isAppeal
        ? '上诉'
        : /开庭|庭审/.test(sourceText)
          ? '开庭'
          : /保全|续封|查封/.test(sourceText)
            ? '保全到期'
            : '其他';
      setManual({
        title: isAppeal
          ? `${isCriminal ? '刑事' : ''}一审判决上诉期届满`
          : sourceText.trim().slice(0, 80),
        eventType,
        eventDate: '',
        eventTime: '',
        appealReceiptDate: '',
        appealCriminal: isCriminal,
        appealDirectDate: false
      });
      scrollBodyTop();
      return;
    }
    if (result.drafts.length > 0) {
      scrollBodyTop();
    }
    if (result.intent !== 'reschedule' || !result.change) return;
    const change = result.change;
    const current = await api.listDeadlines(caseId);
    setDeadlines(current.deadlines);
    if (current.shared) { setPlanNotice('共享台账的日期变更请在案件总控核对。'); return; }
    const pending = current.deadlines.filter((item) =>
      item.status === 'pending' && (change.eventType || change.originalDate) &&
      (!change.eventType || change.eventType === item.eventType) &&
      (!change.originalDate || change.originalDate === item.eventDate));
    if (pending.length !== 1) {
      setPlanNotice('无法唯一定位要改期的节点，请在下方选择原事项。');
      return;
    }
    const item = pending[0];
    const token = ++rescheduleTokenRef.current;
    setRescheduleRequest({ id: item.id, date: change.eventDate, time: change.eventTime || item.eventTime || '', token });
    window.requestAnimationFrame(() => document.getElementById(`node-${item.id}`)?.scrollIntoView({ block: 'center' }));
  };

  useEffect(() => {
    if (!commandRequest?.text.trim()) return;
    setParsing(true);
    setPlanNotice('');
    setDrafts([]);
    setConfirmDiscardIndex(null);
    setRescheduleRequest(undefined);
    const apply = async () => {
      try {
        await applyPlan(
          commandRequest.result ?? await api.parseDeadlineCommand(caseId, commandRequest.text),
          commandRequest.text,
          !commandRequest.result
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setPlanNotice(msg);
        onNotify(`待办识别失败：${msg}`);
        scrollBodyTop();
      } finally {
        setParsing(false);
      }
    };
    void apply();
  }, [commandRequest?.nonce]);

  const confirmDraft = async (draft: NaturalDeadlineDraft) => {
    if (confirming) return;
    setConfirming(true);
    try {
      await api.createDeadline(caseId, {
        ...draft,
        operationId: `natural:${caseId}:${draft.eventDate}:${draft.eventType}:${draft.title}`
      });
      setDrafts((prev) => prev.filter((item) => item !== draft));
      setManual(undefined);
      await load();
      onDataChanged?.();
      onNotify('节点已确认写入本案台账');
    } catch (err) {
      onNotify(`写入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setConfirming(false);
    }
  };

  const triggerConvert = async (deadline: DeadlineRecord) => {
    if (!onConvertToLog || convertingId) return;
    setConvertingId(deadline.id);
    try {
      await onConvertToLog(deadline);
    } finally {
      setConvertingId(null);
    }
  };
  const refreshItems = async () => {
    await load();
    onDataChanged?.();
  };

  const counts = useMemo(() => ({
    all: deadlines.length,
    pending: deadlines.filter((d) => d.status === 'pending').length,
    done: deadlines.filter((d) => d.status === 'done').length,
    cancelled: deadlines.filter((d) => d.status === 'cancelled').length
  }), [deadlines]);

  const filteredDeadlines = useMemo(() => {
    if (statusFilter === 'all') return deadlines;
    return deadlines.filter((d) => d.status === statusFilter);
  }, [deadlines, statusFilter]);

  const statusFilterButtons = (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="待办状态筛选">
      {([
        ['all', `全部 (${counts.all})`],
        ['pending', `待办 (${counts.pending})`],
        ['done', `已办结 (${counts.done})`],
        ['cancelled', `已取消 (${counts.cancelled})`]
      ] as const).map(([key, label]) => (
        <button
          key={key}
          type="button"
          onClick={() => setStatusFilter(key)}
          aria-pressed={statusFilter === key}
          className={`rounded-md border px-2 py-0.5 text-[11px] cursor-pointer ${
            statusFilter === key
              ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
              : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  const containerClass = compactColumn
    ? 'flex h-full min-h-0 flex-col bg-white rounded-xl border border-slate-200 overflow-hidden'
    : embedded
      ? 'bg-stone-50 p-4'
      : 'flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-4';

  const bodyClass = compactColumn
    ? 'flex-1 min-h-0 overflow-y-auto thin-scroll p-3.5 space-y-2.5 bg-[#fafbfc]'
    : 'max-w-3xl mx-auto space-y-3';

  return (
    <section className={containerClass} aria-label="本案待办节点">
      {compactColumn && (
        <header className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900">待办事项</h2>
              <p className="text-[11px] text-slate-500 truncate">向右拖拉卡片或点「记为日志」图标，随时记入本案工作日志</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setManual(prev => prev ?? { title: '', eventType: '其他', eventDate: '', eventTime: '' })}
                className="btn-secondary px-2.5 py-1 text-xs cursor-pointer"
              >
                + 新增待办
              </button>
              <button
                type="button"
                onClick={() => void load()}
                title="刷新待办"
                className="rounded border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
          {statusFilterButtons}
        </header>
      )}

      <div ref={bodyRef} className={bodyClass}>
        {!compactColumn && (
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">本案待办事项</h2>
              <p className="text-xs text-slate-500 mt-0.5">点待办上的「记为日志」图标即可记入办案日志，或用上方 AI 副驾驶批量处理</p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setManual(prev => prev ?? { title: '', eventType: '其他', eventDate: '', eventTime: '' })} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer">+ 新增待办</button>
              <button type="button" onClick={() => void load()} title="刷新节点" className="p-2 rounded border border-slate-200 bg-white cursor-pointer">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        )}

        {!compactColumn && statusFilterButtons}

        {manual && (() => {
          const isAppealReceiptMode = manual.eventType === '上诉' && !manual.appealDirectDate;
          const appealDays = manual.appealCriminal ? 10 : 15;
          const computedAppealDate = isAppealReceiptMode && manual.appealReceiptDate
            ? addCalendarDays(manual.appealReceiptDate, appealDays)
            : '';
          const effectiveDate = isAppealReceiptMode ? computedAppealDate : manual.eventDate;
          return (
            <form
              className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5 text-xs"
              onSubmit={(event) => {
                event.preventDefault();
                if (!effectiveDate) return;
                const draftPayload: NaturalDeadlineDraft = {
                  title: manual.title.trim(),
                  eventType: manual.eventType,
                  eventDate: effectiveDate,
                  eventTime: manual.eventTime || undefined,
                  ...(isAppealReceiptMode
                    ? {
                        remindBeforeDays: manual.appealCriminal ? [7, 3, 1] : [10, 5, 3, 1],
                        notes: `${manual.appealCriminal ? '刑事一审判决法定上诉期 10 日（《刑事诉讼法》第 230 条）' : '一审判决法定上诉期 15 日（《民事诉讼法》第 171 条 / 《行政诉讼法》第 85 条）'}；依据律师确认的实际收到/送达判决书日期 ${manual.appealReceiptDate} + ${appealDays} 日计算（非判决书落款日期）`
                      }
                    : {})
                };
                void confirmDraft(draftPayload);
              }}
            >
              <div className="grid grid-cols-2 gap-2.5">
                <label className="min-w-0">事项名称<input required value={manual.title} onChange={(event) => setManual({ ...manual, title: event.target.value })} className="field-control mt-1 w-full min-w-0" /></label>
                <label className="min-w-0">事项类型<select
                  value={manual.eventType}
                  onChange={(event) => {
                    const nextType = event.target.value;
                    setManual({
                      ...manual,
                      eventType: nextType,
                      ...(nextType === '上诉' ? { appealDirectDate: false, appealReceiptDate: manual.appealReceiptDate || '' } : {})
                    });
                  }}
                  className="select-control mt-1 w-full min-w-0"
                >
                  {['其他', '开庭', '举证', '上诉', '缴费', '保全到期', '查封续期'].map((type) => <option key={type}>{type}</option>)}
                </select></label>
              </div>

              {isAppealReceiptMode ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 space-y-2">
                  <div className="font-medium text-amber-950">请确认实际收到/送达判决书日期（勿填落款日期）</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setManual({ ...manual, appealCriminal: false })}
                      className={`rounded border px-2 py-0.5 text-[11px] cursor-pointer ${!manual.appealCriminal ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]' : 'border-slate-200 bg-white text-slate-600'}`}
                    >
                      民事/行政一审（+15 日）
                    </button>
                    <button
                      type="button"
                      onClick={() => setManual({ ...manual, appealCriminal: true })}
                      className={`rounded border px-2 py-0.5 text-[11px] cursor-pointer ${manual.appealCriminal ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]' : 'border-slate-200 bg-white text-slate-600'}`}
                    >
                      刑事一审（+10 日）
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      required
                      type="date"
                      aria-label="实际收到判决书日期"
                      value={manual.appealReceiptDate || ''}
                      onChange={(event) => setManual({ ...manual, appealReceiptDate: event.target.value })}
                      className="field-control min-w-0 flex-1"
                    />
                    <button
                      type="button"
                      onClick={() => setManual({ ...manual, appealReceiptDate: todayLocalIso() })}
                      className="btn-secondary shrink-0 px-2 py-1 text-[11px] cursor-pointer"
                    >
                      今天收到
                    </button>
                  </div>
                  {computedAppealDate ? (
                    <div className="text-[11px] text-amber-900">
                      预计上诉期届满日：<strong>{computedAppealDate}</strong>（自确认收到日 {manual.appealReceiptDate} 起 +{appealDays} 日）
                    </div>
                  ) : (
                    <div className="text-[11px] text-amber-800">请先选择实际收到或电子送达回证上的日期，再计算届满日。</div>
                  )}
                  <button
                    type="button"
                    onClick={() => setManual({ ...manual, appealDirectDate: true })}
                    className="text-[11px] text-slate-500 underline cursor-pointer"
                  >
                    我已知确切届满日，直接填写
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="min-w-0">明确日期<input required type="date" value={manual.eventDate} onChange={(event) => setManual({ ...manual, eventDate: event.target.value })} className="field-control mt-1 w-full min-w-0" /></label>
                  <label className="min-w-0">时间<input type="time" value={manual.eventTime} onChange={(event) => setManual({ ...manual, eventTime: event.target.value })} className="field-control mt-1 w-full min-w-0" /></label>
                  {manual.eventType === '上诉' && (
                    <button
                      type="button"
                      onClick={() => setManual({ ...manual, appealDirectDate: false })}
                      className="col-span-2 text-left text-[11px] text-slate-500 underline cursor-pointer"
                    >
                      改为按实际收到/送达判决书日期计算
                    </button>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button type="button" className="btn-secondary px-3 py-1 cursor-pointer" onClick={() => setManual(undefined)}>放弃</button>
                <button type="submit" className="brand-primary px-3 py-1 text-white disabled:opacity-50 cursor-pointer" disabled={confirming || !manual.title.trim() || !effectiveDate}>确认写入</button>
              </div>
            </form>
          );
        })()}

        {planNotice && (
          <div role="status" className="flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
            <span className="min-w-0 flex-1">{planNotice}</span>
            <button
              type="button"
              onClick={() => setPlanNotice('')}
              aria-label="关闭提示"
              className="shrink-0 cursor-pointer rounded p-0.5 text-amber-700 hover:bg-amber-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {refreshError && (
          <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
            待办清单刷新失败，{refreshError}。<button type="button" onClick={() => void load()} className="ml-2 cursor-pointer underline">重新刷新</button>
          </div>
        )}

        {parsing && (
          <div className="rounded-lg border border-blue-100 bg-blue-50/70 px-4 py-2.5 text-xs text-blue-800">
            正在识别节点事项与日期…
          </div>
        )}

        {drafts.length > 0 && (
          <section className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">请确认识别结果</h3>
              <p className="mt-1 text-[11px] text-slate-500">请核对事项和日期。点击确认才会写入台账。</p>
            </div>
            {drafts.map((draft, index) => (
              <div key={`${draft.title}-${draft.eventDate}-${index}`} className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold text-slate-900">{draft.title}</div>
                <div className="mt-1 text-[11px] text-slate-600">{draft.eventType} · {draft.eventDate}{draft.eventTime ? ` ${draft.eventTime}` : ''}{draft.place ? ` · ${draft.place}` : ''}</div>
                {/上诉/.test(draft.eventType) && (
                  <div className="mt-1.5 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                    请确认计算基准日为<strong>实际收到/送达判决书日期</strong>（判决书落款日期往往不是收到日期）
                  </div>
                )}
                {draft.notes && <div className="mt-1 text-[10px] text-slate-400">{draft.notes}</div>}
                <div className="mt-3 flex justify-end gap-2">
                  {confirmDiscardIndex === index ? (
                    <span className="flex items-center gap-1.5 text-[11px]">
                      <span className="text-rose-700">确认放弃「{draft.title || '未命名事项'}」？</span>
                      <button
                        type="button"
                        onClick={() => {
                          setDrafts((prev) => prev.filter((_, i) => i !== index));
                          setConfirmDiscardIndex(null);
                        }}
                        className="rounded bg-rose-700 px-2.5 py-1.5 font-medium text-white cursor-pointer"
                      >
                        确认放弃
                      </button>
                      <button type="button" onClick={() => setConfirmDiscardIndex(null)} className="rounded border border-slate-200 px-2.5 py-1.5 cursor-pointer">保留</button>
                    </span>
                  ) : (
                    <button type="button" onClick={() => setConfirmDiscardIndex(index)} className="flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-500 cursor-pointer"><X className="w-3 h-3" />放弃</button>
                  )}
                  <button type="button" disabled={confirming} onClick={() => void confirmDraft(draft)} className="flex items-center gap-1 rounded brand-primary px-3 py-1.5 text-[11px] text-white cursor-pointer"><Check className="w-3 h-3" />确认写入</button>
                </div>
              </div>
            ))}
          </section>
        )}

        {filteredDeadlines.map((d) => (
          <DeadlineCard
            key={d.id}
            deadline={d}
            shared={shared}
            compactColumn={compactColumn}
            focusId={focusId}
            dragging={draggingId === d.id}
            converted={Boolean(convertedDeadlineIds?.has(d.id))}
            converting={convertingId === d.id}
            rescheduleRequest={rescheduleRequest?.id === d.id ? rescheduleRequest : undefined}
            onConvertToLog={onConvertToLog ? triggerConvert : undefined}
            onChanged={refreshItems}
            onOpenSource={onOpenSource}
            onNotify={onNotify}
            onDragStart={setDraggingId}
            onDragEnd={() => setDraggingId(null)}
          />
        ))}

        {!loading && !refreshError && filteredDeadlines.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-400 space-y-1.5">
            <CalendarClock className="mx-auto w-6 h-6 text-slate-300" />
            <div>{deadlines.length === 0 ? '本案还没有待办事项。可点右上角「新增待办」或在上方 AI 主控对话框直接批量添加。' : '当前筛选下暂无待办事项'}</div>
          </div>
        )}
      </div>
    </section>
  );
};

interface DeadlineCardProps {
  deadline: DeadlineRecord;
  shared: boolean;
  compactColumn: boolean;
  focusId?: string;
  dragging: boolean;
  converted: boolean;
  converting: boolean;
  rescheduleRequest?: DeadlineRescheduleRequest;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onConvertToLog?: (deadline: DeadlineRecord) => Promise<void> | void;
  onChanged: () => Promise<void> | void;
  onOpenSource: (id: string, page: number) => void;
  onNotify: (message: string) => void;
}

const DeadlineCard: React.FC<DeadlineCardProps> = ({
  deadline: d,
  shared,
  compactColumn,
  focusId,
  dragging,
  converted,
  converting,
  rescheduleRequest,
  onDragStart,
  onDragEnd,
  onConvertToLog,
  onChanged,
  onOpenSource,
  onNotify
}) => {
  const displayStatus = deadlineDisplayStatus(d, businessDateOf(new Date().toISOString()) || todayLocalIso());
  const actions = useDeadlineItemActions(d, {
    shared: shared || d.sourceKind === 'shared',
    converting,
    converted,
    onConvertToLog,
    onChanged,
    onNotify,
    rescheduleRequest
  });
  const canDrag = !actions.expanded;
  return (
    <section
      id={`node-${d.id}`}
      data-deadline-id={d.id}
      draggable={canDrag}
      onDragStart={(event) => {
        if (!canDrag) return;
        event.dataTransfer.effectAllowed = 'copyMove';
        event.dataTransfer.setData(DEADLINE_DRAG_MIME, d.id);
        event.dataTransfer.setData('text/plain', d.id);
        onDragStart(d.id);
      }}
      onDragEnd={onDragEnd}
      className={`overflow-hidden rounded-xl bg-white border p-3.5 space-y-2.5 transition-all ${
        dragging
          ? 'border-[#b42343] opacity-55 shadow-md ring-2 ring-[#f4e1e6]'
          : focusId === d.id
            ? 'border-[#b42343] ring-2 ring-[#f9edf0]'
            : 'border-slate-200 hover:border-slate-300'
      } ${canDrag ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      <div className={compactColumn ? 'flex flex-col gap-2' : 'flex items-start justify-between gap-2.5'}>
        <div className="min-w-0 flex-1 flex items-start gap-2">
          <span
            className="mt-0.5 shrink-0 text-slate-300 hover:text-[#b42343]"
            title="拖到右侧日志区即可转为本案工作日志"
            aria-hidden="true"
          >
            <GripVertical className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-semibold text-slate-900 break-words leading-5">{d.title}</span>
              <span className={`shrink-0 text-[10px] px-2 py-0.5 rounded ${displayStatus === '逾期' ? 'bg-rose-100 text-rose-700' : d.status === 'pending' ? 'bg-amber-100 text-amber-800' : d.status === 'done' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                {displayStatus}
              </span>
              {converted && (
                <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                  已转日志
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
              <span className="break-words">{d.eventType} · {d.eventDate}{d.eventTime ? ` ${d.eventTime}` : ''}{d.place ? ` · ${d.place}` : ''}</span>
              {!!d.remindBeforeDays?.length && <span className="shrink-0 text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded" title="提前天数仅作工作台记录和查看。目前不保证桌面通知或定时推送，请另行安排提醒。">提前 {d.remindBeforeDays.join('、')} 天 · 提前天数仅作工作台记录和查看。目前不保证桌面通知或定时推送，请另行安排提醒。</span>}
            </div>
          </div>
        </div>
        <div className={compactColumn ? 'flex flex-wrap items-center justify-end gap-1.5 border-t border-slate-100 pt-2' : 'flex shrink-0 items-center justify-end'}>
          {actions.toolbar}
        </div>
      </div>

      {d.locallyEdited && <div className="text-[10px] text-amber-700">已人工修改；{d.sourceKind === 'shared' ? '仅覆盖工作台本地视图' : '同步时保留此修改'}</div>}

      {d.sourceDocId && (
        <div>
          <button type="button" className="text-[11px] text-[#334c6d] underline cursor-pointer" onClick={() => onOpenSource(d.sourceDocId!, Number(d.notes?.match(/来源第(\d+)页/)?.[1] || 1))}>
            查看原件
          </button>
        </div>
      )}

      {(d.preservationCourt || d.propertySummary) && (
        <div className="rounded bg-amber-50 px-3 py-2 text-[11px] leading-5 text-slate-600">
          {d.preservationCourt && <div>保全法院：{d.preservationCourt}</div>}
          {d.propertySummary && <div>财产摘要：{d.propertySummary}</div>}
        </div>
      )}

      {(d.notes || d.result) && <div className="text-xs text-slate-600 whitespace-pre-wrap">{d.result || d.notes}</div>}

      {actions.panels}
    </section>
  );
};
