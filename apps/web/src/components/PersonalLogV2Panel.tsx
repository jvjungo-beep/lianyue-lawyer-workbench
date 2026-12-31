import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CaseLogVersion, LogRestorePreview, WorkLogOutboxRecordV2, WorkLogProfileInfo,
  WorkLogProfileStatus, WorkLogV2ClientLog, WorkLogV2Draft
} from '@litigation/shared';
import { api } from '../api';
import { businessDateOf } from '../scheduleProjection';

function businessTodayDate(): string {
  return businessDateOf(new Date().toISOString()) || new Date().toISOString().slice(0, 10);
}
import {
  applyOperationErrorV2, buildThreeWayComparison, classifyWorkLogReceiptV2, createPersonalLogState,
  mapDraftToView, normalizeLogV2ConflictCurrent, resolveThreeWayChoice, shouldDiscardPersonalDraftV2, switchPersonalProfile,
  validatePersonalDeleteConfirmation, verifyWorkLogReceiptV2,
  type PersonalLogAudienceChoice, type PersonalLogViewState, type ThreeWayComparison, type ThreeWaySource
} from '../logPersonalV2';
import { caseLogDraftId } from '../caseLogRecovery';
import { LogAudiencePicker } from './LogAudiencePicker';

export interface PersonalLogV2PanelProps {
  profileId: string;
  profiles: WorkLogProfileInfo[];
  onProfileChange: (profileId: string) => void;
  portableCaseId?: string;
  localCaseId?: string;
  caseName?: string;
  onNotify?: (message: string) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusLabel(outbox?: WorkLogOutboxRecordV2): string {
  if (!outbox) return '';
  if (outbox.state === 'committed') {
    const classification = classifyWorkLogReceiptV2(outbox.receipt);
    return classification === 'central_confirmed'
      ? '中央已确认（受保护持久化）'
      : classification === 'pilot_accepted' ? '试点受理（隔离环境，非生产持久化）' : '待核实';
  }
  if (outbox.state === 'unknown') return `待核实（${outbox.errorCode || '结果不明'}），只可回查，不自动重发`;
  if (outbox.state === 'queued_local') return '待同步（离线本机队列）';
  if (outbox.state === 'conflict') return `冲突/已变化（${outbox.errorCode || 'CONFLICT'}），原稿保留`;
  if (outbox.state === 'rejected') return `已拒绝（${outbox.errorCode || 'REJECTED'}），原稿保留`;
  if (outbox.state === 'not_found') return '权威未执行，可按原号重试';
  return outbox.state;
}

/**
 * M2.3 个人空间日志编辑器：独立于旧本机/团队表单，避免把团队稿或个人稿静默互相转换。
 * 仅在显式选择个人空间时出现；团队/协作组入口保持关闭。
 */
export function PersonalLogV2Panel({
  profileId, profiles, onProfileChange, portableCaseId, localCaseId, caseName, onNotify
}: PersonalLogV2PanelProps) {
  const [state, setState] = useState<PersonalLogViewState>(() => createPersonalLogState(profileId));
  const [status, setStatus] = useState<WorkLogProfileStatus | null>(null);
  const [drafts, setDrafts] = useState<WorkLogV2Draft[]>([]);
  const [logs, setLogs] = useState<WorkLogV2ClientLog[]>([]);
  const [outbox, setOutbox] = useState<WorkLogOutboxRecordV2[]>([]);
  const [audience, setAudience] = useState<PersonalLogAudienceChoice>('personal');
  const [clientVisible, setClientVisible] = useState(false);
  const [date, setDate] = useState(() => businessTodayDate());
  const [content, setContent] = useState('');
  const [editing, setEditing] = useState<{ logId: string; revision: number; date: string; content: string; clientVisible: boolean } | null>(null);
  const [comparison, setComparison] = useState<ThreeWayComparison | null>(null);
  const [choiceDate, setChoiceDate] = useState<ThreeWaySource>('current');
  const [choiceContent, setChoiceContent] = useState<ThreeWaySource>('local');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [confirmClearDraft, setConfirmClearDraft] = useState<{ draftId: string; previewToken: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    log: WorkLogV2ClientLog; previewToken: string; previewExpiresAt: string; reason: string; confirmed: boolean;
  } | null>(null);
  const [historyState, setHistoryState] = useState<{
    logId: string; date: string; revision: number; deleted: boolean; versions: CaseLogVersion[];
    sourceRevision: number | null; preview: LogRestorePreview | null; previewToken: string;
    reason: string; loading: boolean; error: string;
  } | null>(null);
  const [deletedLogs, setDeletedLogs] = useState<Array<{ logId: string; logDate: string; deletionRevision: number }>>([]);
  const [showDeleted, setShowDeleted] = useState(false);
  const [devices, setDevices] = useState<Array<{ deviceId: string; deviceLabel?: string | null; sessionRevision: number; expiresAt?: string; revokedAt?: string | null; current?: boolean }>>([]);
  const [showDevices, setShowDevices] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<{ deviceId: string; label: string; sessionRevision: number; previewToken: string; reason: string } | null>(null);
  const operationRef = useRef<{ content: string; date: string; clientVisible: boolean; operationId: string } | null>(null);
  const profile = profiles.find((item) => item.profileId === profileId);
  const draftId = useMemo(() => caseLogDraftId(`v2:${profileId}`, localCaseId ?? null), [profileId, localCaseId]);

  const load = useCallback(async () => {
    if (!profileId) return;
    setLoading(true);
    setError('');
    try {
      const [statusRes, draftsRes, outboxRes] = await Promise.all([
        api.getWorkLogV2Status(profileId),
        api.listWorkLogV2Drafts(profileId, localCaseId),
        api.listWorkLogV2Outbox(profileId)
      ]);
      setStatus(statusRes.status);
      setDrafts(draftsRes.drafts);
      setOutbox(outboxRes.outbox);
      if (localCaseId || portableCaseId) {
        const listRes = await api.listWorkLogV2Logs(profileId, {
          ...(localCaseId ? { localCaseId } : {}),
          ...(portableCaseId ? { portableCaseId } : {})
        });
        setLogs(listRes.items.filter((item) => item.source === 'personal_sync'));
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally { setLoading(false); }
  }, [profileId, localCaseId, portableCaseId]);

  useEffect(() => {
    setState((previous) => switchPersonalProfile(previous, profileId));
    setComparison(null);
    setEditing(null);
    setContent('');
    operationRef.current = null;
    void load();
  }, [profileId, load]);

  const resetDraftInputs = () => {
    setContent('');
    setDate(businessTodayDate());
    setClientVisible(false);
    setEditing(null);
    setComparison(null);
    operationRef.current = null;
  };

  const saveDraft = async () => {
    if (!content.trim()) return;
    const existing = drafts.find((item) => item.draftId === draftId);
    try {
      const result = await api.saveWorkLogV2Draft(profileId, draftId, {
        caseId: localCaseId ?? null,
        portableCaseId: portableCaseId ?? null,
        logId: editing?.logId ?? null,
        baseRevision: editing?.revision,
        date, content, clientVisible,
        ...(existing ? { expectedVersion: existing.version } : {})
      });
      setDrafts((list) => [result.draft, ...list.filter((item) => item.draftId !== result.draft.draftId)]);
      onNotify?.('本机 V2 草稿已保存（加密存储）');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const submit = async () => {
    if (!content.trim() || audience !== 'personal') return;
    let operationId = operationRef.current
      && operationRef.current.content === content && operationRef.current.date === date
      && operationRef.current.clientVisible === clientVisible
      ? operationRef.current.operationId : `op-${crypto.randomUUID()}`;
    operationRef.current = { content, date, clientVisible, operationId };
    try {
      const result = editing
        ? await api.updateWorkLogV2Log(editing.logId, {
          profileId, expectedRevision: editing.revision, logDate: date, content,
          clientVisible, operationId
        })
        : await api.createWorkLogV2Log({
          profileId,
          ...(localCaseId ? { localCaseId } : {}),
          ...(portableCaseId ? { portableCaseId } : {}),
          logDate: date, content, clientVisible, operationId
        });
      setOutbox((list) => [result.outbox, ...list.filter((item) => item.operationId !== result.outbox.operationId)]);
      if (result.outbox.state === 'committed') {
        const verdict = verifyWorkLogReceiptV2(result.outbox.receipt, {
          operationId,
          workspaceId: profile?.workspaceId ?? '',
          memberUuid: profile?.memberUuid ?? '',
          objectId: result.outbox.receipt?.objectId ?? result.outbox.logId ?? '',
          requestFingerprint: result.outbox.receipt?.requestFingerprint
        });
        if (!verdict.ok) {
          setError('中央回执与原请求不匹配，已转入待核实，不删除新输入');
          setState((prev) => ({ ...prev, lastReceiptState: 'pending_verification' }));
        }
        onNotify?.(`已记录：${statusLabel(result.outbox)}`);
      } else if (result.outbox.state === 'conflict' && result.outbox.errorCode === 'REVISION_CONFLICT' && editing) {
        const opened = { date: editing.date, content: editing.content, revision: editing.revision };
        const local = { date, content };
        // P1-8：优先消费中央 409 details.current（本机加密保存），缺失时才回查最新投影。
        const conflictCurrent = normalizeLogV2ConflictCurrent(result.outbox.conflictCurrent);
        let current: { date: string; content: string; revision: number; deleted?: boolean };
        if (conflictCurrent) {
          current = conflictCurrent;
        } else {
          const latest = await api.getWorkLogV2Log(profileId, editing.logId).catch(() => null);
          current = latest?.log
            ? { date: latest.log.date, content: latest.log.content, revision: latest.log.revision, deleted: latest.log.deleted }
            : { date: opened.date, content: opened.content, revision: editing.revision + 1 };
        }
        setComparison(buildThreeWayComparison({ opened, localDraft: local, current }));
      } else {
        onNotify?.(`保存结果：${statusLabel(result.outbox)}`);
      }
    } catch (err: unknown) {
      const apiError = err as { status?: number; code?: string; message?: string; details?: { current?: { revision?: number } } };
      setState((prev) => applyOperationErrorV2(prev, {
        status: apiError.status, code: apiError.code, message: apiError.message || errorMessage(err),
        details: apiError.details
      }));
      setError(apiError.message || errorMessage(err));
    }
  };

  const reconcile = async (record: WorkLogOutboxRecordV2, resend = false) => {
    try {
      const result = await api.reconcileWorkLogV2Operation(profileId, record.operationId, resend);
      setOutbox((list) => [result.outbox, ...list.filter((item) => item.operationId !== result.outbox.operationId)]);
    } catch (err) { setError(errorMessage(err)); }
  };

  const applyThreeWay = async () => {
    if (!comparison || !editing) return;
    const resolved = resolveThreeWayChoice(comparison, { date: choiceDate, content: choiceContent });
    if (resolved.blocked) {
      setError('该日志已被删除，不能静默复活；如本人有恢复资格，请走恢复预览与二次确认');
      return;
    }
    setDate(resolved.date);
    setContent(resolved.content);
    setEditing({ ...editing, revision: resolved.baseRevision, date: resolved.date, content: resolved.content });
    setComparison(null);
    onNotify?.('已按当前版为基线整理合并稿，请再次核对后保存为新版本');
  };

  const requestDelete = async (log: WorkLogV2ClientLog) => {
    try {
      const preview = await api.previewWorkLogV2Delete(profileId, log.id, log.revision);
      setDeleteTarget({
        log: {
          ...log,
          date: preview.preview.date,
          content: preview.preview.content,
          revision: preview.preview.revision,
          clientVisible: preview.preview.clientVisible
        },
        previewToken: preview.previewToken,
        previewExpiresAt: preview.previewExpiresAt,
        reason: '', confirmed: false
      });
    } catch (err) { setError(errorMessage(err)); }
  };

  const executeDelete = async () => {
    if (!deleteTarget) return;
    const validation = validatePersonalDeleteConfirmation({
      logId: deleteTarget.log.id,
      expectedRevision: deleteTarget.log.revision,
      reason: deleteTarget.reason,
      userConfirmed: deleteTarget.confirmed
    });
    if (!validation.ok) {
      setError(validation.code === 'CONFIRMATION_REQUIRED' ? '删除必须列明对象并完成二次确认' : '缺少所见版本');
      return;
    }
    try {
      const result = await api.deleteWorkLogV2Log(profileId, deleteTarget.log.id, {
        expectedRevision: deleteTarget.log.revision,
        reason: deleteTarget.reason,
        previewToken: deleteTarget.previewToken
      });
      setOutbox((list) => [result.outbox, ...list.filter((item) => item.operationId !== result.outbox.operationId)]);
      setDeleteTarget(null);
      onNotify?.(`删除结果：${statusLabel(result.outbox)}`);
    } catch (err) { setError(errorMessage(err)); }
  };

  const clearDraft = async (draft: WorkLogV2Draft) => {
    if (!confirmClearDraft || confirmClearDraft.draftId !== draft.draftId) {
      try {
        const preview = await api.previewWorkLogV2DraftClear(profileId, draft.draftId);
        setConfirmClearDraft({ draftId: draft.draftId, previewToken: preview.previewToken });
      } catch (err) { setError(errorMessage(err)); }
      return;
    }
    const committed = outbox.find((item) => item.state === 'committed' && shouldDiscardPersonalDraftV2(mapDraftToView(draft), {
      operationId: item.operationId, date: draft.date, content: draft.content
    }));
    try {
      await api.discardWorkLogV2Draft(profileId, draft.draftId, {
        expectedVersion: draft.version, previewToken: confirmClearDraft.previewToken,
        ...(committed ? { operationId: committed.operationId } : {})
      });
      setDrafts((list) => list.filter((item) => item.draftId !== draft.draftId));
      setConfirmClearDraft(null);
    } catch (err) { setError(errorMessage(err)); }
  };

  const openHistory = async (logId: string, date: string, revision: number, deleted: boolean) => {
    setHistoryState({ logId, date, revision, deleted, versions: [], sourceRevision: null, preview: null, previewToken: '', reason: '', loading: true, error: '' });
    try {
      const result = await api.listWorkLogV2Versions(profileId, logId, { limit: 100 });
      setHistoryState((current) => current && current.logId === logId
        ? { ...current, versions: result.versions, loading: false }
        : current);
    } catch (err) {
      setHistoryState((current) => current ? { ...current, loading: false, error: errorMessage(err) } : current);
    }
  };

  const previewHistoryRestore = async () => {
    if (!historyState || historyState.sourceRevision === null) return;
    try {
      const result = await api.previewWorkLogV2Restore(profileId, historyState.logId, {
        expectedRevision: historyState.revision, sourceRevision: historyState.sourceRevision
      });
      setHistoryState({ ...historyState, preview: result.preview, previewToken: result.previewToken, error: '' });
    } catch (err) {
      setHistoryState({ ...historyState, error: errorMessage(err) });
    }
  };

  const executeHistoryRestore = async () => {
    if (!historyState?.preview || !historyState.previewToken || !historyState.reason.trim()) return;
    try {
      const result = await api.restoreWorkLogV2Log(profileId, historyState.logId, {
        expectedRevision: historyState.preview.expectedRevision,
        sourceRevision: historyState.preview.sourceRevision,
        sourceDigest: historyState.preview.sourceDigest,
        reason: historyState.reason,
        previewToken: historyState.previewToken
      });
      setOutbox((list) => [result.outbox, ...list.filter((item) => item.operationId !== result.outbox.operationId)]);
      setHistoryState(null);
      onNotify?.(`恢复结果：${statusLabel(result.outbox)}`);
    } catch (err) {
      setHistoryState({ ...historyState, error: errorMessage(err) });
    }
  };

  const loadDeleted = async () => {
    const portable = portableCaseId || logs[0]?.portableCaseId;
    if (!portable) { setError('缺少跨机案件标识，无法列出已删除日志'); return; }
    try {
      const result = await api.listWorkLogV2Deleted(profileId, portable);
      setDeletedLogs(result.logs);
      setShowDeleted(true);
    } catch (err) { setError(errorMessage(err)); }
  };

  const loadDevices = async () => {
    try {
      const result = await api.listWorkLogV2Devices(profileId);
      setDevices(result.devices);
      setShowDevices(true);
    } catch (err) { setError(errorMessage(err)); }
  };

  const previewRevokeDevice = async (deviceId: string, label: string) => {
    try {
      const result = await api.previewWorkLogV2DeviceRevoke(profileId, deviceId);
      setRevokeTarget({ deviceId, label, sessionRevision: result.preview.sessionRevision, previewToken: result.previewToken, reason: '' });
    } catch (err) { setError(errorMessage(err)); }
  };

  const executeRevokeDevice = async () => {
    if (!revokeTarget || !revokeTarget.reason.trim()) return;
    try {
      await api.revokeWorkLogV2Device(profileId, revokeTarget.deviceId, {
        expectedRevision: revokeTarget.sessionRevision, reason: revokeTarget.reason,
        previewToken: revokeTarget.previewToken
      });
      setRevokeTarget(null);
      await loadDevices();
      onNotify?.('设备会话已吊销');
    } catch (err) { setError(errorMessage(err)); }
  };

  return (
    <section className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 space-y-2" data-testid="personal-log-v2-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-slate-800">个人空间日志（V2 · 仅我 · 跨设备）</div>
        <select
          aria-label="切换同步分区"
          value={profileId}
          onChange={(event) => onProfileChange(event.target.value)}
          className="field-control px-2 py-1 text-xs"
        >
          {profiles.map((item) => (
            <option key={item.profileId} value={item.profileId}>
              {item.workspaceId} · {item.deviceId}（{item.profileId.slice(0, 8)}）
            </option>
          ))}
        </select>
      </div>
      {status && (
        <p className="text-[11px] text-slate-500">
          状态：{status.locked ? '已锁定' : status.degraded ? '降级' : '正常'}
          {status.readUntil ? ` · 离线可读至 ${new Date(status.readUntil).toLocaleString('zh-CN')}` : ''}
          {` · 待同步 ${status.pendingCount} · 待核实 ${status.unknownCount} · 冲突 ${status.conflictCount}`}
          {profile && !profile.featureFlags.personalSync ? ' · 个人同步开关未开启' : ''}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <button type="button" onClick={() => void load()} disabled={loading} className="btn-secondary px-2 py-1 cursor-pointer">{loading ? '刷新中…' : '刷新'}</button>
        <button type="button" onClick={() => void api.syncWorkLogV2(profileId).then(load).then(() => onNotify?.('已完成同步')).catch((err) => setError(errorMessage(err)))} className="btn-secondary px-2 py-1 cursor-pointer">立即同步</button>
        <button type="button" onClick={() => void loadDeleted()} className="btn-secondary px-2 py-1 cursor-pointer">已删除</button>
        <button type="button" onClick={() => void loadDevices()} className="btn-secondary px-2 py-1 cursor-pointer">设备管理</button>
        {state.frozenDrafts.length > 0 && <span className="text-amber-700">已冻结旧分区原稿 {state.frozenDrafts.length} 份（仍归原分区）</span>}
      </div>
      <p className="text-[11px] text-slate-500">
        {audience === 'local_only' ? '本机记录请使用下方原日志表单；' : ''}本机、个人空间、团队与协作组稿件不会把团队稿或个人稿自动互转；切换分区会冻结旧原稿。
      </p>
      <LogAudiencePicker
        value={audience}
        onChange={setAudience}
        deviceCount={profiles.filter((item) => item.memberUuid === profile?.memberUuid).length}
        clientVisible={clientVisible}
        onClientVisibleChange={setClientVisible}
        personalAvailable={profile?.featureFlags.personalSync === true}
      />
      {error && <p role="alert" className="text-[11px] text-rose-700">{error}</p>}
      {comparison && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] space-y-1">
          <p className="font-medium text-amber-800">同一条日志出现三方差异（不会自动合并；当前第 {comparison.currentRevision} 版{comparison.deleted ? ' · 已删除' : ''}）</p>
          <div className="grid gap-1 sm:grid-cols-3">
            <div><p className="font-medium">打开时 v{comparison.openedRevision}</p><p className="whitespace-pre-wrap break-words">{comparison.fields.date.opened} · {comparison.fields.content.opened}</p></div>
            <div><p className="font-medium">本机稿</p><p className="whitespace-pre-wrap break-words">{comparison.fields.date.local} · {comparison.fields.content.local}</p></div>
            <div><p className="font-medium">当前版 v{comparison.currentRevision}</p><p className="whitespace-pre-wrap break-words">{comparison.fields.date.current} · {comparison.fields.content.current}</p></div>
          </div>
          {!comparison.deleted && (
            <div className="flex flex-wrap items-center gap-2">
              <label>日期<select value={choiceDate} onChange={(event) => setChoiceDate(event.target.value as ThreeWaySource)}><option value="opened">打开时</option><option value="local">本机稿</option><option value="current">当前版</option></select></label>
              <label>正文<select value={choiceContent} onChange={(event) => setChoiceContent(event.target.value as ThreeWaySource)}><option value="opened">打开时</option><option value="local">本机稿</option><option value="current">当前版</option></select></label>
              <button type="button" onClick={() => void applyThreeWay()} className="btn-secondary px-2 py-0.5 cursor-pointer">按所选字段生成合并稿</button>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="个人日志日期" type="date" value={date} onChange={(event) => setDate(event.target.value)} className="field-control px-2 py-1 text-xs" />
        <span className="text-[11px] text-slate-500">{editing ? `编辑第 ${editing.revision} 版` : '新增个人空间日志'} · 默认不对客</span>
      </div>
      <textarea aria-label="个人空间日志正文" rows={2} value={content} maxLength={20000} onChange={(event) => setContent(event.target.value)} placeholder="仅我 · 两台设备：断网可保存在本机加密队列，重连先对账再发送…" className="field-control w-full px-2.5 py-1.5 text-xs leading-5" />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void saveDraft()} disabled={!content.trim()} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">保存本机草稿</button>
        <button type="button" onClick={() => void submit()} disabled={!content.trim() || audience !== 'personal'} className="brand-primary px-2.5 py-1 text-[11px] text-white cursor-pointer">{editing ? '保存为新版本' : '保存到个人空间'}</button>
        <button type="button" onClick={resetDraftInputs} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">清空输入</button>
      </div>
      {drafts.length > 0 && (
        <div className="space-y-1 text-[11px]">
          <p className="font-medium text-slate-600">本机草稿（加密）</p>
          {drafts.map((draft) => (
            <div key={draft.draftId} className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1">
              <button type="button" onClick={() => {
                setContent(draft.content); setDate(draft.date); setClientVisible(draft.clientVisible);
                setEditing(draft.logId ? { logId: draft.logId, revision: draft.baseRevision ?? 1, date: draft.date, content: draft.content, clientVisible: draft.clientVisible } : null);
              }} className="min-w-0 flex-1 truncate text-left cursor-pointer">{draft.date} · {draft.content}</button>
              <button type="button" onClick={() => void clearDraft(draft)} className="shrink-0 rounded border border-rose-200 px-1.5 py-0.5 text-rose-700 cursor-pointer">
                {confirmClearDraft?.draftId === draft.draftId ? '再次点击确认清理草稿' : '清理草稿'}
              </button>
            </div>
          ))}
        </div>
      )}
      {logs.length > 0 && (
        <div className="space-y-1 text-[11px]">
          <p className="font-medium text-slate-600">个人空间正式记录（{caseName || '本案'}）</p>
          {logs.map((log) => (
            <div key={log.id} className="rounded border border-slate-200 bg-white px-2 py-1">
              <div className="flex items-center justify-between gap-2">
                <span>{log.date} · 第 {log.revision} 版{log.clientVisible ? ' · 可对客' : ' · 默认不对客'}</span>
                <div className="flex gap-1">
                  <button type="button" onClick={() => { setEditing({ logId: log.id, revision: log.revision, date: log.date, content: log.content, clientVisible: log.clientVisible }); setContent(log.content); setDate(log.date); setClientVisible(log.clientVisible); }} className="rounded border border-slate-200 px-1.5 py-0.5 cursor-pointer">编辑</button>
                  <button type="button" onClick={() => void openHistory(log.id, log.date, log.revision, false)} className="rounded border border-slate-200 px-1.5 py-0.5 cursor-pointer">历史/恢复</button>
                  <button type="button" onClick={() => void requestDelete(log)} className="rounded border border-rose-200 px-1.5 py-0.5 text-rose-700 cursor-pointer">删除…</button>
                </div>
              </div>
              <p className="whitespace-pre-wrap break-words text-slate-700">{log.content}</p>
            </div>
          ))}
        </div>
      )}
      {deleteTarget && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 p-2 text-[11px] space-y-1">
          <p className="text-rose-800">即将删除：{deleteTarget.log.date} 第 {deleteTarget.log.revision} 版「{deleteTarget.log.content.slice(0, 80)}」</p>
          <input aria-label="删除原因" value={deleteTarget.reason} onChange={(event) => setDeleteTarget({ ...deleteTarget, reason: event.target.value })} placeholder="填写删除原因" className="field-control w-full px-2 py-1 bg-white" />
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={deleteTarget.confirmed} onChange={(event) => setDeleteTarget({ ...deleteTarget, confirmed: event.target.checked })} /><span>我已核对删除对象与影响，确认删除</span></label>
          <div className="flex justify-end gap-1.5">
            <button type="button" onClick={() => setDeleteTarget(null)} className="btn-secondary px-2 py-0.5 cursor-pointer">取消</button>
            <button type="button" disabled={!deleteTarget.confirmed || !deleteTarget.reason.trim()} onClick={() => void executeDelete()} className="rounded bg-rose-700 px-2 py-0.5 text-white disabled:opacity-50 cursor-pointer">确认删除所见版本</button>
          </div>
        </div>
      )}
      {outbox.length > 0 && (
        <div className="space-y-1 text-[11px]">
          <p className="font-medium text-slate-600">最近操作回执/未决</p>
          {outbox.slice(0, 5).map((item) => (
            <div key={item.operationId} className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1">
              <span className="min-w-0 truncate">{item.action} · {statusLabel(item)}</span>
              {['unknown', 'sending', 'not_found', 'queued_local'].includes(item.state) && (
                <button type="button" onClick={() => void reconcile(item, item.state === 'not_found')} className="shrink-0 rounded border border-slate-200 px-1.5 py-0.5 cursor-pointer">回查原号</button>
              )}
            </div>
          ))}
        </div>
      )}
      {showDeleted && (
        <div className="space-y-1 text-[11px]">
          <div className="flex items-center justify-between"><p className="font-medium text-slate-600">已删除日志（仅元数据，不含正文）</p><button type="button" onClick={() => setShowDeleted(false)} className="btn-secondary px-1.5 py-0.5 cursor-pointer">收起</button></div>
          {deletedLogs.length === 0 && <p className="text-slate-500">本案暂无已删除日志</p>}
          {deletedLogs.map((item) => (
            <div key={item.logId} className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1">
              <span>{item.logDate} · 删除标记第 {item.deletionRevision} 版</span>
              <button type="button" onClick={() => void openHistory(item.logId, item.logDate, item.deletionRevision, true)} className="rounded border border-slate-200 px-1.5 py-0.5 cursor-pointer">恢复预览…</button>
            </div>
          ))}
        </div>
      )}
      {historyState && (
        <div className="rounded-lg border border-slate-300 bg-white p-2 text-[11px] space-y-1">
          <div className="flex items-center justify-between"><p className="font-medium text-slate-700">版本历史 · {historyState.logId}（当前第 {historyState.revision} 版{historyState.deleted ? ' · 已删除' : ''}）</p><button type="button" onClick={() => setHistoryState(null)} className="btn-secondary px-1.5 py-0.5 cursor-pointer">关闭</button></div>
          {historyState.loading && <p className="text-slate-500">正在读取历史…</p>}
          {historyState.error && <p role="alert" className="text-rose-700">{historyState.error}</p>}
          {historyState.versions.map((version) => (
            <label key={version.revision} className="flex items-start gap-1.5 rounded border border-slate-200 p-1.5">
              <input type="radio" name={`history-${historyState.logId}`} disabled={version.deleted} checked={historyState.sourceRevision === version.revision} onChange={() => setHistoryState({ ...historyState, sourceRevision: version.revision, preview: null, previewToken: '' })} />
              <span className="min-w-0"><strong>第 {version.revision} 版 · {version.date}{version.deleted ? ' · 删除标记' : ''}</strong><span className="block whitespace-pre-wrap break-words text-slate-600">{version.deleted ? '（删除标记）' : version.content}</span></span>
            </label>
          ))}
          {historyState.versions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={historyState.sourceRevision === null} onClick={() => void previewHistoryRestore()} className="btn-secondary px-2 py-0.5 cursor-pointer">恢复预览</button>
              {historyState.preview && (
                <>
                  <span>来源第 {historyState.preview.sourceRevision} 版，变更：{historyState.preview.changedFields.join('/')}{historyState.preview.requiresDeletedConfirmation ? '（需二次确认恢复已删）' : ''}</span>
                  <input aria-label="恢复原因" value={historyState.reason} onChange={(event) => setHistoryState({ ...historyState, reason: event.target.value })} placeholder="填写恢复原因" className="field-control px-2 py-0.5" />
                  <button type="button" disabled={!historyState.reason.trim() || !historyState.previewToken} onClick={() => void executeHistoryRestore()} className="brand-primary px-2 py-0.5 text-white cursor-pointer">确认恢复</button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {showDevices && (
        <div className="space-y-1 text-[11px]">
          <div className="flex items-center justify-between"><p className="font-medium text-slate-600">设备会话（丢机停权）</p><button type="button" onClick={() => setShowDevices(false)} className="btn-secondary px-1.5 py-0.5 cursor-pointer">收起</button></div>
          {devices.map((device) => (
            <div key={device.deviceId} className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1">
              <span>{device.deviceId}{device.current ? '（当前设备）' : ''} · {device.revokedAt ? '已吊销' : `到期 ${device.expiresAt ? new Date(device.expiresAt).toLocaleString('zh-CN') : '未知'}`}</span>
              {!device.revokedAt && <button type="button" onClick={() => void previewRevokeDevice(device.deviceId, device.deviceLabel || device.deviceId)} className="rounded border border-rose-200 px-1.5 py-0.5 text-rose-700 cursor-pointer">吊销…</button>}
            </div>
          ))}
          {revokeTarget && (
            <div className="rounded border border-rose-300 bg-rose-50 p-2 space-y-1">
              <p className="text-rose-800">即将吊销设备 {revokeTarget.label}（会话版本 {revokeTarget.sessionRevision}）；该设备后续请求将立即被中央拒绝。</p>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={revokeTarget.reason.trim().length > 0} onChange={(event) => setRevokeTarget({ ...revokeTarget, reason: event.target.checked ? '用户确认吊销丢失设备' : '' })} /><span>我已核对该设备并确认吊销</span></label>
              <div className="flex justify-end gap-1.5"><button type="button" onClick={() => setRevokeTarget(null)} className="btn-secondary px-2 py-0.5 cursor-pointer">取消</button><button type="button" disabled={!revokeTarget.reason.trim()} onClick={() => void executeRevokeDevice()} className="rounded bg-rose-700 px-2 py-0.5 text-white disabled:opacity-50 cursor-pointer">确认吊销</button></div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
