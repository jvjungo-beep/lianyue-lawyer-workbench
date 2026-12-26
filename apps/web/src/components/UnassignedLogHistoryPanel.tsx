import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { CaseLogEntry, CaseLogVersion, LogRestorePreview } from '@litigation/shared';
import { api } from '../api';

interface UnassignedLogHistoryPanelProps {
  open: boolean;
  initialLogId?: string | null;
  draftText: string;
  onClose: () => void;
  onCopyToDraft: (content: string) => void;
  onChanged: () => void | Promise<void>;
}

function fmtTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

/** R10c：未委托日志历史/已删/整条回退。复制只进草稿；回退固定预览、版本、理由、原号与一次性确认。 */
export const UnassignedLogHistoryPanel: React.FC<UnassignedLogHistoryPanelProps> = ({
  open, initialLogId, draftText, onClose, onCopyToDraft, onChanged
}) => {
  const [logs, setLogs] = useState<CaseLogEntry[]>([]);
  const [deleted, setDeleted] = useState<CaseLogVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [versions, setVersions] = useState<CaseLogVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [backupId, setBackupId] = useState('');
  const [preview, setPreview] = useState<LogRestorePreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [operationId, setOperationId] = useState('');
  const [confirmationId, setConfirmationId] = useState('');
  const [restoreResult, setRestoreResult] = useState<{ state: string; revision?: number; message?: string } | null>(null);
  const activeRef = useRef(true);

  const loadLists = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [active, gone] = await Promise.all([
        api.listUnassignedCaseLogs(),
        api.listUnassignedDeletedLogs()
      ]);
      if (!activeRef.current) return;
      setLogs(active.logs);
      setDeleted(gone.logs);
      setOffline(false);
    } catch (err) {
      if (!activeRef.current) return;
      setOffline(true);
      setError(`版本待核实（离线或读取失败）：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (activeRef.current) setLoading(false);
    }
  }, []);

  const loadVersions = useCallback(async (logId: string) => {
    setVersionsLoading(true);
    setError('');
    try {
      const result = await api.listUnassignedLogVersions([logId]);
      if (!activeRef.current) return;
      setVersions(result.items.find((item) => item.logId === logId)?.versions || []);
      setOffline(false);
    } catch (err) {
      if (!activeRef.current) return;
      setOffline(true);
      setError(`版本待核实（离线或读取失败）：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (activeRef.current) setVersionsLoading(false);
    }
  }, []);

  useEffect(() => {
    activeRef.current = true;
    return () => { activeRef.current = false; };
  }, []);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setReason('');
    setOperationId('');
    setConfirmationId('');
    setRestoreResult(null);
    setSelectedLogId(null);
    setVersions([]);
    setMessage('');
    setError('');
    void loadLists();
  }, [open, loadLists]);

  useEffect(() => {
    if (!open || !initialLogId) return;
    setSelectedLogId(initialLogId);
    setPreview(null);
    void loadVersions(initialLogId);
  }, [open, initialLogId, loadVersions]);

  const selectLog = (logId: string) => {
    setSelectedLogId(logId);
    setPreview(null);
    setReason('');
    setOperationId('');
    setConfirmationId('');
    setRestoreResult(null);
    void loadVersions(logId);
  };

  const establishBaseline = async () => {
    if (!selectedLogId || baselineBusy) return;
    setBaselineBusy(true);
    setError('');
    try {
      const result = await api.establishUnassignedLogBaseline(selectedLogId);
      setVersions(result.versions);
      setMessage('已仅按当前可证明内容建立当前版基线；不推造此前历史。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBaselineBusy(false);
    }
  };

  const latestRevision = versions.length ? Math.max(...versions.map((item) => item.revision)) : 0;
  const currentVersion = versions.find((item) => item.revision === latestRevision);

  const createPreview = async (source: CaseLogVersion) => {
    if (!selectedLogId || previewBusy || offline) return;
    if (source.deleted) {
      setError('删除标记不能作为回退来源，请选择之前的有效版本');
      return;
    }
    if (!currentVersion) return;
    setPreviewBusy(true);
    setError('');
    setRestoreResult(null);
    try {
      const result = await api.createUnassignedRestorePreview(selectedLogId, {
        sourceRevision: source.revision,
        expectedRevision: currentVersion.revision,
        ...(backupId.trim() ? { backupId: backupId.trim() } : {})
      });
      setPreview(result.preview);
      setOperationId(crypto.randomUUID());
      setConfirmationId('');
      setReason('');
      setMessage('已固定回退预览；确认前不会改动正式版本。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewBusy(false);
    }
  };

  const confirmAndRestore = async () => {
    if (!preview || !selectedLogId || restoreBusy) return;
    if (!reason.trim()) {
      setError('请填写回退理由');
      return;
    }
    if (!operationId) {
      setError('缺少固定操作号，请重新生成预览');
      return;
    }
    setRestoreBusy(true);
    setError('');
    try {
      let confirmation = confirmationId;
      if (!confirmation) {
        const confirmed = await api.confirmUnassignedRestore({
          previewId: preview.previewId,
          operationId,
          reason: reason.trim(),
          userConfirmed: true
        });
        confirmation = confirmed.confirmation.confirmationId;
        setConfirmationId(confirmation);
      }
      const result = await api.restoreUnassignedLog(selectedLogId, {
        previewId: preview.previewId,
        operationId,
        sourceRevision: preview.sourceRevision,
        expectedRevision: preview.expectedRevision,
        reason: reason.trim(),
        confirmationId: confirmation
      });
      setRestoreResult({ state: result.state, revision: result.revision });
      setMessage(`已追加回退版本${result.revision ? ` v${result.revision}` : ''}；原历史保留。`);
      setPreview(null);
      await loadLists();
      await loadVersions(selectedLogId);
      await Promise.resolve(onChanged());
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setError(`回退未确认成功，结果待核实（${detail}）；请核对原操作，不要重复生成新预览或新操作号。`);
      setRestoreResult({ state: 'unknown', message: detail });
    } finally {
      setRestoreBusy(false);
    }
  };

  if (!open) return null;
  return (
    <section className="mt-3 rounded-lg border border-[#e6c5ce] bg-[#fff9fb] p-3 text-xs" aria-label="未委托日志历史与已删">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-[#9f1e3a]">未委托日志历史／已删（本机私有）</h3>
          <p className="mt-0.5 text-[11px] text-slate-500">只针对无案记录；不会访问或改动任何案件日志。复制内容只进入当前草稿，不等于回退。</p>
        </div>
        <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-white cursor-pointer" aria-label="关闭未委托日志历史">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {offline && <div role="alert" className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">版本待核实（离线）：只读状态不可信，已停止预览与回退写入。</div>}
      {error && <div role="alert" className="mt-2 rounded border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-800">{error}</div>}
      {message && <div role="status" className="mt-2 text-[11px] text-slate-600">{message}</div>}

      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={loading} onClick={() => void loadLists()} className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] cursor-pointer disabled:opacity-50">刷新历史与已删</button>
      </div>

      <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
        <div className="rounded border border-slate-200 bg-white p-2">
          <div className="font-medium text-slate-700">未委托现有日志（{logs.length}）</div>
          {logs.length === 0 && <div className="mt-1 text-[11px] text-slate-400">{loading ? '读取中…' : '暂无未委托日志'}</div>}
          <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto thin-scroll">
            {logs.map((log) => (
              <li key={log.id} className="rounded border border-slate-100 p-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2 text-slate-500">
                  <span>{log.date} · {log.authorName || '未署名'} · 当前 v{log.revision ?? '?'}</span>
                  <span className="flex gap-1">
                    <button type="button" onClick={() => onCopyToDraft(log.content)} className="rounded border border-slate-200 px-1.5 cursor-pointer">复制到草稿</button>
                    <button type="button" onClick={() => selectLog(log.id)} className="rounded border border-[#d9a7b5] px-1.5 text-[#9f1e3a] cursor-pointer">历史／回退</button>
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{log.content}</p>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded border border-slate-200 bg-white p-2">
          <div className="font-medium text-slate-700">已删未委托日志（{deleted.length}）</div>
          {deleted.length === 0 && <div className="mt-1 text-[11px] text-slate-400">暂无已删记录</div>}
          <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto thin-scroll">
            {deleted.map((item) => (
              <li key={`${item.logId}:${item.revision}`} className="rounded border border-slate-100 p-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2 text-slate-500">
                  <span>{item.date} · v{item.revision}（删除标记）</span>
                  <button type="button" onClick={() => selectLog(item.logId)} className="rounded border border-[#d9a7b5] px-1.5 text-[#9f1e3a] cursor-pointer">找回已删</button>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{item.content}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {selectedLogId && (
        <div className="mt-3 rounded border border-slate-200 bg-white p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-slate-700">日志 {selectedLogId} · 版本与回退</div>
            <button type="button" onClick={() => { setSelectedLogId(null); setPreview(null); }} className="text-[11px] text-slate-500 hover:underline cursor-pointer">收起</button>
          </div>
          {versionsLoading && <div className="mt-1 text-[11px] text-slate-500">正在读取版本…</div>}
          {!versionsLoading && versions.length === 0 && !offline && (
            <div className="mt-1 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
              这条旧记录暂无版本基线。只可按当前已存在内容建立当前版基线，不推造此前历史。
              <button type="button" disabled={baselineBusy} onClick={() => void establishBaseline()} className="mt-1 ml-2 rounded border border-amber-300 bg-white px-2 py-0.5 cursor-pointer disabled:opacity-50">
                {baselineBusy ? '建立中…' : '建立当前版基线'}
              </button>
            </div>
          )}
          {versions.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {versions.map((version) => (
                <li key={version.revision} className={`rounded border p-2 text-[11px] ${version.revision === latestRevision ? 'border-sky-200 bg-sky-50/40' : 'border-slate-200'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500">
                    <span>
                      v{version.revision}{version.deleted ? '（删除标记）' : ''} · {version.date} · {fmtTime(version.createdAt)} · 来源：{version.actorMemberUuid || '本机'}
                      {version.operationId ? ` · 原号 ${version.operationId}` : ''}
                      {version.reason ? ` · 原因：${version.reason}` : ''}
                    </span>
                    <span className="flex gap-1">
                      <button type="button" onClick={() => onCopyToDraft(version.content)} className="rounded border border-slate-200 px-1.5 cursor-pointer">复制到草稿</button>
                      {!version.deleted && version.revision !== latestRevision && (
                        <button type="button" disabled={previewBusy || offline} onClick={() => void createPreview(version)} className="rounded border border-[#d9a7b5] px-1.5 text-[#9f1e3a] cursor-pointer disabled:opacity-50">预览整条回退</button>
                      )}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{version.content}</p>
                </li>
              ))}
            </ul>
          )}

          {versions.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
              <label className="flex items-center gap-1 text-slate-600">
                绑定已验备份包 ID（可选）
                <input value={backupId} onChange={(event) => setBackupId(event.target.value)} placeholder="留空表示不绑定备份来源" className="w-56 rounded border border-slate-300 px-2 py-1 text-xs" />
              </label>
              <span className="text-slate-400">预览会固定来源版、所见版、logId 与可选 backupId；失效须重新预览。</span>
            </div>
          )}

          {preview && (
            <div className="mt-2 rounded border border-amber-200 bg-amber-50/60 p-2 text-[11px]">
              <div className="font-medium text-amber-900">
                回退预览 · 来源 v{preview.sourceRevision} → 所见 v{preview.expectedRevision}
                {preview.currentDeleted ? '（已删恢复需一次性确认）' : ''}
              </div>
              <div className="mt-1 grid grid-cols-1 gap-2 md:grid-cols-3">
                <div className="rounded bg-white p-1.5">
                  <div className="text-slate-400">来源版本 v{preview.source.revision} · {preview.source.date}</div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{preview.source.content}</p>
                  <button type="button" onClick={() => onCopyToDraft(preview.source.content)} className="mt-1 rounded border border-slate-200 px-1.5 cursor-pointer">复制到草稿</button>
                </div>
                <div className="rounded bg-white p-1.5">
                  <div className="text-slate-400">当前正式版 v{preview.current.revision}{preview.current.deleted ? '（已删）' : ''}</div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{preview.current.content}</p>
                </div>
                <div className="rounded bg-white p-1.5">
                  <div className="text-slate-400">当前草稿（不写正式版）</div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{draftText.trim() || '（草稿为空）'}</p>
                </div>
              </div>
              <div className="mt-2">
                <label className="block text-slate-700">回退理由（必填）
                  <input value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs" />
                </label>
                <div className="mt-1 text-[10px] text-slate-500">固定操作号：{operationId} · 预览：{preview.previewId} · 过期：{fmtTime(preview.expiresAt)}</div>
                <button type="button" disabled={restoreBusy || offline || !reason.trim()} onClick={() => void confirmAndRestore()} className="mt-2 rounded bg-[#9f1e3a] px-3 py-1 text-white cursor-pointer disabled:opacity-50">
                  {restoreBusy ? '正在确认并回退…' : (preview.currentDeleted || restoreResult?.state === 'unknown') ? '确认一次性回退／核实旧操作' : '确认整条回退并追加一版'}
                </button>
              </div>
            </div>
          )}
          {restoreResult && <div className="mt-2 text-[11px] text-slate-600">回退状态：{restoreResult.state}{restoreResult.revision ? ` · 新版本 v${restoreResult.revision}` : ''} {restoreResult.message || ''}</div>}
        </div>
      )}
    </section>
  );
};
