import React, { useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { localDateString, type CaseLogEntry, type CaseSummary, type DailyCaseLogBatch } from '@litigation/shared';
import { api } from '../api';
import { SearchableCaseSelect } from './SearchableCaseSelect';
import { useWorkAuthor } from '../workAuthor';

interface DailyCaseLogProps {
  cases: CaseSummary[];
  onOpenCase: (caseId: string) => void;
}

export function DailyCaseLog({ cases, onOpenCase }: DailyCaseLogProps) {
  const author = useWorkAuthor();
  const [text, setText] = useState('');
  const [logs, setLogs] = useState<CaseLogEntry[]>([]);
  const [pending, setPending] = useState<DailyCaseLogBatch[]>([]);
  const [chosenCases, setChosenCases] = useState<Record<string, string>>({});
  const [unengagedItems, setUnengagedItems] = useState<Record<string, boolean>>({});
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const submission = useRef<{ date: string; text: string; operationId: string; authorId: string } | null>(null);
  const activeCases = cases.filter((entry) => !entry.excluded);
  const activeCaseIds = new Set(activeCases.map((entry) => entry.id));

  useEffect(() => {
    let active = true;
    api.getDailyCaseLogs().then((data) => {
      if (!active) return;
      setLogs(data.logs);
      setPending(data.pending);
    }).catch((err: Error) => { if (active) setError(`日志读取失败：${err.message}`); });
    return () => { active = false; };
  }, []);

  function applyBatch(batch: DailyCaseLogBatch) {
    const records = batch.items.flatMap((item) => item.log?.date === localDateString() ? [item.log] : []);
    setLogs((current) => [...records, ...current.filter((entry) => !records.some((record) => record.id === entry.id))]);
    setPending((current) => {
      const remaining = current.filter((item) => item.id !== batch.id);
      return batch.items.some((item) => item.status === 'pending') ? [batch, ...remaining] : remaining;
    });
  }

  async function record(event: React.FormEvent) {
    event.preventDefault();
    const content = text.trim();
    if (!content || working || !author) return;
    const previous = submission.current;
    const entry = previous?.text === content && previous.authorId === author.id
      ? previous : { text: content, date: localDateString(), operationId: crypto.randomUUID(), authorId: author.id };
    submission.current = entry;
    setWorking(true);
    setError('');
    setMessage('');
    try {
      const batch = await api.recordDailyCaseLog(entry);
      applyBatch(batch);
      const saved = batch.items.filter((item) => item.status === 'logged').length;
      const waiting = batch.items.length - saved;
      setMessage(batch.mode === 'manual' ? '已保留原文，请选择要归入的案件，或勾选未委托记入团队待办。' : [saved && `已归档 ${saved} 条`, waiting && `${waiting} 条需选择案件或勾选未委托`].filter(Boolean).join('，'));
      setText('');
      submission.current = null;
    } catch (err) {
      setError(`记录失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWorking(false);
    }
  }

  async function assign(batchId: string, itemId: string) {
    const unengaged = unengagedItems[itemId] === true;
    const caseId = chosenCases[itemId];
    if ((!unengaged && !caseId) || working) return;
    setWorking(true);
    setError('');
    try {
      applyBatch(await api.assignDailyCaseLog(unengaged ? { batchId, itemId, unengaged: true } : { batchId, itemId, caseId }));
      setMessage(unengaged ? '已记为未委托事项，并计入团队待办。' : '已归入所选案件。');
    } catch (err) {
      setError(`归档失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4" aria-label="记录日志">
      <h2 className="flex items-center gap-2 text-[13px] font-semibold text-[#17243a]"><BookOpen className="h-4 w-4 text-[#a61e3c]" />记录日志</h2>
      <form onSubmit={(event) => void record(event)} className="mt-3 space-y-2">
        <textarea aria-label="今天做了什么" value={text} disabled={working} onChange={(event) => setText(event.target.value)} rows={3} maxLength={20000} placeholder="今天做了什么？一段话可以记录多个案件，写上案名、案号或双方当事人更容易归类。" className="field-control w-full px-3 py-2 text-xs" />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={working || !text.trim() || !author} className="brand-primary cursor-pointer px-3 py-1.5 text-xs text-white disabled:opacity-50">{working ? '处理中…' : '识别并记录'}</button>
          <span className="text-[11px] text-slate-500">记录人：<strong className={`font-medium ${author ? 'text-slate-800' : 'text-amber-700'}`}>{author?.name || '未设置'}</strong></span>
          {!author && <span className="text-[11px] text-amber-700">请先在「设置 → 我的署名」中选择</span>}
          {message && <p role="status" className="text-xs text-slate-600">{message}</p>}
        </div>
        {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      </form>
      {pending.flatMap((batch) => batch.items.filter((item) => item.status === 'pending').map((item) => {
        const suggested = new Set(item.candidates.map((candidate) => candidate.caseId));
        const ordered = [...activeCases.filter((entry) => suggested.has(entry.id)), ...activeCases.filter((entry) => !suggested.has(entry.id))];
        return (
          <div key={item.id} className="mt-3 rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs">
            <h3 className="font-medium text-slate-800">这条记录归到哪个案件？</h3>
            <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{item.content}</p>
            {suggested.size > 0 && <p className="mt-1 text-slate-500">候选案件：{item.candidates.map((candidate) => candidate.caseName).join('、')}</p>}
            <label className="mt-2 flex w-fit items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                aria-label={`未委托事项：${item.content.slice(0, 30)}`}
                checked={unengagedItems[item.id] === true}
                disabled={working}
                onChange={(event) => setUnengagedItems((current) => ({ ...current, [item.id]: event.target.checked }))}
              />
              未委托事项（不归入案件，记入团队待办）
            </label>
            <div className="mt-2 flex items-start gap-2">
              {unengagedItems[item.id] === true
                ? <p className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500">不归入案件；保存后出现在团队待办面板你的分栏，可办结、可改派。</p>
                : <div className="min-w-0 flex-1"><SearchableCaseSelect cases={ordered} value={chosenCases[item.id] || ''} onChange={(value) => setChosenCases((current) => ({ ...current, [item.id]: value }))} /></div>}
              <button
                type="button"
                disabled={working || (unengagedItems[item.id] !== true && !chosenCases[item.id])}
                onClick={() => void assign(batch.id, item.id)}
                className="btn-secondary shrink-0 cursor-pointer px-3 py-2 disabled:opacity-50"
              >
                {unengagedItems[item.id] === true ? '记入待办' : '归入此案'}
              </button>
            </div>
          </div>
        );
      }))}
      {logs.length > 0 && (
        <details className="mt-3 border-t border-slate-100 pt-2 text-xs">
          <summary className="cursor-pointer font-medium text-slate-700">今日已记录（{logs.length}）</summary>
          <ul className="mt-1 divide-y divide-slate-100">
            {[...logs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((entry) => (
              <li key={entry.id} className="py-2">
                {entry.caseId && activeCaseIds.has(entry.caseId) ? <button type="button" onClick={() => onOpenCase(entry.caseId as string)} className="cursor-pointer font-medium text-[#9f1e3a] hover:underline">{entry.caseName}</button> : <span className="font-medium text-slate-600">{entry.caseName}</span>}
                {entry.caseRemoved && <span className="ml-2 text-slate-500">原案件已移出</span>}
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{entry.content}</p>
                <p className="mt-1 text-[11px] text-slate-400">{entry.authorName || '未署名'}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
