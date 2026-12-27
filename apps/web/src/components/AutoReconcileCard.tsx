import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, ScanSearch } from 'lucide-react';
import type { AutoReconcileChange, AutoReconcileStatus, CaseBusinessCategory, CaseWorkStatus } from '@litigation/shared';
import { api } from '../api';

interface AutoReconcileCardProps {
  onNotify: (message: string) => void;
  onCasesChanged?: () => unknown | Promise<unknown>;
}

const CATEGORY_LABELS: Record<CaseBusinessCategory, string> = {
  civil: '民事',
  criminal: '刑事',
  retainer: '常年顾问',
  non_litigation: '非诉专项',
  bankruptcy: '破产'
};

const WORK_STATUS_LABELS: Record<CaseWorkStatus, string> = {
  preparing: '准备立案',
  active: '在办',
  pending_archive: '结案待归档',
  archived: '已归档'
};

function formatTime(value: string | null): string {
  if (!value) return '尚未扫描';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatInterval(intervalMs: number): string {
  if (intervalMs >= 60_000 && intervalMs % 60_000 === 0) return `每 ${intervalMs / 60_000} 分钟`;
  return `每 ${Math.max(1, Math.round(intervalMs / 1000))} 秒`;
}

function describeChange(change: AutoReconcileChange): string {
  const parts: string[] = [];
  if (change.newPath) parts.push('已移动到新目录');
  if (change.newCategory && change.newCategory !== change.oldCategory) {
    parts.push(`归类→${CATEGORY_LABELS[change.newCategory]}`);
  }
  if (change.newStage && change.newStage !== change.oldStage) parts.push(`阶段→${change.newStage}`);
  if (change.newWorkStatus && change.newWorkStatus !== change.oldWorkStatus) {
    parts.push(`状态→${WORK_STATUS_LABELS[change.newWorkStatus]}`);
  }
  return parts.join(' · ') || '已同步';
}

export const AutoReconcileCard: React.FC<AutoReconcileCardProps> = ({ onNotify, onCasesChanged }) => {
  const [status, setStatus] = useState<AutoReconcileStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    let active = true;
    void api.getAutoReconcileStatus()
      .then((next) => { if (active) setStatus(next); })
      .catch(() => undefined)
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const runManualScan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const next = await api.runAutoReconcile();
      setStatus(next);
      await onCasesChanged?.();
      const changed = next.lastRunChangeCount || 0;
      const pending = next.pendingReview.length;
      const suffix = pending > 0 ? `，${pending} 条待人工核对` : '';
      onNotify(changed > 0
        ? `手动扫描完成：已同步 ${changed} 条案卷变更${suffix}`
        : `手动扫描完成：未发现需要同步的变更${suffix}`);
    } catch (error) {
      onNotify(`手动扫描失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setScanning(false);
    }
  };

  const busy = scanning || Boolean(status?.running);

  return (
    <section className="rounded-lg border border-slate-200 bg-stone-50 p-4 space-y-3 text-[11px] text-slate-600">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="font-semibold text-slate-900 text-xs">案卷自动梳理</h4>
          <p className="mt-1 leading-5">
            自动检测已登记案卷的文件夹改名或移动，并按文件夹名称同步业务归类与办理阶段。
            自动扫描：{status ? formatInterval(status.intervalMs) : '每 60 分钟'}（服务启动后先执行一次，其余时间可手动扫描）。
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void runManualScan()}
          className="brand-primary flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanSearch className="h-3.5 w-3.5" />}
          {busy ? '扫描中…' : '手动扫描'}
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-1.5 text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />正在读取自动梳理状态…
        </div>
      ) : status ? (
        <>
          <div className="rounded-md border border-slate-200 bg-white px-3 py-2 space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
              <span>最近扫描：{formatTime(status.lastRunAt)}</span>
              <span>上次同步变更：{status.lastRunChangeCount} 条</span>
              <span>待人工核对：{status.pendingReview.length} 条</span>
            </div>
            {status.lastError && (
              <div className="flex items-start gap-1.5 text-rose-700">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-all">最近一次扫描失败：{status.lastError}</span>
              </div>
            )}
          </div>

          {status.pendingReview.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 space-y-1 text-amber-900">
              <div className="font-medium">待人工核对（不会自动修改登记）</div>
              {status.pendingReview.slice(0, 5).map((item) => (
                <div key={item.caseId} className="leading-5">
                  <div>{item.caseName}：{item.reason}</div>
                  <div className="font-mono text-[10px] text-amber-800/80 break-all">{item.rootPath}</div>
                </div>
              ))}
              {status.pendingReview.length > 5 && (
                <div className="text-amber-800">另有 {status.pendingReview.length - 5} 条待核对，请从案卷目录检查或服务端日志查看。</div>
              )}
            </div>
          )}

          {status.recentChanges.length > 0 && (
            <div className="rounded-md border border-slate-200 bg-white px-3 py-2 space-y-1">
              <div className="flex items-center gap-1.5 font-medium text-slate-700">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />最近自动/手动同步记录
              </div>
              {status.recentChanges.slice(0, 5).map((change, index) => (
                <div key={`${change.caseId}-${change.at}-${index}`} className="leading-5">
                  <span className="text-slate-800">{change.caseName}</span>
                  <span className="text-slate-500"> · {describeChange(change)} · {formatTime(change.at)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="text-slate-500">暂时无法读取自动梳理状态；可直接点击「手动扫描」重试。</div>
      )}
    </section>
  );
};
