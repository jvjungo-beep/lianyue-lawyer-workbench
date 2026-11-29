import React, { useEffect, useState } from 'react';
import { CalendarClock, Check, ChevronDown, RefreshCw, X } from 'lucide-react';
import type { DeadlineRecord, NaturalDeadlineDraft } from '@litigation/shared';
import { api } from '../api';

interface DeadlinesPanelProps {
  focusId?: string;
  onOpenSource: (id: string, page: number) => void;
  caseId: string;
  onNotify: (message: string) => void;
  commandRequest?: { text: string; nonce: number };
  embedded?: boolean;
}

export const DeadlinesPanel: React.FC<DeadlinesPanelProps> = ({ caseId, onNotify, commandRequest, focusId, onOpenSource, embedded = false }) => {
  const [deadlines, setDeadlines] = useState<DeadlineRecord[]>([]);
  const [shared, setShared] = useState(false);
  const [loading, setLoading] = useState(false);
  const [command, setCommand] = useState('');
  const [parsing, setParsing] = useState(false);
  const [drafts, setDrafts] = useState<NaturalDeadlineDraft[]>([]);
  const [resultDrafts, setResultDrafts] = useState<Record<string, string>>({});
  const [nextDrafts, setNextDrafts] = useState<Record<string, { eventDate: string; title: string }>>({});
  const [expandedActionId, setExpandedActionId] = useState<string | null>(null);
  const [move, setMove] = useState<{ id: string; date: string; time: string; expected: string }>();
  const [preservation, setPreservation] = useState({ title: '保全到期', eventDate: '', propertySummary: '', preservationCourt: '' });

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.listDeadlines(caseId);
      setDeadlines(res.deadlines);
      setShared(!!res.shared);
    } catch (err) {
      onNotify(`节点读取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    setDrafts([]);
    setExpandedActionId(null);
    setMove(undefined);
    void load();
  }, [caseId]);

  useEffect(() => {
    if (focusId && deadlines.length) {
      document.getElementById(`node-${focusId}`)?.scrollIntoView({ block: 'center' });
    }
  }, [focusId, deadlines]);

  const parse = async (text = command) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setCommand(trimmed);
    if (/改期|改到|改至|顺延|取消/.test(trimmed)) {
      setDrafts([]);
      const current = await api.listDeadlines(caseId).catch(() => null);
      const pending = (current?.deadlines || []).filter(d => d.status === 'pending' && (!/庭/.test(trimmed) || d.eventType === '开庭'));
      if (current?.shared) { onNotify('共享台账的日期变更请在案件总控核对'); return; }
      if (pending.length === 1 && !/取消/.test(trimmed)) {
        const d = pending[0];
        const expression = trimmed.split(/改期至|改期到|改到|改至|顺延到|顺延至|改期/).pop()?.trim();
        const suggestion = expression ? (await api.parseDeadlineCommand(caseId, expression).catch(() => null))?.drafts[0] : undefined;
        setMove({ id: d.id, date: suggestion?.eventDate || d.eventDate, time: suggestion?.eventTime || d.eventTime || '', expected: d.updatedAt });
        setExpandedActionId(null);
        document.getElementById(`node-${d.id}`)?.scrollIntoView({ block: 'center' });
      }
      onNotify('请在原节点核对新日期，或选择取消节点');
      return;
    }
    setParsing(true);
    try {
      const res = await api.parseDeadlineCommand(caseId, trimmed);
      setDrafts(res.drafts);
      if (res.drafts.length === 0) onNotify('没有形成节点候选，请在下方补充明确日期');
    } catch (err) {
      setDrafts([]);
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  };

  useEffect(() => {
    if (!commandRequest?.text.trim()) return;
    setCommand(commandRequest.text);
    void parse(commandRequest.text);
  }, [commandRequest?.nonce]);

  const confirmDraft = async (draft: NaturalDeadlineDraft) => {
    try {
      if (/改期|改到|改至|顺延|取消/.test(command)) {
        onNotify('请在原节点上选择改期或取消');
        return;
      }
      await api.createDeadline(caseId, {
        ...draft,
        operationId: `natural:${caseId}:${draft.eventDate}:${draft.eventType}:${draft.title}`
      });
      setDrafts((prev) => prev.filter((item) => item !== draft));
      await load();
      onNotify('节点已确认写入本案台账');
    } catch (err) {
      onNotify(`写入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const complete = async (deadline: DeadlineRecord) => {
    const result = (resultDrafts[deadline.id] || '').trim();
    if (!result) {
      onNotify('办结前必须填写实际结果');
      return;
    }
    const nextDraft = nextDrafts[deadline.id];
    const isPreservation = /保全|续封/.test(deadline.eventType);
    try {
      await api.completeDeadline(deadline.id, {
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
      onNotify('已记录结果并办结原节点');
    } catch (err) {
      onNotify(`回填失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <main className={embedded ? 'bg-stone-50 p-4' : 'flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-4'}>
      <div className="max-w-3xl mx-auto space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">节点台账</h2>
            <p className="text-[11px] text-slate-500 mt-0.5">在页面底部统一输入框直接说出事项与明确日期，即可在此确认写入</p>
          </div>
          <button onClick={() => void load()} title="刷新节点" className="p-2 rounded border border-slate-200 bg-white cursor-pointer">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {!shared && (
          <details className="rounded-lg border border-amber-200 bg-amber-50/40 p-3 text-xs">
            <summary className="cursor-pointer font-medium text-slate-700">登记保全到期（需对照裁定书手工录到期日）</summary>
            <form className="mt-3 space-y-2" onSubmit={async (event) => {
              event.preventDefault();
              try {
                await api.createDeadline(caseId, {
                  eventType: '保全到期',
                  title: preservation.title.trim(),
                  eventDate: preservation.eventDate,
                  propertySummary: preservation.propertySummary.trim() || undefined,
                  preservationCourt: preservation.preservationCourt.trim() || undefined,
                  notes: '到期日由律师依据法院文书人工登记，系统未推算法定期限。'
                });
                setPreservation({ title: '保全到期', eventDate: '', propertySummary: '', preservationCourt: '' });
                await load();
                onNotify('已登记保全到期，将按提前 30、15、7、1 天提醒');
              } catch (err) {
                onNotify(`保全登记失败：${err instanceof Error ? err.message : String(err)}`);
              }
            }}>
              <div className="grid grid-cols-2 gap-2">
                <input required aria-label="保全事项名称" value={preservation.title} onChange={(event) => setPreservation({ ...preservation, title: event.target.value })} placeholder="保全事项名称" className="field-control" />
                <input required aria-label="保全到期日" type="date" value={preservation.eventDate} onChange={(event) => setPreservation({ ...preservation, eventDate: event.target.value })} className="field-control" />
              </div>
              <input aria-label="保全法院" value={preservation.preservationCourt} onChange={(event) => setPreservation({ ...preservation, preservationCourt: event.target.value })} placeholder="保全法院（以裁定书为准）" className="field-control w-full" />
              <textarea aria-label="财产摘要" value={preservation.propertySummary} onChange={(event) => setPreservation({ ...preservation, propertySummary: event.target.value })} placeholder="财产摘要，例如：被申请人名下某银行账户、某处房产" rows={2} className="w-full rounded border border-slate-200 bg-white p-2 text-xs" />
              <div className="flex items-center justify-between gap-3">
                <span className="text-[10px] leading-5 text-slate-500">只记录法院文书载明的实际到期日，不根据财产类型猜期限。</span>
                <button type="submit" className="shrink-0 rounded brand-primary px-3 py-1.5 text-white cursor-pointer">确认登记</button>
              </div>
            </form>
          </details>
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
              <p className="mt-1 text-[11px] text-slate-500">不对就放弃并在底部重新描述；只有点击确认才会写入台账。</p>
            </div>
            {drafts.map((draft, index) => (
              <div key={`${draft.title}-${draft.eventDate}-${index}`} className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold text-slate-900">{draft.title}</div>
                <div className="mt-1 text-[11px] text-slate-600">{draft.eventType} · {draft.eventDate}{draft.eventTime ? ` ${draft.eventTime}` : ''}{draft.place ? ` · ${draft.place}` : ''}</div>
                {draft.notes && <div className="mt-1 text-[10px] text-slate-400">{draft.notes}</div>}
                <div className="mt-3 flex justify-end gap-2">
                  <button onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== index))} className="flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-500 cursor-pointer"><X className="w-3 h-3" />放弃</button>
                  <button onClick={() => void confirmDraft(draft)} className="flex items-center gap-1 rounded brand-primary px-3 py-1.5 text-[11px] text-white cursor-pointer"><Check className="w-3 h-3" />确认写入</button>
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
                {d.status === 'pending' && (
                  <div className="flex shrink-0 items-center gap-1.5">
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
                      onClick={() => {
                        setMove(undefined);
                        setExpandedActionId(isActionOpen ? null : d.id);
                      }}
                      className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] cursor-pointer ${isActionOpen ? 'bg-[#f9edf0] text-[#9f1e3a] font-medium' : 'brand-primary text-white'}`}
                    >
                      <span>办结 / 取消</span>
                      <ChevronDown className={`w-3 h-3 transition-transform ${isActionOpen ? 'rotate-180' : ''}`} />
                    </button>
                  </div>
                )}
              </div>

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
                    placeholder={/保全|续封/.test(d.eventType) ? '实际结果（必填），例如：已完成续封，新到期日以法院裁定为准' : '实际结果（必填），例如：已完成庭审，法院要求庭后补交代理意见'}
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
                  {/保全|续封/.test(d.eventType) && <p className="text-[10px] leading-5 text-slate-400">续封完成后填写法院裁定的新到期日；系统只派生提醒节点，不自动计算期限。</p>}
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={async () => {
                        try {
                          await api.updateDeadline(d.id, { status: 'cancelled', result: resultDrafts[d.id] || '律师确认取消' });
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
                    <button onClick={() => void complete(d)} className="px-3 py-1.5 rounded brand-primary text-white text-xs flex items-center gap-1 cursor-pointer">
                      <Check className="w-3.5 h-3.5" />回填结果并办结
                    </button>
                  </div>
                </div>
              )}
            </section>
          );
        })}

        {!loading && deadlines.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-400 space-y-1.5">
            <CalendarClock className="mx-auto w-6 h-6 text-slate-300" />
            <div>本案还没有节点。直接在页面底部说出事项和明确日期，或点击上方登记保全到期。</div>
          </div>
        )}
      </div>
    </main>
  );
};
