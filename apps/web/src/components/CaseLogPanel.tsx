import React, { useEffect, useRef, useState } from 'react';
import { localDateString, type CaseLogEntry } from '@litigation/shared';
import { api } from '../api';

export function CaseLogPanel({ caseId }: { caseId: string }) {
  const [logs, setLogs] = useState<CaseLogEntry[]>([]);
  const [date, setDate] = useState(() => localDateString());
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const submission = useRef<{ date: string; content: string; operationId: string } | null>(null);

  useEffect(() => {
    let active = true;
    api.listCaseLogs(caseId).then(({ logs: records }) => {
      if (active) setLogs((current) => [...current, ...records.filter((record) => !current.some((item) => item.id === record.id))]);
    }).catch((err: Error) => {
      if (active) setError(`日志读取失败：${err.message}`);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [caseId]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const text = content.trim();
    if (saving || !date || !text) return;
    const previous = submission.current;
    const entry = previous?.date === date && previous.content === text
      ? previous : { date, content: text, operationId: crypto.randomUUID() };
    submission.current = entry;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const record = await api.addCaseLog(caseId, entry);
      setLogs((current) => [record, ...current.filter((item) => item.id !== record.id)]);
      setContent('');
      setSaved(true);
      submission.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-5 pb-5 text-xs text-slate-700">
      <form onSubmit={(event) => void save(event)} className="space-y-2">
        <label className="flex items-center gap-2">办理日期
          <input aria-label="办理日期" type="date" required value={date} disabled={saving} onChange={(event) => setDate(event.target.value)} className="field-control px-2 py-1" />
        </label>
        <textarea aria-label="办案记录内容" rows={3} required maxLength={20000} value={content} disabled={saving} onChange={(event) => setContent(event.target.value)} placeholder="例如：与委托人核对证据清单，补充转账凭证" className="field-control w-full px-3 py-2" />
        <button type="submit" disabled={saving || !content.trim() || !date} className="brand-primary cursor-pointer px-3 py-1.5 text-xs text-white disabled:opacity-50">{saving ? '正在保存…' : '保存办案日志'}</button>
        {saved && <span role="status" className="ml-2 text-emerald-700">已保存</span>}
        {error && <p role="alert" className="text-rose-700">{error}</p>}
      </form>
      <div className="divide-y divide-slate-100 border-t border-slate-100">
        {loading ? <p className="py-3 text-slate-500">正在读取办案日志…</p> : !logs.length && <p className="py-3 text-slate-500">本案暂无办案日志</p>}
        {[...logs].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)).map((entry) => (
          <article key={entry.id} className="py-3">
            <time dateTime={entry.date} className="font-medium text-slate-500">{entry.date}</time>
            <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{entry.content}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
