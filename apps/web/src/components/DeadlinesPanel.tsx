import React, { useEffect, useRef, useState } from 'react';
import { CalendarClock, Check, ChevronDown, Pencil, RefreshCw, X } from 'lucide-react';
import type { DeadlineParseResult, DeadlineRecord, NaturalDeadlineDraft } from '@litigation/shared';
import { api } from '../api';
import { DeadlineEditorModal } from './DeadlineEditorModal';

interface DeadlinesPanelProps {
  focusId?: string;
  onOpenSource: (id: string, page: number) => void;
  caseId: string;
  onNotify: (message: string) => void;
  commandRequest?: { text: string; nonce: number; result?: DeadlineParseResult };
  embedded?: boolean;
  refreshKey?: number;
}

export const DeadlinesPanel: React.FC<DeadlinesPanelProps> = ({ caseId, onNotify, commandRequest, focusId, onOpenSource, embedded = false, refreshKey }) => {
  const [deadlines, setDeadlines] = useState<DeadlineRecord[]>([]);
  const [shared, setShared] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshError, setRefreshError] = useState<string>();
  const latestLoad = useRef(0);
  const [manual, setManual] = useState<{ title: string; eventType: string; eventDate: string; eventTime: string }>();
  const [confirming, setConfirming] = useState(false);
  const [planNotice, setPlanNotice] = useState('');
  const [parsing, setParsing] = useState(false);
  const [drafts, setDrafts] = useState<NaturalDeadlineDraft[]>([]);
  const [resultDrafts, setResultDrafts] = useState<Record<string, string>>({});
  const [nextDrafts, setNextDrafts] = useState<Record<string, { eventDate: string; title: string }>>({});
  const [expandedActionId, setExpandedActionId] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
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
  };
  useEffect(() => {
    setDeadlines([]);
    setShared(false);
    setEditing(null);
    setDrafts([]);
    setExpandedActionId(null);
    setMove(undefined);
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

  const applyPlan = async (result: DeadlineParseResult) => {
    setDrafts(result.drafts);
    setMove(undefined);
    setPlanNotice(result.message || '');
    if (result.intent === 'cancel') {
      setPlanNotice('请在下方找到原事项，并在该事项上确认取消。');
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
        await applyPlan(commandRequest.result ?? await api.parseDeadlineCommand(caseId, commandRequest.text));
      } catch (error) {
        setPlanNotice(error instanceof Error ? error.message : String(error));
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
      onNotify(result ? '已记录备注并办结该事项' : '事项已办结');
    } catch (err) {
      onNotify(`办结失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCompletingId(null);
    }
  };

  return (
    <main className={embedded ? 'bg-stone-50 p-4' : 'flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-4'}>
      <div className="max-w-3xl mx-auto space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">节点台账</h2>
            <p className="text-xs text-slate-500 mt-0.5">到「办案」页说出事项与明确日期，即可回到这里确认写入</p>
          </div>
          <div className="flex items-center gap-2">
          <button type="button" onClick={() => setManual({ title: '', eventType: '其他', eventDate: '', eventTime: '' })} className="btn-secondary px-3 py-1.5 text-xs">手动添加</button>
          <button onClick={() => void load()} title="刷新节点" className="p-2 rounded border border-slate-200 bg-white cursor-pointer">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          </div>
        </div>

        {manual && <form className="rounded-xl border border-slate-200 bg-white p-3 grid grid-cols-2 gap-3 text-xs" onSubmit={(event) => {
          event.preventDefault();
          void confirmDraft({ ...manual, title: manual.title.trim(), eventTime: manual.eventTime || undefined });
        }}>
          <label>事项名称<input required value={manual.title} onChange={(event) => setManual({ ...manual, title: event.target.value })} className="field-control mt-1 w-full" /></label>
          <label>事项类型<select value={manual.eventType} onChange={(event) => setManual({ ...manual, eventType: event.target.value })} className="select-control mt-1 w-full">
            {['其他', '开庭', '举证', '上诉', '缴费', '保全到期', '查封续期'].map((type) => <option key={type}>{type}</option>)}
          </select></label>
          <label>明确日期<input required type="date" value={manual.eventDate} onChange={(event) => setManual({ ...manual, eventDate: event.target.value })} className="field-control mt-1 w-full" /></label>
          <label>时间<input type="time" value={manual.eventTime} onChange={(event) => setManual({ ...manual, eventTime: event.target.value })} className="field-control mt-1 w-full" /></label>
          <div className="col-span-2 flex justify-end gap-2">
            <button type="button" className="btn-secondary px-3 py-1" onClick={() => setManual(undefined)}>放弃</button>
            <button type="submit" className="brand-primary px-3 py-1 text-white disabled:opacity-50" disabled={confirming || !manual.title.trim() || !manual.eventDate}>确认写入</button>
          </div>
        </form>}

        {planNotice && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">{planNotice}</p>}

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
                {draft.notes && <div className="mt-1 text-[10px] text-slate-400">{draft.notes}</div>}
                <div className="mt-3 flex justify-end gap-2">
                  <button onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== index))} className="flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-500 cursor-pointer"><X className="w-3 h-3" />放弃</button>
                  <button disabled={confirming} onClick={() => void confirmDraft(draft)} className="flex items-center gap-1 rounded brand-primary px-3 py-1.5 text-[11px] text-white cursor-pointer"><Check className="w-3 h-3" />确认写入</button>
                </div>
              </div>
            ))}
          </section>
        )}

        {deadlines.map((d) => {
          const isActionOpen = expandedActionId === d.id;
          const isMoveOpen = move?.id === d.id;
          return (
            <section id={`node-${d.id}`} key={d.id} className="rounded-xl bg-white border border-slate-200 p-3.5 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-900">{d.title}</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded ${d.status === 'pending' ? 'bg-amber-100 text-amber-800' : d.status === 'done' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                      {d.status === 'pending' ? '待办' : d.status === 'done' ? '已办结' : '已取消'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                    <span>{d.eventType} · {d.eventDate}{d.eventTime ? ` ${d.eventTime}` : ''}{d.place ? ` · ${d.place}` : ''}</span>
                    {!!d.remindBeforeDays?.length && <span className="text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">提前 {d.remindBeforeDays.join('、')} 天</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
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
                        className="rounded border border-slate-200 px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        改期
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={completingId === d.id}
                      onClick={() => void complete(d)}
                      title="直接办结（无需填写具体情况）"
                      className="flex items-center gap-1 rounded brand-primary px-2.5 py-1 text-[11px] text-white cursor-pointer disabled:opacity-60"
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
                  <button className="text-[11px] text-[#334c6d] underline cursor-pointer" onClick={() => onOpenSource(d.sourceDocId!, Number(d.notes?.match(/来源第(\d+)页/)?.[1] || 1))}>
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
                    onClick={async () => {
                      try {
                        await api.rescheduleDeadline(d.id, move.date, move.time, move.expected);
                        setMove(undefined);
                        await load();
                        onNotify('节点日期已更新');
                      } catch (err) {
                        onNotify(String(err));
                      }
                    }}
                    className="brand-primary px-3 py-1 text-white text-[11px] cursor-pointer"
                  >
                    确认改期
                  </button>
                  <button onClick={() => setMove(undefined)} className="btn-secondary px-2.5 py-1 text-[11px] cursor-pointer">取消</button>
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
                      onClick={async () => {
                        try {
                          await api.updateDeadline(d.id, { status: 'cancelled', result: resultDrafts[d.id] || '律师确认取消', expectedUpdatedAt: d.updatedAt });
                          setExpandedActionId(null);
                          await load();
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

        {!loading && !refreshError && deadlines.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-400 space-y-1.5">
            <CalendarClock className="mx-auto w-6 h-6 text-slate-300" />
            <div>本案还没有节点。可到「办案」页说出事项和明确日期，再生成节点候选。</div>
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
    </main>
  );
};
