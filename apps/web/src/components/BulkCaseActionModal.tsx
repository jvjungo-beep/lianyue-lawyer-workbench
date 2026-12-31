import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck, X, XCircle } from 'lucide-react';
import type { BulkDismissResult, CaseSummary } from '@litigation/shared';
import type { BulkUpdateCaseWorkStatusResult } from '../bulkCaseActions';
import { useModalDialog } from '../useModalDialog';

export type BulkCaseAction = 'dismiss' | 'close';
export type BulkCaseActionResult = BulkDismissResult | BulkUpdateCaseWorkStatusResult;

function isCloseResult(result: BulkCaseActionResult): result is BulkUpdateCaseWorkStatusResult {
  return 'updated' in result;
}

export const BulkCaseActionModal: React.FC<{
  open: boolean;
  action: BulkCaseAction | null;
  cases: CaseSummary[];
  onClose: () => void;
  onConfirm: (confirmedCaseIds?: string[]) => Promise<BulkCaseActionResult>;
  onCompleted?: (result: BulkCaseActionResult) => unknown | Promise<unknown>;
}> = ({ open, action, cases, onClose, onConfirm, onCompleted }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<BulkCaseActionResult | null>(null);
  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setError('');
    setResult(null);
  }, [open, action, cases.map((item) => item.id).join(',')]);

  const requestClose = () => { if (!busy) onClose(); };
  const dialogRef = useModalDialog(open && Boolean(action), requestClose, { busy });

  // 组件无条件挂载在首页案卷列表上：未打开时必须返回 null，否则全屏遮罩会盖死整个工作台。
  if (!open || !action) return null;
  const close = action === 'close';

  const confirm = async () => {
    if (busy) return;
    if (cases.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const nextResult = await onConfirm(close ? undefined : cases.map((item) => item.id));
      setResult(nextResult);
      await onCompleted?.(nextResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const resultRows = result && isCloseResult(result) ? [
    ...result.updated.map((item) => ({ ...item, state: 'updated' as const, message: '已标记结案，待另行归档' })),
    ...result.skipped.map((item) => ({ ...item, caseName: cases.find((c) => c.id === item.caseId)?.name || item.caseId, rootPath: '', state: 'skipped' as const, message: item.reason })),
    ...result.failed.map((item) => ({ ...item, caseName: item.caseName || cases.find((c) => c.id === item.caseId)?.name || item.caseId, rootPath: '', state: 'failed' as const, message: item.error }))
  ] : [];

  return (
    <div className="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="bulk-case-action-title" className="flex max-h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl outline-none">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
          <div>
            <h2 id="bulk-case-action-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              {close ? <CheckCircle2 className="h-4 w-4 text-[#a61e3c]" /> : <AlertTriangle className="h-4 w-4 text-[#a61e3c]" />}
              {close ? '确认结案处理' : '确认「这不是案件」并移出平台'}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">已选择 {cases.length} 个案件，请逐项核对</p>
          </div>
          <button type="button" aria-label="关闭批量操作" disabled={busy} onClick={requestClose} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700 disabled:opacity-50"><X className="h-4 w-4" /></button>
        </div>

        {!result ? (
          <>
            <div className="thin-scroll flex-1 overflow-y-auto px-4 py-4">
              <div className={`rounded-lg border p-3 text-xs leading-6 ${close ? 'border-slate-200 bg-slate-50' : 'border-[#e3bac4] bg-[#fdf5f7]'}`}>
                {close ? (
                  <>
                    <p className="font-medium text-slate-800">仅在案件文件夹的 case_profile.json 中标记「结案待归档」。</p>
                    <p className="text-slate-600">不写 SQLite、案件摘要或台账；不整理、合并或移动 PDF，不生成归档材料，也不提交律所。</p>
                    <p className="text-emerald-700">结案后仍可通过「结案待归档」筛选找到并打开；节点、日志、会话和全部案卷材料均保留。</p>
                  </>
                ) : (
                  <>
                    <p className="font-medium text-[#9f1e3a]">只删除平台登记与索引，案卷材料原件不删除、不移动。</p>
                    <p className="text-slate-700">将清理：平台登记、材料索引、待办/开庭节点、办案会话及台账索引条目。</p>
                    <p className="font-medium text-sky-700">办案日志保留为历史，并明确标识「原案件已移出平台」，不会随登记删除。</p>
                    <p className="font-medium text-emerald-700">会在案卷根目录写入可跨机同步的排除标记（_案件元数据.json excluded + _并非案件项目.md），另一台电脑扫描时自动跳过。</p>
                    <p className="text-slate-500">移出后目录进入排除清单；可在设置中恢复登记，或仅解除排除。</p>
                  </>
                )}
              </div>
              <div className="mt-3 space-y-1.5">
                {cases.map((item, index) => (
                  <div key={item.id} className="flex items-start gap-2 rounded-md border border-slate-200 px-3 py-2">
                    <span className="mt-0.5 w-5 shrink-0 text-right text-[10px] text-slate-400">{index + 1}.</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-slate-800">{item.name}</div>
                      <div className="mt-0.5 break-all font-mono text-[10px] leading-4 text-slate-400">{item.rootPath}</div>
                    </div>
                  </div>
                ))}
              </div>
              {error && <p role="alert" className="mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">操作失败：{error}。可关闭后重新打开重试，已选案件仍保留。</p>}
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-100 px-4 py-3">
              <button type="button" disabled={busy} onClick={onClose} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-600 cursor-pointer disabled:opacity-50">取消</button>
              <button type="button" disabled={busy || cases.length === 0} onClick={() => void confirm()} className="flex items-center gap-1.5 rounded-md bg-[#9f1e3a] px-3 py-2 text-xs font-medium text-white cursor-pointer disabled:opacity-50">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {busy ? '正在处理…' : close ? `确认结案 ${cases.length} 个案件` : `确认移出 ${cases.length} 个案件`}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="thin-scroll flex-1 overflow-y-auto px-4 py-4">
              <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs leading-6 text-emerald-800">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                {isCloseResult(result) ? (
                  <div>
                    <p className="font-medium">处理完成：成功 {result.updated.length}，跳过 {result.skipped.length}，失败 {result.failed.length}</p>
                    <p>物理目录未移动；失败项保留原状态，可重新勾选后重试。</p>
                  </div>
                ) : (
                  <div>
                    <p className="font-medium">已移出 {result.dismissed.length} 个案件，跳过 {result.skipped.length} 个</p>
                    <p>材料原件未删除、未移动。已写入跨机排除标记（_案件元数据.json excluded + _并非案件项目.md），可在设置中恢复登记；跨机同步需由坚果云自行完成。</p>
                  </div>
                )}
              </div>

              {isCloseResult(result) ? (
                <div className="mt-3 space-y-1.5">
                  {resultRows.map((row) => (
                    <div key={`${row.state}-${row.caseId}`} className="flex items-start gap-2 rounded-md border border-slate-200 px-3 py-2">
                      {row.state === 'updated' ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /> : row.state === 'failed' ? <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />}
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-slate-800">{row.caseName}</div>
                        <div className={`mt-0.5 text-[11px] ${row.state === 'failed' ? 'text-rose-600' : 'text-slate-500'}`}>{row.message}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-3 space-y-1.5">
                  {result.dismissed.map((item) => {
                    const originalRoot = cases.find((c) => c.id === item.caseId)?.rootPath;
                    const renamed = originalRoot && originalRoot !== item.rootPath;
                    return <div key={item.caseId} className="rounded border border-slate-200 px-3 py-2 text-xs text-slate-700">
                      <div>已移出 · {item.caseName}（清理 {item.documentCount} 份材料索引）· 已写入跨机排除标记</div>
                      {renamed && <div className="mt-0.5 break-all font-mono text-[10px] text-amber-700">目录已去除「结案」标记并重命名：{originalRoot} → {item.rootPath}</div>}
                    </div>;
                  })}
                  {result.skipped.map((item) => <div key={item.caseId} className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">已跳过 · {cases.find((c) => c.id === item.caseId)?.name || item.caseId}：{item.reason}</div>)}
                </div>
              )}
            </div>
            <div className="flex shrink-0 justify-end border-t border-slate-100 px-4 py-3">
              <button type="button" onClick={onClose} className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs text-slate-600 cursor-pointer">完成</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
