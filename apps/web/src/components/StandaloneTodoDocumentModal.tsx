import { useEffect, useMemo, useState } from 'react';
import { Download, ExternalLink, FileText, X } from 'lucide-react';
import type { CaseSummary, StandaloneTodoDocument, StandaloneTodoRecord } from '@litigation/shared';
import { api } from '../api';
import { getMainCaseListEligibleCases } from '../mainCaseList';
import { SearchableCaseSelect } from './SearchableCaseSelect';

interface Props {
  todo: StandaloneTodoRecord;
  cases: CaseSummary[];
  onClose: () => void;
  onOpenIntakeItem: (id: string) => void;
  onArchived: () => void;
  onOpenCase: (id: string) => void;
}

export function StandaloneTodoDocumentModal({ todo, cases, onClose, onOpenIntakeItem, onArchived, onOpenCase }: Props) {
  const [document, setDocument] = useState<StandaloneTodoDocument>();
  const [caseId, setCaseId] = useState('');
  const [archive, setArchive] = useState<StandaloneTodoDocument['archive']>();
  const [archiveAttempt, setArchiveAttempt] = useState(0);
  const [error, setError] = useState('');
  const [archiveError, setArchiveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof api.archiveStandaloneTodoDocument>>>();
  const eligibleCases = useMemo(() => getMainCaseListEligibleCases(cases), [cases]);
  const originalUrl = `/api/standalone-todos/${encodeURIComponent(todo.id)}/original`;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [busy, onClose]);

  useEffect(() => {
    const controller = new AbortController();
    void api.standaloneTodoDocument(todo.id, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setDocument(data);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message);
    });
    return () => controller.abort();
  }, [todo.id]);

  useEffect(() => {
    if (!caseId) return;
    const controller = new AbortController();
    void api.standaloneTodoDocument(todo.id, caseId, controller.signal).then(data => {
      if (!controller.signal.aborted) setArchive(data.archive);
    }).catch(reason => {
      if (!controller.signal.aborted) setArchiveError(reason.message);
    });
    return () => controller.abort();
  }, [todo.id, caseId, archiveAttempt]);

  const chooseCase = (id: string) => {
    setArchive(undefined);
    setArchiveError('');
    setReceipt(undefined);
    setCaseId(id);
    setArchiveAttempt(value => value + 1);
  };

  const confirmArchive = async () => {
    if (busy || !archive || archive.caseId !== caseId) return;
    setBusy(true);
    setArchiveError('');
    try {
      setReceipt(await api.archiveStandaloneTodoDocument(todo.id, caseId, archive.folderPath));
      onArchived();
    } catch (reason) {
      setArchiveError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const match = eligibleCases.find(item => item.id === document?.matchedCaseId);
  return (
    <div className="modal-backdrop fixed inset-0 z-[70] flex items-center justify-center p-4">
      <section role="dialog" aria-modal="true" aria-label="未立项待办原件" className="flex h-[88vh] w-full max-w-[1240px] flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-start gap-3">
            <FileText className="mt-1 h-5 w-5 shrink-0 text-[#a61e3c]" />
            <div>
              <h2 className="text-base font-semibold text-[#17243a]">{document?.fileName || '未立项待办原件'}</h2>
              <p className="mt-1 text-xs text-slate-600">{todo.title} · {todo.eventDate}{todo.eventTime ? ` ${todo.eventTime}` : ''}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="关闭" className="rounded p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </header>
        {!document ? (
          <div role={error ? 'alert' : 'status'} className="p-6 text-sm text-slate-700">{error || '正在查找原件…'}</div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-h-0 flex-col bg-slate-100">
              <div className="flex shrink-0 items-center gap-4 border-b border-slate-200 bg-white px-5 py-2.5 text-xs">
                {document.previewable && <a href={originalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-blue-700"><ExternalLink className="h-3.5 w-3.5" />在新窗口打开</a>}
                <a href={`${originalUrl}?download=1`} download={document.fileName} className="inline-flex items-center gap-1.5 text-blue-700"><Download className="h-3.5 w-3.5" />下载原件</a>
              </div>
              {document.previewable ? <iframe src={originalUrl} title="原件预览" className="min-h-0 w-full flex-1 border-0" />
                : <p className="p-5 text-sm text-slate-600">请下载原件后在本机打开。</p>}
            </div>
            <aside className="min-h-0 overflow-y-auto border-l border-slate-200 p-4 text-sm">
              <h3 className="font-semibold text-[#17243a]">归档位置</h3>
              {document.caseNumber && <p className="mt-2 text-xs text-slate-600">案号 {document.caseNumber}</p>}
              {document.summary && <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-600">{document.summary}</p>}
              {document.kind === 'intake' && todo.sourceIntakeId ? (
                <button type="button" onClick={() => onOpenIntakeItem(todo.sourceIntakeId!)} className="brand-primary mt-4 rounded-md px-3 py-2 text-xs text-white">在收件箱继续归档</button>
              ) : receipt && !receipt.warning ? (
                <div role="status" className="mt-4 space-y-2 rounded-md bg-emerald-50 p-3 text-xs text-emerald-800">
                  <p>已归档并转入案件待办</p><p className="break-all">{receipt.relPath}</p>
                  <button type="button" className="underline" onClick={() => onOpenCase(receipt.caseId)}>打开归档案件</button>
                </div>
              ) : (
                <div className="mt-4 space-y-3 text-xs">
                  {match && !caseId && <button type="button" className="text-blue-700 underline" onClick={() => chooseCase(match.id)}>选择候选案件 · {match.name}</button>}
                  <SearchableCaseSelect cases={eligibleCases} value={caseId} onChange={chooseCase} />
                  {archive?.caseId === caseId && archive && (
                    <div className="space-y-1 rounded-md border border-slate-200 p-2.5">
                      <p className="font-medium break-all">{archive.folderPath}</p>
                      <p className="text-slate-600">{archive.reason}</p>
                    </div>
                  )}
                  {caseId && !archive && !archiveError && <p role="status" className="text-slate-600">正在核对案件目录…</p>}
                  {archiveError && <div className="space-y-1">
                    <p role="alert" className="text-rose-700">{archiveError}</p>
                    {caseId && <button type="button" onClick={() => chooseCase(caseId)} className="text-blue-700 underline">重新核对目录</button>}
                  </div>}
                  {receipt?.warning && <p role="alert" className="text-amber-800">{receipt.warning}</p>}
                  <button type="button" disabled={busy || !archive || archive.caseId !== caseId} onClick={() => void confirmArchive()}
                    className="brand-primary rounded-md px-3 py-2 text-xs text-white disabled:opacity-45">
                    {busy ? '归档中…' : receipt?.warning ? '重试归档及待办转入' : '确认归档并转入待办'}
                  </button>
                </div>
              )}
            </aside>
          </div>
        )}
      </section>
    </div>
  );
}
