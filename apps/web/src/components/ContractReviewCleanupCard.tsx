import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import type { ContractReviewCandidate, ContractReviewCleanupResult } from '@litigation/shared';
import { api } from '../api';

interface ContractReviewCleanupCardProps {
  onNotify: (message: string) => void;
  onCasesChanged?: () => unknown | Promise<unknown>;
}

export const ContractReviewCleanupCard: React.FC<ContractReviewCleanupCardProps> = ({ onNotify, onCasesChanged }) => {
  const [busy, setBusy] = useState<'check' | 'cleanup' | null>(null);
  const [candidates, setCandidates] = useState<ContractReviewCandidate[] | null>(null);
  const [result, setResult] = useState<ContractReviewCleanupResult | null>(null);

  const check = async () => {
    setBusy('check');
    setResult(null);
    try {
      const response = await api.listContractReviewCandidates();
      setCandidates(response.items);
      onNotify(response.items.length
        ? `发现 ${response.items.length} 个独立合同审查/修改案件`
        : '没有需要清理的独立合同审查案件');
    } catch (error) {
      onNotify(`检查失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const cleanup = async () => {
    if (!candidates?.length) return;
    if (!window.confirm(
      `将把 ${candidates.length} 个“合同审查/修改”案件移出平台：\n` +
      '清理平台登记、材料索引、待办与开庭节点、办案会话；保留历史工作日志；\n' +
      '材料原件未删除、未移动；会在目录写入跨机排除标记（_案件元数据.json excluded + _并非案件项目.md），可在「已排除目录」中恢复登记；\n' +
      '若目录名带【民事】/【法顾】等案件类型标记，会去除该标记并重命名目录。继续？'
    )) return;
    setBusy('cleanup');
    try {
      if (candidates.some((item) => !item.impactDigest)) {
        onNotify('候选影响清单尚未刷新，请重新点击「检查当前登记」后再确认清理');
        return;
      }
      const response = await api.cleanupContractReviewCases({
        dryRun: false,
        confirmed: true,
        confirmations: candidates.map((item) => ({
          caseId: item.caseId,
          impactDigest: item.impactDigest!,
          confirmed: true as const
        }))
      });
      setResult(response);
      setCandidates(null);
      let refreshError = '';
      if (response.dismissed.length > 0) {
        try {
          await onCasesChanged?.();
        } catch (error) {
          refreshError = error instanceof Error ? error.message : String(error);
        }
      }
      onNotify(refreshError
        ? `已移出 ${response.dismissed.length} 个合同审查案件${response.failed.length ? `，失败 ${response.failed.length} 个` : ''}；但案件列表刷新失败（${refreshError}），请手动刷新核对，勿重复清理`
        : `已移出 ${response.dismissed.length} 个合同审查案件${response.failed.length ? `，失败 ${response.failed.length} 个` : ''}`);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'DISMISS_IMPACT_CHANGED' || code === 'DISMISS_CONFIRMATION_REQUIRED') {
        try {
          const fresh = await api.listContractReviewCandidates();
          setCandidates(fresh.items);
          setResult(null);
        } catch { /* 保留原错误提示，可手动重新检查 */ }
      }
      onNotify(`清理失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-stone-50 p-4 space-y-3 text-[11px] text-slate-600">
      <div>
        <h4 className="font-semibold text-slate-900 text-xs">合同审查子项清理</h4>
        <p className="mt-1 leading-5">
          合同审查/审核/审阅/修订/修改本身不是独立案件，通常属于常年法律顾问或某个项目下的子项。
          扫描规则已不会再把这类目录登记为独立案件；这里用于清理历史上已经单独登记的案件。
        </p>
        <p className="mt-1 text-amber-700">
          “移出平台”会清理登记、材料索引、待办与开庭节点、办案会话，保留历史工作日志；材料原件不删除、不移动，会在目录写入跨机排除标记（_案件元数据.json excluded + _并非案件项目.md），可在「已排除目录」中恢复登记。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void check()}>
          {busy === 'check' ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : <RefreshCw className="mr-1 inline h-3 w-3" />}
          检查当前登记
        </button>
        <button
          type="button"
          className="brand-primary px-3 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
          disabled={Boolean(busy) || !candidates?.length}
          onClick={() => void cleanup()}
        >
          {busy === 'cleanup' ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : <Trash2 className="mr-1 inline h-3 w-3" />}
          移出 {candidates?.length ? `${candidates.length} 个` : ''}
        </button>
        {candidates && !candidates.length && (
          <span className="flex items-center gap-1.5 text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" /> 没有需要清理的独立合同审查案件
          </span>
        )}
      </div>

      {candidates && candidates.length > 0 && (
        <div className="space-y-1 rounded-md border border-slate-200 bg-white p-3">
          <div className="font-medium text-slate-900">将移出 {candidates.length} 个：</div>
          {candidates.slice(0, 10).map((item) => (
            <div key={item.caseId} className="break-all text-slate-600">
              · {item.caseName} <span className="text-slate-400" title={item.willRename && item.newFolderName ? `将去除案件类型标记并改名为「${item.newFolderName}」` : undefined}>（{item.rootPath}）{item.willRename ? ' · 将去除案件类型标记并重命名' : ''}</span>
            </div>
          ))}
          {candidates.length > 10 && <div className="text-slate-500">另有 {candidates.length - 10} 个未展开。</div>}
        </div>
      )}

      {result && (
        <div className="space-y-1 rounded-md border border-slate-200 bg-white p-3">
          <div className="flex items-center gap-1.5 text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" /> 已移出 {result.dismissed.length} 个，失败 {result.failed.length} 个
          </div>
          {result.dismissed.map((item) => {
            const oldPath = item.originalRootPath || item.folderRename?.oldPath;
            const renamed = Boolean(item.folderRename?.renamed || (oldPath && oldPath !== item.rootPath));
            return (
              <div key={item.caseId} className="break-all text-slate-600">
                <div>· 已移出 {item.caseName} <span className="text-slate-400">（{item.rootPath}）</span></div>
                {renamed && <div className="text-amber-700">目录已去除案件类型标记并重命名：{oldPath} → {item.rootPath}</div>}
              </div>
            );
          })}
          {result.failed.slice(0, 5).map((item) => (
            <div key={item.caseId} className="flex items-start gap-1.5 text-rose-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-all">{item.caseName}：{item.error}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
