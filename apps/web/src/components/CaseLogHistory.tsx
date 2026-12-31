import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useModalDialog } from '../useModalDialog';
import { AlertTriangle, Check, History, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import type {
  CaseLogEntry,
  CaseLogRevisionConflict,
  CaseLogVersion,
  CollabScope,
  LogRestorePreview
} from '@litigation/shared';
import { api, ApiError } from '../api';
import type { ThreeWayComparison } from '../logPersonalV2';
import {
  diffCaseLogVersions,
  isCommittedOperation,
  newestLogVersion,
  newLogOperationId,
  readRevisionConflict,
  verifiedBackupIdForCase
} from '../caseLogRecovery';

function textError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function uncertain(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

function VersionText({ version }: { version: { date: string; content: string; revision: number; deleted?: boolean } }) {
  return <div className="min-w-0 rounded border border-slate-200 bg-white p-2.5">
    <p className="mb-1 text-[11px] font-medium text-slate-500">第 {version.revision} 版 · {version.date}{version.deleted ? ' · 删除标记' : ''}</p>
    <p className="max-h-56 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 text-slate-800">{version.deleted ? '（该版为删除标记，历史正文仍保留）' : version.content}</p>
  </div>;
}

interface CaseLogHistoryProps {
  caseId: string;
  log: CaseLogEntry | { id: string; date?: string; caseName?: string; revision?: number; portableCaseId?: string };
  scope: CollabScope;
  deletedVersion?: CaseLogVersion;
  onClose: () => void;
  onRestored: () => void | Promise<void>;
  onNotify?: (message: string) => void;
  /** V2 个人空间三方对照：只展示打开时/本机稿/当前版，不自动合并。 */
  threeWay?: ThreeWayComparison | null;
  onThreeWayApply?: (choice: { date: 'opened' | 'local' | 'current'; content: 'opened' | 'local' | 'current' }) => void;
}

export function CaseLogHistory({ caseId, log, scope, deletedVersion, onClose, onRestored, onNotify, threeWay, onThreeWayApply }: CaseLogHistoryProps) {
  const [versions, setVersions] = useState<CaseLogVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sourceRevision, setSourceRevision] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<LogRestorePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pendingOperationId, setPendingOperationId] = useState('');
  const dialogRef = useModalDialog<HTMLElement>(true, onClose, { busy: restoring || Boolean(pendingOperationId) || previewing });
  const [completed, setCompleted] = useState<{ revision?: number; operationId: string } | null>(null);
  const operationId = useRef('');
  const confirmationId = useRef('');
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.listCaseLogVersions(caseId, log.id, scope);
      if (seq !== loadSeq.current) return;
      const sorted = [...result.versions].sort((a, b) => b.revision - a.revision);
      setVersions(sorted);
      if (deletedVersion) {
        const source = sorted.find((item) => !item.deleted);
        if (source) setSourceRevision(source.revision);
      }
    } catch (err) {
      if (seq === loadSeq.current) setError(`版本历史读取失败：${textError(err)}`);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [caseId, log.id, scope, deletedVersion]);

  useEffect(() => {
    operationId.current = '';
    confirmationId.current = '';
    setSourceRevision(null);
    setReason('');
    setPreview(null);
    setCompleted(null);
    setPendingOperationId('');
    void load();
    return () => { loadSeq.current += 1; };
  }, [load]);

  function chooseSource(revision: number) {
    if (restoring || pendingOperationId) return;
    operationId.current = newLogOperationId('restore');
    confirmationId.current = '';
    setSourceRevision(revision);
    setReason('');
    setPreview(null);
    setCompleted(null);
    setError('');
  }

  async function makePreview() {
    if (!sourceRevision || previewing || restoring) return;
    const latest = deletedVersion || newestLogVersion(versions);
    if (!latest) {
      setError('无法确认界面所见的当前版本，请重新读取历史。');
      return;
    }
    setPreviewing(true);
    setError('');
    setCompleted(null);
    if (!operationId.current) operationId.current = newLogOperationId('restore');
    try {
      const result = await api.createLogRestorePreview(caseId, log.id, {
        sourceRevision,
        expectedRevision: latest.revision,
        scope,
        ...(verifiedBackupIdForCase(caseId, log.portableCaseId || deletedVersion?.caseId || undefined) ? { backupId: verifiedBackupIdForCase(caseId, log.portableCaseId || deletedVersion?.caseId || undefined)! } : {})
      });
      setPreview(result.preview);
    } catch (err) {
      const conflict = readRevisionConflict(err) as CaseLogRevisionConflict | null;
      setError(conflict ? '该条已被修改，请重新读取历史并核对；拟恢复内容仍保留在本页面。' : `回退预览失败：${textError(err)}`);
    } finally {
      setPreviewing(false);
    }
  }

  async function finishCommitted(operation: string, revision?: number) {
    setCompleted({ operationId: operation, revision });
    setPendingOperationId('');
    await onRestored();
    await load();
    onNotify?.(scope === 'team' ? '中央回执已确认，回退新版本已同步' : '回退已保存为新版本（仅本机）');
  }

  async function checkPending() {
    if (!pendingOperationId || restoring) return;
    setRestoring(true);
    setError('');
    try {
      const result = await api.getCollabOperation(pendingOperationId);
      if (isCommittedOperation(result)) {
        const receipt = 'receipt' in result ? result.receipt : undefined;
        await finishCommitted(pendingOperationId, receipt?.revision);
      } else {
        if (result.state === 'not_found') setPendingOperationId('');
        setError(result.state === 'not_found'
          ? '权威回查未找到原恢复；可核对预览后以同一操作号和同一确认重试。'
          : `原操作尚未确认（${result.state || 'unknown'}）；不会自动重发或生成第二条恢复。`);
      }
    } catch (err) {
      setError(`回查失败：${textError(err)}；恢复结果仍待核实。`);
    } finally {
      setRestoring(false);
    }
  }

  async function restore() {
    if (!preview || restoring || pendingOperationId || !reason.trim()) return;
    const operation = operationId.current || (operationId.current = newLogOperationId('restore'));
    setRestoring(true);
    setError('');
    try {
      let confirmation: string | undefined = confirmationId.current || undefined;
      if (preview.requiresDeletedConfirmation && !confirmation) {
        // 点击此按钮就是已看过删除版、来源版与影响后的实际二次确认。
        const confirmed = await api.createCollabConfirmation({
          previewId: preview.previewId,
          operationId: operation,
          reason,
          userConfirmed: true
        });
        confirmation = confirmed.confirmation.confirmationId;
        confirmationId.current = confirmation;
      }
      const result = await api.restoreCaseLog(caseId, log.id, {
        previewId: preview.previewId,
        operationId: operation,
        sourceRevision: preview.sourceRevision,
        expectedRevision: preview.expectedRevision,
        reason,
        ...(confirmation ? { confirmationId: confirmation } : {})
      });
      if (result.state === 'committed') await finishCommitted(operation, result.revision);
      else {
        setPendingOperationId(operation);
        setError('恢复结果待核实，已保留原操作号、预览和原因。');
      }
    } catch (err) {
      if (readRevisionConflict(err)) {
        setError('该条已被修改，请重新核对。当前预览不会自动套用最新版，也不会强制覆盖。');
      } else if (uncertain(err)) {
        setPendingOperationId(operation);
        try {
          const queried = await api.getCollabOperation(operation);
          if (isCommittedOperation(queried)) {
            const receipt = 'receipt' in queried ? queried.receipt : undefined;
            await finishCommitted(operation, receipt?.revision);
          } else {
            setError(`恢复结果待核实（${queried.state || 'unknown'}），原稿与原因已保留。`);
          }
        } catch {
          setError(`恢复结果待核实：${textError(err)}；请先回查原操作，不要重新发起。`);
        }
      } else {
        setError(`恢复失败：${textError(err)}；来源、当前版本和原因仍保留。`);
      }
    } finally {
      setRestoring(false);
    }
  }

  const selectedSource = versions.find((item) => item.revision === sourceRevision);
  const latest = deletedVersion || newestLogVersion(versions);

  return <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="日志版本历史" className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/35 p-5 outline-none">
    <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-[#f8fafc] shadow-2xl">
      <header className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
        <div><h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><History className="h-4 w-4 text-[#a61e3c]" />版本历史</h3><p className="mt-0.5 text-[11px] text-slate-500">{log.caseName || '本案'} · 日志 {log.id} · {scope === 'team' ? '团队中央版本' : '仅本机'}</p></div>
        <button type="button" aria-label="关闭版本历史" onClick={onClose} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 cursor-pointer"><X className="h-4 w-4" /></button>
      </header>
      {threeWay && (
        <div className="mx-4 mt-3 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 space-y-1" data-testid="three-way-compare">
          <p className="font-medium">三方对照：打开时 v{threeWay.openedRevision} / 本机稿 / 当前版 v{threeWay.currentRevision}{threeWay.deleted ? '（已删除，不能静默复活）' : ''}</p>
          <p>建议仅供参考，系统不会自动合并；需逐字段选择后以当前版为基线另存新版本。</p>
          {onThreeWayApply && !threeWay.deleted && (
            <div className="flex gap-2">
              <button type="button" onClick={() => onThreeWayApply({ date: 'current', content: 'local' })} className="btn-secondary px-2 py-0.5 cursor-pointer">保留当前日期 + 本机正文</button>
              <button type="button" onClick={() => onThreeWayApply({ date: 'opened', content: 'local' })} className="btn-secondary px-2 py-0.5 cursor-pointer">保留打开日期 + 本机正文</button>
            </div>
          )}
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-[300px_1fr] gap-3 overflow-hidden p-4">
        <div className="min-h-0 space-y-2 overflow-y-auto pr-1 thin-scroll">
          {loading && <p className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-3.5 w-3.5 animate-spin" />正在读取逐版记录…</p>}
          {!loading && versions.length === 0 && <p className="rounded border border-dashed border-slate-300 bg-white p-4 text-center text-xs text-slate-400">暂无已建立的历史版本；不会推造迁移前历史。</p>}
          {versions.map((version, index) => {
            const older = versions[index + 1];
            const diff = diffCaseLogVersions(version, older);
            return <details key={`${version.logId}-${version.revision}`} className={`rounded-lg border bg-white p-2.5 ${sourceRevision === version.revision ? 'border-[#b42343]' : 'border-slate-200'}`}>
              <summary className="cursor-pointer text-xs">
                <span className="font-medium text-slate-800">第 {version.revision} 版</span>{version.deleted ? ' · 已删除' : ''}
                <span className="ml-1 text-[10px] text-slate-400">+{diff.addedCount} / -{diff.removedCount}</span>
              </summary>
              <div className="mt-2 space-y-1 text-[11px] text-slate-500">
                <p>{version.createdAt ? new Date(version.createdAt).toLocaleString('zh-CN') : '时间未知'} · {version.authorName || version.actorMemberUuid || version.authorId || '操作者未知'}</p>
                <p>日期：{version.date} · 操作号：<span className="break-all font-mono">{version.operationId}</span></p>
                {version.reason && <p>原因：{version.reason}</p>}
                <div className="max-h-36 space-y-0.5 overflow-auto rounded bg-slate-50 p-1.5 font-mono text-[10px]">
                  {diff.lines.map((line, lineIndex) => <p key={lineIndex} className={`whitespace-pre-wrap break-words ${line.kind === 'added' ? 'bg-emerald-50 text-emerald-800' : line.kind === 'removed' ? 'bg-rose-50 text-rose-800 line-through' : 'text-slate-500'}`}>{line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}{line.text}</p>)}
                  {diff.truncated && <p className="text-amber-700">差异较长，仅显示前一部分；完整原文见右侧对照。</p>}
                </div>
                {!version.deleted && <button type="button" disabled={restoring || Boolean(pendingOperationId)} onClick={() => chooseSource(version.revision)} className="btn-secondary mt-1 flex items-center gap-1 px-2 py-1 text-[11px] cursor-pointer disabled:opacity-40"><RotateCcw className="h-3 w-3" />选择此版回退</button>}
              </div>
            </details>;
          })}
        </div>
        <div className="min-h-0 space-y-3 overflow-y-auto thin-scroll">
          {error && <p role="alert" className="rounded border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-700">{error}</p>}
          {completed && <p role="status" className="rounded border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{scope === 'team' ? '已同步' : '仅本机 · 已保存'} · 操作 {completed.operationId}{completed.revision ? ` · 新版 ${completed.revision}` : ''}</p>}
          {pendingOperationId && <div role="status" className="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><p>结果待核实 · 原操作号 <span className="font-mono">{pendingOperationId}</span></p><button type="button" disabled={restoring} onClick={() => void checkPending()} className="btn-secondary mt-2 px-2.5 py-1 cursor-pointer">回查原操作</button></div>}
          {!selectedSource && !preview && <div className="rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-400">从左侧选择一个非删除版本，先生成只读回退预览。不会整案覆盖，也不会改动待办。</div>}
          {selectedSource && !preview && <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3">
            <h4 className="text-xs font-semibold text-slate-800">回退来源：第 {selectedSource.revision} 版</h4>
            <div className="grid grid-cols-2 gap-2"><VersionText version={selectedSource} />{latest && <VersionText version={latest} />}</div>
            <label className="block text-xs font-medium text-slate-700">回退原因（必填）<textarea aria-label="回退原因" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} className="field-control mt-1 w-full px-2.5 py-2 text-xs font-normal" placeholder="说明为何取回这一版；原因将写入新版本历史" /></label>
            <button type="button" disabled={previewing || !reason.trim() || !latest} onClick={() => void makePreview()} className="brand-primary px-3 py-1.5 text-xs text-white cursor-pointer disabled:opacity-40">{previewing ? '正在比较…' : '生成回退预览'}</button>
          </div>}
          {preview && <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
            <h4 className="text-xs font-semibold text-amber-900">核对回退影响</h4>
            <p className="text-[11px] leading-5 text-amber-900">将从第 {preview.sourceRevision} 版取回日期与正文，保留第 {preview.expectedRevision} 版并追加一个新版本。改变字段：{preview.changedFields.map((field) => field === 'date' ? '日期' : field === 'content' ? '正文' : '删除状态').join('、')}。预览有效至 {new Date(preview.expiresAt).toLocaleString('zh-CN')}。</p>
            <div className="grid grid-cols-2 gap-2"><VersionText version={preview.source} /><VersionText version={preview.current} /></div>
            <p className="whitespace-pre-wrap text-xs text-slate-700"><strong>原因：</strong>{reason}</p>
            {preview.requiresDeletedConfirmation && <p className="flex items-start gap-2 rounded border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />这是已删恢复。确认后会以同一日志 ID 追加新版，历史删除标记仍保留，不重跑每日归口或重建待办。</p>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={restoring || Boolean(pendingOperationId)} onClick={() => { setPreview(null); operationId.current = ''; confirmationId.current = ''; }} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer">返回修改原因</button>
              <button type="button" disabled={restoring || Boolean(pendingOperationId) || Boolean(completed)} onClick={() => void restore()} className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-xs text-white cursor-pointer disabled:opacity-40">{restoring ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}{restoring ? '正在提交…' : preview.requiresDeletedConfirmation ? '二次确认并恢复' : '确认回退并追加新版'}</button>
            </div>
          </div>}
        </div>
      </div>
    </div>
  </section>;
}

interface DeletedCaseLogsProps {
  caseId: string;
  scope: CollabScope;
  onClose: () => void;
  onRestore: (version: CaseLogVersion) => void;
}

export function DeletedCaseLogs({ caseId, scope, onClose, onRestore }: DeletedCaseLogsProps) {
  const dialogRef = useModalDialog<HTMLElement>(true, onClose);
  const [logs, setLogs] = useState<CaseLogVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setLogs((await api.listDeletedCaseLogs(caseId, scope)).logs);
    } catch (err) {
      setError(`已删除日志读取失败：${textError(err)}`);
    } finally {
      setLoading(false);
    }
  }, [caseId, scope]);
  useEffect(() => { void load(); }, [load]);
  return <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="已删除日志" className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-900/35 p-5 outline-none">
    <div className="flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
      <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3"><div><h3 className="flex items-center gap-2 text-sm font-semibold"><Trash2 className="h-4 w-4 text-rose-700" />已删除</h3><p className="text-[11px] text-slate-500">删除标记不会抹除历史；恢复前必须逐条核对并二次确认。</p></div><button type="button" aria-label="关闭已删除日志" onClick={onClose} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 cursor-pointer"><X className="h-4 w-4" /></button></header>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4 thin-scroll">
        {loading && <p className="text-xs text-slate-500"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />正在读取…</p>}
        {!loading && !error && logs.length === 0 && <p className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-xs text-slate-400">本案暂无已删除日志。空列表也可随时从此入口核对。</p>}
        {logs.map((version) => <article key={`${version.logId}-${version.revision}`} className="rounded-lg border border-slate-200 p-3 text-xs">
          <div className="flex items-center justify-between gap-3"><div><strong>{version.caseName || '本案'} · 删除版 {version.revision}</strong><p className="mt-1 text-[11px] text-slate-500">删除人：{version.authorName || version.actorMemberUuid || version.authorId || '未知'} · {new Date(version.createdAt).toLocaleString('zh-CN')}</p></div><button type="button" onClick={() => onRestore(version)} className="btn-secondary flex shrink-0 items-center gap-1 px-2.5 py-1 cursor-pointer"><RotateCcw className="h-3 w-3" />核对并恢复</button></div>
          <p className="mt-2 text-[11px] text-slate-500">日志 ID：<span className="font-mono">{version.logId}</span> · 删除版日期：{version.date}</p>
        </article>)}
      </div>
      {error && <p role="alert" className="border-t border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">{error} <button type="button" onClick={() => void load()} className="underline cursor-pointer">重试</button></p>}
    </div>
  </section>;
}
