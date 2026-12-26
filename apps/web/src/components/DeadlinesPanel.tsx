import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CalendarClock, Check, ChevronDown, GripVertical, Pencil, RefreshCw, X } from 'lucide-react';
import type { DeadlineParseResult, DeadlineRecord, NaturalDeadlineDraft } from '@litigation/shared';
import { api } from '../api';
import { DEADLINE_DRAG_MIME } from '../caseWorkspace';
import { DeadlineEditorModal } from './DeadlineEditorModal';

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
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'done'>('all');
  const [manual, setManual] = useState<ManualDraftState>();
  const [confirming, setConfirming] = useState(false);
  const [planNotice, setPlanNotice] = useState('');
  const [parsing, setParsing] = useState(false);
  const [drafts, setDrafts] = useState<NaturalDeadlineDraft[]>([]);
  const [resultDrafts, setResultDrafts] = useState<Record<string, string>>({});
  const [nextDrafts, setNextDrafts] = useState<Record<string, { eventDate: string; title: string }>>({});
  const [expandedActionId, setExpandedActionId] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [move, setMove] = useState<{ id: string; date: string; time: string; expected: string }>();
  const [editing, setEditing] = useState<DeadlineRecord | null>(null);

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
  const closeAndRefresh = () => {
    setEditing(null);
    void load();
    onDataChanged?.();
  };
  useEffect(() => {
    setDeadlines([]);
    setShared(false);
    setEditing(null);
    setDrafts([]);
    setExpandedActionId(null);
    setMove(undefined);
    setStatusFilter('all');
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
    setMove(undefined);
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
    setMove({ id: item.id, date: change.eventDate, time: change.eventTime || item.eventTime || '', expected: item.updatedAt });
    setExpandedActionId(null);
    window.requestAnimationFrame(() => document.getElementById(`node-${item.id}`)?.scrollIntoView({ block: 'center' }));
  };

  useEffect(() => {
    if (!commandRequest?.text.trim()) return;
    setParsing(true);
    setPlanNotice('');
    setDrafts([]);
    setMove(undefined);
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

  const complete = async (deadline: DeadlineRecord) => {
    if (completingId) return;
    const result = (resultDrafts[deadline.id] || '').trim();
    const nextDraft = nextDrafts[deadline.id];
    const isPreservation = /保全|续封/.test(deadline.eventType);
    setCompletingId(deadline.id);
    try {
      await api.completeDeadline(deadline.id, {
        expectedUpdatedAt: deadline.updatedAt,
        result,
        next: nextDraft?.eventDate ? {
          eventType: isPreservation ? '保全到期' : '其他',
          title: nextDraft.title || (isPreservation ? '下一次保全到期' : '后续跟进'),
          eventDate: nextDraft.eventDate,
          ...(isPreservation ? {
            propertySummary: deadline.propertySummary,
            preservationCourt: deadline.preservationCourt,
            relatedDeadlineId: deadline.id,
            remindBeforeDays: [30, 15, 7, 1]
          } : {})
        } : undefined
      });
      setExpandedActionId(null);
      await load();
      onDataChanged?.();
      onNotify(result ? '已记录备注并办结该事项' : '事项已办结');
    } catch (err) {
      onNotify(`办结失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCompletingId(null);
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

  const counts = useMemo(() => ({
    all: deadlines.length,
    pending: deadlines.filter((d) => d.status === 'pending').length,
    done: deadlines.filter((d) => d.status === 'done').length
  }), [deadlines]);

  const filteredDeadlines = useMemo(() => {
    if (statusFilter === 'all') return deadlines;
    return deadlines.filter((d) => d.status === statusFilter);
  }, [deadlines, statusFilter]);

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
              <p className="text-[11px] text-slate-500 truncate">向右拖拉卡片或点「转日志」，随时记入本案工作日志</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setManual({ title: '', eventType: '其他', eventDate: '', eventTime: '' })}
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
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['all', `全部 (${counts.all})`],
              ['pending', `待办 (${counts.pending})`],
              ['done', `已办结 (${counts.done})`]
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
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
        </header>
      )}

      <div ref={bodyRef} className={bodyClass}>
        {!compactColumn && (
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">本案待办事项</h2>
              <p className="text-xs text-slate-500 mt-0.5">点击「转日志」即可记入办案日志，或用上方 AI 副驾驶批量处理</p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setManual({ title: '', eventType: '其他', eventDate: '', eventTime: '' })} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer">+ 新增待办</button>
              <button type="button" onClick={() => void load()} title="刷新节点" className="p-2 rounded border border-slate-200 bg-white cursor-pointer">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        )}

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
                  <button type="button" onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== index))} className="flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-500 cursor-pointer"><X className="w-3 h-3" />放弃</button>
                  <button type="button" disabled={confirming} onClick={() => void confirmDraft(draft)} className="flex items-center gap-1 rounded brand-primary px-3 py-1.5 text-[11px] text-white cursor-pointer"><Check className="w-3 h-3" />确认写入</button>
                </div>
              </div>
            ))}
          </section>
        )}

        {filteredDeadlines.map((d) => {
          const isActionOpen = expandedActionId === d.id;
          const isMoveOpen = move?.id === d.id;
          const isConverted = Boolean(convertedDeadlineIds?.has(d.id));
          const canDrag = !isActionOpen && !isMoveOpen;
          return (
            <section
              id={`node-${d.id}`}
              key={d.id}
              data-deadline-id={d.id}
              draggable={canDrag}
              onDragStart={(event) => {
                if (!canDrag) return;
                event.dataTransfer.effectAllowed = 'copyMove';
                event.dataTransfer.setData(DEADLINE_DRAG_MIME, d.id);
                event.dataTransfer.setData('text/plain', d.id);
                setDraggingId(d.id);
              }}
              onDragEnd={() => setDraggingId(null)}
              className={`overflow-hidden rounded-xl bg-white border p-3.5 space-y-2.5 transition-all ${
                draggingId === d.id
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
                      <span className={`shrink-0 text-[10px] px-2 py-0.5 rounded ${d.status === 'pending' ? 'bg-amber-100 text-amber-800' : d.status === 'done' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                        {d.status === 'pending' ? '待办' : d.status === 'done' ? '已办结' : '已取消'}
                      </span>
                      {isConverted && (
                        <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                          已转日志
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                      <span className="break-words">{d.eventType} · {d.eventDate}{d.eventTime ? ` ${d.eventTime}` : ''}{d.place ? ` · ${d.place}` : ''}</span>
                      {!!d.remindBeforeDays?.length && <span className="shrink-0 text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">提前 {d.remindBeforeDays.join('、')} 天</span>}
                    </div>
                  </div>
                </div>
                <div className={compactColumn ? 'flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2' : 'flex shrink-0 flex-wrap items-center justify-end gap-1'}>
                  {onConvertToLog && (
                    <button
                      type="button"
                      disabled={convertingId === d.id}
                      onClick={() => void triggerConvert(d)}
                      title={isConverted ? '该待办已有日志；如另有实际工作可另记一条' : '先确认日期、内容与是否同时办结，再记为工作日志'}
                      className="flex items-center gap-1 rounded border border-[#e7c9d2] bg-[#fdf7f8] px-2 py-1 text-[11px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] disabled:opacity-50 cursor-pointer"
                    >
                      <ArrowRight className="h-3 w-3" />
                      {convertingId === d.id ? '处理中…' : isConverted ? '另记一条' : '记为日志'}
                    </button>
                  )}
                  <button type="button" onClick={() => { setEditing(d); setMove(undefined); setExpandedActionId(null); }} title="修改或删除待办" aria-label={`修改 ${d.title}`} className="rounded border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 cursor-pointer"><Pencil className="h-3 w-3" /></button>
                  {d.status === 'pending' && (
                    <>
                    {!shared && (
                      <button
                        type="button"
                        onClick={() => {
                          setExpandedActionId(null);
                          setMove(isMoveOpen ? undefined : { id: d.id, date: d.eventDate, time: d.eventTime || '', expected: d.updatedAt });
                        }}
                        className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        改期
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={completingId === d.id}
                      onClick={() => void complete(d)}
                      title="直接办结（无需填写具体情况）"
                      className="flex items-center gap-1 rounded brand-primary px-2 py-1 text-[11px] text-white cursor-pointer disabled:opacity-60"
                    >
                      <Check className="w-3 h-3" />{completingId === d.id ? '办结中…' : '办结'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMove(undefined);
                        setExpandedActionId(isActionOpen ? null : d.id);
                      }}
                      title="展开填写可选备注、派生下步节点或取消"
                      className={`flex items-center gap-0.5 rounded border px-2 py-1 text-[11px] cursor-pointer ${isActionOpen ? 'border-[#e2bdc8] bg-[#f9edf0] text-[#9f1e3a]' : 'border-slate-200 text-slate-500 hover:bg-slate-50'}`}
                    >
                      <span>更多</span>
                      <ChevronDown className={`w-3 h-3 transition-transform ${isActionOpen ? 'rotate-180' : ''}`} />
                    </button>
                    </>
                  )}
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

              {d.status === 'pending' && isMoveOpen && move && (
                <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
                  <input aria-label="新日期" type="date" value={move.date} onChange={e => setMove({ ...move, date: e.target.value })} className="field-control" />
                  <input aria-label="新时间" type="time" value={move.time} onChange={e => setMove({ ...move, time: e.target.value })} className="field-control" />
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.rescheduleDeadline(d.id, move.date, move.time, move.expected);
                        setMove(undefined);
                        await load();
                        onDataChanged?.();
                        onNotify('节点日期已更新');
                      } catch (err) {
                        onNotify(String(err));
                      }
                    }}
                    className="brand-primary px-3 py-1 text-white text-[11px] cursor-pointer"
                  >
                    确认改期
                  </button>
                  <button type="button" onClick={() => setMove(undefined)} className="btn-secondary px-2.5 py-1 text-[11px] cursor-pointer">取消</button>
                </div>
              )}

              {d.status === 'pending' && isActionOpen && (
                <div className="pt-2.5 border-t border-slate-100 space-y-2">
                  <textarea
                    value={resultDrafts[d.id] || ''}
                    onChange={(e) => setResultDrafts({ ...resultDrafts, [d.id]: e.target.value })}
                    placeholder="办理备注（可选，不填也可直接点上方「办结」）"
                    className="w-full p-2 rounded border border-slate-200 text-xs"
                    rows={2}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      aria-label="下一节点标题"
                      placeholder={/保全|续封/.test(d.eventType) ? '下一次到期节点标题（可选）' : '下一节点标题（可选）'}
                      value={nextDrafts[d.id]?.title || ''}
                      onChange={(e) => setNextDrafts({ ...nextDrafts, [d.id]: { title: e.target.value, eventDate: nextDrafts[d.id]?.eventDate || '' } })}
                      className="p-2 rounded border border-slate-200 text-xs"
                    />
                    <input
                      aria-label="下一节点日期"
                      type="date"
                      value={nextDrafts[d.id]?.eventDate || ''}
                      onChange={(e) => setNextDrafts({ ...nextDrafts, [d.id]: { title: nextDrafts[d.id]?.title || '', eventDate: e.target.value } })}
                      className="p-2 rounded border border-slate-200 text-xs"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.updateDeadline(d.id, { status: 'cancelled', result: resultDrafts[d.id] || '律师确认取消', expectedUpdatedAt: d.updatedAt });
                          setExpandedActionId(null);
                          await load();
                          onDataChanged?.();
                        } catch (err) {
                          onNotify(String(err));
                        }
                      }}
                      className="px-3 py-1.5 rounded border border-slate-200 text-xs text-slate-500 cursor-pointer"
                    >
                      取消节点
                    </button>
                    <button
                      type="button"
                      disabled={completingId === d.id}
                      onClick={() => void complete(d)}
                      className="px-3 py-1.5 rounded brand-primary text-white text-xs flex items-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      <Check className="w-3.5 h-3.5" />{completingId === d.id ? '办结中…' : '保存并办结'}
                    </button>
                  </div>
                </div>
              )}
            </section>
          );
        })}

        {!loading && !refreshError && filteredDeadlines.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-400 space-y-1.5">
            <CalendarClock className="mx-auto w-6 h-6 text-slate-300" />
            <div>{deadlines.length === 0 ? '本案还没有待办事项。可点右上角「新增待办」或在上方 AI 主控对话框直接批量添加。' : '当前筛选下暂无待办事项'}</div>
          </div>
        )}
      </div>
      {editing && (
        <DeadlineEditorModal
          deadline={editing}
          onClose={() => setEditing(null)}
          onSaved={saved => {
            setDeadlines(previous => previous.map(item => item.id === saved.id ? saved : item)
              .sort((a, b) => a.eventDate.localeCompare(b.eventDate) || (a.eventTime || '').localeCompare(b.eventTime || '')));
            closeAndRefresh();
          }}
          onDeleted={result => {
            const deletedIds = new Set(result.deletedIds ?? [result.id]);
            setDeadlines(previous => previous.filter(item => !deletedIds.has(item.id)));
            closeAndRefresh();
          }}
          onRefresh={closeAndRefresh}
          onNotify={onNotify}
        />
      )}
    </section>
  );
};
