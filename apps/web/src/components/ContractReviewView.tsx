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
  ContractReviewConversionResponse,
  ContractReviewRecord,
  ContractReviewRole,
  TempProjectConversionMode
} from '@litigation/shared';
import { api } from '../api';
import { ApiError } from '../api/client';
import { contractReviewFileError } from '../contractReviewEntry';

const RISK_BADGE: Record<string, string> = {
  high: 'border-rose-200 bg-rose-50 text-rose-800',
  medium: 'border-amber-200 bg-amber-50 text-amber-900',
  low: 'border-slate-200 bg-slate-50 text-slate-600'
};
const RISK_LABEL: Record<string, string> = { high: '高', medium: '中', low: '低' };

function fmtTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

interface TransferModalProps {
  review: ContractReviewRecord;
  cases: CaseSummary[];
  onClose: () => void;
  onConverted: (result: ContractReviewConversionResponse) => Promise<void> | void;
  notify: (message: string) => void;
}

const TempProjectConvertModal: React.FC<TransferModalProps> = ({ review, cases, onClose, onConverted, notify }) => {
  const linkableCases = useMemo(() => cases.filter((item) => !item.excluded), [cases]);
  const [mode, setMode] = useState<TempProjectConversionMode>(linkableCases.length ? 'link_case' : 'new_retainer');
  const [caseId, setCaseId] = useState(linkableCases[0]?.id || '');
  const [caseName, setCaseName] = useState(review.tempProjectName.replace(/（临时）$/, ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (mode === 'link_case' && !linkableCases.some((item) => item.id === caseId)) {
      setCaseId(linkableCases[0]?.id || '');
    }
  }, [mode, caseId, linkableCases]);

  const submit = async () => {
    if (mode === 'link_case' && !caseId) {
      setError('请选择要关联的已有案件');
      return;
    }
    if (mode === 'new_retainer' && !caseName.trim()) {
      setError('请填写要新建/归入的常年顾问容器名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await api.convertTempProject(review.tempProjectId, {
        mode,
        ...(mode === 'link_case' ? { caseId } : { caseName: caseName.trim() }),
        confirm: true
      });
      await onConverted(result);
      notify(result.alreadyConverted
        ? '该临时项目此前已转正，未重复建案或重复复制文件'
        : `已转正并归入「${result.caseName}」：审查记录与文件已随案带入`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-label="临时项目转正确认">
      <div className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <FolderInput className="h-4 w-4 text-[#a61e3c]" />
              临时项目转正 · 二次确认
            </h3>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">
              系统不会自动建案。请先选择接下来的正式归属；确认后才会把审查记录、原件与修订版/清洁版/底稿随案带入。
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer" aria-label="取消转正">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-4 py-4 text-xs">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="font-medium text-slate-800">{review.tempProjectName}</div>
            <div className="mt-1 text-[11px] text-slate-500">合同：{review.originalFileName} · 审查记录 {review.status === 'succeeded' ? '已生成真修订痕迹' : review.status}</div>
          </div>

          <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 ${mode === 'link_case' ? 'border-[#a61e3c] bg-rose-50/50' : 'border-slate-200 bg-white'}`}>
            <input type="radio" name="transfer-mode" checked={mode === 'link_case'} onChange={() => setMode('link_case')} className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-slate-900">关联已有案件（不新建案件）</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">适用于这项审查已经属于某个正式诉讼案件或常年顾问案件。</span>
              {mode === 'link_case' && (
                linkableCases.length === 0 ? (
                  <span className="mt-2 block rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">当前没有可关联的正式案件，请改选下方常年顾问容器。</span>
                ) : (
                  <select
                    value={caseId}
                    onChange={(event) => { event.stopPropagation(); setCaseId(event.target.value); }}
                    onClick={(event) => event.stopPropagation()}
                    className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                  >
                    {linkableCases.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}{item.caseNumber ? ` · ${item.caseNumber}` : ''}</option>
                    ))}
                  </select>
                )
              )}
            </span>
          </label>

          <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 ${mode === 'new_retainer' ? 'border-[#a61e3c] bg-rose-50/50' : 'border-slate-200 bg-white'}`}>
            <input type="radio" name="transfer-mode" checked={mode === 'new_retainer'} onChange={() => setMode('new_retainer')} className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-slate-900">新建 / 归入常年顾问容器</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">仅在你明确选择时，新建一个常年法律顾问（retainer）容器；不会计入非诉专项。</span>
              {mode === 'new_retainer' && (
                <input
                  value={caseName}
                  onChange={(event) => setCaseName(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  placeholder="例：某某公司常年法律顾问"
                  className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-400 focus:outline-none"
                />
              )}
            </span>
          </label>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] leading-5 text-rose-900">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-4 py-3">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer">取消</button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || (mode === 'link_case' ? !caseId : !caseName.trim())}
            className="flex items-center gap-1.5 rounded-md bg-[#a61e3c] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#8e1833] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            确认转正并随案带入文件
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
  const [role, setRole] = useState<ContractReviewRole>('甲方');
  const [contractType, setContractType] = useState('');
  const [tempProjectName, setTempProjectName] = useState('');
  const [clientName, setClientName] = useState('');
  const [reviews, setReviews] = useState<ContractReviewRecord[]>([]);
  const [selected, setSelected] = useState<ContractReviewRecord | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [submitMessage, setSubmitMessage] = useState('');
  const [convertTarget, setConvertTarget] = useState<ContractReviewRecord | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadReviews = useCallback(async (focusId?: string) => {
    setLoadingList(true);
    try {
      const result = await api.listContractReviews();
      setReviews(result.reviews);
      setSelected((current) => {
        const wantedId = focusId || current?.id;
        if (!wantedId) return result.reviews[0] || null;
        return result.reviews.find((item) => item.id === wantedId) || result.reviews[0] || null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingList(false);
    }
  }, []);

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
    setSelected(found);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file) {
      setError('请先选择一份 .docx 合同');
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
        contractType: contractType.trim() || undefined,
        tempProjectName: tempProjectName.trim() || undefined,
        clientName: clientName.trim() || undefined
      });
      setSelected(result.review);
      setReviews((current) => [result.review, ...current.filter((item) => item.id !== result.review.id)]);
      setSubmitMessage('审查完成：已生成带真实修订痕迹的 Word 与清洁版。请下载核对每一项修订和批注；未执行/转人工项需律师逐条人工处理。');
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      notify('合同审查完成：真实 w:ins/w:del 与批注已生成');
      void loadReviews(result.review.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      if (err instanceof ApiError && err.details.review && typeof err.details.review === 'object') {
        setSelected(err.details.review as ContractReviewRecord);
      }
      await loadReviews();
    } finally {
      setSubmitting(false);
    }
  };

  const renderDownloads = (review: ContractReviewRecord) => (
    <div className="flex flex-wrap gap-2">
      {review.redlineAvailable && (
        <a
          href={api.contractReviewDownloadUrl(review.id, 'redline')}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#a61e3c] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#8e1833]"
        >
          <Download className="h-3.5 w-3.5" />
          下载带修订痕迹 DOCX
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
          审查底稿 JSON
        </a>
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
              独立审查板块（临时项目，不自动写入正式案件）。D-D3：必须生成 Word 真实修订痕迹（w:ins / w:del）与批注；只给意见表或清洁版不算完成。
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
                  onChange={(event) => setFile(event.target.files?.[0] || null)}
                  disabled={submitting}
                  className="block w-full cursor-pointer rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 file:mr-2 file:cursor-pointer file:rounded file:border-0 file:bg-white file:px-2 file:py-1 file:text-xs file:text-slate-700"
                />
                {file && <div className="mt-1 truncate text-[11px] text-slate-500">已选：{file.name}（{(file.size / 1024).toFixed(1)} KB）</div>}
                <div className="mt-1 text-[11px] text-slate-400">仅接受 .docx，单个文件 ≤ 30 MiB；仅本地处理，原件只读，输出写入本机临时项目目录，不进入同步盘。</div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">审查立场</label>
                  <select value={role} onChange={(event) => setRole(event.target.value as ContractReviewRole)} disabled={submitting} className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs">
                    <option value="甲方">甲方</option>
                    <option value="乙方">乙方</option>
                    <option value="通用">通用</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">写回模式</label>
                  <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs leading-5 text-slate-600">
                    full-fix（唯一可提交模式）：对可写回项尽量自动修订；未执行/转人工项会在结果中明确列出，需律师逐条人工处理。partial 仅保留历史记录回读。
                  </div>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">合同类型（可选，留空由技能自动判型）</label>
                <select value={contractType} onChange={(event) => setContractType(event.target.value)} disabled={submitting} className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs">
                  <option value="">自动判型</option>
                  {['劳动用工类', '保密与竞业类', '租赁类', '买卖与担保类', '借贷与债权债务类', '合伙合作类', '委托代理类', '建设施工类', '法律服务质量类', '争议解决类', '婚姻家事类', '其他协议', '其他文书', '服务与承揽类'].map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">临时项目名（可选）</label>
                  <input value={tempProjectName} onChange={(event) => setTempProjectName(event.target.value)} disabled={submitting} placeholder="例：某某采购合同审查" className="w-full rounded-md border border-slate-200 px-2.5 py-2 text-xs focus:border-slate-400 focus:outline-none" />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">客户/对方名称（可选）</label>
                  <input value={clientName} onChange={(event) => setClientName(event.target.value)} disabled={submitting} placeholder="未委托客户也可留空" className="w-full rounded-md border border-slate-200 px-2.5 py-2 text-xs focus:border-slate-400 focus:outline-none" />
                </div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
                规则筛查分数不是法律结论。修订版必须能解包看到真实插入/删除标记与批注；生成不了会明确失败，不会默默给你一份意见表。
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
                disabled={submitting || !file}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-[#a61e3c] px-3 py-2.5 text-xs font-medium text-white hover:bg-[#8e1833] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileCheck2 className="h-4 w-4" />}
                {submitting ? '正在本地审查并写回真实修订…' : '开始审查并生成真修订版'}
              </button>
              <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400">
                <ShieldCheck className="h-3 w-3" />
                合同文本仅在本机传给本地技能脚本，不由界面发往云端模型
              </div>
            </div>
          </form>

          <div className="min-w-0 space-y-4">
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
                          {selected.status === 'succeeded' ? '已生成真修订版' : selected.status === 'failed' ? '审查失败' : '审查中'}
                        </span>
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600">
                          {selected.role} · {selected.mode === 'partial' ? 'partial（历史模式，仅回读）' : selected.mode === 'full-fix' ? 'full-fix（唯一可提交模式）' : selected.mode}{selected.contractType ? ` · ${selected.contractType}` : ''}
                        </span>
                      </div>
                      <div className="mt-1 break-all text-[11px] text-slate-400">
                        临时项目：{selected.tempProjectName} · 原件 SHA-256 {selected.originalSha256.slice(0, 16)}… · {fmtTime(selected.createdAt)}
                      </div>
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
                      <div className="mt-1 text-[11px] text-rose-700">失败不会被包装成“仅清洁版/意见表”交付；请修正合同格式或重新提交。</div>
                    </div>
                  )}

                  {selected.status === 'succeeded' && (
                    <>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {renderDownloads(selected)}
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
                        <MiniStat label="已应用修订" value={selected.applied} />
                        <MiniStat label="追加修订" value={selected.appended} />
                        <MiniStat label="风险提示" value={selected.risks.length} />
                        <MiniStat label="未执行/转人工" value={selected.skipped.length} warn={selected.skipped.length > 0} />
                      </div>
                      <div className="mt-2 text-[11px] text-slate-400">
                        修订版 SHA-256 {selected.redlineSha256?.slice(0, 16) || '—'}… · 清洁版 SHA-256 {selected.cleanSha256?.slice(0, 16) || '—'}… · 原件未被覆盖
                      </div>
                      {selected.skipped.length > 0 && (
                        <div className="mt-2 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-5 text-amber-900">
                          有 {selected.skipped.length} 项未自动执行或转人工，需律师逐条人工处理，不代表全部修订已完成。
                        </div>
                      )}

                      <div className="mt-4">
                        <div className="mb-2 flex items-center justify-between">
                          <div className="text-xs font-semibold text-slate-800">审查意见与修订建议</div>
                          <div className="text-[11px] text-slate-400">{selected.risks.length} 项规则提示（不是法律结论）</div>
                        </div>
                        {selected.risks.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-slate-200 px-3 py-5 text-center text-xs text-slate-400">技能未返回风险条目；请以 DOCX 实际修订为准。</div>
                        ) : (
                          <div className="space-y-2">
                            {selected.risks.map((risk) => (
                              <div key={`${risk.id}-${risk.name}`} className="rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${RISK_BADGE[risk.severity] || RISK_BADGE.medium}`}>
                                    {RISK_LABEL[risk.severity] || risk.severity}风险
                                  </span>
                                  <span className="text-xs font-medium text-slate-900">{risk.name}</span>
                                  {risk.clause?.length ? <span className="text-[10px] text-slate-400">{risk.clause.join('、')}</span> : null}
                                </div>
                                {risk.recommendation && <div className="mt-1.5 text-[11px] leading-5 text-slate-700">{risk.recommendation}</div>}
                                {risk.revised && <div className="mt-1 rounded border border-slate-200 bg-white px-2 py-1.5 text-[11px] leading-5 text-slate-600">拟修订：{risk.revised}</div>}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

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
                              {item.status === 'succeeded' ? '真修订版已生成' : item.status === 'failed' ? '失败' : '处理中'}
                            </span>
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

      {convertTarget && (
        <TempProjectConvertModal
          review={convertTarget}
          cases={cases}
          onClose={() => setConvertTarget(null)}
          onConverted={async () => {
            await loadReviews(convertTarget.id);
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
