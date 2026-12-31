import React, { useEffect, useState } from 'react';
import { useModalDialog } from '../useModalDialog';
import { AlertCircle, ArrowRight, ChevronDown, ChevronRight, FileWarning, Inbox, Loader2, RefreshCw, X } from 'lucide-react';
import type { CaseDocument, CaseSummary, CaseWorkStatus } from '@litigation/shared';
import { api } from '../api';
import { filterPendingReviewDocuments, getPendingReviewCases } from '../dashboardReview';

const STATUS_LABELS: Record<CaseWorkStatus, string> = {
  active: '在办', preparing: '准备立案', pending_archive: '结案待归档', archived: '已归档'
};

type ListDocuments = (caseId: string) => Promise<{ documents: CaseDocument[] }>;

const PendingReviewCase: React.FC<{
  item: CaseSummary;
  expanded: boolean;
  onToggle: () => void;
  listDocuments: ListDocuments;
  onEnterCase: (caseId: string, docId?: string) => void;
}> = ({ item, expanded, onToggle, listDocuments, onEnterCase }) => {
  const [documents, setDocuments] = useState<CaseDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!expanded || loaded) return;
    let active = true;
    setLoading(true);
    setError('');
    listDocuments(item.id)
      .then((result) => {
        if (!active) return;
        setDocuments(filterPendingReviewDocuments(result.documents));
        setLoaded(true);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [expanded, item.id, listDocuments, loaded, reloadKey]);

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="flex items-center">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-3 text-left hover:bg-slate-50 cursor-pointer"
        >
          {expanded ? <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" /> : <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium text-slate-800">{item.name}</span>
            <span className="mt-0.5 block text-[10px] text-slate-400">{STATUS_LABELS[item.workStatus || 'active']} · {item.inboxCount} 份待复核</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => onEnterCase(item.id)}
          className="mr-2 flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[#9f1e3a] hover:bg-[#fdf5f7] cursor-pointer"
        >
          进入案件<ArrowRight className="h-3 w-3" />
        </button>
      </div>
      {expanded && (
        <div className="border-t border-slate-100 bg-[#fafbfc] px-3 py-2">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-4 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" />正在读取待复核材料…</div>
          ) : error ? (
            <div className="flex items-center justify-between gap-3 px-2 py-3 text-xs text-rose-700">
              <span className="flex items-center gap-1.5"><AlertCircle className="h-3.5 w-3.5" />读取失败：{error}</span>
              <button type="button" onClick={() => { setLoaded(false); setReloadKey((key) => key + 1); }} className="flex shrink-0 items-center gap-1 text-[#9f1e3a] hover:underline cursor-pointer"><RefreshCw className="h-3 w-3" />重试</button>
            </div>
          ) : documents.length === 0 ? (
            <p className="px-2 py-3 text-xs text-slate-400">当前没有可显示的待复核材料，可刷新案件列表核对。</p>
          ) : (
            <div className="space-y-1">
              {documents.map((doc) => (
                <button
                  type="button"
                  key={doc.id}
                  onClick={() => onEnterCase(item.id, doc.id)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-white cursor-pointer"
                >
                  <FileWarning className="h-3.5 w-3.5 shrink-0 text-[#a61e3c]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-slate-700">{doc.fileName || doc.originalFileName}</span>
                    <span className="mt-0.5 block truncate font-mono text-[10px] text-slate-400">{doc.relPath || `${doc.folderPath}/${doc.fileName}`}</span>
                  </span>
                  <ArrowRight className="h-3 w-3 shrink-0 text-slate-400" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export const PendingReviewModal: React.FC<{
  open: boolean;
  cases: CaseSummary[];
  onClose: () => void;
  /** 主 agent 可注入统一文档加载器；缺省使用现有 api.listDocuments。 */
  listDocuments?: ListDocuments;
  /** 进入案内待复核；传 docId 时应同时定位对应文件。 */
  onEnterCase: (caseId: string, docId?: string) => void;
}> = ({ open, cases, onClose, listDocuments = api.listDocuments, onEnterCase }) => {
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);
  const dialogRef = useModalDialog<HTMLDivElement>(open, onClose);
  const queue = getPendingReviewCases(cases);

  useEffect(() => {
    if (!open) setExpandedCaseId(null);
  }, [open]);

  if (!open) return null;
  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="pending-review-title" className="flex h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-[#f7f8fa] shadow-2xl outline-none">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 bg-white px-4 py-3">
          <div>
            <h2 id="pending-review-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Inbox className="h-4 w-4 text-[#a61e3c]" />案卷待复核</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">共 {queue.length} 个案件有待复核材料；展开查看真实文件名与目录</p>
          </div>
          <button type="button" aria-label="关闭案卷待复核" onClick={onClose} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
        </div>
        <div className="thin-scroll flex-1 overflow-y-auto p-4">
          {queue.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <Inbox className="h-8 w-8 text-slate-300" />
              <p className="mt-3 text-xs text-slate-400">所有案件都没有待复核材料</p>
            </div>
          ) : (
            <div className="space-y-2">
              {queue.map((item) => (
                <PendingReviewCase
                  key={item.id}
                  item={item}
                  expanded={expandedCaseId === item.id}
                  onToggle={() => setExpandedCaseId((current) => current === item.id ? null : item.id)}
                  listDocuments={listDocuments}
                  onEnterCase={onEnterCase}
                />
              ))}
            </div>
          )}
        </div>
        <div className="shrink-0 border-t border-slate-100 bg-white px-4 py-2.5 text-[11px] text-slate-400">点击材料进入案件并定位文件；“进入案件”打开案内待复核区域。</div>
      </div>
    </div>
  );
};
