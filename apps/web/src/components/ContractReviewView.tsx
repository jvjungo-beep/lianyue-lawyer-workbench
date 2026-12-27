import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileCheck2,
  FilePenLine,
  FolderInput,
  Loader2,
  RefreshCw,
  Scale,
  ShieldCheck,
  X
} from 'lucide-react';
import type {
  CaseSummary,
  ContractReviewConversionArtifactSelection,
  ContractReviewConversionPlanView,
  ContractReviewConversionResponse,
  ContractReviewRecord,
  ContractReviewRole,
  ContractReviewScale,
  TempProjectConversionMode
} from '@litigation/shared';
import { api } from '../api';
import { ApiError } from '../api/client';
import { contractReviewFileError } from '../contractReviewEntry';
import { createReviewRequests, currentTransferCaseId, expectedTransfer, hasRevisionHistory, missingReviewFiles, prependReview, projectNameError, reviewAfterConversion, transferSummary } from '../contractReviewState';
import type { ContractReviewReportPartMeta, ContractReviewReportPartView } from '../api/contractReview';
import { InternalReportView } from './InternalReportView';
import { reviewActionLabel } from './ContractReviewEdit';
import { SupplementReviewModal } from './SupplementReviewModal';

const RISK_BADGE: Record<string, string> = {
  high: 'border-rose-200 bg-rose-50 text-rose-800',
  medium: 'border-amber-200 bg-amber-50 text-amber-900',
  low: 'border-slate-200 bg-slate-50 text-slate-600'
};
const RISK_LABEL: Record<string, string> = { high: '高', medium: '中', low: '低' };
const PRIORITY_BADGE: Record<string, string> = {
  red: 'border-rose-300 bg-rose-100 text-rose-900',
  orange: 'border-orange-300 bg-orange-50 text-orange-900',
  yellow: 'border-amber-200 bg-amber-50 text-amber-900',
  blue: 'border-sky-200 bg-sky-50 text-sky-800'
};
const PRIORITY_LABEL: Record<string, string> = { red: '红色 / 阻断', orange: '橙色 / 高', yellow: '黄色 / 中', blue: '蓝色 / 低' };
const ISSUE_NATURE_LABEL: Record<string, string> = {
  legality: '合法性/合规', imbalance: '商务失衡', clarity: '明确性/可履行', structure: '结构性缺陷', evidence: '证据/通知/履行', language: '语言/格式'
};
const OPINION_LABEL: Record<string, string> = { explain: '说明', suggest: '建议', question: '疑问', remind: '提醒', warn: '警告' };
const NEXT_STEP_LABEL: Record<string, string> = {
  fix_before_signing: '先处理阻断/重大事项', negotiate: '需谈判修改', sign_with_mitigation: '缓释后可签', sign_as_is: '按现状可签（待核验）', insufficient_information: '信息不足'
};
const REVIEW_SCALE_LABEL: Record<string, string> = {
  auto: '自动', concise: '简明', standard: '标准', deep: '深度'
};

function fmtTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

interface TransferModalProps {
  review: ContractReviewRecord;
  reviews: ContractReviewRecord[];
  cases: CaseSummary[];
  onClose: () => void;
  onConverted: (result: ContractReviewConversionResponse) => Promise<void> | void;
  notify: (message: string) => void;
}

const conversionArtifactKey = (kind: 'original' | 'redline' | 'clean', reviewId?: string) =>
  kind === 'original' ? 'original' : `${reviewId || ''}:${kind}`;

const CONVERSION_FILE_STATUS_LABEL: Record<string, string> = {
  completed: '已完成',
  pending: '待补',
  unverified: '待核实'
};

const TempProjectConvertModal: React.FC<TransferModalProps> = ({ review, reviews, cases, onClose, onConverted, notify }) => {
  const linkableCases = useMemo(() => cases.filter((item) => !item.excluded), [cases]);
  // R13：初始不预选任何目标/方式，必须由律师明确选择已有案或新建常年顾问。
  const [mode, setMode] = useState<TempProjectConversionMode | ''>('');
  const [caseId, setCaseId] = useState('');
  const [caseName, setCaseName] = useState(review.tempProjectName.replace(/（临时）$/, ''));
  const [rounds, setRounds] = useState<ContractReviewRecord[]>([review].filter((item) => item.status === 'succeeded'));
  const [selection, setSelection] = useState<Record<string, boolean>>({});
  const [conversionPlan, setConversionPlan] = useState<ContractReviewConversionPlanView | null>(null);
  const [operationId, setOperationId] = useState('');
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // B 侧目录身份核对：选案后读取本机登记目录标识，提交时随转正请求透传。
  const [directorySelection, setDirectorySelection] = useState<{ id: string; root: string; token: string }>();
  const [verifyError, setVerifyError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const selectedId = currentTransferCaseId(caseId, linkableCases);
  const expectedDirectory = directorySelection?.id === selectedId ? directorySelection.token : '';
  const caseNameError = mode === 'new_retainer' ? projectNameError(caseName, 'retainer') : '';

  const loadDetail = useCallback(async () => {
    setLoadingDetail(true);
    try {
      const detail = await api.getTempProject(review.tempProjectId);
      const succeeded = detail.reviews.filter((item) => item.status === 'succeeded');
      const ordered = (succeeded.length ? succeeded : [review]).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      setRounds(ordered);
      const plan = detail.conversionPlan || null;
      setConversionPlan(plan);
      if (plan) {
        setMode(plan.mode);
        setCaseId(plan.mode === 'link_case' ? plan.targetCaseId : '');
        setCaseName(plan.targetCaseName);
        setOperationId(plan.operationId);
        const nextSelection: Record<string, boolean> = {};
        for (const file of plan.files) nextSelection[file.artifactKey] = true;
        setSelection(nextSelection);
      } else {
        const latest = ordered[ordered.length - 1];
        const defaults: Record<string, boolean> = { original: true };
        if (latest?.cleanAvailable) defaults[conversionArtifactKey('clean', latest.id)] = true;
        // 批注版默认不勾选；内部底稿 JSON 永不进入选项。
        setSelection(defaults);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDetail(false);
    }
  }, [review]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (mode === 'link_case' && caseId && !linkableCases.some((item) => item.id === caseId)) {
      setCaseId('');
    }
  }, [mode, caseId, linkableCases]);

  useEffect(() => {
    setDirectorySelection(undefined);
    setVerifyError('');
    if (mode !== 'link_case' || !selectedId) return;
    let current = true;
    void api.getCaseDirectory(selectedId).then(({ rootPath, directoryToken }) => {
      if (!current) return;
      if (!directoryToken) throw new Error('缺少选案目录标识，请刷新后重试');
      setDirectorySelection({ id: selectedId, root: rootPath, token: directoryToken });
    }).catch(err => {
      if (current) setVerifyError(err instanceof Error ? err.message : String(err));
    });
    return () => { current = false; };
  }, [mode, selectedId, attempt]);

  const selectedCase = linkableCases.find((item) => item.id === caseId) || null;
  const selectedArtifacts = useMemo<ContractReviewConversionArtifactSelection[]>(() => {
    const list: ContractReviewConversionArtifactSelection[] = [];
    if (selection.original) list.push({ kind: 'original' });
    for (const round of rounds) {
      if (selection[conversionArtifactKey('redline', round.id)]) list.push({ kind: 'redline', reviewId: round.id });
      if (selection[conversionArtifactKey('clean', round.id)]) list.push({ kind: 'clean', reviewId: round.id });
    }
    return list;
  }, [rounds, selection]);

  const submit = async () => {
    if (busy) return;
    if (!mode) {
      setError('请明确选择要关联已有案件，或新建常年顾问容器');
      return;
    }
    if (mode === 'link_case' && (!currentTransferCaseId(caseId, cases) || !selectedId || !expectedDirectory)) {
      setError('请重新选择要关联的已有案件');
      return;
    }
    if (mode === 'new_retainer' && (!caseName.trim() || caseNameError)) {
      if (!caseName.trim()) setError('请填写要新建/归入的常年顾问容器名称');
      return;
    }
    if (selectedArtifacts.length === 0) {
      setError('请至少选择一份要随案带入的文件（原件、清洁版或修订批注版）');
      return;
    }
    const stableOperationId = conversionPlan?.operationId || operationId || crypto.randomUUID();
    if (!operationId) setOperationId(stableOperationId);
    setBusy(true);
    setError('');
    try {
      const result = await api.convertTempProject(review.tempProjectId, {
        mode,
        ...(mode === 'link_case' ? { caseId: selectedId, expectedDirectory } : { caseName: caseName.trim() }),
        confirm: true,
        operationId: stableOperationId,
        artifacts: selectedArtifacts
      });
      await onConverted(result);
      const delivered = transferSummary(result.artifacts.map(item => item.kind));
      notify(result.alreadyConverted
        ? `该临时项目此前已转正，未重复建案或重复复制文件${delivered ? `；原交付清单：${delivered}` : ''}`
        : `已转正并归入「${result.caseName}」：仅带入所选 ${result.artifacts.length} 份文件（${delivered}）`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (err instanceof ApiError && (err.status === 409 || err.status >= 500 || Boolean(err.details?.conversionPlan))) {
        void loadDetail();
      }
    } finally {
      setBusy(false);
    }
  };

  const locked = Boolean(conversionPlan);
  const previewFiles = conversionPlan?.files || [];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-label="临时项目转正确认">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <FolderInput className="h-4 w-4 text-[#a61e3c]" />
              临时项目转正 · 明确选案与逐件白名单
            </h3>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">
              系统不会自动建案。请先明确选择正式归属，并逐件选择要带入案卷的文件；内部审查底稿 JSON 只保留在本机，不会随案带入。
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer" aria-label="取消转正">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="thin-scroll flex-1 space-y-3 overflow-y-auto px-4 py-4 text-xs">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="font-medium text-slate-800">{review.tempProjectName}</div>
            <div className="mt-1 text-[11px] text-slate-500">合同：{review.originalFileName} · 成功审查轮次 {rounds.length} 个</div>
            <div className="mt-1 text-[11px] text-slate-700">按当前记录预计带入{expectedTransfer(review.tempProjectId, reviews)}。实际文件以转正清单为准。</div>
          </div>

          {loadingDetail && <div className="text-[11px] text-slate-500">正在读取轮次、逐件选项与原转正计划…</div>}

          {conversionPlan && (
            <div className={`rounded-lg border p-3 text-[11px] ${conversionPlan.status === 'failed' ? 'border-amber-200 bg-amber-50' : 'border-sky-200 bg-sky-50'}`}>
              <div className="font-semibold text-slate-800">原转正计划（已冻结目标与逐件摘要，不能改选其他案件/容器）</div>
              <div className="mt-1 space-y-0.5 text-slate-600">
                <div>操作号：{conversionPlan.operationId} · 状态：{conversionPlan.status === 'failed' ? '中断/待核实' : conversionPlan.status === 'completed' ? '已完成' : '进行中'}</div>
                <div>原目标：{conversionPlan.targetCaseName} · {conversionPlan.targetRootPath}</div>
                <div>已完成 {previewFiles.filter((file) => file.status === 'completed').length} 份 · 待补 {previewFiles.filter((file) => file.status === 'pending').length} 份 · 待核实 {previewFiles.filter((file) => file.status === 'unverified').length} 份</div>
              </div>
              <ul className="mt-2 space-y-1">
                {previewFiles.map((file) => (
                  <li key={file.artifactKey} className="flex items-start justify-between gap-2 rounded border border-white/70 bg-white px-2 py-1">
                    <span className="min-w-0 break-all">{file.fileName}</span>
                    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${file.status === 'completed' ? 'bg-emerald-100 text-emerald-800' : file.status === 'unverified' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'}`}>
                      {CONVERSION_FILE_STATUS_LABEL[file.status] || file.status}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-1.5 text-slate-500">恢复只按原操作号补缺件，不重新复制已完成文件，也不修改其他案件。</div>
            </div>
          )}

          <div className={`rounded-lg border p-3 ${mode === 'link_case' ? 'border-[#a61e3c] bg-rose-50/50' : 'border-slate-200 bg-white'}`}>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input type="radio" name="transfer-mode" disabled={locked || busy} checked={mode === 'link_case'} onChange={() => setMode('link_case')} className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-slate-900">关联已有案件（不新建、不改其原分类）</span>
                <span className="mt-0.5 block text-[11px] text-slate-500">初始不预选案件；请明确选择目标正式案件。</span>
                {mode === 'link_case' && (
                  linkableCases.length === 0 ? (
                    <span className="mt-2 block rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">当前没有可关联的正式案件，请改选下方常年顾问容器。</span>
                  ) : (
                    <select
                      aria-label="转正目标案件"
                      value={caseId}
                      disabled={locked || busy}
                      onChange={(event) => { event.stopPropagation(); setCaseId(event.target.value); }}
                      onClick={(event) => event.stopPropagation()}
                      className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 disabled:bg-slate-50"
                    >
                      <option value="">请选择已有案件…</option>
                      {linkableCases.map((item) => (
                        <option key={item.id} value={item.id}>{item.name}{item.caseNumber ? ` · ${item.caseNumber}` : ''}</option>
                      ))}
                    </select>
                  )
                )}
                {mode === 'link_case' && selectedCase && (
                  <span className="mt-1.5 block break-all text-[11px] text-slate-600">目标目录：{selectedCase.rootPath} · 原分类保持不变</span>
                )}
                {mode === 'link_case' && selectedId && (
                  <span className="mt-1.5 block break-all text-[11px] text-slate-600">
                    {verifyError || (expectedDirectory ? `随案位置：${directorySelection?.root}` : '正在核对案件目录…')}
                    <button type="button" disabled={busy} className="ml-2 text-indigo-700 underline" onClick={() => {
                      setDirectorySelection(undefined);
                      setError('');
                      setAttempt(n => n + 1);
                    }}>重新核对目录</button>
                  </span>
                )}
              </span>
            </label>
          </div>

          <div className={`rounded-lg border p-3 ${mode === 'new_retainer' ? 'border-[#a61e3c] bg-rose-50/50' : 'border-slate-200 bg-white'}`}>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input type="radio" name="transfer-mode" disabled={locked || busy} checked={mode === 'new_retainer'} onChange={() => setMode('new_retainer')} className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-slate-900">新建 / 归入常年顾问容器</span>
                <span className="mt-0.5 block text-[11px] text-slate-500">仅在你明确选择时新建一个常年法律顾问（retainer）容器；不会计入非诉专项，也不会更改其他案件分类。“客户/对方名称”保留在临时项目中，不会自动填为我方当事人。</span>
                {mode === 'new_retainer' && (
                  <input
                    aria-label="常年顾问容器名称"
                    value={caseName}
                    aria-invalid={Boolean(caseNameError)}
                    disabled={locked || busy}
                    onChange={(event) => setCaseName(event.target.value)}
                    onClick={(event) => event.stopPropagation()}
                    placeholder="例：某某公司常年法律顾问"
                    className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-400 focus:outline-none disabled:bg-slate-50"
                  />
                )}
                {mode === 'new_retainer' && caseNameError && <span role="alert" className="mt-1 block text-rose-800">{caseNameError}</span>}
                {mode === 'new_retainer' && (
                  <span className="mt-1.5 block text-[11px] text-slate-500">目标目录：新建常年顾问容器根目录（确认后由系统生成并显示实际路径）</span>
                )}
              </span>
            </label>
          </div>

          <div className="rounded-lg border border-slate-200 p-3">
            <div className="font-semibold text-slate-800">逐件选择要带入案卷的文件</div>
            <div className="mt-0.5 text-[11px] text-slate-500">批注（修订版）默认不选；内部底稿 JSON 只留本机，不会进入方案。</div>
            <div className="mt-2 space-y-1.5">
              <label className="flex items-start gap-2 rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px]">
                <input
                  aria-label="带入原件"
                  type="checkbox"
                  disabled={locked || busy}
                  checked={Boolean(selection.original)}
                  onChange={(event) => setSelection((previous) => ({ ...previous, original: event.target.checked }))}
                />
                <span><b>原件</b> · {review.originalFileName} · 摘要 {review.originalSha256.slice(0, 12)}…</span>
              </label>
              {rounds.map((round, index) => (
                <div key={round.id} className="rounded border border-slate-200 p-2">
                  <div className="text-[11px] font-medium text-slate-700">第 {index + 1} 轮 · {fmtTime(round.createdAt)} · {round.reviewEngine === 'llm' ? '模型主审' : '规则筛查'}</div>
                  <div className="mt-0.5 text-[10px] text-slate-500">文件：{round.originalFileName} · 记录 {round.id}</div>
                  <div className="mt-1.5 space-y-1">
                    {round.redlineAvailable && (
                      <label className="flex items-start gap-2 text-[11px]">
                        <input
                          aria-label={`第${index + 1}轮修订批注版`}
                          type="checkbox"
                          disabled={locked || busy}
                          checked={Boolean(selection[conversionArtifactKey('redline', round.id)])}
                          onChange={(event) => setSelection((previous) => ({ ...previous, [conversionArtifactKey('redline', round.id)]: event.target.checked }))}
                        />
                        <span>修订批注版（默认不选） · 摘要 {round.redlineSha256?.slice(0, 12) || '—'}…</span>
                      </label>
                    )}
                    {round.cleanAvailable && (
                      <label className="flex items-start gap-2 text-[11px]">
                        <input
                          aria-label={`第${index + 1}轮清洁版`}
                          type="checkbox"
                          disabled={locked || busy}
                          checked={Boolean(selection[conversionArtifactKey('clean', round.id)])}
                          onChange={(event) => setSelection((previous) => ({ ...previous, [conversionArtifactKey('clean', round.id)]: event.target.checked }))}
                        />
                        <span>清洁版 · 摘要 {round.cleanSha256?.slice(0, 12) || '—'}…</span>
                      </label>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-2 text-[11px] text-slate-500">已选 {selectedArtifacts.length} 份；未选轮次、批注与内部 JSON 均不会复制。</div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] leading-5 text-rose-900">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-4 py-3">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer">取消</button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || loadingDetail || !mode || (mode === 'link_case' ? !expectedDirectory : !caseName.trim() || Boolean(caseNameError)) || selectedArtifacts.length === 0}
            className="flex items-center gap-1.5 rounded-md bg-[#a61e3c] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#8e1833] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {conversionPlan ? '按原操作号核实并继续补齐' : `确认转正并带入所选 ${selectedArtifacts.length} 份`}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ContractReviewViewProps {
  cases: CaseSummary[];
  onCasesChanged?: () => Promise<void> | void;
  onOpenCase?: (caseId: string) => void;
  notify: (message: string) => void;
  /** 首页快捷拖入卡片带入的 .docx；由主视图接收后由 App 清空。 */
  initialFile?: File | null;
  onInitialFileConsumed?: () => void;
}

export const ContractReviewView: React.FC<ContractReviewViewProps> = ({ cases, onCasesChanged, onOpenCase, notify, initialFile, onInitialFileConsumed }) => {
  const [file, setFile] = useState<File | null>(null);
  const [role, setRole] = useState<ContractReviewRole | ''>('');
  const [contractType, setContractType] = useState('');
  const [reviewScale, setReviewScale] = useState<ContractReviewScale>('auto');
  const [deepThinking, setDeepThinking] = useState(false);
  const [tempProjectName, setTempProjectName] = useState('');
  const tempNameError = projectNameError(tempProjectName, 'temporary');
  const [clientName, setClientName] = useState('');
  const [reviews, setReviews] = useState<ContractReviewRecord[]>([]);
  const [selected, setSelected] = useState<ContractReviewRecord | null>(null);
  const [reportPartManifest, setReportPartManifest] = useState<ContractReviewReportPartMeta[]>([]);
  const [reportPartView, setReportPartView] = useState<ContractReviewReportPartView | null>(null);
  const [reportPartBusy, setReportPartBusy] = useState(false);
  const [reportPartError, setReportPartError] = useState('');
  const [fullReportData, setFullReportData] = useState<{ reviewId: string; data: Record<string, unknown>; sha256: string } | null>(null);
  const [fullReportLoading, setFullReportLoading] = useState(false);
  const [fullReportError, setFullReportError] = useState('');
  const [supplementTarget, setSupplementTarget] = useState<ContractReviewRecord | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [submitMessage, setSubmitMessage] = useState('');
  const [convertTarget, setConvertTarget] = useState<ContractReviewRecord | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [requests] = useState(createReviewRequests);
  const missingFiles = selected ? missingReviewFiles(selected) : [];

  const selectReview = useCallback((review: ContractReviewRecord | null) => {
    if (requests.select(review?.id)) {
      setReportPartManifest([]);
      setReportPartView(null);
      setReportPartError('');
      setReportPartBusy(false);
      setFullReportData(null);
      setFullReportError('');
      setFullReportLoading(false);
      setSubmitMessage('');
    }
    setSelected(review);
  }, [requests]);

  const loadReviews = useCallback(async () => {
    const current = requests.begin('history');
    setLoadingList(true);
    setListError('');
    try {
      const result = await api.listContractReviews();
      if (!current()) return;
      setReviews(result.reviews);
      selectReview(result.reviews.find(item => item.id === requests.selectedId) || result.reviews[0] || null);
    } catch (err) {
      if (current()) setListError(err instanceof Error ? err.message : String(err));
    } finally {
      if (current()) setLoadingList(false);
    }
  }, [requests, selectReview]);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews]);

  useEffect(() => {
    if (!initialFile) return;
    const problem = contractReviewFileError(initialFile);
    if (problem) setError(problem);
    else { setFile(initialFile); setError(''); setSubmitMessage(''); }
    onInitialFileConsumed?.();
  }, [initialFile, onInitialFileConsumed]);

  // 列表记录与详情同形，点历史记录直接用列表数据，避免切换时多一次往返和旧响应覆盖新选择。
  const openReview = (id: string) => {
    const found = reviews.find((item) => item.id === id);
    if (!found) return;
    setError('');
    selectReview(found);
  };

  const loadReportPartIndex = useCallback(async () => {
    if (!selected) return;
    const current = requests.begin('parts', selected.id);
    setReportPartBusy(true);
    setReportPartError('');
    setReportPartView(null);
    try {
      const result = await api.getReportManifest(selected.id);
      if (current()) setReportPartManifest(result.manifest.parts || []);
    } catch (err) {
      if (current()) setReportPartError(err instanceof Error ? err.message : String(err));
    } finally {
      if (current()) setReportPartBusy(false);
    }
  }, [requests, selected]);

  const openReportPart = useCallback(async (index: number) => {
    if (!selected) return;
    const current = requests.begin('parts', selected.id);
    setReportPartBusy(true);
    setReportPartError('');
    setReportPartView(null);
    try {
      const part = await api.getReportPart(selected.id, index);
      if (current()) setReportPartView(part);
    } catch (err) {
      if (current()) setReportPartError(err instanceof Error ? err.message : String(err));
    } finally {
      if (current()) setReportPartBusy(false);
    }
  }, [requests, selected]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (tempNameError) return;
    if (!file) {
      setError('请先选择一份 .docx 合同');
      return;
    }
    if (!role) {
      setError('请先选择审查立场（必选）：代表甲方、代表乙方，或选择“通用”做中立双视角审查。未确认立场前不会发起审查。');
      return;
    }
    if (!/\.docx$/i.test(file.name)) {
      setError('合同审查当前仅接受 .docx 合同；旧 .doc/.wps 请先在 Word/WPS 中另存为 .docx');
      return;
    }
    setSubmitting(true);
    setError('');
    setSubmitMessage('');
    try {
      const result = await api.uploadContractReview(file, {
        role,
        mode: 'full-fix',
        reviewEngine: 'llm',
        reviewScale,
        reasoningEffort: deepThinking ? 'high' : 'off',
        contractType: contractType.trim() || undefined,
        tempProjectName: tempProjectName.trim() || undefined,
        clientName: clientName.trim() || undefined
      });
      selectReview(result.review);
      setReviews(current => prependReview(current, result.review));
      if (result.review.reviewEngine === 'llm') {
        const missing = missingReviewFiles(result.review);
        if (missing.length) {
          const outcome = hasRevisionHistory(result.review) ? '已登记修订' : '仅生成意见底稿';
          const message = `模型主审完成，${outcome}。${missing.join('、')}当前不可用，请核对本机文件。`;
          setSubmitMessage(message);
          notify(message);
        } else if (hasRevisionHistory(result.review)) {
          setSubmitMessage('模型主审完成：已按通过工具校验的修订建议生成带真实修订痕迹的 Word 与清洁版。请逐项核对；模型意见、法定后果分析与候选法条均为待律师核验的草稿。');
          notify('模型主审完成：真实修订与批注已写回并回读通过');
        } else {
          setSubmitMessage('模型主审完成：模型未提出通过校验的可执行修订（仅提示/追问或认为无需修改），已生成审查底稿，本次不生成修订版/清洁版。这不等于审查失败。');
          notify('模型主审完成：已生成审查意见底稿（本次无修订文件）');
        }
      } else {
        setSubmitMessage('规则筛查完成：已按旧规则路径生成带修订痕迹的 Word 与清洁版（仅辅助/兼容，不是 LLM 主审）。未执行/转人工项需逐条人工处理。');
        notify('旧规则筛查完成：修订底稿已生成');
      }
      setFile(null);
      setRole('');
      setContractType('');
      setTempProjectName('');
      setClientName('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      void loadReviews();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      if (err instanceof ApiError && err.details.review && typeof err.details.review === 'object') {
        selectReview(err.details.review as ContractReviewRecord);
      }
      await loadReviews();
    } finally {
      setSubmitting(false);
    }
  };

  const openFullReport = useCallback(async (id: string) => {
    const current = requests.begin('full', id);
    setFullReportLoading(true);
    setFullReportError('');
    try {
      const result = await api.getReportData(id);
      if (current()) setFullReportData({ reviewId: id, data: result.data, sha256: result.sha256 });
    } catch (err) {
      if (current()) setFullReportError(err instanceof Error ? err.message : String(err));
    } finally {
      if (current()) setFullReportLoading(false);
    }
  }, [requests]);

  const renderDownloads = (review: ContractReviewRecord) => (
    <div className="flex flex-wrap gap-2">
      {review.redlineAvailable && (
        <a
          href={api.contractReviewDownloadUrl(review.id, 'redline')}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#a61e3c] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#8e1833]"
        >
          <Download className="h-3.5 w-3.5" />
          下载合同修订版 DOCX（含修订/定位批注）
        </a>
      )}
      {review.cleanAvailable && (
        <a
          href={api.contractReviewDownloadUrl(review.id, 'clean')}
          title="最终稿：已接受全部修订并移除所有批注，不含 w:ins / w:del 修订痕迹"
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
        >
          <Download className="h-3.5 w-3.5" />
          下载清洁版 DOCX
        </a>
      )}
      {review.reportAvailable && (
        <a
          href={api.contractReviewDownloadUrl(review.id, 'report')}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
        >
          <Download className="h-3.5 w-3.5" />
          {review.reviewEngine === 'llm' ? '内部审查底稿 JSON（不写入合同 · 待核验）' : '规则筛查底稿 JSON'}
        </a>
      )}
      {review.reportMarkdownAvailable && (
        <a
          href={api.contractReviewDownloadUrl(review.id, 'report_md')}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
        >
          <Download className="h-3.5 w-3.5" />
          下载内部审查报告 Markdown（待核验）
        </a>
      )}
      {review.reviewEngine === 'llm' && review.reportAvailable && (
        <button
          type="button"
          onClick={() => void openFullReport(review.id)}
          disabled={fullReportLoading}
          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
        >
          {fullReportLoading ? '正在加载内部报告…' : '查看内部审查报告全文（待核验）'}
        </button>
      )}
      {review.reviewEngine === 'llm' && review.reportAvailable && (
        <button
          type="button"
          onClick={() => setSupplementTarget(review)}
          disabled={!!supplementTarget}
          className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
        >
          补参数重审…
        </button>
      )}
    </div>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto thin-scroll bg-[#f7f8fa]">
      <div className="mx-auto max-w-6xl space-y-4 px-5 py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
              <FilePenLine className="h-5 w-5 text-[#a61e3c]" />
              合同审查
            </h1>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              LLM 按技能主审协议自主读懂交易、实质审查、分析约定与法定后果并起草修订或追问；脚本只校验引文/目标定位、指纹、写回与回读。D-D3：确有可执行修订时必须交付真实 Word 修订痕迹与批注；仅提示、追问或无需修改时交付审查底稿，不伪造修订。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadReviews()}
            disabled={loadingList}
            className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
            刷新历史
          </button>
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <form onSubmit={(event) => void submit(event)} className="h-fit rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Scale className="h-4 w-4 text-slate-500" />
              新建合同审查（临时）
            </div>
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium text-slate-700">合同文件（.docx）*</label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  onChange={(event) => {
                    setFile(event.target.files?.[0] || null);
                    setError('');
                    setSubmitMessage('');
                  }}
                  disabled={submitting}
                  className="block w-full cursor-pointer rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 file:mr-2 file:cursor-pointer file:rounded file:border-0 file:bg-white file:px-2 file:py-1 file:text-xs file:text-slate-700"
                />
                {file && <div className="mt-1 truncate text-[11px] text-slate-500">已选：{file.name}（{(file.size / 1024).toFixed(1)} KB）</div>}
                <div className="mt-1 text-[11px] text-slate-400">仅接受 .docx，单个文件 ≤ 30 MiB；正文会发往当前配置的文本模型通道（受隐私模式约束，本地/云端以模型设置为准）；原件只读，输出写入本机临时项目目录，不进入同步盘。</div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">审查立场（必选；不默认站边）</label>
                  <select value={role} onChange={(event) => setRole(event.target.value as ContractReviewRole | '')} disabled={submitting} aria-required="true" className="w-full rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs">
                    <option value="" disabled>请选择审查立场（必选）</option>
                    <option value="甲方">甲方（代表甲方）</option>
                    <option value="乙方">乙方（代表乙方）</option>
                    <option value="通用">通用（中立双视角；先只问立场、不改条款）</option>
                  </select>
                  <div className="mt-1 text-[10.5px] leading-4 text-slate-500">必须明确代表哪一方。选“通用”只会给双方视角的风险与一条「审查立场确认」追问，不生成可执行修订；确认立场后请选甲方或乙方重新提交。</div>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">写回模式</label>
                  <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs leading-5 text-slate-600">
                    full-fix（唯一可提交模式）支持替换、删除和新增条款。仅提示、追问或无需修改也是有效审查结论。partial 仅保留历史记录回读。
                  </div>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">审查尺度（可选；请求只是最低尺度，模型只能建议升高）</label>
                <select
                  value={reviewScale}
                  onChange={(event) => {
                    const next = event.target.value as ContractReviewScale;
                    setReviewScale(next);
                    setDeepThinking(next === 'deep');
                  }}
                  disabled={submitting}
                  className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="auto">自动（推荐）：按结构地板/模型建议/产出特征解析生效尺度</option>
                  <option value="concise">简明：简单营业/一次性交易，允许方法论字段简写</option>
                  <option value="standard">标准：完整方法论字段与全部结构门禁</option>
                  <option value="deep">深度：red/orange 三档方案、文件链与假设等更严</option>
                </select>
                <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2">
                  <span className="text-[11px] text-slate-600">
                    模型深度思考（复杂合同或选「深度」时建议开启）
                  </span>
                  <button
                    type="button"
                    data-testid="contract-review-deep-thinking-toggle"
                    aria-pressed={deepThinking}
                    disabled={submitting}
                    onClick={() => setDeepThinking((value) => !value)}
                    className={`shrink-0 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                      deepThinking
                        ? 'border-[#d6a6b5] bg-[#f9edf0] text-[#9f1e3a]'
                        : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-100'
                    }`}
                  >
                    深度思考：{deepThinking ? '高' : '关'}
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">合同类型线索（可选；实际类型由模型读合同后判断）</label>
                <select value={contractType} onChange={(event) => setContractType(event.target.value)} disabled={submitting} className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs">
                  <option value="">不指定（由模型按合同内容判断）</option>
                  {['劳动用工类', '保密与竞业类', '租赁类', '买卖与担保类', '借贷与债权债务类', '合伙合作类', '委托代理类', '建设施工类', '法律服务质量类', '争议解决类', '婚姻家事类', '其他协议', '其他文书', '服务与承揽类'].map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">临时项目名（可选）</label>
                  <input value={tempProjectName} aria-invalid={Boolean(tempNameError)} onChange={(event) => setTempProjectName(event.target.value)} disabled={submitting} placeholder="例：某某采购合同审查" className="w-full rounded-md border border-slate-200 px-2.5 py-2 text-xs focus:border-slate-400 focus:outline-none" />
                  {tempNameError && <span role="alert" className="mt-1 block text-rose-800">{tempNameError}</span>}
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">客户/对方名称（可选）</label>
                  <input value={clientName} onChange={(event) => setClientName(event.target.value)} disabled={submitting} placeholder="未委托客户也可留空" className="w-full rounded-md border border-slate-200 px-2.5 py-2 text-xs focus:border-slate-400 focus:outline-none" />
                </div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
                模型意见、法定后果分析与候选法条均待执业律师核验，不构成最终法律意见或签约许可。交易目的/模式、八轴、四模块、推理分析、风险分级、A/B/C 方案、法条候选与追问只写入内部审查底稿，不写入合同修订版/清洁版正文；只有拟写入合同的条款文本进入 DOCX，批注仅作定位/来源提示，清洁版是无批注纯合同文本。工具只保证引文/目标逐字定位、指纹、修订写回与回读；模型输出不合格会反馈修正或明确失败，不静默跳过、不用关键词规则冒充审查。
              </div>
              {error && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] leading-5 text-rose-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{error}</span>
                </div>
              )}
              {submitMessage && !submitting && (
                <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] leading-5 text-emerald-900">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{submitMessage}</span>
                </div>
              )}
              <button
                type="submit"
                disabled={submitting || !file || Boolean(tempNameError)}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-[#a61e3c] px-3 py-2.5 text-xs font-medium text-white hover:bg-[#8e1833] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileCheck2 className="h-4 w-4" />}
                {submitting ? '模型正在审查，工具校验并按需写回…' : '开始模型审查并按需生成修订版'}
              </button>
              <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400">
                <ShieldCheck className="h-3 w-3" />
              合同正文仅发往工作台当前配置的文本模型通道（受隐私模式约束；本地或云端以模型设置为准），不发送给其他服务；法条与引文校验在本机完成
              </div>
            </div>
          </form>

          <div className="min-w-0 space-y-4">
            {listError && <div className="text-xs text-rose-700" role="alert">审查历史加载失败　{listError}</div>}
            <section className="rounded-xl border border-slate-200 bg-white p-4">
              {!selected ? (
                <div className="px-3 py-10 text-center">
                  <FilePenLine className="mx-auto h-8 w-8 text-slate-300" />
                  <div className="mt-2 text-sm font-medium text-slate-700">选择历史记录或提交一份合同</div>
                  <p className="mt-1 text-xs text-slate-500">审查底稿、带修订痕迹 DOCX 与清洁版会显示在这里。</p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-slate-900">{selected.originalFileName}</span>
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          selected.status === 'succeeded'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : selected.status === 'failed'
                              ? 'border-rose-200 bg-rose-50 text-rose-800'
                              : 'border-amber-200 bg-amber-50 text-amber-900'
                        }`}>
                          {selected.status === 'succeeded' ? (selected.reviewEngine === 'llm' ? (hasRevisionHistory(selected) ? '模型主审完成 · 已生成真修订版' : '模型主审完成 · 仅意见底稿') : '旧规则筛查完成 · 已生成修订底稿') : selected.status === 'failed' ? '审查失败' : '审查中'}
                        </span>
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] ${selected.reviewEngine === 'llm' ? 'border-indigo-200 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
                          {selected.reviewEngine === 'llm' ? `LLM 主审${selected.reviewerLabel ? ' · ' + selected.reviewerLabel : ''}` : '旧规则筛查（辅助/兼容，不是主审）'}
                        </span>
                        {selected.reviewEngine === 'llm' && selected.status === 'succeeded' && selected.recommendedNextStep && (
                          <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] text-slate-600" title="模型给出的结构化下一步，待律师核验，不是自动签约许可">
                            模型建议：{NEXT_STEP_LABEL[selected.recommendedNextStep] || selected.recommendedNextStep}
                          </span>
                        )}
                        {selected.reviewEngine === 'llm' && selected.effectiveScale && (
                          <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] text-slate-600" title="Skill Gate Resolver 按请求/结构地板/模型建议/产出特征取最高尺度；硬门禁不随尺度关闭">
                            审查尺度：{REVIEW_SCALE_LABEL[selected.effectiveScale] || selected.effectiveScale}
                          </span>
                        )}
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600">
                          {selected.role} · {selected.mode === 'partial' ? 'partial（历史模式，仅回读）' : selected.mode === 'full-fix' ? 'full-fix（唯一可提交模式）' : selected.mode}{selected.contractType ? ` · ${selected.contractType}` : ''}
                        </span>
                      </div>
                      <div className="mt-1 break-all text-[11px] text-slate-400">
                        临时项目：{selected.tempProjectName} · 原件 SHA-256 {selected.originalSha256.slice(0, 16)}… · {fmtTime(selected.createdAt)}
                      </div>
                      {selected.reviewEngine === 'llm' && (
                        <div className="mt-1 text-[11px] leading-5 text-indigo-900">
                          模型审查意见与候选法条（内部底稿，待律师核验，不写入合同） · 工具核验（引文定位/指纹/计划/写回/回读）
                        </div>
                      )}
                    </div>
                    {selected.tempProjectStatus === 'converted' && selected.caseId && (
                      <button
                        type="button"
                        onClick={() => onOpenCase?.(selected.caseId!)}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                      >
                        已转正 · 打开关联案件 <ArrowRight className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  {selected.status === 'failed' && (
                    <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-900">
                      <div className="font-medium">审查失败，未生成可交付的修订版</div>
                      <div className="mt-1 break-words">{selected.error || '未说明原因'}</div>
                      <div className="mt-1 text-[11px] text-rose-700">失败不会被包装成“仅清洁版/意见表”交付，也不会自动退回关键词规则冒充完成；请按错误说明修正合同格式、模型通道或重试。</div>
                    </div>
                  )}

                  {selected.status === 'succeeded' && (
                    <>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {renderDownloads(selected)}
                        {fullReportError && <span className="text-[11px] text-rose-700">内部审查报告加载失败：{fullReportError}</span>}
                        {selected.tempProjectStatus === 'active' && (
                          <button
                            type="button"
                            onClick={() => setConvertTarget(selected)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-[#a61e3c]/30 bg-rose-50 px-3 py-1.5 text-xs font-medium text-[#9f1e3a] hover:bg-rose-100 cursor-pointer"
                          >
                            <FolderInput className="h-3.5 w-3.5" />
                            转正（二次确认）…
                          </button>
                        )}
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                        <MiniStat label={selected.reviewEngine === 'llm' ? '已写回替换/删除修订' : '已应用修订'} value={selected.applied} />
                        <MiniStat label={selected.reviewEngine === 'llm' ? '已写回新增条款' : '追加修订'} value={selected.appended} />
                        <MiniStat label={selected.reviewEngine === 'llm' ? '模型审查发现' : '风险提示'} value={selected.risks.length} />
                        <MiniStat label={selected.reviewEngine === 'llm' ? '写回失败/未执行' : '未执行/转人工'} value={selected.skipped.length} warn={selected.skipped.length > 0} />
                      </div>
                      {hasRevisionHistory(selected) && (
                        <div className="mt-2 text-[11px] text-slate-400">
                          登记时修订版 SHA-256 {selected.redlineSha256?.slice(0, 16) || '—'}… · 清洁版 SHA-256 {selected.cleanSha256?.slice(0, 16) || '—'}… · 原件未被覆盖
                        </div>
                      )}
                      {selected.reviewEngine === 'llm' && !hasRevisionHistory(selected) && (
                        <div className="mt-2 rounded border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] leading-5 text-sky-900">
                          模型未提出通过工具校验的可执行修订。本次仅生成意见底稿，未生成修订版和清洁版。
                        </div>
                      )}
                      {missingFiles.length > 0 && (
                        <div className="mt-2 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-5 text-amber-900">
                          {missingFiles.join('、')}当前不可用。以上为历史审查结果，请核对本机文件。
                        </div>
                      )}
                      {selected.tempProjectStatus === 'converted' && (
                        <div className="mt-2 text-[11px] text-slate-500">随案文件以转正时的清单为准。转正后新增的补审文件仅保存在本机。</div>
                      )}
                      {selected.skipped.length > 0 && (
                        <div className="mt-2 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-5 text-amber-900">
                          {selected.reviewEngine === 'llm' ? `有 ${selected.skipped.length} 项可执行修订未完成写回，需排查或人工处理；不代表审查已完成。` : `有 ${selected.skipped.length} 项未自动执行或转人工，需律师逐条人工处理，不代表全部修订已完成。`}
                        </div>
                      )}

                      <div className="mt-4">
                        <div className="mb-2 flex items-center justify-between">
                          <div className="text-xs font-semibold text-slate-800">{selected.reviewEngine === 'llm' ? '模型审查意见（待律师核验）' : '旧规则筛查提示（辅助，不是主审结论）'}</div>
                          <div className="text-[11px] text-slate-400">{selected.reviewEngine === 'llm' ? `${selected.risks.length} 项发现 · 法条仅为候选线索，尚未核实` : `${selected.risks.length} 项规则提示（不是法律结论）`}</div>
                        </div>
                        {selected.risks.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-slate-200 px-3 py-5 text-center text-xs text-slate-400">{selected.reviewEngine === 'llm' ? '模型未提出需在界面列示的问题；这不等于无风险，请以审查底稿中的未审边界与追问为准。' : '技能未返回风险条目；请以 DOCX 实际修订为准。'}</div>
                        ) : (
                          <div className="space-y-2">
                            {selected.risks.map((risk) => (
                              <div key={`${risk.id}-${risk.name}`} className="rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${selected.reviewEngine === 'llm' && risk.priority ? (PRIORITY_BADGE[risk.priority] || PRIORITY_BADGE.yellow) : (RISK_BADGE[risk.severity] || RISK_BADGE.medium)}`}>
                                    {selected.reviewEngine === 'llm' && risk.priority ? PRIORITY_LABEL[risk.priority] || risk.priority : `${RISK_LABEL[risk.severity] || risk.severity}风险`}
                                  </span>
                                  <span className="text-xs font-medium text-slate-900">{risk.name}</span>
                                  {selected.reviewEngine === 'llm' && risk.module && <span className="rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-500 ring-1 ring-slate-200">{risk.module}</span>}
                                  {selected.reviewEngine === 'llm' && risk.issueNature && <span className="text-[10px] text-slate-500">{ISSUE_NATURE_LABEL[risk.issueNature] || risk.issueNature}{risk.opinionType ? ` · ${OPINION_LABEL[risk.opinionType] || risk.opinionType}` : ''}</span>}
                                  {selected.reviewEngine === 'llm' && risk.action && (
                                    <span className="rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-500 ring-1 ring-slate-200">
                                      {reviewActionLabel(risk.action)}
                                    </span>
                                  )}
                                  {risk.clause?.length ? <span className="text-[10px] text-slate-400">{risk.clause.join('、')}</span> : null}
                                </div>
                                {risk.recommendation && <div className="mt-1.5 text-[11px] leading-5 text-slate-700">{risk.recommendation}</div>}
                                {risk.revised && <div className="mt-1 rounded border border-slate-200 bg-white px-2 py-1.5 text-[11px] leading-5 text-slate-600">拟修订：{risk.revised}</div>}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {selected.reviewEngine === 'llm' && selected.status === 'succeeded' && (
                        <details className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                          <summary className="cursor-pointer font-medium">内部报告分节加载（按需）</summary>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button type="button" onClick={() => void loadReportPartIndex()} disabled={reportPartBusy} className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-50">
                              {reportPartBusy ? '加载中…' : '加载分节目录'}
                            </button>
                            {reportPartManifest.length > 0 && <span className="text-[11px] text-slate-500">共 {reportPartManifest.length} 节。摘要取自生成时的清单，本次未重新校验节内容。</span>}
                          </div>
                          {reportPartError && <div className="mt-1 text-[11px] text-rose-700">{reportPartError}</div>}
                          {reportPartManifest.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {reportPartManifest.map((part) => (
                                <button key={part.part_id} type="button" onClick={() => void openReportPart(part.index)} className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer" title={part.content_sha256 ? `清单 SHA-256（未复核） ${part.content_sha256}` : undefined}>
                                  {part.index}. {part.title || part.scope}
                                </button>
                              ))}
                            </div>
                          )}
                          {reportPartView && (
                            <div className="mt-2">
                              <div className="break-all text-[11px] text-slate-500">第 {reportPartView.part.index} 节 · {reportPartView.part.scope} · {reportPartView.part.title || ''} · 清单 SHA-256（未复核） {reportPartView.part.content_sha256 || '—'}</div>
                              <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded border border-slate-200 bg-white p-2 text-[10px] leading-4 text-slate-600">{JSON.stringify(reportPartView.payload, null, 2)}</pre>
                            </div>
                          )}
                        </details>
                      )}

                      {selected.skipped.length > 0 && (
                        <details className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          <summary className="cursor-pointer font-medium">未执行或转人工的修订项 {selected.skipped.length} 项（需律师逐条人工处理）</summary>
                          <ul className="mt-2 list-disc space-y-1 pl-5 text-[11px] leading-5">
                            {selected.skipped.map((item, index) => (
                              <li key={`${item.id || 'skip'}-${index}`}>{item.category || item.id || '未命名项'}：{item.reason}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </>
                  )}
                  {selected.status === 'running' && (
                    <div className="mt-3 text-xs text-slate-500">审查尚未完成，请稍后刷新历史。</div>
                  )}
                </>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-2 flex items-center justify-between">
                <div className="text-sm font-semibold text-slate-900">审查历史与临时项目</div>
                <div className="text-[11px] text-slate-400">{reviews.length} 条审查记录（未转正 ≠ 正式案件）</div>
              </div>
              {reviews.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-400">暂无合同审查记录。</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] text-slate-500">
                        <th className="py-2 pr-3 font-medium">合同 / 临时项目</th>
                        <th className="py-2 pr-3 font-medium">状态</th>
                        <th className="py-2 pr-3 font-medium">归属</th>
                        <th className="py-2 font-medium">时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reviews.map((item) => (
                        <tr
                          key={item.id}
                          onClick={() => openReview(item.id)}
                          className={`cursor-pointer border-b border-slate-100 align-top last:border-0 ${selected?.id === item.id ? 'bg-rose-50/50' : 'hover:bg-slate-50'}`}
                        >
                          <td className="py-2.5 pr-3">
                            <div className="max-w-[220px] truncate font-medium text-slate-800">{item.originalFileName}</div>
                            <div className="max-w-[220px] truncate text-[11px] text-slate-400">{item.tempProjectName}</div>
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] ${
                              item.status === 'succeeded' ? 'bg-emerald-50 text-emerald-800' : item.status === 'failed' ? 'bg-rose-50 text-rose-800' : 'bg-amber-50 text-amber-900'
                            }`}>
                              {item.status === 'succeeded' ? (item.reviewEngine === 'llm' ? (hasRevisionHistory(item) ? '模型主审 · 真修订已生成' : '模型主审 · 仅意见底稿') : '旧规则筛查底稿') : item.status === 'failed' ? '失败' : '处理中'}
                            </span>
                            {item.status === 'succeeded' && missingReviewFiles(item).length > 0 && <div className="mt-1 text-[10px] text-amber-800">有文件不可用</div>}
                          </td>
                          <td className="py-2.5 pr-3 text-[11px] text-slate-500">
                            {item.tempProjectStatus === 'converted'
                              ? <span className="text-emerald-700">已转正</span>
                              : <span>临时项目 · 未建案</span>}
                          </td>
                          <td className="py-2.5 text-[11px] text-slate-400">{fmtTime(item.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      {supplementTarget && (
        <SupplementReviewModal
          review={supplementTarget}
          onClose={() => setSupplementTarget(null)}
          onConfirmed={async (confirmed) => {
            setSupplementTarget(null);
            selectReview(confirmed);
            setReviews(current => prependReview(current, confirmed));
            notify(confirmed.caseId
              ? '补审记录已关联案件。转正后新增的补审文件仅保存在本机，原交付清单不变。'
              : '补参数重审已确认，已登记新审查记录');
            await loadReviews();
          }}
        />
      )}

      {fullReportData && selected && fullReportData.reviewId === selected.id && (
        <InternalReportView review={selected} data={fullReportData.data} reportSha256={fullReportData.sha256} onClose={() => setFullReportData(null)} />
      )}

      {convertTarget && (
        <TempProjectConvertModal
          review={convertTarget}
          reviews={reviews}
          cases={cases}
          onClose={() => setConvertTarget(null)}
          onConverted={async (result) => {
            setReviews(current => current.map(review => reviewAfterConversion(review, result)));
            setSelected(current => current && reviewAfterConversion(current, result));
            await loadReviews();
            await Promise.resolve(onCasesChanged?.()).catch(() => {});
          }}
          notify={notify}
        />
      )}
    </div>
  );
};

const MiniStat: React.FC<{ label: string; value: number | string; warn?: boolean }> = ({ label, value, warn }) => (
  <div className={`rounded-lg border px-3 py-2 ${warn ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className={`mt-0.5 text-base font-semibold ${warn ? 'text-amber-900' : 'text-slate-900'}`}>{value}</div>
  </div>
);
