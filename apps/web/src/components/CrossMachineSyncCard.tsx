import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Upload } from 'lucide-react';
import type { PortableMetadataExportResult, PortableMetadataRebuildResult } from '@litigation/shared';
import { api } from '../api';

interface CrossMachineSyncCardProps {
  onNotify: (message: string) => void;
  onCasesChanged?: () => unknown | Promise<unknown>;
}

function issueText(issue: { caseId?: string; rootPath?: string; message: string }): string {
  return [issue.caseId, issue.rootPath, issue.message].filter(Boolean).join('｜');
}

export const CrossMachineSyncCard: React.FC<CrossMachineSyncCardProps> = ({ onNotify, onCasesChanged }) => {
  const [busy, setBusy] = useState<'export-check' | 'export' | 'rebuild-check' | 'rebuild' | null>(null);
  const [exportResult, setExportResult] = useState<PortableMetadataExportResult | null>(null);
  const [rebuildResult, setRebuildResult] = useState<PortableMetadataRebuildResult | null>(null);

  const runExport = async (dryRun: boolean) => {
    if (!dryRun && !window.confirm(
      '将向本机每份案卷根目录写入/更新 _案件元数据.json（不动、不删任何既有案卷文件）。继续？'
    )) return;
    setBusy(dryRun ? 'export-check' : 'export');
    try {
      const result = await api.exportCaseMetadata({ dryRun });
      setExportResult(result);
      onNotify(dryRun
        ? `检查完成：可写入 ${result.written} 个案卷，跳过 ${result.skippedNewer} 个较新元数据`
        : `已导出 ${result.written} 个案卷元数据`);
    } catch (error) {
      onNotify(`导出元数据失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const runRebuild = async (dryRun: boolean) => {
    if (!dryRun && !window.confirm(
      '将从案卷内 _案件元数据.json 绑定/重建本机索引；只读元数据，不移动、不删除案卷文件。继续？'
    )) return;
    setBusy(dryRun ? 'rebuild-check' : 'rebuild');
    try {
      const result = await api.rebuildCaseMetadata({ dryRun });
      setRebuildResult(result);
      const changed = result.created + result.bound + result.pathUpdated > 0;
      let refreshNote = '';
      if (!dryRun && changed) {
        try {
          await onCasesChanged?.();
        } catch (error) {
          refreshNote = `；但案件列表刷新失败：${error instanceof Error ? error.message : String(error)}，请稍后手动刷新核对`;
        }
      }
      onNotify(dryRun
        ? `检查完成：发现 ${result.metadataFiles} 份元数据，预计新建 ${result.created}、重定位 ${result.pathUpdated}`
        : `重建完成：新建 ${result.created}、绑定 ${result.bound}、重定位 ${result.pathUpdated}${refreshNote}`);
    } catch (error) {
      onNotify(`重建索引失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const exportIssues = exportResult ? [...exportResult.conflicts, ...exportResult.errors] : [];
  const rebuildIssues = rebuildResult ? [...rebuildResult.conflicts, ...rebuildResult.errors] : [];

  return (
    <section className="rounded-lg border border-slate-200 bg-stone-50 p-4 space-y-3 text-[11px] text-slate-600">
      <div>
        <h4 className="font-semibold text-slate-900 text-xs">跨机同步（坚果云）</h4>
        <p className="mt-1 leading-5">
          只同步每份案卷根目录的 <span className="font-mono text-slate-800">_案件元数据.json</span>；
          数据库、索引、扫描状态、模型密钥都不会同步。两台电脑各自从案卷重建本机索引。
        </p>
        <p className="mt-1 text-amber-700">
          本机存储根不要指向坚果云同步目录；只让案卷文件夹进入坚果云。
        </p>
      </div>

      <div className="rounded-md border border-slate-200 bg-white p-3 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="font-medium text-slate-900">第一步：导出元数据到案卷</div>
            <div className="text-slate-500 mt-0.5">在资料最全的主力电脑执行；只写 `_案件元数据.json`。</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" className="btn-secondary px-3 py-1.5 text-xs cursor-pointer" disabled={Boolean(busy)}
              onClick={() => void runExport(true)}>
              {busy === 'export-check' ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : null}
              检查
            </button>
            <button type="button" className="brand-primary px-3 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50" disabled={Boolean(busy)}
              onClick={() => void runExport(false)}>
              {busy === 'export' ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : <Upload className="mr-1 inline h-3 w-3" />}
              导出
            </button>
          </div>
        </div>
        {exportResult && (
          <div className="space-y-1 border-t border-slate-100 pt-2">
            <div className="flex items-center gap-1.5 text-slate-700">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              检查 {exportResult.checked} 个；{exportResult.dryRun ? '将写入' : '已写入'} {exportResult.written} 个；
              较新跳过 {exportResult.skippedNewer}；目录缺失 {exportResult.skippedMissing}
            </div>
            {exportResult.missing.slice(0, 5).map((issue, index) => (
              <div key={`${issue.caseId || issue.rootPath || 'missing'}-${index}`} className="flex items-start gap-1.5 text-amber-700">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-all">未找到：{issueText(issue)}</span>
              </div>
            ))}
            {exportResult.missing.length > 5 && (
              <div className="text-slate-500">另有 {exportResult.missing.length - 5} 个案卷目录当前不可访问。</div>
            )}
            {exportIssues.slice(0, 5).map((issue, index) => (
              <div key={`${issue.caseId || issue.rootPath || 'issue'}-${index}`} className="flex items-start gap-1.5 text-rose-700">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-all">{issueText(issue)}</span>
              </div>
            ))}
            {exportIssues.length > 5 && <div className="text-slate-500">另有 {exportIssues.length - 5} 条问题，请查看服务端日志。</div>}
          </div>
        )}
      </div>

      <div className="rounded-md border border-slate-200 bg-white p-3 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="font-medium text-slate-900">第二步：从案卷重建本机索引</div>
            <div className="text-slate-500 mt-0.5">
              在另一台电脑执行；自动识别坚果云全部同步目录（无需逐个添加），只读元数据，不走 AI 分类。
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" className="btn-secondary px-3 py-1.5 text-xs cursor-pointer" disabled={Boolean(busy)}
              onClick={() => void runRebuild(true)}>
              {busy === 'rebuild-check' ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : null}
              检查
            </button>
            <button type="button" className="brand-primary px-3 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50" disabled={Boolean(busy)}
              onClick={() => void runRebuild(false)}>
              {busy === 'rebuild' ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : <RefreshCw className="mr-1 inline h-3 w-3" />}
              重建
            </button>
          </div>
        </div>
        {rebuildResult && (
          <div className="space-y-1 border-t border-slate-100 pt-2">
            <div className="flex items-center gap-1.5 text-slate-700">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              检查 {rebuildResult.casesChecked} 个已登记案件、{rebuildResult.metadataFiles} 份元数据；
              {rebuildResult.dryRun ? '预计' : '已'}新建 {rebuildResult.created}、绑定 {rebuildResult.bound}、重定位 {rebuildResult.pathUpdated}；
              使用 {rebuildResult.roots.length} 个根目录
            </div>
            {rebuildResult.roots.length === 0 && (
              <div className="text-amber-700">未识别到可用根目录：本次只处理已登记案件；请确认坚果云客户端已登录，或在「新增检查」里手动添加监控根。</div>
            )}
            {rebuildIssues.slice(0, 5).map((issue, index) => (
              <div key={`${issue.caseId || issue.rootPath || 'issue'}-${index}`} className="flex items-start gap-1.5 text-rose-700">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-all">{issueText(issue)}</span>
              </div>
            ))}
            {rebuildIssues.length > 5 && <div className="text-slate-500">另有 {rebuildIssues.length - 5} 条问题，请查看服务端日志。</div>}
          </div>
        )}
      </div>
    </section>
  );
};
