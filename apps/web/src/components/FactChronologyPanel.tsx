import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileSearch,
  LockKeyhole,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
  X
} from 'lucide-react';
import type {
  CaseDocument,
  FactChronologyAttempt,
  FactChronologyBatchView,
  FactChronologyChecklistKey,
  FactChronologyExcerpt,
  FactChronologyFact,
  FactChronologyResponse
} from '@litigation/shared';
import {
  FACT_CHRONOLOGY_REVIEW_CHECKLIST,
  FACT_CHRONOLOGY_REVIEW_CONFIRMATION
} from '@litigation/shared';
import { api } from '../api';

const READ_LABELS: Record<string, string> = {
  text_read: '仅读有效文本（text_read）',
  original_checked: '原件已核读（original_checked）',
  unresolved: '来源待核（unresolved）'
};

function statusLabel(status: FactChronologyBatchView['status']): string {
  if (status === 'ready') return '结构就绪 · 待律师复核';
  if (status === 'partial') return '部分待核（partial）';
  if (status === 'blocked') return '已阻断（blocked）';
  return '抽取失败（failed）';
}

function statusClass(status: FactChronologyBatchView['status']): string {
  if (status === 'ready') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (status === 'partial') return 'border-amber-200 bg-amber-50 text-amber-900';
  return 'border-rose-200 bg-rose-50 text-rose-800';
}

function batchStateLabel(batch: FactChronologyBatchView): string {
  if (batch.finalized && batch.exportAvailable) {
    return batch.status === 'partial' ? '部分待核 · 已封存' : '结构就绪 · 已封存';
  }
  return statusLabel(batch.status);
}

function emptyReviewChecklist(): Record<FactChronologyChecklistKey, boolean> {
  return Object.fromEntries(FACT_CHRONOLOGY_REVIEW_CHECKLIST.map((item) => [item.key, false])) as Record<FactChronologyChecklistKey, boolean>;
}

function personBadge(status: string): string {
  if (status === 'active') return 'bg-slate-100 text-slate-700';
  if (status === 'candidate') return 'bg-amber-100 text-amber-900';
  if (status === 'unresolved') return 'bg-rose-100 text-rose-800';
  return 'bg-slate-100 text-slate-500';
}

interface Props {
  caseId: string;
  documents: CaseDocument[];
  onNotify?: (message: string) => void;
  /** 复用全案问答/庭前准备的案卷角标跳转：定位到已登记原件物理页。 */
  onJumpCitation?: (docId: string, pageNumber: number) => void;
}

interface CitationRequest extends Pick<Props, 'onJumpCitation' | 'onNotify'> {
  batch: FactChronologyBatchView;
  excerpt: FactChronologyExcerpt;
}

/** 只使用本次重读仍能对上批次、修订和摘录的有效原件定位。 */
export function currentFactCitation(
  batches: FactChronologyBatchView[], batch: FactChronologyBatchView, excerpt: FactChronologyExcerpt
) {
  const current = batches.find(item => item.batchFolder === batch.batchFolder && item.batchId === batch.batchId);
  if (!current || (current.status !== 'ready' && current.status !== 'partial')
    || current.revisionId !== batch.revisionId || current.revisionDigest !== batch.revisionDigest
    || current.sourceSha256 !== batch.sourceSha256) return null;
  const fresh = current.excerpts?.find(item => item.excerpt_id === excerpt.excerpt_id);
  const source = fresh?.source_citation;
  const previous = excerpt.source_citation;
  if (!fresh || fresh.material_id !== excerpt.material_id || fresh.literal_text !== excerpt.literal_text
    || !source?.document_id || !source.ref || !source.page || !Number.isSafeInteger(source.page) || source.page < 1
    || source.ref !== previous?.ref || source.document_id !== previous.document_id || source.page !== previous.page) return null;
  return { documentId: source.document_id, page: source.page };
}

export const FactChronologyPanel: React.FC<Props> = ({ caseId, documents, onNotify, onJumpCitation }) => {
  const pdfDocuments = useMemo(
    () => documents.filter((doc) => /\.pdf$/i.test(doc.fileName || doc.relPath || '')),
    [documents]
  );
  const [selectedDocId, setSelectedDocId] = useState('');
  const [view, setView] = useState<FactChronologyResponse | null>(null);
  const [selectedBatchFolder, setSelectedBatchFolder] = useState('');
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [runMessage, setRunMessage] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [reviewTarget, setReviewTarget] = useState<FactChronologyBatchView | null>(null);
  const [finalizeTarget, setFinalizeTarget] = useState<FactChronologyBatchView | null>(null);
  const latestLoad = useRef(0);

  // 切案和卸载时同步作废旧请求，不能用发起请求时闭包内的 caseId 判断当前案件。
  useLayoutEffect(() => () => { latestLoad.current += 1; }, [caseId]);

  useEffect(() => {
    if (pdfDocuments.some((doc) => doc.id === selectedDocId)) return;
    setSelectedDocId(pdfDocuments[0]?.id || '');
  }, [pdfDocuments, selectedDocId]);

  const load = useCallback(async (requestCaseId: string, citation?: CitationRequest) => {
    const request = ++latestLoad.current;
    setLoading(true);
    setLoadError('');
    try {
      const result = await api.getFactChronology(requestCaseId);
      if (request !== latestLoad.current) return;
      if (result.caseId !== requestCaseId) throw new Error('返回的案件不一致，请刷新后重试');
      setView(result);
      setSelectedBatchFolder((current) => (
        current && result.batches.some((batch) => batch.batchFolder === current)
          ? current
          : result.latestBatchFolder || result.batches[0]?.batchFolder || ''
      ));
      if (citation) {
        const target = currentFactCitation(result.batches, citation.batch, citation.excerpt);
        if (!target) throw new Error('批次、修订或原件定位已变化或不可用，请核对最新来源');
        citation.onJumpCitation?.(target.documentId, target.page);
      }
    } catch (err) {
      if (request !== latestLoad.current) return;
      const reason = err instanceof Error ? err.message : String(err);
      const message = citation ? `原件核对失败，未跳转。${reason}` : reason;
      setLoadError(reason);
      if (citation) {
        setError(message);
        citation.onNotify?.(message);
      }
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setView(null);
    setSelectedBatchFolder('');
    setRunMessage('');
    setError('');
    setLoadError('');
    setRunning(false);
    setReviewTarget(null);
    setFinalizeTarget(null);
    void load(caseId);
  }, [caseId, load]);

  const runExtraction = async (documentIdOverride?: string) => {
    const targetDocId = documentIdOverride || selectedDocId;
    if (!targetDocId) {
      setError('请先选择一份已登记的 PDF 材料');
      return;
    }
    if (documentIdOverride) setSelectedDocId(documentIdOverride);
    setRunning(true);
    setError('');
    setRunMessage('正在调用工作台 PRO 4000 逐页 OCR，并由文本模型抽取人物、原文与事实；时间取决于页数，请保持页面打开…');
    try {
      const result = await api.runFactChronology(caseId, targetDocId);
      await load(caseId);
      if (result.batch?.batchFolder) setSelectedBatchFolder(result.batch.batchFolder);
      if (result.ok) setError('');
      setRunMessage(result.ok
        ? `候选已生成（${statusLabel(result.status as FactChronologyBatchView['status'])}）。尚未经律师确认，不导出“已确认事实”。`
        : (result.message || '抽取未完成'));
      if (result.ok) onNotify?.('事实候选取证完成，请逐项复核 partial 与来源定位');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setRunMessage('');
      // 即使错误响应携带了候选或 blocked 状态，也重新读取服务端真相。
      await load(caseId);
      setError((loadError) => loadError ? `${message}；刷新失败：${loadError}` : message);
    } finally {
      setRunning(false);
    }
  };

  const attempts: FactChronologyAttempt[] = view?.attempts || [];
  const attemptStatusLabel = (status: FactChronologyAttempt['status']) => status === 'completed'
    ? '已完成（待律师核实）'
    : status === 'partial' ? '部分完成（待核实）'
      : status === 'ocr_completed' ? 'OCR 完成，抽取中' : status === 'running' ? '识别中' : '失败';
  const batch = view?.caseId === caseId
    ? view.batches.find((item) => item.batchFolder === selectedBatchFolder) || view.batches[0] || null
    : null;
  const validation = batch?.validation;
  const warnings = validation?.warnings || [];
  const events = batch?.chronology?.events || [];
  const relations = batch?.relations || [];
  const excerptsById = useMemo(() => {
    const map = new Map<string, FactChronologyExcerpt>();
    for (const excerpt of batch?.excerpts || []) map.set(excerpt.excerpt_id, excerpt);
    return map;
  }, [batch]);
  const factsById = useMemo(() => {
    const map = new Map<string, FactChronologyFact>();
    for (const fact of batch?.facts || []) map.set(fact.fact_id, fact);
    return map;
  }, [batch]);

  const handleReviewCompleted = async () => {
    setReviewTarget(null);
    await load(caseId);
    setRunMessage('复核记录已写入：已绑定当前修订摘要。尚未封存，需另行确认封存后才能导出确认版。');
    onNotify?.('事实复核记录已写入；请独立确认封存');
  };

  const handleFinalizeCompleted = async () => {
    setFinalizeTarget(null);
    await load(caseId);
    setRunMessage('当前修订已确认封存；仅可导出与已封存修订摘要一致的确认版，partial 仍保留警告。');
    onNotify?.('事实修订已封存，现可导出确认版');
  };

  return (
    <div className="h-full overflow-y-auto thin-scroll bg-[#f7f8fa] p-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <FileSearch className="h-4 w-4 text-[#a61e3c]" />
                事实梳理（AI 整理候选）
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                  {!batch ? '待律师复核' : batch.reviewStatus === 'finalized' ? '已封存' : batch.reviewStatus === 'reviewed' ? '已复核 · 待封存' : '待律师复核'}
                </span>
              </div>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                PRO 4000 逐页 OCR → legal-fact-chronology 修订底稿 → 原文/人物/事实/覆盖账。这里只是候选，不是已确认事实，也不作法律定性。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void load(caseId)}
              disabled={loading || running}
              className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <select
              value={selectedDocId}
              onChange={(event) => setSelectedDocId(event.target.value)}
              disabled={running || pdfDocuments.length === 0}
              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-slate-400 focus:outline-none disabled:bg-slate-50"
            >
              {pdfDocuments.length === 0 && <option value="">本案还没有已登记的 PDF 材料</option>}
              {pdfDocuments.map((doc) => (
                <option key={doc.id} value={doc.id}>{doc.fileName}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void runExtraction()}
              disabled={running || !selectedDocId}
              className="flex shrink-0 items-center justify-center gap-2 rounded-md bg-[#a61e3c] px-4 py-2 text-xs font-medium text-white hover:bg-[#8e1833] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSearch className="h-4 w-4" />}
              {running ? 'OCR 与抽取中…' : 'PRO 4000 OCR 并提炼事实'}
            </button>
          </div>
          {pdfDocuments.length === 0 && (
            <p className="mt-2 text-[11px] text-slate-500">请先将 PDF 拖入/上传为本案已登记材料；事实入口不会从未登记的文件路径偷偷读取。</p>
          )}
          {runMessage && running && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
              <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />
              <span>{runMessage}</span>
            </div>
          )}
          {runMessage && !running && !error && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{runMessage}</span>
            </div>
          )}
          {error && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-pre-wrap break-words">{error}</span>
            </div>
          )}
          {loadError && (
            <div role="alert" data-testid="fact-load-error" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              列表刷新失败（不影响失败尝试记录）：{loadError}
            </div>
          )}
          {attempts.length > 0 && (
            <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px]" data-testid="fact-attempt-history">
              <div className="font-semibold text-slate-700">识别与抽取尝试（按尝试 ID 持久保留，刷新列表不清除失败）</div>
              <ul className="mt-1.5 space-y-1.5">
                {attempts.slice(0, 8).map((attempt) => (
                  <li key={attempt.attemptId} className={`rounded border bg-white p-1.5 ${attempt.status === 'failed' ? 'border-rose-200' : 'border-slate-200'}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-slate-500">{attempt.attemptId}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] ${attempt.status === 'failed' ? 'bg-rose-100 text-rose-800' : attempt.status === 'completed' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>{attemptStatusLabel(attempt.status)}</span>
                    </div>
                    <div className="mt-0.5 text-slate-600">{attempt.documentName} · {new Date(attempt.startedAt).toLocaleString('zh-CN')}{attempt.totalPages ? ` · 共 ${attempt.totalPages} 页` : ''}{attempt.pageRange ? ` · 页段 ${attempt.pageRange.from}-${attempt.pageRange.to}` : ''}{attempt.failedPages?.length ? ` · 失败页 ${attempt.failedPages.join('、')}` : ''}</div>
                    {attempt.message && <div className={attempt.status === 'failed' ? 'mt-0.5 text-rose-700' : 'mt-0.5 text-slate-600'}>{attempt.message}</div>}
                    {attempt.recovered && attempt.retriedFromAttemptId && (
                      <div className="mt-0.5 text-emerald-700">本次重试已恢复；原失败尝试 {attempt.retriedFromAttemptId} 仍保留供核对。</div>
                    )}
                    {attempt.status === 'failed' && (
                      <button type="button" disabled={running} onClick={() => void runExtraction(attempt.documentId)} className="btn-secondary mt-1 px-2 py-0.5 text-[10px] cursor-pointer disabled:opacity-50">按原材料续办重试</button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {!batch && !loading && (
          <section className="rounded-xl border border-dashed border-slate-300 bg-white px-5 py-10 text-center">
            <FileSearch className="mx-auto h-8 w-8 text-slate-300" />
            <div className="mt-3 text-sm font-medium text-slate-700">尚未形成事实梳理候选</div>
            <p className="mx-auto mt-1 max-w-xl text-xs leading-5 text-slate-500">
              选择一份已登记的 PDF 后点击上方按钮。系统会用工作台 PRO 4000 重新 OCR，不复用可能乱码的旧文字层；每次提炼独立成批，不覆盖历史批次。
            </p>
          </section>
        )}

        {batch && (
          <>
            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-slate-500">最近候选批次</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                    <span>{batch.sourceDocumentName || '输入 PDF'}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusClass(batch.status)}`}>
                      {batchStateLabel(batch)}
                    </span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-normal text-slate-600">
                      {batch.finalized && batch.exportAvailable ? '已封存 · 可导出确认版' : batch.reviewed ? '已复核 · 尚未封存 · 不可导出' : '未确认 · 不可导出已确认事实'}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">
                    批次 {batch.batchFolder} · 修订 {batch.revisionId} · PRO 4000 OCR {batch.ocrPageCount ?? '—'} 页 / {batch.ocrAnchorCount ?? '—'} 个物理页锚点
                  </div>
                </div>
                {view && view.batches.length > 1 && (
                  <select
                    value={selectedBatchFolder || batch.batchFolder}
                    onChange={(event) => {
                      latestLoad.current += 1;
                      setLoading(false);
                      setSelectedBatchFolder(event.target.value);
                    }}
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                    aria-label="切换事实候选批次"
                  >
                    {view.batches.map((item) => (
                      <option key={item.batchFolder} value={item.batchFolder}>
                        {item.batchFolder} · {batchStateLabel(item)}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
                <Metric label="事实（候选）" value={batch.facts?.length ?? 0} />
                <Metric label="原文摘录" value={batch.excerpts?.length ?? 0} />
                <Metric label="人物（含候选）" value={batch.persons?.length ?? 0} />
                <Metric label="覆盖账" value={`${batch.coverage?.resolved ?? 0}/${batch.coverage?.total ?? 0}`} />
                <Metric label="门禁警告" value={warnings.length} warn={warnings.length > 0} />
              </div>

              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] leading-5 text-slate-600">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-700">候选复核与确认封存</div>
                    <div>当前修订 {batch.revisionId} · 复核摘要 <code>{batch.revisionDigest.slice(0, 16)}…</code></div>
                  </div>
                  <span className="rounded bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600">
                    {batch.reviewStatus === 'finalized' ? '已封存' : batch.reviewStatus === 'reviewed' ? '已自署复核 · 待封存' : '待律师复核'}
                  </span>
                </div>
                {batch.reviewed && (
                  <div className="mt-1 text-slate-500">
                    复核记录：{batch.reviewedBy || '—'} · {batch.reviewedAt || '—'}（本机自署，不是账号或执业身份认证）
                  </div>
                )}
                {batch.reviewStale && (
                  <div role="alert" className="mt-2 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-rose-800">
                    已有复核记录与当前候选来源摘要不一致或已失效，原有复核不算数，必须重新阅读并逐项复核。
                  </div>
                )}
                {batch.finalized && !batch.exportAvailable && (
                  <div role="alert" className="mt-2 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-rose-800">
                    封存回读或 output/current 一致性校验未通过，当前禁止导出。
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {!batch.finalized && (batch.status === 'ready' || batch.status === 'partial') && (
                    <button
                      type="button"
                      onClick={() => setReviewTarget(batch)}
                      disabled={running}
                      className="rounded-md border border-[#a61e3c] bg-white px-3 py-1.5 font-medium text-[#a61e3c] hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                    >
                      <ShieldCheck className="mr-1 inline h-3.5 w-3.5" />
                      {batch.reviewed ? '重新填写复核记录…' : '复核此修订…'}
                    </button>
                  )}
                  {!batch.finalized && batch.reviewed && (
                    <button
                      type="button"
                      onClick={() => setFinalizeTarget(batch)}
                      disabled={running}
                      className="inline-flex items-center gap-1 rounded-md bg-[#a61e3c] px-3 py-1.5 font-medium text-white hover:bg-[#8e1833] disabled:opacity-50 cursor-pointer"
                    >
                      <LockKeyhole className="h-3.5 w-3.5" />
                      确认封存此修订…
                    </button>
                  )}
                  {batch.exportAvailable && (
                    <>
                      <a
                        href={api.factChronologyExportUrl(caseId, batch.batchFolder, 'markdown', batch.revisionId, batch.revisionDigest)}
                        download
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-3 py-1.5 font-medium text-emerald-800 hover:bg-emerald-50"
                      >
                        <Download className="h-3.5 w-3.5" />下载确认版 Markdown
                      </a>
                      <a
                        href={api.factChronologyExportUrl(caseId, batch.batchFolder, 'json', batch.revisionId, batch.revisionDigest)}
                        download
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-3 py-1.5 font-medium text-emerald-800 hover:bg-emerald-50"
                      >
                        <Download className="h-3.5 w-3.5" />下载确认版 JSON
                      </a>
                    </>
                  )}
                </div>
                {!batch.finalized && (
                  <div className="mt-1 text-slate-500">
                    先由实际复核律师逐项核对并填写自署复核记录；复核与封存是两个独立动作。未封存前不提供确认版导出。
                  </div>
                )}
                {batch.finalized && batch.exportAvailable && (
                  <div className="mt-1 text-slate-500">
                    封存发布摘要 <code>{batch.publicationDigest?.slice(0, 16)}…</code>；可导出 Markdown 大事记或含 Q/P/F/R、覆盖账、复核与校验的 JSON 结构化确认包。
                  </div>
                )}
              </div>

              {batch.error && (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                  {batch.error}
                </div>
              )}
              {warnings.length > 0 && (
                <details className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" open>
                  <summary className="flex cursor-pointer items-center gap-1.5 font-medium">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    待核提示 {warnings.length} 项（partial 不等于错误，也不等于确认）
                  </summary>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {warnings.slice(0, 30).map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                  {warnings.length > 30 && <div className="mt-1 text-[11px]">其余 {warnings.length - 30} 项保留在候选修订 validation 中。</div>}
                </details>
              )}
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-5 text-slate-600">
                <strong className="font-medium text-slate-700">阅读状态口径：</strong>
                text_read 表示仅读取 OCR 有效文本，未在原图上逐项核读；只有存在真实核读记录时才会出现 original_checked。系统不会自动复核或封存；自署复核不等同于身份认证，partial 即使封存仍保留警告。
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Users className="h-4 w-4 text-slate-500" />
                人物表（候选）
              </div>
              {(batch.persons || []).length === 0 ? (
                <div className="text-xs text-slate-400">当前候选没有可登记人物。</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] text-slate-500">
                        <th className="py-2 pr-3 font-medium">显示名称</th>
                        <th className="py-2 pr-3 font-medium">类型</th>
                        <th className="py-2 pr-3 font-medium">材料载明角色 / 称谓</th>
                        <th className="py-2 pr-3 font-medium">身份状态</th>
                        <th className="py-2 font-medium">待核事项</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(batch.persons || []).map((person) => (
                        <tr key={person.person_id} className="border-b border-slate-100 align-top last:border-0">
                          <td className="py-2.5 pr-3 font-medium text-slate-900">{person.display_name}</td>
                          <td className="py-2.5 pr-3 text-slate-600">{person.person_type}</td>
                          <td className="py-2.5 pr-3 leading-5 text-slate-700">
                            {[...(person.roles || []), ...(person.name_variants || [])].map((item) => item.value).filter((value, index, arr) => arr.indexOf(value) === index).join('；') || '—'}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${personBadge(person.identity_status)}`}>
                              {person.identity_status === 'candidate' ? '候选 · 身份待核' : person.identity_status}
                            </span>
                          </td>
                          <td className="py-2.5 leading-5 text-amber-900">{(person.pending || []).join('；') || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-3 flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                <ShieldAlert className="h-4 w-4 text-slate-500" />
                关系候选（R）
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">待律师复核</span>
              </div>
              {relations.length === 0 ? (
                <div className="text-xs text-slate-400">当前候选没有模型整理的关系条目。</div>
              ) : (
                <div className="space-y-2">
                  {relations.map((relation) => (
                    <div key={relation.relation_id} className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-500">{relation.relation_id}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">{relation.relation_type}</span>
                        <span>{relation.from_type}:{relation.from_id} → {relation.to_type}:{relation.to_id}</span>
                        <span className="text-[10px] text-amber-800">{relation.review_status}</span>
                      </div>
                      <div className="mt-1 leading-5 text-slate-600">依据：{relation.basis || '待核'}</div>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-2 text-[11px] leading-5 text-slate-500">
                关系一律为候选，不自动按同名合并人物；支持、矛盾、重复和顺序均需律师复核。
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Clock className="h-4 w-4 text-slate-500" />
                  事实候选（按时间排序投影）
                </div>
                <span className="text-[11px] text-slate-400">共 {events.length} 条事件投影 / {batch.facts?.length || 0} 条原子事实</span>
              </div>
              {events.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 px-4 py-6 text-center text-xs text-slate-400">
                  当前候选没有可展示事件。{batch.status === 'blocked' || batch.status === 'failed' ? '请先处理上方阻断/错误。' : ''}
                </div>
              ) : (
                <div className="space-y-3">
                  {events.map((event) => {
                    const factRows = event.fact_ids.map((id) => factsById.get(id)).filter((item): item is FactChronologyFact => Boolean(item));
                    const readingStatuses = Array.from(new Set([
                      ...factRows.map((fact) => fact.reading_status),
                      ...factRows.flatMap((fact) => fact.source_excerpt_ids.map((qid) => excerptsById.get(qid)?.verification_status || 'unresolved'))
                    ]));
                    const sourceRefs = Array.from(new Set(factRows.flatMap((fact) => fact.source_excerpt_ids))).map((qid) => excerptsById.get(qid)).filter((item): item is FactChronologyExcerpt => Boolean(item));
                    return (
                      <article key={event.event_id} className="rounded-lg border border-slate-200 bg-white p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-normal text-slate-500">{event.event_id}</span>
                            <span>{event.time_text || '时间待核'}</span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {readingStatuses.map((status) => (
                              <span
                                key={status}
                                title={READ_LABELS[status] || status}
                                className={`rounded-full px-2 py-0.5 text-[10px] ${
                                  status === 'original_checked'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : status === 'text_read'
                                      ? 'bg-slate-100 text-slate-600'
                                      : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {READ_LABELS[status] || status}
                              </span>
                            ))}
                          </div>
                        </div>
                        <p className="mt-2 text-[13px] leading-6 text-slate-800">{event.statement}</p>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                          <span>人物：{event.persons.length ? event.persons.join('、') : '主体待核'}</span>
                          <span>事实编号：{event.fact_ids.join('、') || '—'}</span>
                        </div>
                        <div className="mt-2 rounded-md bg-slate-50 px-2.5 py-2 text-[11px] leading-5 text-slate-600">
                          <div className="font-medium text-slate-500">来源定位（按页/块）</div>
                          {sourceRefs.length === 0 ? (
                            <div>来源待核</div>
                          ) : (
                            <ul className="mt-1 space-y-1">
                              {sourceRefs.map((excerpt) => (
                                <li key={excerpt.excerpt_id} className="break-words">
                                  <span className="font-mono text-[10px] text-slate-400">{excerpt.excerpt_id}</span>
                                  {' · '}{excerpt.locator} · 块 {excerpt.block_ids.join('、')}
                                  {' · '}<span className={excerpt.verification_status === 'original_checked' ? 'text-emerald-700' : 'text-slate-500'}>{excerpt.verification_status}</span>
                                  <div className="mt-0.5 text-slate-500">“{excerpt.literal_text.length > 240 ? `${excerpt.literal_text.slice(0, 240)}…` : excerpt.literal_text}”</div>
                                  {excerpt.source_citation?.ref && (
                                    <div className="mt-0.5 break-all text-[10px] text-slate-400">案卷引用：<code>{excerpt.source_citation.ref}</code></div>
                                  )}
                                  {excerpt.source_citation?.ref && excerpt.source_citation.document_id && excerpt.source_citation.page && onJumpCitation && (
                                    <button
                                      type="button"
                                      disabled={loading || running}
                                      onClick={() => void load(caseId, { batch, excerpt, onJumpCitation, onNotify })}
                                      className="mt-0.5 cursor-pointer text-[10px] font-medium text-[#a61e3c] underline underline-offset-2 hover:text-[#8e1833]"
                                      title="在右侧打开该已登记原件并跳到对应物理页"
                                    >
                                      打开原件核对 · P{excerpt.source_citation.page}
                                    </button>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                          {factRows.some((fact) => fact.content_nature === 'analyst_inference') && (
                            <div className="mt-1 text-amber-800">含整理者推论标记，按 skill 契约不进入正式大事记。</div>
                          )}
                        </div>
                        {event.sources.length > 0 && (
                          <div className="mt-2 text-[11px] text-slate-400">投影来源：{event.sources.join('；')}</div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>
      {reviewTarget && (
        <FactReviewModal
          caseId={caseId}
          batch={reviewTarget}
          onClose={() => setReviewTarget(null)}
          onCompleted={handleReviewCompleted}
        />
      )}
      {finalizeTarget && (
        <FactFinalizeModal
          caseId={caseId}
          batch={finalizeTarget}
          onClose={() => setFinalizeTarget(null)}
          onCompleted={handleFinalizeCompleted}
        />
      )}
    </div>
  );
};

const Metric: React.FC<{ label: string; value: number | string; warn?: boolean }> = ({ label, value, warn }) => (
  <div className={`rounded-lg border px-3 py-2 ${warn ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className={`mt-0.5 text-base font-semibold ${warn ? 'text-amber-900' : 'text-slate-900'}`}>{value}</div>
  </div>
);

interface FactReviewModalProps {
  caseId: string;
  batch: FactChronologyBatchView;
  onClose: () => void;
  onCompleted: () => Promise<void>;
}

const FactReviewModal: React.FC<FactReviewModalProps> = ({ caseId, batch, onClose, onCompleted }) => {
  const [reviewer, setReviewer] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [notes, setNotes] = useState('');
  const [checklist, setChecklist] = useState<Record<FactChronologyChecklistKey, boolean>>(emptyReviewChecklist);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const allChecked = FACT_CHRONOLOGY_REVIEW_CHECKLIST.every((item) => checklist[item.key]);
  const canSubmit = Boolean(reviewer.trim()) && allChecked && confirmation.trim() === FACT_CHRONOLOGY_REVIEW_CONFIRMATION && !busy;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      await api.reviewFactChronology(caseId, batch.batchFolder, {
        revisionId: batch.revisionId,
        expectedRevisionDigest: batch.revisionDigest,
        reviewer: reviewer.trim(),
        confirmation: confirmation.trim(),
        checklist,
        ...(notes.trim() ? { notes: notes.trim() } : {})
      });
      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-label="事实候选自署复核">
      <form onSubmit={(event) => void submit(event)} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-base font-semibold text-slate-900"><ShieldCheck className="h-4 w-4 text-[#a61e3c]" />事实候选复核记录</h3>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">
              本动作只写入绑定当前候选摘要的复核记录，不修改 Q/P/F/R、不封存。复核人采用本机自署，不是账号、执业身份或签章认证。
            </p>
          </div>
          <button type="button" aria-label="关闭复核弹窗" onClick={onClose} disabled={busy} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 cursor-pointer"><X className="h-4 w-4" /></button>
        </div>

        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-5 text-slate-600">
          批次：{batch.batchFolder}<br />修订：{batch.revisionId} · 候选状态：{batch.status === 'partial' ? 'partial（仍保留全部待核警告）' : '结构就绪'}<br />
          复核摘要：<code className="break-all">{batch.revisionDigest}</code>
        </div>

        <fieldset className="mt-4">
          <legend className="text-xs font-semibold text-slate-800">逐项复核清单（每次打开均从全未勾选开始）</legend>
          <div className="mt-2 space-y-1.5">
            {FACT_CHRONOLOGY_REVIEW_CHECKLIST.map((item) => (
              <label key={item.key} className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-200 px-2.5 py-2 text-xs text-slate-700 hover:bg-slate-50">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={checklist[item.key]}
                  onChange={(event) => setChecklist((current) => ({ ...current, [item.key]: event.target.checked }))}
                  disabled={busy}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-slate-700">
            实际复核人姓名（必填，本机自署）
            <input
              aria-label="实际复核人姓名"
              value={reviewer}
              onChange={(event) => setReviewer(event.target.value)}
              maxLength={80}
              disabled={busy}
              autoComplete="off"
              placeholder="请由实际复核律师本人填写"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs font-normal focus:border-slate-500 focus:outline-none"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            复核备注（选填，最多 2000 字）
            <input
              aria-label="复核备注"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              maxLength={2000}
              disabled={busy}
              autoComplete="off"
              placeholder="可记录已核实的疑点或边界"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs font-normal focus:border-slate-500 focus:outline-none"
            />
          </label>
        </div>

        <label className="mt-3 block text-xs font-medium text-slate-700">
          固定确认语（必须逐字输入）
          <input
            aria-label="复核固定确认语"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            maxLength={100}
            disabled={busy}
            autoComplete="off"
            placeholder="请逐字输入下方确认语"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs font-normal focus:border-slate-500 focus:outline-none"
          />
        </label>
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
          确认语：<strong>{FACT_CHRONOLOGY_REVIEW_CONFIRMATION}</strong><br />
          只有实际逐项完成上述复核的律师本人才能填写；系统不会预填、自动勾选或代替复核。
        </div>

        {error && <div role="alert" className="mt-3 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer">取消</button>
          <button type="submit" disabled={!canSubmit} className="rounded-md bg-[#a61e3c] px-3 py-2 text-xs font-medium text-white hover:bg-[#8e1833] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer">
            {busy ? '正在写入复核记录…' : '提交真实复核记录'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface FactFinalizeModalProps {
  caseId: string;
  batch: FactChronologyBatchView;
  onClose: () => void;
  onCompleted: () => Promise<void>;
}

const FactFinalizeModal: React.FC<FactFinalizeModalProps> = ({ caseId, batch, onClose, onCompleted }) => {
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!acknowledged || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.finalizeFactChronology(caseId, batch.batchFolder, {
        revisionId: batch.revisionId,
        expectedRevisionDigest: batch.revisionDigest,
        confirm: true
      });
      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-label="事实修订封存二次确认">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-base font-semibold text-slate-900"><LockKeyhole className="h-4 w-4 text-[#a61e3c]" />确认封存此修订</h3>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">封存是独立于复核的第二次确认。成功后修订只读，不能补写或覆盖复核；如需修改事实，须另行生成新修订并重新复核。</p>
          </div>
          <button type="button" aria-label="关闭封存弹窗" onClick={onClose} disabled={busy} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 cursor-pointer"><X className="h-4 w-4" /></button>
        </div>
        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-5 text-slate-600">
          批次：{batch.batchFolder}<br />修订：{batch.revisionId} · 状态：{batch.status === 'partial' ? 'partial（封存后仍显示全部 warnings）' : 'ready'}<br />
          复核人（自署）：{batch.reviewedBy || '—'} · {batch.reviewedAt || '—'}<br />
          修订摘要：<code className="break-all">{batch.revisionDigest}</code>
        </div>
        {batch.status === 'partial' && (
          <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
            当前为 partial。允许封存导出以便使用已整理内容，但不表示全部事实已核实，导出包内其余 warnings 仍保留。
          </div>
        )}
        <label className="mt-4 flex cursor-pointer items-start gap-2 text-xs leading-5 text-slate-700">
          <input className="mt-1" type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} disabled={busy} />
          <span>我已核对以上批次、修订号、复核人与摘要，确认将此次修订封存；我知悉封存后该修订只读，导出仅代表该修订的律师自署确认记录，不代表法院认定或全部事实真实。</span>
        </label>
        {error && <div role="alert" className="mt-3 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer">取消</button>
          <button type="submit" disabled={!acknowledged || busy} className="rounded-md bg-[#a61e3c] px-3 py-2 text-xs font-medium text-white hover:bg-[#8e1833] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer">
            {busy ? '正在封存并回读校验…' : '确认封存此修订'}
          </button>
        </div>
      </form>
    </div>
  );
};
