import React, { useMemo, useState } from 'react';
import { ExternalLink, FilePlus2, FileText, Loader2 } from 'lucide-react';
import type { CaseDocument } from '@litigation/shared';
import { api } from '../api';

interface ArtifactsPanelProps {
  caseId: string;
  documents: CaseDocument[];
  onSelectDoc: (docId: string) => void;
  onDocumentsChanged: () => Promise<void>;
  onNotify: (message: string) => void;
  embedded?: boolean;
}

export const ArtifactsPanel: React.FC<ArtifactsPanelProps> = ({
  caseId,
  documents,
  onSelectDoc,
  onDocumentsChanged,
  onNotify,
  embedded = false
}) => {
  const [creating, setCreating] = useState(false);
  const artifacts = useMemo(
    () => documents.filter((d) =>
      d.folderPath.startsWith('05_办案工作底稿') ||
      (['.doc', '.docx', '.wps'].includes(d.ext.toLowerCase()) && d.folderPath.startsWith('02_我方提交材料/01_'))
    ),
    [documents]
  );
  const evidenceCount = documents.filter((d) => d.folderPath.startsWith('02_我方提交材料/02_我方证据材料')).length;

  const generateEvidenceList = async () => {
    setCreating(true);
    try {
      const res = await api.generateEvidenceList(caseId);
      await onDocumentsChanged();
      onSelectDoc(res.document.id);
      onNotify('证据清单已生成并保存到本案成果目录，请审核后定稿');
    } catch (error) {
      onNotify(`生成失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <main className={embedded ? 'bg-stone-50 p-5' : 'flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-5'}>
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">案件成果</h2>
            <p className="mt-1 text-[11px] text-slate-500">集中管理本案清单、底稿和文书；生成后仍需律师审核</p>
          </div>
          <button
            onClick={() => void generateEvidenceList()}
            disabled={creating || evidenceCount === 0}
            title={evidenceCount === 0 ? '请先在我方证据材料目录中加入至少一份材料' : `将根据 ${evidenceCount} 份我方证据生成待审核清单`}
            className="brand-primary flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
          >
            {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FilePlus2 className="w-3.5 h-3.5" />}
            生成证据清单
          </button>
        </div>
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
          {artifacts.map((doc) => (
            <div key={doc.id} className="flex items-center gap-3 px-4 py-3">
              <FileText className="w-4 h-4 shrink-0 text-slate-500" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-slate-800">{doc.fileName}</div>
                <div className="mt-1 truncate text-[11px] text-slate-500">{doc.docType || '案件成果'} · {doc.updatedAt.slice(0, 10)}</div>
              </div>
              <button onClick={() => onSelectDoc(doc.id)} className="rounded border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer">预览</button>
              <button
                onClick={() => api.openDocumentLocal(doc.id, false).then(() => onNotify('已调用本地应用打开，请审核并保存')).catch((err) => onNotify(`打开失败：${err instanceof Error ? err.message : String(err)}`))}
                title="用本地 WPS 或默认应用打开"
                className="rounded border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          {artifacts.length === 0 && (
            <div className="p-12 text-center">
              <FileText className="mx-auto w-7 h-7 text-slate-300" />
              <div className="mt-3 text-xs font-medium text-slate-600">还没有案件成果</div>
              <p className="mt-2 text-[11px] text-slate-400">可先根据我方证据目录中的材料生成证据清单，再打开 Word 审核。</p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
};
