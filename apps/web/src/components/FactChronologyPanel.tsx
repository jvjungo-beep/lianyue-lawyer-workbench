import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileSearch,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Users
} from 'lucide-react';
import type {
  CaseDocument,
  FactChronologyBatchView,
  FactChronologyExcerpt,
  FactChronologyFact,
  FactChronologyResponse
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
}

export const FactChronologyPanel: React.FC<Props> = ({ caseId, documents, onNotify }) => {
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

  useEffect(() => {
    if (pdfDocuments.some((doc) => doc.id === selectedDocId)) return;
    setSelectedDocId(pdfDocuments[0]?.id || '');
  }, [pdfDocuments, selectedDocId]);

  const load = useCallback(async (requestCaseId: string) => {
    setLoading(true);
    setError('');
    try {
      const result = await api.getFactChronology(requestCaseId);
      if (requestCaseId !== caseId) return;
      setView(result);
      setSelectedBatchFolder((current) => (
        current && result.batches.some((batch) => batch.batchFolder === current)
          ? current
          : result.latestBatchFolder || result.batches[0]?.batchFolder || ''
      ));
    } catch (err) {
      if (requestCaseId !== caseId) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestCaseId === caseId) setLoading(false);
    }
  }, [caseId]);

  useEffect(() => {
    setView(null);
    setSelectedBatchFolder('');
    setRunMessage('');
    setError('');
    setRunning(false);
    void load(caseId);
  }, [caseId, load]);

  const runExtraction = async () => {
    if (!selectedDocId) {
      setError('请先选择一份已登记的 PDF 材料');
      return;
    }
    setRunning(true);
    setError('');
    setRunMessage('正在调用工作台 PRO 4000 逐页 OCR，并由文本模型抽取人物、原文与事实；时间取决于页数，请保持页面打开…');
    try {
      const result = await api.runFactChronology(caseId, selectedDocId);
      await load(caseId);
      if (result.batch?.batchFolder) setSelectedBatchFolder(result.batch.batchFolder);
      setRunMessage(result.ok
        ? `候选已生成（${statusLabel(result.status as FactChronologyBatchView['status'])}）。尚未经律师确认，不导出“已确认事实”。`
        : (result.message || '抽取未完成'));
      if (result.ok) onNotify?.('事实候选取证完成，请逐项复核 partial 与来源定位');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setRunMessage('');
      // 即使错误响应携带了候选或 blocked 状态，也重新读取服务端真相。
      await load(caseId);
    } finally {
      setRunning(false);
    }
  };

  const batch = view?.batches.find((item) => item.batchFolder === selectedBatchFolder) || view?.batches[0] || null;
  const validation = batch?.validation;
  const warnings = validation?.warnings || [];
  const events = batch?.chronology?.events || [];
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
                  待律师复核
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
                      {statusLabel(batch.status)}
                    </span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-normal text-slate-600">
                      未确认 · 不可导出已确认事实
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">
                    批次 {batch.batchFolder} · 修订 {batch.revisionId} · PRO 4000 OCR {batch.ocrPageCount ?? '—'} 页 / {batch.ocrAnchorCount ?? '—'} 个物理页锚点
                  </div>
                </div>
                {view && view.batches.length > 1 && (
                  <select
                    value={selectedBatchFolder || batch.batchFolder}
                    onChange={(event) => setSelectedBatchFolder(event.target.value)}
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                    aria-label="切换事实候选批次"
                  >
                    {view.batches.map((item) => (
                      <option key={item.batchFolder} value={item.batchFolder}>
                        {item.batchFolder} · {statusLabel(item.status)}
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
                text_read 表示仅读取 OCR 有效文本，未在原图上逐项核读；只有存在真实核读记录时才会出现 original_checked。当前候选不自动标为已核读，也不会自动封存或生成“已确认事实”导出。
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
    </div>
  );
};

const Metric: React.FC<{ label: string; value: number | string; warn?: boolean }> = ({ label, value, warn }) => (
  <div className={`rounded-lg border px-3 py-2 ${warn ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className={`mt-0.5 text-base font-semibold ${warn ? 'text-amber-900' : 'text-slate-900'}`}>{value}</div>
  </div>
);
