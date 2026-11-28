import React, { useEffect, useState } from 'react';
import { ArrowUpRight, Check, RefreshCw, X } from 'lucide-react';
import type { DeadlineRecord, NaturalDeadlineDraft } from '@litigation/shared';
import { api } from '../api';

interface DeadlinesPanelProps {
  caseId: string;
  onNotify: (message: string) => void;
  commandRequest?: { text: string; nonce: number };
}

export const DeadlinesPanel: React.FC<DeadlinesPanelProps> = ({ caseId, onNotify, commandRequest }) => {
  const [deadlines, setDeadlines] = useState<DeadlineRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [command, setCommand] = useState('');
  const [parsing, setParsing] = useState(false);
  const [drafts, setDrafts] = useState<NaturalDeadlineDraft[]>([]);
  const [resultDrafts, setResultDrafts] = useState<Record<string, string>>({});
  const [nextDrafts, setNextDrafts] = useState<Record<string, { eventDate: string; title: string }>>({});

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.listDeadlines(caseId);
      setDeadlines(res.deadlines);
    } catch (err) {
      onNotify(`节点读取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [caseId]);

  const parse = async (text = command) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setCommand(trimmed);
    setParsing(true);
    try {
      const res = await api.parseDeadlineCommand(caseId, trimmed);
      setDrafts(res.drafts);
      if (res.drafts.length === 0) onNotify('没有形成节点候选，请换种说法并补充明确日期');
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
    try {
      await api.completeDeadline(deadline.id, {
        result,
        next: nextDraft?.eventDate ? {
          eventType: '其他',
          title: nextDraft.title || '后续跟进',
          eventDate: nextDraft.eventDate
        } : undefined
      });
      await load();
      onNotify('已记录结果并办结原节点');
    } catch (err) {
      onNotify(`回填失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <main className="flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-4">
      <div className="max-w-3xl mx-auto space-y-3">
        <div className="flex items-center justify-between">
          <div><h2 className="text-sm font-semibold text-slate-900">节点台账</h2><p className="text-[11px] text-slate-500 mt-0.5">直接说出事项和时间，确认候选后才会写入</p></div>
          <button onClick={() => void load()} title="刷新节点" className="p-2 rounded border border-slate-200 bg-white cursor-pointer"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
        </div>

        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <label className="text-xs font-medium text-slate-700">需要记什么？</label>
          <textarea
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void parse();
              }
            }}
            placeholder="例如：下周三上午九点在第二法庭开庭；12月18日前提交代理词"
            rows={2}
            className="mt-2 w-full resize-none rounded-lg border border-slate-200 bg-stone-50 p-3 text-xs leading-6 focus:border-slate-500 focus:outline-none"
          />
          <div className="mt-2 flex items-center justify-between">
            <span className="text-[10px] text-slate-400">没有明确日期时会继续追问，不会生成表格或擅自写入</span>
            <button onClick={() => void parse()} disabled={parsing || !command.trim()} className="flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs text-white disabled:opacity-40 cursor-pointer">
              <ArrowUpRight className="w-3.5 h-3.5" />{parsing ? '正在理解' : '生成节点候选'}
            </button>
          </div>
        </section>

        {drafts.length > 0 && (
          <section className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-3">
            <div><h3 className="text-xs font-semibold text-slate-900">请确认识别结果</h3><p className="mt-1 text-[11px] text-slate-500">不对就放弃并重新描述；只有点击确认才写入。</p></div>
            {drafts.map((draft, index) => (
              <div key={`${draft.title}-${draft.eventDate}-${index}`} className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-xs font-semibold text-slate-900">{draft.title}</div>
                <div className="mt-1 text-[11px] text-slate-600">{draft.eventType} · {draft.eventDate}{draft.eventTime ? ` ${draft.eventTime}` : ''}{draft.place ? ` · ${draft.place}` : ''}</div>
                {draft.notes && <div className="mt-1 text-[10px] text-slate-400">{draft.notes}</div>}
                <div className="mt-3 flex justify-end gap-2">
                  <button onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== index))} className="flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-500 cursor-pointer"><X className="w-3 h-3" />放弃</button>
                  <button onClick={() => void confirmDraft(draft)} className="flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-[11px] text-white cursor-pointer"><Check className="w-3 h-3" />确认写入</button>
                </div>
              </div>
            ))}
          </section>
        )}

        {deadlines.map((d) => (
          <section key={d.id} className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div><div className="text-xs font-semibold text-slate-900">{d.title}</div><div className="text-[11px] text-slate-500 mt-1">{d.eventType} · {d.eventDate}{d.eventTime ? ` ${d.eventTime}` : ''}{d.place ? ` · ${d.place}` : ''}</div></div>
              <span className={`text-[11px] px-2 py-0.5 rounded ${d.status === 'pending' ? 'bg-amber-100 text-amber-800' : d.status === 'done' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>{d.status === 'pending' ? '待办' : d.status === 'done' ? '已办结' : '已取消'}</span>
            </div>
            {(d.notes || d.result) && <div className="text-xs text-slate-600 whitespace-pre-wrap">{d.result || d.notes}</div>}
            {d.status === 'pending' && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <textarea value={resultDrafts[d.id] || ''} onChange={(e) => setResultDrafts({ ...resultDrafts, [d.id]: e.target.value })} placeholder="实际结果（必填），例如：已完成庭审，法院要求庭后补交代理意见" className="w-full p-2 rounded border border-slate-200 text-xs" rows={2} />
                <div className="grid grid-cols-2 gap-2">
                  <input placeholder="下一节点标题（可选）" value={nextDrafts[d.id]?.title || ''} onChange={(e) => setNextDrafts({ ...nextDrafts, [d.id]: { title: e.target.value, eventDate: nextDrafts[d.id]?.eventDate || '' } })} className="p-2 rounded border border-slate-200 text-xs" />
                  <input aria-label="下一节点日期" type="date" value={nextDrafts[d.id]?.eventDate || ''} onChange={(e) => setNextDrafts({ ...nextDrafts, [d.id]: { title: nextDrafts[d.id]?.title || '', eventDate: e.target.value } })} className="p-2 rounded border border-slate-200 text-xs" />
                </div>
                <div className="flex justify-end gap-2">
                  <button onClick={async () => { await api.updateDeadline(d.id, { status: 'cancelled', result: resultDrafts[d.id] || '律师确认取消' }); await load(); }} className="px-3 py-1.5 rounded border border-slate-200 text-xs text-slate-500 cursor-pointer">取消节点</button>
                  <button onClick={() => void complete(d)} className="px-3 py-1.5 rounded bg-slate-900 text-white text-xs flex items-center gap-1 cursor-pointer"><Check className="w-3.5 h-3.5" />回填结果并办结</button>
                </div>
              </div>
            )}
          </section>
        ))}
        {!loading && deadlines.length === 0 && <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center text-xs text-slate-400">本案还没有节点。直接在上方说出事项和时间即可。</div>}
      </div>
    </main>
  );
};
