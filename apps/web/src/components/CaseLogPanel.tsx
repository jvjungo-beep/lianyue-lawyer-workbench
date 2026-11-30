import React, { useEffect, useRef, useState } from 'react';
import { Download, FileImage, FileText, Loader2 } from 'lucide-react';
import { localDateString, type CaseLogEntry, type CaseWorkLogExportResult } from '@litigation/shared';
import { api } from '../api';
import { useWorkAuthor } from '../workAuthor';

interface CaseLogPanelProps {
  caseId: string;
  visible: boolean;
  onDocumentsChanged: () => Promise<void>;
  onPreviewDocument: (docId: string) => void;
}

export function CaseLogPanel({ caseId, visible, onDocumentsChanged, onPreviewDocument }: CaseLogPanelProps) {
  const author = useWorkAuthor();
  const [logs, setLogs] = useState<CaseLogEntry[]>([]);
  const [date, setDate] = useState(() => localDateString());
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<CaseWorkLogExportResult | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const submission = useRef<{ date: string; content: string; operationId: string; authorId: string } | null>(null);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    api.listCaseLogs(caseId).then(({ logs: records }) => {
      if (active) setLogs(records);
    }).catch((err: Error) => {
      if (active) setError(`日志读取失败：${err.message}`);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [caseId, visible]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const text = content.trim();
    if (saving || !date || !text || !author) return;
    const previous = submission.current;
    const entry = previous?.date === date && previous.content === text && previous.authorId === author.id
      ? previous : { date, content: text, operationId: crypto.randomUUID(), authorId: author.id };
    submission.current = entry;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const record = await api.addCaseLog(caseId, entry);
      setLogs((current) => [record, ...current.filter((item) => item.id !== record.id)]);
      setContent('');
      setSaved(true);
      setExportResult(null);
      submission.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function exportLogs() {
    if (!logs.length || exporting) return;
    setExporting(true);
    setError('');
    setSaved(false);
    try {
      const result = await api.exportCaseWorkLogs(caseId);
      await onDocumentsChanged();
      setExportResult(result);
      onPreviewDocument(result.wordDocument.id);
    } catch (err) {
      setError(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-5 pb-5 text-xs text-slate-700">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">办案工作日志</h3>
          <p className="mt-0.5 text-[11px] text-slate-400">客户导出仅包含以下业务记录，不包含 OCR、AI 或文件操作过程。</p>
        </div>
        <button type="button" disabled={!logs.length || exporting} onClick={() => void exportLogs()} className="btn-secondary flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50">
          {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {exporting ? '正在导出…' : '导出工作日志'}
        </button>
      </div>

      <form onSubmit={(event) => void save(event)} className="space-y-2">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">办理日期
            <input aria-label="办理日期" type="date" required value={date} disabled={saving} onChange={(event) => setDate(event.target.value)} className="field-control px-2 py-1" />
          </label>
          <span className="text-slate-500">记录人：<strong className={`font-medium ${author ? 'text-slate-800' : 'text-amber-700'}`}>{author?.name || '未设置'}</strong></span>
        </div>
        <textarea aria-label="办案记录内容" rows={3} required maxLength={20000} value={content} disabled={saving} onChange={(event) => setContent(event.target.value)} placeholder="例如：与委托人核对证据清单，补充转账凭证" className="field-control w-full px-3 py-2" />
        <button type="submit" disabled={saving || !content.trim() || !date || !author} className="brand-primary cursor-pointer px-3 py-1.5 text-xs text-white disabled:opacity-50">{saving ? '正在保存…' : '保存办案日志'}</button>
        {!author && <span className="ml-2 text-amber-700">请先在「设置 → 我的署名」中选择记录人</span>}
        {saved && <span role="status" className="ml-2 text-emerald-700">已保存</span>}
        {error && <p role="alert" className="text-rose-700">{error}</p>}
      </form>

      {exportResult && (
        <section className={`rounded-md border p-3 ${exportResult.warning ? 'border-amber-200 bg-amber-50' : 'border-emerald-200 bg-emerald-50/60'}`}>
          <p className={exportResult.warning ? 'text-amber-800' : 'text-emerald-800'}>
            {exportResult.warning || `已导出 ${exportResult.entryCount} 条工作记录，Word 和 JPG 已保存到本案「客户工作日志」目录。`}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => onPreviewDocument(exportResult.wordDocument.id)} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 cursor-pointer"><FileText className="h-3.5 w-3.5" />打开 Word</button>
            {exportResult.timelineDocument && <button type="button" onClick={() => onPreviewDocument(exportResult.timelineDocument!.id)} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 cursor-pointer"><FileImage className="h-3.5 w-3.5" />打开 JPG</button>}
          </div>
        </section>
      )}

      <div className="divide-y divide-slate-100 border-t border-slate-100">
        {loading ? <p className="py-3 text-slate-500">正在读取办案日志…</p> : !logs.length && <p className="py-3 text-slate-500">本案暂无办案日志</p>}
        {[...logs].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)).map((entry) => (
          <article key={entry.id} className="py-3">
            <div className="flex items-center justify-between gap-3">
              <time dateTime={entry.date} className="font-medium text-slate-500">{entry.date}</time>
              <span className="text-slate-400">{entry.authorName || '未署名'}</span>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{entry.content}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
