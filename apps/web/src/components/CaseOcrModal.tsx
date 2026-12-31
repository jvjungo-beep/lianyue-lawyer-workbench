import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useModalDialog } from '../useModalDialog';
import { CheckCircle2, FileText, FolderOpen, Loader2, Play, RefreshCw, Sparkles, X, XCircle } from 'lucide-react';
import type { CaseOcrStatusSummary } from '@litigation/shared';
import { api } from '../api';

interface CaseOcrModalProps {
  caseId: string;
  folderRelPath: string;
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
  caseId,
  folderRelPath,
  onClose,
  onCompleted,
  onOpenLogPreview
}) => {
  const [summary, setSummary] = useState<CaseOcrStatusSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [retryFailed, setRetryFailed] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [progressDetail, setProgressDetail] = useState('');
  const [error, setError] = useState('');
  const dialogRef = useModalDialog<HTMLDivElement>(true, onClose, { busy: running });
  const statusRequest = useRef(0);
  const runInFlight = useRef(false);

  const loadStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    setLoading(true);
    setError('');
    try {
      const next = await api.getCaseOcrStatus(caseId, folderRelPath);
      if (request !== statusRequest.current) return;
      setSummary(next);
      const pendingPaths = new Set(next.entries.filter((entry) => entry.status !== 'done').map((entry) => entry.sourceRelPath));
      setSelected((previous) => new Set([...previous].filter((relPath) => pendingPaths.has(relPath))));
    } catch (err) {
      if (request !== statusRequest.current) return;
      setSummary(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request === statusRequest.current) setLoading(false);
    }
  }, [caseId, folderRelPath]);

  useEffect(() => {
    void loadStatus();
    return () => { statusRequest.current += 1; };
  }, [loadStatus]);

  const pendingEntries = (summary?.entries || []).filter((entry) => entry.status !== 'done');
  const doneEntries = (summary?.entries || []).filter((entry) => entry.status === 'done');
  const selectableEntries = pendingEntries.filter((entry) => entry.status !== 'failed' || retryFailed);
  const selectedPaths = selectableEntries.filter((entry) => selected.has(entry.sourceRelPath)).map((entry) => entry.sourceRelPath);
  const allSelected = selectableEntries.length > 0 && selectedPaths.length === selectableEntries.length;
  const canRun = Boolean(summary?.hasMineruKey && summary.allowCloudModels && !summary.running && !loading && !running && selectedPaths.length);

  const handleRun = async () => {
    if (!canRun || runInFlight.current) return;
    runInFlight.current = true;
    const request = statusRequest.current;
    let finished = false;
    setRunning(true);
    setError('');
    setStatusText('正在核对已勾选的 PDF…');
    setProgressDetail('');
    try {
      await api.streamCaseIncrementalOcr(caseId, { folderRelPath, selectedPaths, retryFailed }, {
        onStatus: (data) => setStatusText(data.message),
        onFileStart: () => setProgressDetail(''),
        onFileProgress: (data) => setProgressDetail(data.message),
        onFileError: (data) => setProgressDetail(`${data.sourceRelPath} 失败：${data.error}`),
        onDone: (data) => {
          finished = true;
          setSummary(data.summary);
          setSelected(new Set());
          setStatusText(data.message);
          setProgressDetail('');
        },
        onError: (message) => {
          finished = true;
          setError(message);
          setStatusText('');
        }
      });
      if (request !== statusRequest.current) return;
      if (!finished) throw new Error('转换连接已断开，请刷新查看转换结果');
      await onCompleted();
    } catch (err) {
      if (request === statusRequest.current) {
        setError(err instanceof Error ? err.message : String(err));
        setStatusText('');
      }
    } finally {
      runInFlight.current = false;
      if (request === statusRequest.current) setRunning(false);
    }
  };

  const batchBadge = (kind: string) => {
    if (kind === 'initial') return '初次识别';
    if (kind === 'updated') return '文件变更重识';
    return '后续新增增量';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]">
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="case-ocr-title" className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl outline-none">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h2 id="case-ocr-title" className="flex items-center gap-2 text-sm font-semibold text-[#17243a]">
              <Sparkles className="h-4 w-4 text-[#a61e3c]" />
              PDF 转 Markdown（PRO 4000 当前 OCR）
            </h2>
            <p className="mt-1 break-all text-[11px] text-slate-600">范围为「{folderRelPath}」及其子文件夹</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭转换窗口" className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto thin-scroll p-5 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
              {error}
            </div>
          )}

          {summary && (!summary.allowCloudModels || !summary.hasMineruKey) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {!summary.allowCloudModels
                ? '隐私模式已禁止云端处理。'
                : '请先在右上角「设置」填写个人 Key，或配置本机 OCR 密钥。'}
            </div>
          )}
          {summary?.running && !running && (
            <div role="status" className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
              本案已有转换任务正在运行，完成后可点击「刷新对比」。
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
              <div className="text-[11px] text-slate-500">范围内 PDF</div>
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
            <div role="status" className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-900 space-y-1">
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
            {loading && !summary && <p role="status" className="text-xs text-slate-500">正在读取所选文件夹…</p>}
            {summary && pendingEntries.length === 0 && (
              <div className="rounded-lg border border-slate-200 bg-slate-50/50 px-3.5 py-3 text-xs text-slate-500">
                {summary.totalPdfs ? '范围内的 PDF 均已转换。' : '所选文件夹及其子文件夹中暂无 PDF。'}
              </div>
            )}
            {pendingEntries.length > 0 && (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-slate-700">
                  <button
                    type="button"
                    disabled={loading || running || selectableEntries.length === 0}
                    onClick={() => setSelected(allSelected ? new Set() : new Set(selectableEntries.map((entry) => entry.sourceRelPath)))}
                    className="font-medium text-[#a61e3c] hover:underline cursor-pointer disabled:opacity-45"
                  >
                    {allSelected ? '取消全选' : '全选待转换 PDF'}
                  </button>
                  {summary && summary.failedCount > 0 && (
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" className="accent-[#a61e3c]" checked={retryFailed} disabled={loading || running} onChange={(event) => setRetryFailed(event.target.checked)} />
                      允许重试失败文件
                    </label>
                  )}
                </div>
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {pendingEntries.map((item) => (
                    <label key={item.sourceRelPath} className="flex items-center gap-3 px-3 py-2 text-xs">
                      <input
                        type="checkbox"
                        className="shrink-0 accent-[#a61e3c]"
                        aria-label={item.sourceRelPath}
                        checked={selected.has(item.sourceRelPath) && (item.status !== 'failed' || retryFailed)}
                        disabled={loading || running || (item.status === 'failed' && !retryFailed)}
                        onChange={(event) => {
                          const { checked } = event.target;
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (checked) next.add(item.sourceRelPath);
                            else next.delete(item.sourceRelPath);
                            return next;
                          });
                        }}
                      />
                      <span className="min-w-0 flex-1">
                        <span title={item.sourceRelPath} className="block truncate font-medium text-slate-800">{item.sourceRelPath}</span>
                        {item.error && <span className="block break-words text-[10px] text-slate-500">{item.error}</span>}
                      </span>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${item.status === 'failed' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800'}`}>
                        {item.status === 'failed' ? '失败待重试' : item.status === 'pending_missing_output' ? 'MD 缺失' : batchBadge(item.batchKind)}
                      </span>
                    </label>
                  ))}
                </div>
              </>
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
              <h3 className="text-xs font-semibold text-[#17243a]">范围内的转换记录</h3>
              {!running && summary && (summary.doneCount > 0 || summary.runs.length > 0) && onOpenLogPreview && (
                <button
                  type="button"
                  onClick={() => {
                    void onOpenLogPreview(summary.logRelPath);
                    onClose();
                  }}
                  className="flex items-center gap-1 text-[11px] font-medium text-[#a61e3c] hover:underline cursor-pointer"
                >
                  <FileText className="h-3 w-3" />在右侧打开案件 OCR 日志
                </button>
              )}
            </div>
            {!summary?.runs.length ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50/50 px-3.5 py-3 text-xs text-slate-500">
暂无此范围的批次记录。
              </div>
            ) : (
              <div className="max-h-36 overflow-y-auto space-y-2">
                {summary.runs.map((run) => (
                  <div key={run.runId} className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-[11px] text-slate-700">
                    <div className="flex items-center justify-between gap-2 font-medium">
                      <span>{run.mode === 'initial' ? '初次识别' : '增量识别'} · {formatTime(run.finishedAt)}</span>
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
              disabled={!canRun}
              onClick={() => void handleRun()}
              className="brand-primary flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
            >
              {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              {running ? '正在转换…' : `转换选中 PDF（${selectedPaths.length} 份）`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
