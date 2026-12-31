import React, { useEffect, useState } from 'react';
import { useModalDialog } from '../useModalDialog';
import type { ContractReviewRecord } from '@litigation/shared';
import { api } from '../api';
import type { ContractReviewSupplementAnswer, ContractReviewSupplementPreview } from '../api/contractReview';
import { ContractReviewEdit } from './ContractReviewEdit';
import { supplementAnswers } from '../contractReviewState';

interface SupplementReviewModalProps {
  review: ContractReviewRecord;
  onClose: () => void;
  onConfirmed: (review: ContractReviewRecord) => void | Promise<void>;
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function arr(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function txt(value: unknown): string { return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value); }

/** 情况 E：逐项补参数 → 模型基于已确认事实重审预览 → 确认计划并写回（新登记审查记录）。 */
export const SupplementReviewModal: React.FC<SupplementReviewModalProps> = ({ review, onClose, onConfirmed }) => {
  const [reportData, setReportData] = useState<Record<string, unknown> | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [dataError, setDataError] = useState('');
  const [answers, setAnswers] = useState(() => new Map<string, string>());
  const [preview, setPreview] = useState<(ContractReviewSupplementPreview & { submitted: ContractReviewSupplementAnswer[] }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useModalDialog<HTMLDivElement>(true, onClose, { busy: busy || confirming });

  useEffect(() => {
    let cancelled = false;
    setLoadingData(true); setDataError(''); setReportData(null); setPreview(null); setAnswers(new Map()); setError('');
    api.getReportData(review.id)
      .then((res) => { if (!cancelled) setReportData(res.data); })
      .catch((err) => { if (!cancelled) setDataError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoadingData(false); });
    return () => { cancelled = true; };
  }, [review.id]);

  const questions = arr(reportData?.questions).map(rec);
  const ids = questions.map(q => typeof q.id === 'string' ? q.id.trim() : '');
  const invalidIds = ids.includes('') || new Set(ids).size !== ids.length;
  const payload = invalidIds ? [] : supplementAnswers(ids, answers);
  const canPreview = payload.length > 0 && !busy && !confirming;

  const runPreview = async () => {
    setError('');
    if (!payload.length) { setError('请至少填写一项待确认事实后再生成预览。'); return; }
    setBusy(true);
    try {
      const res = await api.previewSupplement(review.id, payload);
      setPreview({ ...res, submitted: payload });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!preview) return;
    setError('');
    setConfirming(true);
    try {
      const res = await api.confirmSupplement(review.id, preview.previewId);
      await onConfirmed(res.review);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConfirming(false);
    }
  };

  const previewEdits = arr(preview?.reportData?.edits).map(rec);
  const previewFindings = arr(preview?.reportData?.findings).map(rec);
  const previewOutcome = txt(preview?.outcome);
  const outcomeText = previewOutcome === 'revisions_emitted' ? '将生成修订版 + 清洁版 DOCX' : previewOutcome === 'no_revisions' ? '无修订结论（仅新底稿，不生成 DOCX）' : previewOutcome;

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/40 p-4 outline-none" role="dialog" aria-modal="true" aria-label="补参数重审">
      <div className="mx-auto w-full max-w-3xl rounded-xl bg-white shadow-2xl" data-testid="supplement-review-modal">
        <div className="sticky top-0 flex items-start justify-between gap-3 rounded-t-xl border-b border-slate-200 bg-white px-5 py-3">
          <div>
            <div className="text-base font-semibold text-slate-900">逐项补参数 → 重审预览 → 确认计划并写回</div>
            <div className="text-[11px] text-slate-500">{review.originalFileName} · 只把委托人/律师明确确认的事实送给模型重审；未确认前不登记新审查、不改原报告。</div>
          </div>
          <button type="button" onClick={onClose} disabled={confirming} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-wait cursor-pointer">关闭</button>
        </div>

        <div className="space-y-3 px-5 py-4 text-xs leading-6 text-slate-700">
          {review.tempProjectStatus === 'converted' && (
            <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
              本项目已转正。新审查记录将关联同一案件，新增文件仅保存在本机，不会自动写入案卷或更改原交付清单。
            </div>
          )}
          {loadingData && <div className="text-slate-500">正在读取原审查的 questions…</div>}
          {dataError && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">读取补参数问题失败：{dataError}</div>}
          {!loadingData && !dataError && questions.length === 0 && (
            <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">本次审查没有 questions 待确认项，无需补参数重审。可回到“查看内部审查报告全文”查看原底稿。</div>
          )}
          {invalidIds && <div role="alert" className="text-rose-800">底稿问题编号缺失或重复，无法确定答案归属，请重新审查。</div>}
          {questions.length > 0 && !invalidIds && !preview && (
            <>
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
                模型不得编造未知事实。下面每项来自原底稿的 questions；请填写律师/委托人确认的真实值。填写后将带上这些事实重审，模型可以据此把 advice_only 升级为可执行修订。
              </div>
              {questions.map((q, i) => {
                const qid = ids[i];
                const value = answers.get(qid) || '';
                return (
                  <div key={qid} className="rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2">
                    <div className="font-medium text-slate-800">{qid} · {txt(q.issue)}</div>
                    <div className="text-[11px] text-slate-500">追问：{txt(q.ask)}</div>
                    <div className="text-[11px] text-slate-500">为何重要：{txt(q.why_it_matters)}</div>
                    <textarea
                      value={value}
                      disabled={busy || confirming}
                      onChange={(event) => {
                        const answer = event.target.value;
                        setAnswers(current => new Map(current).set(qid, answer));
                      }}
                      placeholder="填写已确认的事实/参数（例如：验收标准为到货后 3 日内按型号规格验收）"
                      rows={2}
                      className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 focus:border-slate-400 focus:outline-none"
                    />
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void runPreview()} disabled={!canPreview} className="rounded-md bg-[#a61e3c] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#8e1833] disabled:opacity-50 cursor-pointer">
                  {busy ? '模型按确认事实重审中…' : '生成补参数重审预览'}
                </button>
                <span className="text-[11px] text-slate-400">已填写 {payload.length}/{questions.length} 项 · 预览前不会改动任何文件或记录</span>
              </div>
            </>
          )}

          {preview && (
            <div className="space-y-2">
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] leading-5 text-indigo-900">
                补参数重审预览（未确认） · {outcomeText} · 替换/删除 {preview.applied} 处 / 新增 {preview.appended} 处 · 未执行 {arr(preview.skipped).length} 项 · 发现 {previewFindings.length} 条 · 已确认参数 {preview.questionsAnswered} 项。
                <div className="mt-1">确认后将登记一条新审查记录，保留原记录和原报告。修改答案后需重新生成预览。</div>
              </div>
              <div className="rounded-md border border-slate-200 px-3 py-2">
                <div className="font-medium text-slate-800">本次重审使用的答案</div>
                {preview.submitted.map(item => {
                  const question = questions[ids.indexOf(item.question_id)];
                  return (
                    <div key={item.question_id} className="mt-1">
                      <div className="text-slate-500">{item.question_id} · {txt(question?.ask || question?.issue)}</div>
                      <div className="whitespace-pre-wrap break-words">{item.answer}</div>
                    </div>
                  );
                })}
              </div>
              {previewFindings.length === 0 && <div className="text-slate-500">补参数重审后模型仍没有提出需列示的发现；确认与否由你决定。</div>}
              {previewEdits.length > 0 && (
                <div className="rounded-md border border-slate-200 bg-white px-3 py-2">
                  <div className="mb-1 font-medium text-slate-800">拟写入合同修订版的条款预览（仅此部分进入 DOCX）</div>
                  {previewEdits.map((edit, i) => <ContractReviewEdit key={i} edit={edit} />)}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void confirm()} disabled={confirming} className="rounded-md bg-[#a61e3c] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#8e1833] disabled:opacity-50 cursor-pointer">
                  {confirming ? '正在确认并写回…' : '确认计划并写回（新登记审查记录）'}
                </button>
                <button type="button" onClick={() => { setPreview(null); setError(''); }} disabled={confirming} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 cursor-pointer">重新填写参数</button>
              </div>
            </div>
          )}

          {error && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</div>}
          <div className="text-[11px] text-slate-400">本流程只为律师提供补参数后的候选修订计划；模型意见、法条候选与补充的事实仍需律师核验。未确认的预览不会进入审查历史。</div>
        </div>
      </div>
    </div>
  );
};
