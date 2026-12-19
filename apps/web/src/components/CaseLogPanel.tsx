import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Check, Download, FileImage, FileText, Loader2, Pencil, RefreshCw, Trash2, X } from 'lucide-react';
import { localDateString, type CaseLogEntry, type CaseWorkLogExportResult } from '@litigation/shared';
import { TeamLogControls } from './TeamLogControls';
import { api } from '../api';
import { DEADLINE_DRAG_MIME } from '../caseWorkspace';
import { useWorkAuthor } from '../workAuthor';

interface CaseLogPanelProps {
  caseId: string;
  visible: boolean;
  refreshKey?: number;
  compactColumn?: boolean;
  onDocumentsChanged: () => Promise<void>;
  onPreviewDocument: (docId: string) => void;
  onDropDeadlineId?: (deadlineId: string) => Promise<void>;
  autoCompleteOnDrop?: boolean;
  onToggleAutoCompleteOnDrop?: (next: boolean) => void;
  onLogsLoaded?: (logs: CaseLogEntry[]) => void;
  onDataChanged?: () => void;
  onNotify?: (message: string) => void;
}

export function CaseLogPanel({
  caseId,
  visible,
  refreshKey,
  compactColumn = false,
  onDocumentsChanged,
  onPreviewDocument,
  onDropDeadlineId,
  autoCompleteOnDrop = true,
  onToggleAutoCompleteOnDrop,
  onLogsLoaded,
  onDataChanged,
  onNotify
}: CaseLogPanelProps) {
  const author = useWorkAuthor();
  const [team, setTeam] = useState<{ caseId: string; logs: CaseLogEntry[]; shared: string[] }>();
  const [logs, setLogs] = useState<CaseLogEntry[]>([]);
  const [date, setDate] = useState(() => localDateString());
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<CaseWorkLogExportResult | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [isDropActive, setIsDropActive] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editContent, setEditContent] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const latestLoad = useRef(0);
  const submission = useRef<{ date: string; content: string; operationId: string; authorId: string } | null>(null);

  const load = async () => {
    const seq = ++latestLoad.current;
    setLoading(true);
    setError('');
    try {
      const { logs: records } = await api.listCaseLogs(caseId);
      if (seq !== latestLoad.current) return;
      setLogs(records);
      onLogsLoaded?.(records);
    } catch (err) {
      if (seq === latestLoad.current) {
        setError(`日志读取失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (seq === latestLoad.current) setLoading(false);
    }
  };

  useEffect(() => {
    setEditingId(null);
    setConfirmDeleteId(null);
    setExportResult(null);
  }, [caseId]);

  useEffect(() => {
    if (!visible) return;
    void load();
    return () => {
      latestLoad.current += 1;
    };
  }, [caseId, visible, refreshKey]);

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
      setLogs((current) => {
        const next = [record, ...current.filter((item) => item.id !== record.id)];
        onLogsLoaded?.(next);
        return next;
      });
      setContent('');
      setSaved(true);
      setExportResult(null);
      submission.current = null;
      onDataChanged?.();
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

  async function saveEdit(logId: string) {
    const trimmed = editContent.trim();
    if (!trimmed || !editDate || updatingId) return;
    setUpdatingId(logId);
    setError('');
    try {
      const { log } = await api.updateCaseLog(caseId, logId, { date: editDate, content: trimmed });
      setLogs((current) => {
        const next = current.map((item) => (item.id === logId ? log : item));
        onLogsLoaded?.(next);
        return next;
      });
      setEditingId(null);
      onDataChanged?.();
      onNotify?.('工作日志已更新');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingId(null);
    }
  }

  async function executeDelete(logId: string) {
    if (deletingId) return;
    setDeletingId(logId);
    setError('');
    try {
      await api.deleteCaseLog(caseId, logId);
      setLogs((current) => {
        const next = current.filter((item) => item.id !== logId);
        onLogsLoaded?.(next);
        return next;
      });
      setConfirmDeleteId(null);
      onDataChanged?.();
      onNotify?.('已删除该条工作日志');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  }

  const acceptsDeadlineDrop = (transfer: DataTransfer | null): boolean =>
    Boolean(onDropDeadlineId && transfer && transfer.types.includes(DEADLINE_DRAG_MIME));

  const shellClass = compactColumn
    ? 'relative flex h-full min-h-0 flex-col rounded-xl border border-slate-200 bg-white overflow-hidden'
    : 'relative mx-auto max-w-3xl space-y-4 px-5 pb-5 text-xs text-slate-700';

  const scrollBodyClass = compactColumn
    ? 'flex-1 min-h-0 overflow-y-auto thin-scroll p-3.5 space-y-3 text-xs text-slate-700 bg-[#fafbfc]'
    : 'space-y-4 text-xs text-slate-700';

  return (
    <section
      aria-label="本案办案日志"
      data-testid="case-log-drop-zone"
      className={shellClass}
      onDragOver={(event) => {
        if (!acceptsDeadlineDrop(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setIsDropActive(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        setIsDropActive(false);
      }}
      onDrop={(event) => {
        if (!acceptsDeadlineDrop(event.dataTransfer)) return;
        event.preventDefault();
        setIsDropActive(false);
        const deadlineId = event.dataTransfer.getData(DEADLINE_DRAG_MIME);
        if (!deadlineId || !onDropDeadlineId || dropping) return;
        setDropping(true);
        void Promise.resolve(onDropDeadlineId(deadlineId)).finally(() => setDropping(false));
      }}
    >
      {isDropActive && (
        <div
          data-testid="case-log-drop-overlay"
          className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#b42343] bg-[#fdf4f6]/95 px-4 text-center backdrop-blur-[1px]"
        >
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#f9edf0] text-[#b42343]">
            <ArrowDownToLine className="h-5 w-5" />
          </div>
          <div className="text-sm font-semibold text-[#64283a]">松开将该待办转为本案办案日志</div>
          <div className="text-xs text-[#8f6471]">
            {autoCompleteOnDrop ? '当前设置：转日志后自动办结原待办' : '当前设置：保留原待办当前状态'}
          </div>
        </div>
      )}

      {compactColumn && (
        <header className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">办案工作日志</h3>
              <p className="text-[11px] text-slate-400 truncate">拖入待办生成记录。客户导出不含团队只读日志。</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={!logs.length || exporting}
                onClick={() => void exportLogs()}
                className="btn-secondary flex shrink-0 items-center gap-1 px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50"
              >
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {exporting ? '导出中…' : '导出日志'}
              </button>
              <button
                type="button"
                onClick={() => void load()}
                title="刷新日志"
                className="rounded border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
          {onToggleAutoCompleteOnDrop && (
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoCompleteOnDrop}
                onChange={(event) => onToggleAutoCompleteOnDrop(event.target.checked)}
                className="accent-[#b42343]"
              />
              <span>拖入转日志时自动办结原待办</span>
              {dropping && <span className="ml-1 text-[#b42343]">正在转入…</span>}
            </label>
          )}
        </header>
      )}

      <div className={scrollBodyClass}>
        {!compactColumn && (
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">办案工作日志</h3>
              <p className="mt-0.5 text-[11px] text-slate-400">客户导出仅含本机记录，不含团队只读日志。</p>
            </div>
            <button type="button" disabled={!logs.length || exporting} onClick={() => void exportLogs()} className="btn-secondary flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              {exporting ? '正在导出…' : '导出工作日志'}
            </button>
          </div>
        )}

        {visible && <TeamLogControls key={caseId} caseId={caseId} author={author?.name} revision={logs} onRecords={setTeam} />}

        <form onSubmit={(event) => void save(event)} className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">办理日期
              <input aria-label="办理日期" type="date" required value={date} disabled={saving} onChange={(event) => setDate(event.target.value)} className="field-control px-2 py-1" />
            </label>
            <span className="text-slate-500">记录人：<strong className={`font-medium ${author ? 'text-slate-800' : 'text-amber-700'}`}>{author?.name || '未设置'}</strong></span>
          </div>
          <textarea aria-label="办案记录内容" rows={compactColumn ? 2 : 3} required maxLength={20000} value={content} disabled={saving} onChange={(event) => setContent(event.target.value)} placeholder="例如：与委托人核对证据清单，补充转账凭证（或从左侧直接拖入待办）" className="field-control w-full px-3 py-2" />
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={saving || !content.trim() || !date || !author} className="brand-primary cursor-pointer px-3 py-1.5 text-xs text-white disabled:opacity-50">{saving ? '正在保存…' : '保存办案日志'}</button>
            {!author && <span className="text-amber-700">请先在「设置 → 我的署名」中选择记录人</span>}
            {saved && <span role="status" className="text-emerald-700">已保存</span>}
          </div>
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

        <div className="space-y-2.5">
          {loading ? <p className="py-3 text-slate-500">正在读取办案日志…</p> : !logs.length && !(team?.caseId === caseId && team.logs.length) && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-400">
              本案暂无办案日志；可将左侧待办卡片直接拖放到这里生成，或在上方 AI 主控批量整理。
            </div>
          )}
          {[...logs, ...(team?.caseId === caseId ? team.logs : [])].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)).map((entry) => {
            const isEditing = editingId === entry.id;
            const isConfirmingDelete = confirmDeleteId === entry.id;
            return (
              <article key={entry.id} data-log-id={entry.id} className="rounded-xl border border-slate-200 bg-white p-3.5">
                {isEditing ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-[11px] text-slate-600">
                        日期
                        <input
                          type="date"
                          aria-label="修改日志日期"
                          value={editDate}
                          onChange={(event) => setEditDate(event.target.value)}
                          className="field-control px-2 py-1 text-xs"
                        />
                      </label>
                    </div>
                    <textarea
                      aria-label="修改日志正文"
                      rows={3}
                      value={editContent}
                      onChange={(event) => setEditContent(event.target.value)}
                      className="field-control w-full px-2.5 py-1.5 text-xs"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer"
                      >
                        <X className="h-3 w-3" />取消
                      </button>
                      <button
                        type="button"
                        disabled={updatingId === entry.id || !editContent.trim() || !editDate}
                        onClick={() => void saveEdit(entry.id)}
                        className="brand-primary flex items-center gap-1 px-2.5 py-1 text-[11px] text-white disabled:opacity-50 cursor-pointer"
                      >
                        <Check className="h-3 w-3" />{updatingId === entry.id ? '保存中…' : '保存修改'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <time dateTime={entry.date} className="font-medium text-slate-600">{entry.date}</time>
                        <span className="text-slate-400">{entry.authorName || '未署名'}</span>
                        {entry.teamReadOnly ? <span className="text-teal-700">团队 · 只读</span> :
                          team?.caseId === caseId && team.shared.includes(entry.id) && <span className="text-teal-700">已加入同步</span>}
                        {entry.sourceDeadlineId && (
                          <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">
                            源自待办
                          </span>
                        )}
                      </div>
                      {!entry.teamReadOnly && <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setEditingId(entry.id);
                            setEditDate(entry.date);
                            setEditContent(entry.content);
                          }}
                          title="编辑该条日志"
                          aria-label={`编辑日志 ${entry.date}`}
                          className="rounded border border-slate-200 p-1 text-slate-400 hover:bg-slate-50 hover:text-slate-700 cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setConfirmDeleteId(isConfirmingDelete ? null : entry.id);
                          }}
                          title="删除该条日志"
                          aria-label={`删除日志 ${entry.date}`}
                          className="rounded border border-slate-200 p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>}
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed text-slate-800">{entry.content}</p>
                    {isConfirmingDelete && (
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px]">
                        <span className="text-rose-800">确认删除这条工作日志？已共享的日志会追加撤回通知，原文仍保留。</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={deletingId === entry.id}
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-600 cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === entry.id}
                            onClick={() => void executeDelete(entry.id)}
                            className="rounded bg-rose-700 px-2 py-0.5 font-medium text-white disabled:opacity-50 cursor-pointer"
                          >
                            {deletingId === entry.id ? '删除中…' : '确认删除'}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
