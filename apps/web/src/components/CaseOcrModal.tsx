import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileText, FolderOpen, Loader2, Play, RefreshCw, Sparkles, X, XCircle } from 'lucide-react';
import type { CaseOcrStatusSummary } from '@litigation/shared';
import { api } from '../api';

interface CaseOcrModalProps {
  open: boolean;
  caseId: string;
  onClose: () => void;
  onCompleted: () => Promise<void> | void;
  onOpenLogPreview?: (logRelPath: string) => Promise<void> | void;
}

function formatTime(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const CaseOcrModal: React.FC<CaseOcrModalProps> = ({
  open,
  caseId,
  onClose,
  onCompleted,
  onOpenLogPreview
}) => {
  const [summary, setSummary] = useState<CaseOcrStatusSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [progressDetail, setProgressDetail] = useState('');
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await api.getCaseOcrStatus(caseId);
      setSummary(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [caseId]);

  useEffect(() => {
    if (!open) return;
    setStatusText('');
    setProgressDetail('');
    void loadStatus();
  }, [open, loadStatus]);

  if (!open) return null;

  const handleRun = async () => {
    if (running) return;
    setRunning(true);
    setError('');
    setStatusText('正在对比已有识别记录与新增 PDF…');
    setProgressDetail('');
    await api.streamCaseIncrementalOcr(caseId, {
      onStatus: (d) => setStatusText(d.message),
      onFileStart: (d) => setStatusText(`正在转换 (${d.index}/${d.total})：${d.sourceRelPath}`),
      onFileProgress: (d) => setProgressDetail(d.message),
      onFileDone: () => {
        void loadStatus();
      },
      onFileError: (d) => {
        setProgressDetail(`${d.sourceRelPath} 失败：${d.error}`);
      },
      onDone: async (d) => {
        setSummary(d.summary);
        setStatusText(d.message);
        setProgressDetail('');
        setRunning(false);
        await onCompleted();
      },
      onError: (errMsg) => {
        setError(errMsg);
        setRunning(false);
      }
    });
    setRunning(false);
  };

  const pendingEntries = (summary?.entries || []).filter((e) => e.status !== 'done');
  const doneEntries = (summary?.entries || []).filter((e) => e.status === 'done');

  const batchBadge = (kind: string) => {
    if (kind === 'initial') return '初次识别';
    if (kind === 'updated') return '文件变更重识';
    return '后续新增增量';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#17243a]">
              <Sparkles className="h-4 w-4 text-[#a61e3c]" />
              本案 PDF 增量转 Markdown（MinerU OCR）
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              输出统一存放在独立子文件夹 <code className="rounded bg-slate-100 px-1 py-0.5">{summary?.outputDirRelPath || 'OCR_Markdown'}/</code>，自动对比增量并维护识别日志，不重复生成 MD。
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto thin-scroll p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
              {error}
            </div>
          )}

          {summary && !summary.hasMineruKey && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              尚未检测到 MinerU / 个人 Key，请先在右上角「设置」填写 Key 后再执行远程 OCR。
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
              <div className="text-[11px] text-slate-500">本案 PDF 总数</div>
              <div className="mt-1 text-lg font-semibold text-[#17243a]">{summary?.totalPdfs ?? (loading ? '…' : 0)}</div>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5">
              <div className="text-[11px] text-emerald-700">已转换（增量跳过）</div>
              <div className="mt-1 text-lg font-semibold text-emerald-800">{summary?.doneCount ?? (loading ? '…' : 0)}</div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3.5 py-2.5">
              <div className="text-[11px] text-amber-800">待增量转换 / 重试</div>
              <div className="mt-1 text-lg font-semibold text-[#a61e3c]">{summary?.pendingCount ?? (loading ? '…' : 0)}</div>
            </div>
          </div>

          {(running || statusText) && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-900 space-y-1">
              <div className="flex items-center gap-2 font-medium">
                {running && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#a61e3c]" />}
                <span>{statusText}</span>
              </div>
              {progressDetail && <div className="text-[11px] text-blue-700">{progressDetail}</div>}
            </div>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#17243a]">
                待增量转换 PDF（{pendingEntries.length} 份）
              </h3>
              <button
                type="button"
                onClick={() => void loadStatus()}
                disabled={loading || running}
                className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-[#17243a] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />刷新对比
              </button>
            </div>
            {pendingEntries.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50/50 px-3.5 py-3 text-xs text-slate-500">
                {summary?.totalPdfs ? '全部 PDF 均已转换为 Markdown，新增 PDF 后再次打开此处即可自动识别增量。' : '当前案件目录下暂未发现 PDF 文件。'}
              </div>
            ) : (
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
                {pendingEntries.map((item) => (
                  <div key={item.sourceRelPath} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-slate-800">{item.sourceRelPath}</div>
                      <div className="truncate text-[10px] text-slate-400">将输出至：{item.outputRelPath}</div>
                    </div>
                    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${item.status === 'failed' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800'}`}>
                      {item.status === 'failed' ? '失败待重试' : batchBadge(item.batchKind)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {doneEntries.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-[#17243a]">已转换台账（{doneEntries.length} 份）</h3>
              <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
                {doneEntries.map((item) => (
                  <div key={item.sourceRelPath} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 truncate text-slate-700">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        <span className="truncate">{item.sourceRelPath}</span>
                      </div>
                      <div className="truncate text-[10px] text-slate-400">
                        {batchBadge(item.batchKind)} · 发现 {formatTime(item.firstSeenAt)} · OCR {formatTime(item.lastOcrAt)}{item.pageCount ? ` · ${item.pageCount} 页` : ''}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-slate-500">{item.outputRelPath}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#17243a]">OCR 识别批次日志</h3>
              {summary && (summary.doneCount > 0 || summary.runs.length > 0) && onOpenLogPreview && (
                <button
                  type="button"
                  onClick={() => {
                    void onOpenLogPreview(summary.logRelPath);
                    onClose();
                  }}
                  className="flex items-center gap-1 text-[11px] font-medium text-[#a61e3c] hover:underline cursor-pointer"
                >
                  <FileText className="h-3 w-3" />在右侧打开 _OCR识别日志.md
                </button>
              )}
            </div>
            {!summary?.runs.length ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50/50 px-3.5 py-3 text-xs text-slate-500">
                暂无历史 OCR 批次记录；首次运行后将在 <code className="rounded bg-white px-1">{summary?.logRelPath || 'OCR_Markdown/_OCR识别日志.md'}</code> 自动保存日志。
              </div>
            ) : (
              <div className="max-h-36 overflow-y-auto space-y-2">
                {summary.runs.map((run) => (
                  <div key={run.runId} className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-[11px] text-slate-700">
                    <div className="flex items-center justify-between gap-2 font-medium">
                      <span>{run.mode === 'initial' ? '初次全量识别' : '增量识别'} · {formatTime(run.finishedAt)}</span>
                      <span className="text-[10px] text-slate-500">
                        成功 {run.convertedCount} / 跳过 {run.skippedCount}{run.failedCount ? ` / 失败 ${run.failedCount}` : ''}
                      </span>
                    </div>
                    {run.convertedFiles.length > 0 && (
                      <div className="mt-1 truncate text-[10px] text-slate-500">
                        转换：{run.convertedFiles.join('、')}
                      </div>
                    )}
                    {run.failedFiles.length > 0 && (
                      <div className="mt-1 flex items-center gap-1 text-[10px] text-rose-600">
                        <XCircle className="h-3 w-3 shrink-0" />
                        <span>失败：{run.failedFiles.map((f) => `${f.sourceRelPath}(${f.error})`).join('；')}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <FolderOpen className="h-3.5 w-3.5" />
            <span>输出子文件夹：{summary?.outputDirRelPath || 'OCR_Markdown'}/</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary px-3 py-1.5 text-xs cursor-pointer"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={running || loading || pendingEntries.length === 0}
              onClick={() => void handleRun()}
              className="brand-primary flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-45"
            >
              {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              {running
                ? '正在调用 MinerU 转换…'
                : pendingEntries.length > 0
                  ? `开始增量转 MD（${pendingEntries.length} 份）`
                  : '暂无新增 PDF'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
