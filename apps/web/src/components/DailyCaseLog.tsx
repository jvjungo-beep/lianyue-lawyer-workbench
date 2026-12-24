import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Inbox, Send } from 'lucide-react';
import { localDateString, type CaseLogEntry, type CaseSummary, type DailyCaseLogBatch } from '@litigation/shared';
import { api } from '../api';
import { SearchableCaseSelect } from './SearchableCaseSelect';
import { useWorkAuthor } from '../workAuthor';
import { removePendingDailyCaseLogItem } from '../dailyCaseLogPending';
import { classifyUniversalInput, routeUniversalInput, type UniversalIntakeRequest } from '../universalInput';

interface DailyCaseLogProps {
  cases: CaseSummary[];
  onOpenCase: (caseId: string) => void;
  onOpenIntake?: (request: UniversalIntakeRequest) => void;
  /** 首页主视觉模式：更宽松的输入体验、顶部红色强调线与精简今日记录预览。 */
  variant?: 'default' | 'hero';
}

export function DailyCaseLog({ cases, onOpenCase, onOpenIntake, variant = 'default' }: DailyCaseLogProps) {
  const isHero = variant === 'hero';
  const author = useWorkAuthor();
  const [text, setText] = useState('');
  const [logs, setLogs] = useState<CaseLogEntry[]>([]);
  const [pending, setPending] = useState<DailyCaseLogBatch[]>([]);
  const [chosenCases, setChosenCases] = useState<Record<string, string>>({});
  const [unengagedItems, setUnengagedItems] = useState<Record<string, boolean>>({});
  const [cancelTarget, setCancelTarget] = useState<{ batchId: string; itemId: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const submission = useRef<{ date: string; text: string; operationId: string; authorId: string } | null>(null);
  const activeCases = cases.filter((entry) => !entry.excluded);
  const activeCaseIds = new Set(activeCases.map((entry) => entry.id));
  const detectedCourtSms = isHero && classifyUniversalInput(text) === 'court_sms';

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
    if (!content || working) return;
    const route = routeUniversalInput(content, Boolean(author));
    if (route.kind === 'intake' && onOpenIntake) {
      onOpenIntake(route.request);
      setText('');
      submission.current = null;
      setError('');
      setMessage('已识别为法院短信，正在收件箱中处理；原文不会重复写入工作日志。');
      return;
    }
    if (!author) return;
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

  function sendMaterial() {
    const content = text.trim();
    if (!content || working || !onOpenIntake) return;
    onOpenIntake({ kind: 'text-material', text: content });
    setText('');
    submission.current = null;
    setError('');
    setMessage('已作为文本材料送入收件箱，请在待分析清单中确认开始分析。');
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

  async function cancelPending(content: string) {
    if (!cancelTarget || working) return;
    const target = cancelTarget;
    setWorking(true);
    setError('');
    setMessage('');
    try {
      await api.cancelDailyCaseLog(target);
      setPending((current) => removePendingDailyCaseLogItem(current, target.batchId, target.itemId));
      setChosenCases((current) => {
        const next = { ...current };
        delete next[target.itemId];
        return next;
      });
      setUnengagedItems((current) => {
        const next = { ...current };
        delete next[target.itemId];
        return next;
      });
      setText((current) => current.trim() ? `${current.trimEnd()}\n${content}` : content);
      submission.current = null;
      setCancelTarget(null);
      setMessage('已撤销，原文已放回编辑框，可以继续修改或记录其他工作。');
    } catch (err) {
      setError(`撤销失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWorking(false);
    }
  }

  const sortedLogs = [...logs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pendingItems = pending.flatMap((batch) =>
    batch.items.filter((item) => item.status === 'pending').map((item) => ({ batch, item }))
  );

  if (isHero) {
    const previewLogs = sortedLogs.slice(0, 2);
    return (
      <section
        className="flex flex-col gap-3.5 rounded-2xl border border-[#e6e9f0] border-t-[3px] border-t-[#b42343] bg-white px-6 pb-4 pt-5 shadow-[0_6px_24px_rgba(180,35,67,0.06),0_1px_3px_rgba(23,36,58,0.04)]"
        aria-label="万能工作入口"
      >
        <div className="flex flex-col">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#f9edf0] text-[#b42343]">
                <Inbox className="h-[18px] w-[18px]" />
              </div>
              <div>
                <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#17243a]">万能工作入口</h2>
                <p className="mt-0.5 text-[12px] text-slate-500">记录工作、粘贴法院短信或材料原文；法院通知会自动转入收件箱</p>
              </div>
            </div>
            <span className={`shrink-0 rounded-full border px-3 py-1 text-[12px] ${author ? 'border-[#e6eaf0] bg-[#f5f7fa] text-[#526071]' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
              记录人：{author?.name || '未设置'}
            </span>
          </div>

          <form onSubmit={(event) => void record(event)} className="flex flex-none flex-col rounded-xl border border-[#e2c5ce] bg-[#fafbfc] px-4 py-3.5 transition-colors focus-within:bg-white">
            <textarea
              aria-label="工作日志、法院短信或材料原文"
              value={text}
              disabled={working}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault();
                  if (text.trim() && (author || detectedCourtSms) && !working) {
                    event.currentTarget.form?.requestSubmit();
                  }
                }
              }}
              rows={3}
              maxLength={20000}
              placeholder="记录工作、粘贴法院短信或材料原文；法院短信会自动进入收件箱…"
              className="hero-log-textarea h-[118px] min-h-[118px] max-h-[118px] w-full flex-none resize-none bg-transparent text-[14px] leading-7 text-slate-800 outline-none placeholder:text-slate-400"
            />
            <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-[#eef0f4] pt-3">
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-400">
                <span className={`rounded border px-2 py-0.5 ${detectedCourtSms ? 'border-[#e7c9d2] bg-[#fdf6f8] font-medium text-[#9f1e3a]' : 'border-[#e5e8ef] bg-white text-[#526071]'}`}>
                  {detectedCourtSms ? '已识别：法院短信 → 收件箱' : '工作日志支持多案混记'}
                </span>
                <span className="rounded border border-[#e5e8ef] bg-white px-2 py-0.5 text-[#526071]">其他文本可手动收件</span>
                <span className="hidden sm:inline">⌘ / Ctrl + Enter</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {onOpenIntake && (
                  <button
                    type="button"
                    disabled={working || !text.trim()}
                    onClick={sendMaterial}
                    className="btn-secondary flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium disabled:opacity-50"
                  >
                    <Inbox className="h-3.5 w-3.5" />
                    作为材料收件
                  </button>
                )}
                <button
                  type="submit"
                  disabled={working || !text.trim() || (!author && !detectedCourtSms) || (detectedCourtSms && !onOpenIntake)}
                  className="brand-primary flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-[13px] font-semibold text-white shadow-[0_3px_10px_rgba(180,35,67,0.22)] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {working ? '处理中…' : detectedCourtSms ? '转入收件箱' : '识别并记录'}
                </button>
              </div>
            </div>
          </form>

          {!author && <p className="mt-2 text-[11px] text-amber-700">保存工作日志前请在「设置 → 我的署名」中选择记录人；法院短信和材料收件无需署名。</p>}
          {message && <p role="status" className="mt-2 text-xs text-slate-600">{message}</p>}
          {error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}

          {pendingItems.map(({ batch, item }) => {
            const suggested = new Set(item.candidates.map((candidate) => candidate.caseId));
            const ordered = [...activeCases.filter((entry) => suggested.has(entry.id)), ...activeCases.filter((entry) => !suggested.has(entry.id))];
            return (
              <div key={item.id} className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-medium text-slate-800">待确认归口：这条记录归到哪个案件？</h3>
                  <button
                    type="button"
                    aria-label={`撤销此条：${item.content.slice(0, 30)}`}
                    disabled={working}
                    onClick={() => setCancelTarget({ batchId: batch.id, itemId: item.id })}
                    className="shrink-0 cursor-pointer rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:border-rose-300 hover:text-rose-700 disabled:opacity-50"
                  >
                    撤销此条
                  </button>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{item.content}</p>
                {suggested.size > 0 && <p className="mt-1 text-slate-500">候选案件：{item.candidates.map((candidate) => candidate.caseName).join('、')}</p>}
                {cancelTarget?.itemId === item.id && (
                  <div className="mt-2 rounded-md border border-rose-200 bg-white p-2.5" aria-label="撤销确认">
                    <p className="text-[11px] leading-5 text-slate-600">确定撤销这条待归口记录吗？原文会追加回上方编辑框；已保存的案件日志和团队待办不受影响。</p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        aria-label={`确认撤销：${item.content.slice(0, 30)}`}
                        disabled={working}
                        onClick={() => void cancelPending(item.content)}
                        className="cursor-pointer rounded-md border border-rose-300 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 disabled:opacity-50"
                      >
                        {working ? '撤销中…' : '确认撤销'}
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => setCancelTarget(null)}
                        className="btn-secondary cursor-pointer px-3 py-1.5 text-[11px] disabled:opacity-50"
                      >
                        保留记录
                      </button>
                    </div>
                  </div>
                )}
                <label className="mt-2 flex w-fit cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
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
          })}
        </div>

        <div className="shrink-0 border-t border-[#eff2f6] pt-3">
          {sortedLogs.length === 0 ? (
            <div className="flex items-center justify-between text-[12px] text-slate-400">
              <span>今日最近记录</span>
              <span>暂无记录，输入上方文字即可开始</span>
            </div>
          ) : (
            <details className="group text-xs">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12px] text-slate-400 hover:text-slate-600">
                <span>今日最近记录（共 {sortedLogs.length} 条）</span>
                <span className="text-[#9f1e3a]">展开全部 →</span>
              </summary>
              <ul className="mt-2 max-h-60 divide-y divide-slate-100 overflow-y-auto thin-scroll pr-1">
                {sortedLogs.map((entry) => (
                  <li key={entry.id} className="py-2">
                    <div className="flex items-center justify-between gap-2">
                      {entry.caseId && activeCaseIds.has(entry.caseId)
                        ? <button type="button" onClick={() => onOpenCase(entry.caseId as string)} className="cursor-pointer font-medium text-[#9f1e3a] hover:underline">{entry.caseName}</button>
                        : <span className="font-medium text-slate-600">{entry.caseName}</span>}
                      <span className="text-[11px] text-slate-400">{entry.authorName || '未署名'}</span>
                    </div>
                    {entry.caseRemoved && <span className="text-[11px] text-slate-500">原案件已移出</span>}
                    <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{entry.content}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {previewLogs.length > 0 && (
            <div className="mt-1.5 divide-y divide-dashed divide-[#edf0f5]">
              {previewLogs.map((entry) => (
                <div key={`pv-${entry.id}`} className="flex items-center justify-between gap-3 py-2 text-[12.5px]">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
                    {entry.caseId && activeCaseIds.has(entry.caseId)
                      ? <button type="button" onClick={() => onOpenCase(entry.caseId as string)} className="shrink-0 cursor-pointer font-medium text-[#17243a] hover:text-[#9f1e3a]">{entry.caseName}</button>
                      : <span className="shrink-0 font-medium text-slate-600">{entry.caseName}</span>}
                    <span className="truncate text-slate-500">{entry.content}</span>
                  </div>
                  <span className="shrink-0 text-[11.5px] text-slate-400 tabular-nums">
                    {entry.createdAt.slice(11, 16)} · 已归档
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    );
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
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-medium text-slate-800">这条记录归到哪个案件？</h3>
              <button
                type="button"
                aria-label={`撤销此条：${item.content.slice(0, 30)}`}
                disabled={working}
                onClick={() => setCancelTarget({ batchId: batch.id, itemId: item.id })}
                className="shrink-0 cursor-pointer rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:border-rose-300 hover:text-rose-700 disabled:opacity-50"
              >
                撤销此条
              </button>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{item.content}</p>
            {suggested.size > 0 && <p className="mt-1 text-slate-500">候选案件：{item.candidates.map((candidate) => candidate.caseName).join('、')}</p>}
            {cancelTarget?.itemId === item.id && (
              <div className="mt-2 rounded-md border border-rose-200 bg-white p-2.5" aria-label="撤销确认">
                <p className="text-[11px] leading-5 text-slate-600">确定撤销这条待归口记录吗？原文会追加回上方编辑框；已保存的案件日志和团队待办不受影响。</p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    aria-label={`确认撤销：${item.content.slice(0, 30)}`}
                    disabled={working}
                    onClick={() => void cancelPending(item.content)}
                    className="cursor-pointer rounded-md border border-rose-300 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 disabled:opacity-50"
                  >
                    {working ? '撤销中…' : '确认撤销'}
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => setCancelTarget(null)}
                    className="btn-secondary cursor-pointer px-3 py-1.5 text-[11px] disabled:opacity-50"
                  >
                    保留记录
                  </button>
                </div>
              </div>
            )}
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
