import React, { useEffect, useMemo, useState } from 'react';
import { BookOpenCheck, Brain, FileText, Loader2, Play, RotateCcw, Square, X } from 'lucide-react';
import type { CriminalReviewOperationView, CriminalReviewRunRecord, QwenReasoningEffort } from '@litigation/shared';
import { requestCriminalReviewWhenSelected } from '../criminalReviewSelection';

export interface CriminalReviewPanelProps {
  selectedPaths: string[];
  operation?: CriminalReviewOperationView;
  onRun: () => Promise<void>;
  onRemoveFile: (path: string) => void;
  onClear: () => void;
  onStartReadable: (reasoningEffort?: QwenReasoningEffort) => Promise<void>;
  onConfirmOcr: (paths: string[], retryFailed?: boolean) => Promise<void>;
  onCancel: () => Promise<void>;
  onAbandon?: () => Promise<void>;
  onResume: (reasoningEffort?: QwenReasoningEffort) => Promise<void>;
}

function coverageSummary(run: CriminalReviewRunRecord): string {
  const included = run.files.filter((file) => file.included);
  const pageOf = (file: CriminalReviewRunRecord['files'][number]) => Number.isFinite(file.pageCount) && Number(file.pageCount) > 0 ? Number(file.pageCount) : 0;
  const selectedKnownPages = included.reduce((sum, file) => sum + pageOf(file), 0);
  const completedPages = included.filter((file) => file.state === 'completed').reduce((sum, file) => sum + pageOf(file), 0);
  const unreadPages = included.filter((file) => file.state === 'pending' || file.state === 'reading').reduce((sum, file) => sum + pageOf(file), 0);
  const failedPages = included.filter((file) => file.state === 'failed').reduce((sum, file) => sum + pageOf(file), 0);
  const outOfScopePages = run.files.filter((file) => !file.included).reduce((sum, file) => sum + pageOf(file), 0);
  const unknownPageFiles = included.filter((file) => pageOf(file) === 0).length;
  const legacyUnanchored = run.checkpoints.reduce((sum, checkpoint) => sum + checkpoint.keyFacts.filter((fact) =>
    !Array.isArray(fact.sourceRefs) || fact.sourceRefs.some((ref) => typeof ref.quote !== 'string' || !ref.quote.trim())
  ).length, 0);
  return `页面覆盖：选中已知总页 ${selectedKnownPages} 页；已读 ${completedPages} 页；未读 ${unreadPages} 页；失败 ${failedPages} 页；范围外 ${outOfScopePages} 页；未知页数 ${unknownPageFiles} 份（不报比例）；旧版无原文锚点待核实 ${legacyUnanchored} 条。`;
}

const RESUMABLE = new Set(['paused', 'cancelled', 'failed', 'interrupted']);

export const CriminalReviewPanel: React.FC<CriminalReviewPanelProps> = ({
  selectedPaths,
  operation = { status: 'idle' },
  onRun,
  onRemoveFile,
  onClear,
  onStartReadable,
  onConfirmOcr,
  onCancel,
  onAbandon,
  onResume
}) => {
  const [expanded, setExpanded] = useState(false);
  const [ocrSelected, setOcrSelected] = useState<Set<string>>(new Set());
  const [retryFailed, setRetryFailed] = useState(false);
  const [deepThinking, setDeepThinking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const selectedReasoningEffort: QwenReasoningEffort = deepThinking ? 'high' : 'off';
  const preflight = operation.preflight;
  const progress = operation.progress || operation.run?.progress;
  const running = operation.status === 'running' || operation.status === 'preflight' || operation.status === 'ocr';
  const locked = running;
  const needsOcrSignature = `${preflight?.checkedAt || ''}:${(preflight?.needsOcr || []).map((item) => item.path).join('|')}`;

  useEffect(() => {
    setOcrSelected(new Set());
    setRetryFailed(false);
  }, [needsOcrSignature]);
  useEffect(() => {
    if (!selectedPaths.length) setExpanded(false);
  }, [selectedPaths.length]);

  const visibleChips = expanded ? selectedPaths : selectedPaths.slice(0, 2);
  const action = async (callback: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      await callback();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const run = () => action(async () => {
    const result = await requestCriminalReviewWhenSelected(selectedPaths, async () => onRun());
    if (result.kind === 'selection_required') setNotice(result.message);
  });
  const canResume = Boolean(operation.runId && RESUMABLE.has(operation.status));
  const primaryLabel = operation.status === 'preflight'
    ? '正在核对范围…'
    : operation.status === 'ocr'
      ? '正在处理确认的扫描件…'
      : operation.status === 'running'
        ? '正在阅卷…'
        : canResume
          ? '继续阅卷'
          : operation.status === 'awaiting_ocr' || operation.status === 'ready'
            ? '继续阅卷'
            : '刑事阅卷';
  const primaryAction = canResume
    ? () => onResume(selectedReasoningEffort)
    : operation.status === 'ready'
      ? () => onStartReadable(selectedReasoningEffort)
      : run;
  const allFailedOrOcr = Boolean(preflight && !preflight.readable.length && (preflight.needsOcr.length || preflight.failed.length || preflight.unsupported.length));
  const selectedFailedOcr = (preflight?.needsOcr || []).filter((item) =>
    ocrSelected.has(item.path) && /上次\s*OCR\s*失败/.test(item.reason)
  );
  const failedRetryRequired = selectedFailedOcr.length > 0 && !retryFailed;
  const summary = useMemo(() => preflight ? [
    `可读 ${preflight.readable.length} 份`,
    `需 OCR ${preflight.needsOcr.length} 份`,
    `无法解析 ${preflight.unsupported.length + preflight.failed.length} 份`,
    `排除 ${preflight.excluded.length} 份`
  ].join('｜') : '', [preflight]);

  return (
    <section className="mb-2 rounded-lg border border-[#ead8de] bg-[#fffafb] px-3 py-2" aria-label="刑事阅卷专项工作">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-slate-400">专项工作</span>
        <button
          type="button"
          disabled={busy || running || operation.status === 'awaiting_ocr'}
          onClick={() => {
            if (canResume || operation.status === 'ready') void action(primaryAction);
            else void run();
          }}
          className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
        >
          {busy || running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : canResume ? <RotateCcw className="h-3.5 w-3.5" /> : <BookOpenCheck className="h-3.5 w-3.5" />}
          {primaryLabel}
        </button>
        <button
          type="button"
          data-testid="criminal-review-deep-thinking-toggle"
          aria-pressed={deepThinking}
          disabled={running}
          onClick={() => setDeepThinking((value) => !value)}
          title="刑事阅卷默认开启深度思考（高），可按需切换为关闭提速"
          className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
            deepThinking
              ? 'border-[#d6a6b5] bg-[#f9edf0] text-[#9f1e3a]'
              : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
          }`}
        >
          <Brain className="h-3 w-3" />
          深度思考：{deepThinking ? '高' : '关'}
        </button>
        {canResume && (
          <button type="button" disabled={busy} onClick={() => void run()} className="text-[11px] text-[#9f1e3a] hover:underline cursor-pointer">按当前勾选重新核对</button>
        )}
        {(running || canResume) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void action(canResume && onAbandon ? onAbandon : onCancel)}
            className="flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-500 hover:text-rose-700 disabled:opacity-40 cursor-pointer"
          >
            <Square className="h-3 w-3" />{canResume ? '放弃续阅' : '取消阅卷'}
          </button>
        )}
        {operation.runId && <span className="ml-auto font-mono text-[10px] text-slate-400">批次 {operation.runId}</span>}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="shrink-0 text-[11px] font-medium text-slate-500">本次阅卷文件</span>
        {!selectedPaths.length ? (
          <span className="text-[11px] text-slate-400">未选择，请在左栏逐份勾选 PDF（不会读取所在文件夹的其他文件）</span>
        ) : (
          <>
            {visibleChips.map((path) => (
              <span key={path} title={path} className="inline-flex max-w-[330px] items-center gap-1 rounded border border-[#e3cad2] bg-white px-2 py-1 text-[11px] text-[#8f1c36]">
                <FileText className="h-3 w-3 shrink-0" />
                <span className="truncate">{path}</span>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => onRemoveFile(path)}
                  aria-label={`从阅卷范围移除 ${path}`}
                  className="shrink-0 text-slate-400 hover:text-[#a61e3c] disabled:opacity-30 cursor-pointer"
                ><X className="h-3 w-3" /></button>
              </span>
            ))}
            {selectedPaths.length > 2 && (
              <button type="button" onClick={() => setExpanded((value) => !value)} className="text-[11px] text-[#9f1e3a] hover:underline cursor-pointer">
                {expanded ? '收起' : `+${selectedPaths.length - 2}`}
              </button>
            )}
            <button type="button" disabled={locked} onClick={onClear} className="text-[11px] text-slate-400 hover:text-[#a61e3c] disabled:opacity-30 cursor-pointer">清空</button>
          </>
        )}
      </div>

      {summary && <div className="mt-2 text-[11px] text-slate-500">已核对：{summary}（仅盘点，不代表已阅读）</div>}
      {(operation.message || progress) && (
        <div role="status" className="mt-2 rounded border border-blue-100 bg-blue-50/60 px-2.5 py-2 text-[11px] leading-5 text-blue-900">
          <div>{operation.message || progress?.action}</div>
          {progress && (
            <div className="mt-0.5">
              已完成 {progress.completed} / {progress.total} 份
              {progress.currentFile ? `｜当前：${progress.currentFile}` : ''}
              {progress.currentChunk ? `｜片段 ${progress.currentChunk}/${progress.chunkCount}` : ''}
              {progress.action ? `｜${progress.action}` : ''}
            </div>
          )}
        </div>
      )}

      {operation.status === 'awaiting_ocr' && preflight && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50/70 p-3 text-[11px] text-amber-950">
          <p className="leading-5">扫描件尚未阅读，不会自动纳入结论。OCR 必须逐份明确确认，完成后会重新预检，不会直接启动模型。</p>
          {preflight.needsOcr.length > 0 && (
            <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded border border-amber-200 bg-white p-2">
              {preflight.needsOcr.map((item) => (
                <label key={item.path} className="flex items-start gap-2 py-1 text-slate-700">
                  <input
                    type="checkbox"
                    className="mt-0.5 shrink-0 accent-[#a61e3c]"
                    checked={ocrSelected.has(item.path)}
                    disabled={busy}
                    onChange={(event) => setOcrSelected((previous) => {
                      const next = new Set(previous);
                      if (event.target.checked) next.add(item.path); else next.delete(item.path);
                      return next;
                    })}
                  />
                  <span className="min-w-0 flex-1 break-all">{item.path}<span className="block text-[10px] text-slate-400">{item.reason}{item.pageCount ? `｜${item.pageCount} 页` : ''}</span></span>
                </label>
              ))}
            </div>
          )}
          {selectedFailedOcr.length > 0 && (
            <label className="mt-2 flex items-start gap-2 rounded border border-rose-200 bg-rose-50 px-2 py-2 text-rose-800">
              <input
                type="checkbox"
                className="mt-0.5 accent-[#a61e3c]"
                checked={retryFailed}
                disabled={busy}
                onChange={(event) => setRetryFailed(event.target.checked)}
              />
              <span>显式重试所选 {selectedFailedOcr.length} 份上次 OCR 失败件；不勾选则不会重试或登记为成功。</span>
            </label>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {preflight.readable.length > 0 && (
              <button type="button" disabled={busy} onClick={() => void action(() => onStartReadable(selectedReasoningEffort))} className="brand-primary flex items-center gap-1 px-3 py-1.5 text-white disabled:opacity-45 cursor-pointer">
                <Play className="h-3 w-3" />仅阅读 {preflight.readable.length} 份可读材料
              </button>
            )}
            {preflight.needsOcr.length > 0 && (
              <button
                type="button"
                disabled={busy || !ocrSelected.size || failedRetryRequired}
                onClick={() => void action(() => onConfirmOcr([...ocrSelected], retryFailed && selectedFailedOcr.length > 0))}
                className="rounded border border-[#b42343] bg-white px-3 py-1.5 text-[#9f1e3a] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >确认 OCR 选中 {ocrSelected.size} 份</button>
            )}
            <button type="button" disabled={busy} onClick={() => void action(onCancel)} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-slate-500 cursor-pointer">取消本次任务</button>
          </div>
          {allFailedOrOcr && !preflight.readable.length && !preflight.needsOcr.length && <p className="mt-2 text-rose-700">没有可启动阅卷的材料，请调整选择。</p>}
        </div>
      )}

      {(operation.error || notice) && <div role="alert" className="mt-2 rounded border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">{operation.error || notice}</div>}
      {operation.run && (
        <div data-testid="criminal-review-coverage" className="mt-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] text-slate-700">
          {coverageSummary(operation.run)}
        </div>
      )}
      {operation.status === 'failed' && operation.run?.artifacts.length ? (
        <div className="mt-2 text-[11px] text-amber-800">
          本批次未完成。已保留 {operation.run.artifacts.length} 份阶段性 MD，实际覆盖 {operation.run.progress.completed}/{operation.run.progress.total} 份。
          {operation.run.files.some(file => file.sourceInvalidated)
            ? '续阅仅处理仍有效的原件。换件请按当前勾选重新核对并新建批次。'
            : '可从已保存的检查点继续阅卷。'}
        </div>
      ) : null}
      {operation.status === 'completed' && operation.run && (
        <div className="mt-2 text-[11px] text-emerald-700">
          本批次已生成 {operation.run.artifacts.length} 份 MD；实际覆盖 {operation.run.progress.completed}/{operation.run.progress.total} 份。未读、失败和扫描件已在成果首页披露。
        </div>
      )}
    </section>
  );
};
