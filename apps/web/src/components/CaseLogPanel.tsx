import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Check, History, Loader2, Pencil, RefreshCw, Trash2, X } from 'lucide-react';
import {
  localDateString,
  type CaseLogEntry,
  type CaseLogVersion,
  type CollabOperationState,
  type CollabScope,
  type CollabSyncStatus,
  type LocalLogDraft,
  type LogExportPreview,
  type TeamLogStatus,
  type WorkLogProfileInfo
} from '@litigation/shared';
import { api, ApiError } from '../api';
import { buildCaseLogView, caseLogDeleteNotice, type CaseLogView, type TeamLogRecords } from '../caseLogTeam';
import {
  caseLogDraftId,
  collabDraftOwnerKey,
  collabScopeForStatus,
  isCommittedOperation,
  newLogOperationId,
  newestLogVersion,
  operationReceipt,
  readRevisionConflict,
  reuseLogOperation,
  shouldDiscardSubmittedDraft,
  type LogOperationInput
} from '../caseLogRecovery';
import { DEADLINE_DRAG_MIME } from '../caseWorkspace';
import { useWorkAuthor } from '../workAuthor';
import { TeamLogControls } from './TeamLogControls';
import { FolderCollabPanel } from './FolderCollabPanel';
import { CaseLogExportControls } from './CaseLogExportControls';
import { CaseLogHistory, DeletedCaseLogs } from './CaseLogHistory';
import { PersonalLogV2Panel } from './PersonalLogV2Panel';

const LOCAL_COLLAB_STATUS: CollabSyncStatus = {
  mode: 'local', configured: true, degraded: false, stale: false, pendingCount: 0, conflictCount: 0
};

type PendingKind = 'create' | 'update' | 'delete';

interface PendingLogOperation {
  kind: PendingKind;
  caseId: string;
  logId?: string;
  operation: LogOperationInput;
  expectedRevision?: number;
  scope: CollabScope;
  draftId: string;
  draftVersion?: number;
  confirmationId?: string;
  reason?: string;
}

interface EditorSnapshot {
  caseId: string;
  ownerKey: string;
  scope: CollabScope;
  logId?: string;
  baseRevision?: number;
  date: string;
  content: string;
  clientVisible?: boolean;
  operationId?: string;
}

interface ConflictView {
  logId: string;
  expectedRevision: number;
  openedVersion?: CaseLogVersion;
  currentVersion?: CaseLogVersion;
  draft: { date: string; content: string; operationId: string };
  error?: string;
}

interface DeleteConfirmation {
  logId: string;
  expectedRevision: number;
  operationId: string;
  date: string;
  content: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isUncertainWrite(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

function versionFromEntry(entry: CaseLogEntry, revision: number, operationId: string): CaseLogVersion {
  return {
    logId: entry.id,
    revision,
    date: entry.date,
    content: entry.content,
    deleted: Boolean(entry.deleted),
    caseId: entry.caseId,
    caseName: entry.caseName,
    authorId: entry.authorId,
    authorName: entry.authorName,
    operationId,
    createdAt: entry.createdAt,
    digest: ''
  };
}

interface CaseLogPanelProps {
  caseId: string;
  visible: boolean;
  refreshKey?: number;
  compactColumn?: boolean;
  timelineSidebar?: boolean;
  onDocumentsChanged: () => Promise<void>;
  onPreviewDocument: (docId: string) => void;
  onDropDeadlineId?: (deadlineId: string) => Promise<void>;
  autoCompleteOnDrop?: boolean;
  onToggleAutoCompleteOnDrop?: (next: boolean) => void;
  onLogsLoaded?: (logs: CaseLogEntry[], view: CaseLogView) => void;
  onDataChanged?: () => void;
  onNotify?: (message: string) => void;
  initialLogs?: CaseLogEntry[];
  initialTeam?: TeamLogRecords;
  initialTeamStatus?: TeamLogStatus;
  initialCollabStatus?: CollabSyncStatus;
  initialError?: string;
  initialReadFailed?: boolean;
  initialClientExportPlan?: LogExportPreview | null;
  onClientExportPlanConsumed?: () => void;
  /** 已绑定个人空间 V2 分区时挂载独立个人日志编辑器；未提供时保持旧模式不变。 */
  personalV2?: {
    profileId: string;
    profiles: WorkLogProfileInfo[];
    onProfileChange: (profileId: string) => void;
    portableCaseId?: string;
    localCaseId?: string;
    caseName?: string;
  };
}

export function CaseLogPanel({
  caseId,
  visible,
  refreshKey,
  compactColumn = false,
  timelineSidebar = false,
  onDocumentsChanged,
  onPreviewDocument,
  onDropDeadlineId,
  autoCompleteOnDrop = true,
  onToggleAutoCompleteOnDrop,
  onLogsLoaded,
  onDataChanged,
  onNotify,
  initialLogs,
  initialTeam,
  initialTeamStatus,
  initialCollabStatus,
  initialError = '',
  initialReadFailed = false,
  initialClientExportPlan,
  onClientExportPlanConsumed,
  personalV2
}: CaseLogPanelProps) {
  const author = useWorkAuthor();
  useEffect(() => { if (!visible) setFolderCollabOpen(false); }, [visible]);
  const [autoV2Profiles, setAutoV2Profiles] = useState<WorkLogProfileInfo[]>([]);
  const [autoV2ProfileId, setAutoV2ProfileId] = useState('');
  useEffect(() => {
    if (personalV2) return;
    let cancelled = false;
    void api.listWorkLogV2Profiles().then((result) => {
      if (cancelled) return;
      const enabled = result.profiles.filter((item) => item.spaceKind === 'personal' && item.featureFlags.personalSync);
      if (enabled.length === 0) return;
      setAutoV2Profiles(enabled);
      setAutoV2ProfileId((previous) => previous && enabled.some((item) => item.profileId === previous)
        ? previous : enabled[0]!.profileId);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [personalV2, caseId]);
  const effectivePersonalV2 = personalV2 ?? (autoV2ProfileId && autoV2Profiles.length
    ? {
      profileId: autoV2ProfileId,
      profiles: autoV2Profiles,
      onProfileChange: setAutoV2ProfileId,
      localCaseId: caseId
    }
    : undefined);
  const [collabStatus, setCollabStatus] = useState<CollabSyncStatus>(initialCollabStatus ?? LOCAL_COLLAB_STATUS);
  const scope = collabScopeForStatus(collabStatus);
  const remote = scope === 'team';
  const logDisclosureNotice = effectivePersonalV2
    ? '个人空间 V2 日志默认不对客，由中央按授权过滤后才进入客户版。'
    : remote
      ? '团队日志：客户版候选按当前成员读权与导出计划生成，最终须逐条核对。'
      : '本机日志：未勾选「不可对客」的日志默认进入客户版候选，请逐条核对后再生成。';
  const ownerKey = author ? collabDraftOwnerKey(author.id, collabStatus) : '';
  const [team, setTeam] = useState<TeamLogRecords | undefined>(initialTeam);
  const [logs, setLogs] = useState<CaseLogEntry[]>(initialLogs ?? []);
  const [date, setDate] = useState(() => localDateString());
  const [content, setContent] = useState('');
  /** 仅留内部记录：默认进入客户版；勾选后标记不可对客。 */
  const [internalOnly, setInternalOnly] = useState(false);
  const [loading, setLoading] = useState(initialLogs === undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(initialError);
  const [draftError, setDraftError] = useState('');
  const [readFailed, setReadFailed] = useState(initialReadFailed);
  const [saved, setSaved] = useState(false);
  const [isDropActive, setIsDropActive] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(!timelineSidebar);
  const [folderCollabOpen, setFolderCollabOpen] = useState(false);
  const [folderCaseName, setFolderCaseName] = useState('');
  useEffect(() => {
    if (!folderCollabOpen) return;
    let cancelled = false;
    void api.listCases().then((res) => {
      const found = res.cases.find((item) => item.id === caseId);
      if (!cancelled && found) setFolderCaseName(found.name);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [folderCollabOpen, caseId]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editInternalOnly, setEditInternalOnly] = useState(false);
  const [editBaseRevision, setEditBaseRevision] = useState<number | undefined>(undefined);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [revisionLoadingId, setRevisionLoadingId] = useState<string | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteConfirmation | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ log: CaseLogEntry | { id: string; caseName?: string }; deletedVersion?: CaseLogVersion } | null>(null);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [drafts, setDrafts] = useState<LocalLogDraft[]>([]);
  const [conflict, setConflict] = useState<ConflictView | null>(null);
  const [pendingStates, setPendingStates] = useState<Record<string, CollabOperationState>>({});
  const [checkingOperation, setCheckingOperation] = useState('');
  const [remoteRevision, setRemoteRevision] = useState(0);
  const [syncedReceipts, setSyncedReceipts] = useState<Record<string, { at: string; revision?: number; operationId: string }>>({});

  const latestLoad = useRef(0);
  const activeCaseRef = useRef(caseId);
  activeCaseRef.current = caseId;
  const logsRef = useRef(logs);
  logsRef.current = logs;
  const teamRef = useRef(team);
  teamRef.current = team;
  const draftLoadSeq = useRef(0);
  const mounted = useRef(true);
  const newSubmission = useRef<LogOperationInput | null>(null);
  const editSubmissions = useRef<Record<string, LogOperationInput & { expectedRevision: number }>>({});
  const pendingOperations = useRef<Record<string, PendingLogOperation>>({});
  const draftsRef = useRef<Map<string, LocalLogDraft>>(new Map());
  const draftChains = useRef<Map<string, Promise<LocalLogDraft | undefined>>>(new Map());
  const editorSnapshots = useRef<Map<string, EditorSnapshot>>(new Map());
  const view = buildCaseLogView(caseId, logs, team, scope);
  const newDraftId = ownerKey ? caseLogDraftId(ownerKey, caseId) : '';
  const editDraftId = ownerKey && editingId ? caseLogDraftId(ownerKey, caseId, editingId) : '';
  const newDraft = draftsRef.current.get(newDraftId);
  const editDraft = draftsRef.current.get(editDraftId);
  const teamWriteDisabled = remote && (!collabStatus.configured || collabStatus.degraded || collabStatus.stale);

  const newEditorKey = `${caseId}:${ownerKey}:new`;
  const editEditorKey = `${caseId}:${ownerKey}:${editingId || ''}`;
  editorSnapshots.current.set(newEditorKey, {
    caseId, ownerKey, scope, date, content,
    ...(internalOnly ? { clientVisible: false } : {}),
    ...(newSubmission.current?.operationId ? { operationId: newSubmission.current.operationId } : {})
  });
  if (editingId && ownerKey) {
    editorSnapshots.current.set(editEditorKey, {
      caseId, ownerKey, scope, logId: editingId, baseRevision: editBaseRevision, date: editDate, content: editContent,
      ...(!remote && editInternalOnly ? { clientVisible: false } : {}),
      ...(editSubmissions.current[editingId]?.operationId ? { operationId: editSubmissions.current[editingId].operationId } : {})
    });
  }

  const publish = useCallback((nextLogs: CaseLogEntry[], nextTeam: TeamLogRecords | undefined, nextScope: CollabScope = scope) => {
    onLogsLoaded?.(nextLogs, buildCaseLogView(caseId, nextLogs, nextTeam, nextScope));
  }, [caseId, onLogsLoaded, scope]);

  const persistDraftSnapshot = useCallback(async (snapshot: EditorSnapshot): Promise<LocalLogDraft | undefined> => {
    if (!snapshot.ownerKey || !snapshot.content.trim()) return undefined;
    const draftId = caseLogDraftId(snapshot.ownerKey, snapshot.caseId, snapshot.logId);
    const exact = (draft: LocalLogDraft | undefined) => Boolean(draft
      && draft.content === snapshot.content
      && draft.date === snapshot.date
      && draft.scope === snapshot.scope
      && draft.baseRevision === snapshot.baseRevision
      && (draft.clientVisible === false) === (snapshot.clientVisible === false)
      && (draft.operationId || '') === (snapshot.operationId || ''));
    if (exact(draftsRef.current.get(draftId))) return draftsRef.current.get(draftId);
    const previous = draftChains.current.get(draftId) || Promise.resolve(undefined);
    const next = previous.catch(() => undefined).then(async () => {
      const existing = draftsRef.current.get(draftId);
      if (exact(existing)) return existing;
      const result = await api.saveLogDraft(draftId, {
        ownerKey: snapshot.ownerKey,
        scope: snapshot.scope,
        caseId: snapshot.caseId,
        ...(snapshot.logId ? { logId: snapshot.logId } : {}),
        ...(snapshot.baseRevision !== undefined ? { baseRevision: snapshot.baseRevision } : {}),
        date: snapshot.date,
        content: snapshot.content,
        ...(snapshot.clientVisible === false ? { clientVisible: false } : {}),
        ...(snapshot.operationId ? { operationId: snapshot.operationId } : {}),
        ...(existing ? { expectedVersion: existing.version } : {})
      });
      draftsRef.current.set(draftId, result.draft);
      if (mounted.current) setDrafts([...draftsRef.current.values()]);
      return result.draft;
    });
    draftChains.current.set(draftId, next);
    try {
      return await next;
    } finally {
      if (draftChains.current.get(draftId) === next) draftChains.current.delete(draftId);
    }
  }, []);

  const saveDraftSafely = useCallback(async (snapshot: EditorSnapshot) => {
    try {
      const savedDraft = await persistDraftSnapshot(snapshot);
      if (mounted.current) setDraftError('');
      return savedDraft;
    } catch (err) {
      if (mounted.current) setDraftError(`本机草稿保存失败：${errorText(err)}；正文仍保留在当前编辑框，请不要刷新后假定已落盘。`);
      throw err;
    }
  }, [persistDraftSnapshot]);

  // 新增与编辑均 2 秒防抖；原始 content 不 trim、不换行规范化。
  useEffect(() => {
    if (!author || !visible) return;
    const timer = window.setTimeout(() => {
      const writes = [editorSnapshots.current.get(newEditorKey)];
      if (editingId) writes.push(editorSnapshots.current.get(editEditorKey));
      for (const snapshot of writes) {
        if (snapshot?.content.trim()) void saveDraftSafely(snapshot).catch(() => undefined);
      }
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [caseId, ownerKey, scope, date, content, internalOnly, editingId, editDate, editContent, editInternalOnly, editBaseRevision, author, visible, newEditorKey, editEditorKey, saveDraftSafely]);

  // 切案、切换署名或卸载时立即保全旧编辑上下文，不能把旧案正文写进新案。
  useEffect(() => {
    const context = { caseId, ownerKey, scope };
    return () => {
      for (const snapshot of editorSnapshots.current.values()) {
        if (snapshot.caseId === context.caseId && snapshot.ownerKey === context.ownerKey
          && snapshot.scope === context.scope && snapshot.content.trim()) {
          void persistDraftSnapshot(snapshot).catch(() => undefined);
        }
      }
    };
  }, [caseId, ownerKey, scope, persistDraftSnapshot]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      latestLoad.current += 1;
      draftLoadSeq.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++latestLoad.current;
    setLoading(true);
    setError('');
    try {
      if (scope === 'team') {
        const result = await api.teamLogs(caseId);
        if (seq !== latestLoad.current) return;
        const records = { caseId, logs: result.logs, shared: result.shared };
        setLogs((current) => current.length ? [] : current);
        setTeam(records);
        setReadFailed(false);
        publish([], records, 'team');
      } else {
        const { logs: records } = await api.listCaseLogs(caseId);
        if (seq !== latestLoad.current) return;
        setLogs(records);
        setReadFailed(false);
        publish(records, team, 'private');
      }
    } catch (err) {
      if (seq === latestLoad.current) {
        setReadFailed(true);
        setError(`日志读取失败：${errorText(err)}`);
      }
    } finally {
      if (seq === latestLoad.current) setLoading(false);
    }
  }, [caseId, scope, publish, team]);

  useEffect(() => {
    setTeam(undefined);
    setEditingId(null);
    setDeleteConfirmation(null);
    setConflict(null);
    setDrafts([]);
    draftsRef.current.clear();
    setContent('');
    setDate(localDateString());
    setInternalOnly(false);
    setEditInternalOnly(false);
    setSaved(false);
    setDraftError('');
    newSubmission.current = null;
    editSubmissions.current = {};
  }, [caseId]);

  useEffect(() => {
    if (!visible) return;
    void load();
    return () => { latestLoad.current += 1; };
  }, [caseId, visible, refreshKey, scope]); // load 回调包含 team，不能让其触发循环读取
  // eslint-disable-next-line react-hooks/exhaustive-deps

  // 刷新后从本机草稿库恢复；迟到的草稿响应不能覆盖用户已开始输入的新稿。
  useEffect(() => {
    if (!visible || !ownerKey) return;
    const seq = ++draftLoadSeq.current;
    const initialNewContent = content;
    const initialNewDate = date;
    api.listLogDrafts({ ownerKey, caseId }).then(({ drafts: records }) => {
      if (seq !== draftLoadSeq.current) return;
      const owned = records.filter((draft) => draft.scope === scope && draft.caseId === caseId);
      for (const draft of owned) draftsRef.current.set(draft.draftId, draft);
      setDrafts([...draftsRef.current.values()]);
      const restored = owned.find((draft) => !draft.logId);
      if (restored) {
        setContent((current) => current === initialNewContent ? restored.content : current);
        setDate((current) => current === initialNewDate ? restored.date : current);
        setInternalOnly(restored.clientVisible === false);
        setComposerExpanded(true);
        // 提交前已冻结的操作号随草稿恢复为待核实，重开不丢号、不盲目重发。
        if (restored.operationId && author && !newSubmission.current) {
          const restoredOperation: LogOperationInput = {
            date: restored.date,
            content: restored.content,
            authorId: author.id,
            operationId: restored.operationId,
            ...(restored.clientVisible === false ? { clientVisible: false } : {})
          };
          newSubmission.current = restoredOperation;
          pendingOperations.current[restored.operationId] = {
            kind: 'create', caseId, operation: restoredOperation, scope,
            draftId: restored.draftId, draftVersion: restored.version
          };
          setPendingStates((current) => ({ ...current, [restored.operationId!]: 'unknown' }));
        }
      }
    }).catch((err) => {
      if (seq === draftLoadSeq.current) setDraftError(`本机草稿读取失败：${errorText(err)}`);
    });
    // 只在案件/所有者/范围变化时恢复，避免每次输入都回读。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, ownerKey, scope, visible]);

  async function syncRemoteRecords() {
    const result = await api.teamLogs(caseId, { action: 'sync', scope: '' });
    const records = { caseId, logs: result.logs, shared: result.shared };
    setTeam(records);
    setLogs((current) => current.length ? [] : current);
    setRemoteRevision((value) => value + 1);
    publish([], records, 'team');
    try { setCollabStatus(await api.getCollabStatus()); } catch { /* 保留中央已确认回执，状态另列读取错误 */ }
  }

  function removePending(operationId: string) {
    delete pendingOperations.current[operationId];
    setPendingStates((current) => {
      const next = { ...current };
      delete next[operationId];
      return next;
    });
  }

  async function cleanupSubmittedDraft(pending: PendingLogOperation) {
    if (pending.kind === 'delete') return true;
    const latest = draftsRef.current.get(pending.draftId);
    if (pending.draftVersion === undefined || !shouldDiscardSubmittedDraft({
      draftId: pending.draftId,
      draftVersion: pending.draftVersion,
      date: pending.operation.date,
      content: pending.operation.content,
      clientVisible: pending.operation.clientVisible
    }, latest)) return true; // 已有更新版或新稿，绝不能由迟响应清理。
    const result = await api.discardLogDraft(pending.draftId, {
      ownerKey: latest?.ownerKey || pending.operation.authorId,
      expectedVersion: pending.draftVersion,
      operationId: pending.operation.operationId
    });
    if (!result.ok) return false;
    draftsRef.current.delete(pending.draftId);
    setDrafts([...draftsRef.current.values()]);
    return true;
  }

  async function completePending(pending: PendingLogOperation, record?: CaseLogEntry, revision?: number, committedAt?: string) {
    const pendingOwnerKey = draftsRef.current.get(pending.draftId)?.ownerKey || pending.operation.authorId;
    // 先记录已核实状态；后续本机刷新失败也不能把中央已提交伪报成未执行。
    removePending(pending.operation.operationId);
    if (pending.kind === 'create' && record) {
      const next = [record, ...logsRef.current.filter((item) => item.id !== record.id)];
      setLogs(next);
      publish(next, teamRef.current, scope);
    }
    if (pending.kind === 'delete' && pending.logId) {
      const next = logsRef.current.filter((item) => item.id !== pending.logId);
      const currentTeam = teamRef.current;
      const nextTeam = currentTeam ? { ...currentTeam, logs: currentTeam.logs.filter((item) => item.id !== pending.logId) } : currentTeam;
      setLogs(next);
      setTeam(nextTeam);
      publish(next, nextTeam, scope);
      setDeleteConfirmation((current) => current?.operationId === pending.operation.operationId ? null : current);
      setDeleteReason('');
    }
    if (remote && pending.logId) {
      setSyncedReceipts((current) => ({
        ...current,
        [pending.logId!]: {
          at: committedAt || new Date().toISOString(),
          revision,
          operationId: pending.operation.operationId
        }
      }));
    }
    if (pending.kind === 'create' && remote && record) {
      setSyncedReceipts((current) => ({
        ...current,
        [record.id]: { at: committedAt || record.createdAt, revision: record.revision, operationId: pending.operation.operationId }
      }));
    }

    let cleanupError = '';
    try {
      const cleaned = await cleanupSubmittedDraft(pending);
      if (!cleaned) cleanupError = '正式提交已确认，但草稿已有新版本，已保留新稿。';
    } catch (err) {
      cleanupError = `正式提交已确认，但对应版本草稿清理失败：${errorText(err)}；原稿仍保留，可重试原操作完成核对。`;
    }

    // 只有编辑框仍等于本次已提交快照时才受控清态；后续输入不受影响。
    const latestNewEditor = editorSnapshots.current.get(newEditorKey);
    if (pending.kind === 'create' && activeCaseRef.current === pending.caseId
      && latestNewEditor?.content === pending.operation.content && latestNewEditor.date === pending.operation.date && !cleanupError) {
      setContent('');
      setInternalOnly(false);
      setSaved(true);
      newSubmission.current = null;
      setComposerExpanded(!timelineSidebar);
    }
    const latestEditEditor = pending.logId ? editorSnapshots.current.get(`${pending.caseId}:${pendingOwnerKey}:${pending.logId}`) : undefined;
    if (pending.kind === 'update' && pending.logId === editingId && activeCaseRef.current === pending.caseId
      && latestEditEditor?.content === pending.operation.content && latestEditEditor.date === pending.operation.date && !cleanupError) {
      setEditingId(null);
      setEditInternalOnly(false);
      delete editSubmissions.current[pending.logId];
    }
    setConflict((current) => current?.draft.operationId === pending.operation.operationId ? null : current);
    setDeleteConfirmation((current) => current?.operationId === pending.operation.operationId ? null : current);
    if (cleanupError) setError(cleanupError);
    else setError('');

    if (remote) {
      try { await syncRemoteRecords(); }
      catch (err) {
        setError(`中央回执已确认，本次已同步；本机快照刷新失败：${errorText(err)}。请勿重复提交。`);
      }
    } else if (pending.kind !== 'create' || !record) {
      await load();
    }
    onDataChanged?.();
    onNotify?.(pending.kind === 'delete'
      ? remote ? '中央回执已确认，日志删除已同步' : '已删除该条工作日志（仅本机，可从已删除恢复）'
      : pending.kind === 'update'
        ? remote ? '中央回执已确认，日志修改已同步' : '工作日志已更新（仅本机）'
        : remote ? '中央回执已确认，新日志已同步' : '工作日志已保存（仅本机）');
  }

  async function presentConflict(pending: PendingLogOperation, err: unknown) {
    const parsed = readRevisionConflict(err);
    const target = view.timeline.find((item) => item.id === pending.logId);
    let openedVersion = parsed?.openedVersion;
    let currentVersion = parsed?.currentVersion;
    let readError = '';
    if (!currentVersion && pending.logId) {
      try {
        const result = await api.listCaseLogVersions(caseId, pending.logId, scope);
        currentVersion = newestLogVersion(result.versions);
        if (!openedVersion) openedVersion = result.versions.find((item) => item.revision === pending.expectedRevision);
      } catch (versionError) {
        readError = `最新版读取失败：${errorText(versionError)}`;
      }
    }
    if (!openedVersion && target && pending.expectedRevision !== undefined) {
      openedVersion = versionFromEntry(target, pending.expectedRevision, pending.operation.operationId);
    }
    if (pending.logId && pending.expectedRevision !== undefined) {
      setConflict({
        logId: pending.logId,
        expectedRevision: pending.expectedRevision,
        openedVersion,
        currentVersion,
        draft: {
          date: pending.operation.date,
          content: pending.operation.content,
          operationId: pending.operation.operationId
        },
        error: readError
      });
    }
    removePending(pending.operation.operationId);
    setError('检测到 REVISION_CONFLICT：未提交、未覆盖，已保留我的草稿。请对照三方内容后选择保留或另存新日志。');
  }

  async function handleWriteFailure(pending: PendingLogOperation, err: unknown) {
    if ((pending.kind === 'update' || pending.kind === 'delete') && readRevisionConflict(err)) {
      await presentConflict(pending, err);
      return;
    }
    if (readRevisionConflict(err)) {
      removePending(pending.operation.operationId);
      setError(`版本已变化：${errorText(err)}；未自动套用最新版或重试，请重新核对。`);
      return;
    }
    if (isUncertainWrite(err)) {
      setPendingStates((current) => ({ ...current, [pending.operation.operationId]: 'unknown' }));
      setError('保存结果待核实，原稿与操作号已保留；正在按原操作号回查，不会自动重发。');
      try {
        const result = await api.getCollabOperation(pending.operation.operationId);
        if (isCommittedOperation(result)) {
          const receipt = operationReceipt(result);
          await completePending(pending, undefined, receipt?.revision, receipt?.committedAt);
        } else {
          setPendingStates((current) => ({ ...current, [pending.operation.operationId]: result.state || 'unknown' }));
          setError(result.state === 'not_found'
            ? '权威回查未找到原操作；可用同一操作号重新提交完全相同原请求，或先保留草稿。'
            : `保存结果待核实（${result.state || 'unknown'}），原稿已保留；请稍后回查原操作。`);
        }
      } catch (queryError) {
        setError(`保存结果待核实：${errorText(err)}；回查也未完成（${errorText(queryError)}）。原稿未清理，禁止盲目重试。`);
      }
      return;
    }
    removePending(pending.operation.operationId);
    setError(`${pending.kind === 'create' ? '保存' : pending.kind === 'update' ? '编辑' : '删除'}失败：${errorText(err)}；原稿仍保留。`);
  }

  function registerPending(pending: PendingLogOperation) {
    pendingOperations.current[pending.operation.operationId] = pending;
    setPendingStates((current) => ({ ...current, [pending.operation.operationId]: 'processing' }));
  }

  function pendingBlocks(operation: LogOperationInput | null, dateValue: string, contentValue: string): boolean {
    if (!operation || operation.date !== dateValue || operation.content !== contentValue) return false;
    const state = pendingStates[operation.operationId];
    return Boolean(state && state !== 'not_found' && state !== 'rejected');
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const raw = content;
    if (saving || !date || !raw.trim() || !author || teamWriteDisabled) return;
    const operation = reuseLogOperation(newSubmission.current, {
      date,
      content: raw,
      authorId: author.id,
      ...(internalOnly ? { clientVisible: false } : {})
    }, () => newLogOperationId('create'));
    const sameContentPending = Object.values(pendingOperations.current).some((pending) =>
      pending.kind === 'create' &&
      pending.caseId === caseId &&
      pending.operation.date === date &&
      pending.operation.content === raw &&
      pendingStates[pending.operation.operationId] !== 'not_found' &&
      pendingStates[pending.operation.operationId] !== 'rejected');
    if (pendingBlocks(operation, date, raw) || sameContentPending) {
      setError('相同内容已有操作待核实，请先按原操作号回查；不要重复提交相同内容。');
      return;
    }
    newSubmission.current = operation;
    const snapshot: EditorSnapshot = {
      caseId, ownerKey, scope, date, content: raw,
      ...(internalOnly ? { clientVisible: false } : {}),
      operationId: operation.operationId
    };
    setSaving(true);
    setError('');
    setSaved(false);
    let pending: PendingLogOperation | undefined;
    try {
      const draft = await saveDraftSafely(snapshot);
      if (!draft) throw new Error('提交前草稿未能落盘');
      pending = {
        kind: 'create', caseId, operation, scope,
        draftId: draft.draftId, draftVersion: draft.version
      };
      registerPending(pending);
      const record = await api.addCaseLog(caseId, operation);
      await completePending(pending, record, record.revision, record.createdAt);
    } catch (err) {
      if (pending) await handleWriteFailure(pending, err);
      else setError(`保存失败：${errorText(err)}；尚未发出正式新增请求。`);
    } finally {
      setSaving(false);
    }
  }

  async function ensureRevision(entry: CaseLogEntry): Promise<number | undefined> {
    if (entry.revision !== undefined) return entry.revision;
    setRevisionLoadingId(entry.id);
    try {
      let result = await api.listCaseLogVersions(caseId, entry.id, scope);
      if (!result.versions.length && !remote) {
        await api.establishCaseLogBaseline(caseId, entry.id);
        result = await api.listCaseLogVersions(caseId, entry.id, scope);
      }
      const latest = newestLogVersion(result.versions);
      if (latest) {
        setLogs((current) => current.map((item) => item.id === entry.id ? { ...item, revision: latest.revision } : item));
        setTeam((current) => current ? { ...current, logs: current.logs.map((item) => item.id === entry.id ? { ...item, revision: latest.revision } : item) } : current);
      }
      return latest?.revision;
    } finally {
      setRevisionLoadingId(null);
    }
  }

  async function openEdit(entry: CaseLogEntry) {
    if ((!remote && entry.teamReadOnly) || teamWriteDisabled) return;
    setDeleteConfirmation(null);
    setConflict(null);
    const draft = draftsRef.current.get(caseLogDraftId(ownerKey, caseId, entry.id));
    setEditingId(entry.id);
    setEditDate(draft?.date ?? entry.date);
    setEditContent(draft?.content ?? entry.content);
    setEditInternalOnly(draft && draft.clientVisible !== undefined ? draft.clientVisible === false : entry.clientVisible === false);
    setEditBaseRevision(draft?.baseRevision ?? entry.revision);
    setError('');
    if (entry.revision === undefined) {
      try {
        const current = await ensureRevision(entry);
        // 有恢复草稿时保留其打开版本；没有草稿才固定刚读到的当前版。
        setEditBaseRevision((existing) => existing ?? current);
      } catch (err) {
        setError(`无法核实打开时版本：${errorText(err)}；仍可保留草稿，但核实前禁止提交。`);
      }
    }
  }

  async function saveEdit(logId: string) {
    const target = view.timeline.find((item) => item.id === logId && (remote || !item.teamReadOnly));
    const raw = editContent;
    if (!target || !raw.trim() || !editDate || !author || editBaseRevision === undefined || updatingId || teamWriteDisabled) return;
    const previous = editSubmissions.current[logId];
    const purpose = !remote ? { clientVisible: editInternalOnly ? false : true } : {};
    const operation = previous && previous.expectedRevision === editBaseRevision
      ? reuseLogOperation(previous, { date: editDate, content: raw, authorId: author.id, ...purpose }, () => newLogOperationId('update'))
      : { date: editDate, content: raw, authorId: author.id, operationId: newLogOperationId('update'), expectedRevision: editBaseRevision, ...purpose };
    const fixed = { ...operation, expectedRevision: editBaseRevision };
    editSubmissions.current[logId] = fixed;
    if (pendingBlocks(fixed, editDate, raw)) {
      setError('该修改已有操作待核实，请先回查原操作；不会改用最新版自动重试。');
      return;
    }
    const snapshot: EditorSnapshot = {
      caseId, ownerKey, scope, logId, baseRevision: editBaseRevision, date: editDate, content: raw,
      ...(!remote && editInternalOnly ? { clientVisible: false } : {}),
      operationId: fixed.operationId
    };
    setUpdatingId(logId);
    setError('');
    let pending: PendingLogOperation | undefined;
    try {
      const draft = await saveDraftSafely(snapshot);
      if (!draft) throw new Error('提交前草稿未能落盘');
      pending = {
        kind: 'update', caseId, logId, operation: fixed, expectedRevision: editBaseRevision, scope,
        draftId: draft.draftId, draftVersion: draft.version
      };
      registerPending(pending);
      const result = await api.updateCaseLog(caseId, logId, {
        date: fixed.date,
        content: fixed.content,
        expectedRevision: editBaseRevision,
        operationId: fixed.operationId,
        ...(!remote ? { clientVisible: editInternalOnly } : {}),
        scope
      });
      const log = 'log' in result ? result.log : undefined;
      await completePending(pending, log, 'revision' in result ? result.revision : log?.revision);
    } catch (err) {
      if (pending) await handleWriteFailure(pending, err);
      else setError(`编辑失败：${errorText(err)}；尚未发出正式修改请求。`);
    } finally {
      setUpdatingId(null);
    }
  }

  async function beginDelete(entry: CaseLogEntry) {
    if ((!remote && entry.teamReadOnly) || deletingId || teamWriteDisabled) return;
    setEditingId(null);
    setConflict(null);
    setError('');
    try {
      // 列表应带所见版本；缺失时先读取当前版本，删除确认固定该版本，旧窗口不得覆盖新版。
      const revision = await ensureRevision(entry);
      if (revision === undefined) throw new Error('历史接口未返回当前版本');
      const existing = deleteConfirmation?.logId === entry.id && deleteConfirmation.expectedRevision === revision
        ? deleteConfirmation
        : null;
      setDeleteConfirmation(existing || {
        logId: entry.id,
        expectedRevision: revision,
        operationId: newLogOperationId('delete'),
        date: entry.date,
        content: entry.content
      });
      setDeleteReason('');
    } catch (err) {
      setError(`删除前版本核实失败：${errorText(err)}；未发起删除。`);
    }
  }

  async function executeDelete() {
    const fixed = deleteConfirmation;
    if (!fixed || !author || deletingId) return;
    const operation: LogOperationInput = {
      date: fixed.date,
      content: fixed.content,
      operationId: fixed.operationId,
      authorId: author.id
    };
    if (pendingBlocks(operation, fixed.date, fixed.content)) {
      setError('该删除操作结果待核实，请先回查原操作号，不要再次确认删除。');
      return;
    }
    setDeletingId(fixed.logId);
    setError('');
    const existingPending = pendingOperations.current[fixed.operationId];
    const pending: PendingLogOperation = existingPending || {
      kind: 'delete', caseId, logId: fixed.logId, operation,
      expectedRevision: fixed.expectedRevision, scope,
      draftId: caseLogDraftId(ownerKey, caseId, fixed.logId),
      reason: deleteReason
    };
    registerPending(pending);
    try {
      if (!pending.confirmationId) {
        const confirmed = await api.createCollabConfirmation({
          operationId: fixed.operationId,
          reason: deleteReason || '用户在日志面板二次确认删除所见版本',
          userConfirmed: true,
          action: 'delete',
          targetIds: [fixed.logId],
          expectedRevisions: [fixed.expectedRevision]
        });
        pending.confirmationId = confirmed.confirmation.confirmationId;
      }
      const result = await api.deleteCaseLog(caseId, fixed.logId, {
        expectedRevision: fixed.expectedRevision,
        operationId: fixed.operationId,
        confirmationId: pending.confirmationId,
        ...(pending.reason ? { reason: pending.reason } : {})
      });
      await completePending(pending, undefined, 'revision' in result ? result.revision : undefined);
    } catch (err) {
      await handleWriteFailure(pending, err);
    } finally {
      setDeletingId(null);
    }
  }

  async function checkPending(operationId: string) {
    const pending = pendingOperations.current[operationId];
    if (!pending || checkingOperation) return;
    setCheckingOperation(operationId);
    setError('');
    try {
      const result = await api.getCollabOperation(operationId);
      setPendingStates((current) => ({ ...current, [operationId]: result.state || 'unknown' }));
      if (isCommittedOperation(result)) {
        const receipt = operationReceipt(result);
        await completePending(pending, undefined, receipt?.revision, receipt?.committedAt);
      } else if (result.state === 'rejected') {
        removePending(operationId);
        setError(`原操作已被明确拒绝：${('message' in result && result.message) || '请核对后重新操作'}；草稿仍保留。`);
      } else {
        setError(result.state === 'not_found'
          ? '权威回查未找到原操作；现在可重新提交完全相同的原请求，操作号保持不变。'
          : `原操作仍为 ${result.state || 'unknown'}；未重发、未清稿。`);
      }
    } catch (err) {
      setError(`原操作回查失败：${errorText(err)}；继续保留待核实状态和原稿。`);
    } finally {
      setCheckingOperation('');
    }
  }

  function saveConflictAsNew() {
    if (!conflict || !author) return;
    setDate(conflict.draft.date);
    setContent(conflict.draft.content);
    newSubmission.current = null;
    setComposerExpanded(true);
    setEditingId(null);
    setConflict(null);
    setError('已另存为新日志草稿；原冲突草稿仍保留，只有明确点击保存才会新增独立记录。');
  }

  const acceptsDeadlineDrop = (transfer: DataTransfer | null): boolean =>
    Boolean(onDropDeadlineId && transfer && transfer.types.includes(DEADLINE_DRAG_MIME));
  const shellClass = timelineSidebar
    ? 'relative flex h-full min-h-0 w-[390px] shrink-0 flex-col border-r border-[#e2e7ee] bg-white overflow-hidden'
    : compactColumn
      ? 'relative flex h-full min-h-0 flex-col rounded-xl border border-slate-200 bg-white overflow-hidden'
      : 'relative mx-auto max-w-3xl space-y-4 px-5 pb-5 text-xs text-slate-700';
  const scrollBodyClass = timelineSidebar
    ? 'flex-1 min-h-0 overflow-y-auto thin-scroll divide-y divide-[#f0f2f6] text-xs text-slate-700 bg-white'
    : compactColumn
      ? 'flex-1 min-h-0 overflow-y-auto thin-scroll p-3.5 space-y-3 text-xs text-slate-700 bg-[#fafbfc]'
      : 'space-y-4 text-xs text-slate-700';
  const newPending = pendingBlocks(newSubmission.current, date, content);
  const editPending = pendingBlocks(editingId ? editSubmissions.current[editingId] || null : null, editDate, editContent);
  const pendingEntries = Object.entries(pendingStates).filter(([, state]) => state !== 'rejected');
  const currentDraftCount = drafts.filter((draft) => draft.caseId === caseId && draft.scope === scope).length;
  const lastSyncedAt = collabStatus.lastSyncedAt || Object.values(syncedReceipts).sort((a, b) => b.at.localeCompare(a.at))[0]?.at;

  const exportControls = <CaseLogExportControls
    personalV2ProfileId={effectivePersonalV2?.profileId}
    caseId={caseId}
    caseName={view.timeline[0]?.caseName}
    scope={scope}
    hasCustomerLogs={view.customerExport.length > 0}
    compact={compactColumn || timelineSidebar}
    initialClientPlan={initialClientExportPlan}
    onInitialClientPlanConsumed={onClientExportPlanConsumed}
    onDocumentsChanged={onDocumentsChanged}
    onPreviewDocument={onPreviewDocument}
    onNotify={onNotify}
  />;

  const teamControls = visible ? <TeamLogControls
    key={caseId}
    caseId={caseId}
    author={author?.name}
    revision={logs}
    remoteRevision={remoteRevision}
    collabStatus={collabStatus}
    onCollabStatus={setCollabStatus}
    onRecords={(records) => {
      setTeam(records);
      if (remote) setLogs((current) => current.length ? [] : current);
      publish(remote ? [] : logs, records, scope);
    }}
    initialStatus={initialTeamStatus}
    compact={compactColumn || timelineSidebar}
  /> : null;

  const statusStrip = <div className="shrink-0 border-b border-slate-100 bg-white px-3.5 py-1.5 text-[10.5px] text-slate-500" data-testid="case-log-sync-status">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className={`rounded border px-1.5 py-0.5 ${remote ? 'border-teal-200 bg-teal-50 text-teal-800' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>{remote ? '团队中央' : '仅本机'}</span>
      <span>本机草稿 {currentDraftCount}</span>
      <span>待核实 {pendingEntries.length}</span>
      <span>冲突 {conflict ? 1 : collabStatus.conflictCount}</span>
      <span>最后同步：{lastSyncedAt ? new Date(lastSyncedAt).toLocaleString('zh-CN') : remote ? '尚无' : '不适用（私有保存）'}</span>
      <span>核权：{remote ? (collabStatus.accessState === 'verified' ? '已验证' : '未验证/待核实') : '仅本机私有'}</span>
      <span>授权至：{collabStatus.effectiveAuthorizationUntil ? new Date(collabStatus.effectiveAuthorizationUntil).toLocaleString('zh-CN') : remote ? '未知' : '不适用'}</span>
      <span>中央持久确认：{remote ? (collabStatus.centralDurableConfirmed ? '已确认' : '未确认/未知') : '不适用'}</span>
      <span>设备版本：{remote ? (collabStatus.deviceVersionConfirmed ? '已确认' : '未知') : '不适用'}</span>
    </div>
    {teamWriteDisabled && <p className="mt-1 text-amber-700">中央当前 degraded/stale 或未配置，团队新增、修改、删除已禁写；草稿仍可保全。</p>}
    {pendingEntries.length > 0 && <div className="mt-1 flex flex-wrap gap-1.5">{pendingEntries.map(([operationId, state]) => <button key={operationId} type="button" disabled={checkingOperation === operationId} onClick={() => void checkPending(operationId)} className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-amber-900 cursor-pointer">回查 {state} · {operationId.slice(0, 28)}</button>)}</div>}
  </div>;

  return <section
    aria-label="本案办案日志"
    data-testid="case-log-drop-zone"
    className={shellClass}
    onDragOver={(event) => {
      if (!acceptsDeadlineDrop(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setIsDropActive(true);
    }}
    onDragLeave={(event) => {
      if (event.currentTarget.contains(event.relatedTarget as Node)) return;
      setIsDropActive(false);
    }}
    onDrop={(event) => {
      if (!acceptsDeadlineDrop(event.dataTransfer)) return;
      event.preventDefault();
      setIsDropActive(false);
      const deadlineId = event.dataTransfer.getData(DEADLINE_DRAG_MIME);
      if (!deadlineId || !onDropDeadlineId || dropping) return;
      setDropping(true);
      void Promise.resolve(onDropDeadlineId(deadlineId)).finally(() => setDropping(false));
    }}
  >
    {isDropActive && <div data-testid="case-log-drop-overlay" className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#b42343] bg-[#fdf4f6]/95 px-4 text-center backdrop-blur-[1px]">
      <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#f9edf0] text-[#b42343]"><ArrowDownToLine className="h-5 w-5" /></div>
      <div className="text-sm font-semibold text-[#64283a]">松开将该待办转为本案办案日志</div>
      <div className="text-xs text-[#8f6471]">{autoCompleteOnDrop ? '当前设置：转日志后自动办结原待办' : '当前设置：保留原待办当前状态'}</div>
    </div>}

    {(compactColumn || timelineSidebar) && <header className={`shrink-0 border-b border-[#edf0f4] bg-white px-4 ${timelineSidebar ? 'py-2' : 'py-3 space-y-2'}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2"><h3 className={`${timelineSidebar ? 'text-[13px]' : 'text-sm'} whitespace-nowrap font-semibold text-slate-900`}>办案工作日志</h3>{timelineSidebar && <span className="rounded-full bg-[#e9edf3] px-1.5 text-[10.5px] leading-4 text-slate-600 tabular-nums">{view.totalCount}</span>}</div>
        <div className="flex shrink-0 items-center gap-1.5">
          {timelineSidebar && <button type="button" onClick={() => setFolderCollabOpen(true)} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">文件夹协作</button>}
          <button type="button" onClick={() => setDeletedOpen(true)} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">已删除</button>
          <button type="button" onClick={() => void load()} title="刷新日志" className="rounded border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 cursor-pointer"><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
        </div>
      </div>
      {exportControls}
      {!timelineSidebar && onToggleAutoCompleteOnDrop && <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none"><input type="checkbox" checked={autoCompleteOnDrop} onChange={(event) => onToggleAutoCompleteOnDrop(event.target.checked)} className="accent-[#b42343]" /><span>拖入转日志时自动办结原待办</span>{dropping && <span className="ml-1 text-[#b42343]">正在转入…</span>}</label>}
    </header>}

    {timelineSidebar && <div className="shrink-0 border-b border-[#edf0f4] bg-[#fafbfc] px-3.5 py-2.5 text-xs">
      {composerExpanded ? <form onSubmit={(event) => void save(event)} className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]"><input aria-label="办理日期" type="date" required value={date} onChange={(event) => { setDate(event.target.value); setSaved(false); }} className="field-control px-2 py-1 text-xs" /><span className="text-slate-500">记录人：<strong className={author ? 'font-medium text-slate-800' : 'text-amber-700'}>{author?.name || '未设置'}</strong></span></div>
        <textarea autoFocus aria-label="办案记录内容" rows={3} required maxLength={20000} value={content} onChange={(event) => { setContent(event.target.value); setSaved(false); }} placeholder="输入工作日志正文；首尾空白和原始换行会保留…" className="field-control w-full px-2.5 py-1.5 text-xs leading-5" />
        <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none"><input type="checkbox" checked={internalOnly} onChange={(event) => setInternalOnly(event.target.checked)} className="accent-[#b42343]" /><span>不可对客（仅内部记录，导出客户版时默认排除）</span></label><p className="text-[10.5px] leading-4 text-slate-500">{logDisclosureNotice}</p>
        <div className="flex items-center justify-between gap-2"><div className="min-w-0 text-[11px]">{!author && <span className="text-amber-700">请先在设置中选署名</span>}{newDraft && <span role="status" className="text-slate-500">本机草稿 v{newDraft.version} · {new Date(newDraft.updatedAt).toLocaleTimeString('zh-CN')}</span>}{saved && <span role="status" className="text-emerald-700">{remote ? '已同步' : '仅本机 · 已保存'}</span>}{newPending && <span className="text-amber-700">待核实</span>}</div><div className="flex shrink-0 items-center gap-1.5"><button type="button" onClick={() => setComposerExpanded(false)} className="btn-secondary cursor-pointer px-2.5 py-1 text-[11px]">收起</button><button type="submit" disabled={saving || !content.trim() || !date || !author || teamWriteDisabled || newPending} className="brand-primary cursor-pointer px-2.5 py-1 text-[11px] text-white disabled:opacity-50">{saving ? '保存中…' : newPending ? '待核实' : newSubmission.current ? '重试原保存' : '保存'}</button></div></div>
      </form> : <div className="space-y-1"><button type="button" onClick={() => setComposerExpanded(true)} className="flex h-8.5 w-full cursor-text items-center gap-2 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-left text-xs hover:border-slate-400"><span className="shrink-0 border-r border-slate-200 pr-2 font-medium text-slate-600 tabular-nums">{date.slice(5)}</span><span className="min-w-0 flex-1 truncate text-slate-400">{newDraft ? '恢复本机草稿，点击继续…' : `记一条新日志（${author?.name || '未署名'}），点击展开…`}</span><span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">{newDraft ? '草稿' : '新增'}</span></button>{saved && <span role="status" className="block text-[11px] text-emerald-700">{remote ? '已同步' : '仅本机 · 已保存'}</span>}</div>}
    </div>}

    {effectivePersonalV2 && <div className="px-3.5 pt-3"><PersonalLogV2Panel {...effectivePersonalV2} caseName={effectivePersonalV2.caseName} /></div>}
    {statusStrip}
    {(error || draftError) && <div className={`${timelineSidebar ? 'shrink-0 border-b border-rose-100' : 'mt-2'} space-y-1 bg-rose-50 px-3.5 py-2 text-[11px] leading-5 text-rose-700`}>{error && <p role="alert">{error}</p>}{draftError && <p role="alert">{draftError}</p>}</div>}
    {(compactColumn || timelineSidebar) && teamControls}

    <div className={scrollBodyClass}>
      {!compactColumn && !timelineSidebar && <div className="space-y-3"><div className="flex items-center justify-between gap-3"><div><h3 className="text-sm font-semibold text-slate-900">办案工作日志</h3><p className="mt-0.5 text-[11px] text-slate-400">客户版仅含获准业务记录；本机备份须完成隔离回读验证。</p></div><button type="button" onClick={() => setDeletedOpen(true)} className="btn-secondary px-3 py-1.5 cursor-pointer">已删除</button></div>{exportControls}</div>}
      {!compactColumn && !timelineSidebar && teamControls}
      {!timelineSidebar && <form onSubmit={(event) => void save(event)} className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
        <div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-2">办理日期<input aria-label="办理日期" type="date" required value={date} onChange={(event) => { setDate(event.target.value); setSaved(false); }} className="field-control px-2 py-1" /></label><span className="text-slate-500">记录人：<strong className={`font-medium ${author ? 'text-slate-800' : 'text-amber-700'}`}>{author?.name || '未设置'}</strong></span></div>
        <textarea aria-label="办案记录内容" rows={3} required maxLength={20000} value={content} onChange={(event) => { setContent(event.target.value); setSaved(false); }} placeholder="例如：与委托人核对证据清单，补充转账凭证" className="field-control w-full px-3 py-2 leading-5" />
        <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none"><input type="checkbox" checked={internalOnly} onChange={(event) => setInternalOnly(event.target.checked)} className="accent-[#b42343]" /><span>不可对客（仅内部记录，导出客户版时默认排除）</span></label><p className="text-[10.5px] leading-4 text-slate-500">{logDisclosureNotice}</p>
        <div className="flex flex-wrap items-center gap-2"><button type="submit" disabled={saving || !content.trim() || !date || !author || teamWriteDisabled || newPending} className="brand-primary cursor-pointer px-3 py-1.5 text-xs text-white disabled:opacity-50">{saving ? '正在保存…' : newPending ? '待核实' : '保存办案日志'}</button>{!author && <span className="text-amber-700">请先在「设置 → 我的署名」中选择记录人</span>}{newDraft && <span role="status" className="text-slate-500">本机草稿 v{newDraft.version}</span>}{saved && <span role="status" className="text-emerald-700">{remote ? '已同步' : '仅本机 · 已保存'}</span>}</div>
      </form>}

      {conflict && <section role="alert" aria-label="日志版本冲突三方对照" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
        <h4 className="font-semibold">REVISION_CONFLICT · 打开时第 {conflict.expectedRevision} 版{conflict.currentVersion ? `，最新第 ${conflict.currentVersion.revision} 版` : '，最新版待读取'}</h4>
        <p className="mt-1 text-[11px]">未强制覆盖、未自动重试。我的草稿操作号 {conflict.draft.operationId} 保持固定；可继续保留或另存独立新日志。</p>
        <div className="mt-2 grid grid-cols-3 gap-2">
          <div className="rounded border border-amber-200 bg-white p-2"><strong>打开时的版本</strong><p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px]">{conflict.openedVersion?.content ?? '原打开正文不可用'}</p></div>
          <div className="rounded border border-amber-200 bg-white p-2"><strong>最新版</strong><p className="mt-1 text-[11px] text-slate-500">{conflict.currentVersion ? `${conflict.currentVersion.authorName || conflict.currentVersion.actorMemberUuid || '未知修改人'} · ${new Date(conflict.currentVersion.createdAt).toLocaleString('zh-CN')}` : conflict.error || '未取得'}</p><p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px]">{conflict.currentVersion?.content || ''}</p></div>
          <div className="rounded border border-[#d9aeb9] bg-white p-2"><strong>我的草稿</strong><p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px]">{conflict.draft.content}</p></div>
        </div>
        <div className="mt-2 flex justify-end gap-2"><button type="button" onClick={() => setConflict(null)} className="btn-secondary px-2.5 py-1 cursor-pointer">保留草稿并继续编辑</button><button type="button" onClick={saveConflictAsNew} className="btn-secondary px-2.5 py-1 cursor-pointer">另存为新日志草稿</button></div>
      </section>}

      <div className={timelineSidebar ? 'divide-y divide-[#f0f2f6]' : 'space-y-2.5'}>
        {loading ? <p className="px-4 py-4 text-slate-500">正在读取办案日志…</p> : !view.timeline.length && <div className={timelineSidebar ? 'px-4 py-10 text-center text-xs text-slate-400' : 'rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-400'}>{readFailed ? '日志读取失败，暂不能确认是否为空；请点击上方刷新重试。' : '本案暂无办案日志；可新增记录，或从「已删除」核对历史。'}</div>}
        {view.timeline.map((entry) => {
          const writable = remote || !entry.teamReadOnly;
          const isEditing = writable && editingId === entry.id;
          const isConfirmingDelete = writable && deleteConfirmation?.logId === entry.id;
          const entryDraft = draftsRef.current.get(caseLogDraftId(ownerKey, caseId, entry.id));
          const pending = Object.values(pendingOperations.current).find((item) => item.logId === entry.id && pendingStates[item.operation.operationId]);
          const receipt = syncedReceipts[entry.id];
          return <article key={entry.id} data-log-id={entry.id} className={timelineSidebar ? 'group bg-white px-4 py-3 hover:bg-[#fafbfc]' : 'rounded-xl border border-slate-200 bg-white p-3.5'}>
            {isEditing ? <div className="space-y-2">
              <div className="flex items-center justify-between gap-2"><label className="flex items-center gap-2 text-[11px] text-slate-600">日期<input type="date" aria-label="修改日志日期" value={editDate} onChange={(event) => setEditDate(event.target.value)} className="field-control px-2 py-1 text-xs" /></label><span className="text-[10px] text-slate-400">打开时版本：{editBaseRevision ?? '正在核实'}{editDraft ? ` · 本机草稿 v${editDraft.version}` : ''}</span></div>
              <textarea aria-label="修改日志正文" rows={3} value={editContent} onChange={(event) => setEditContent(event.target.value)} className="field-control w-full px-2.5 py-1.5 text-xs" />
              {!remote && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none">
                  <input type="checkbox" checked={editInternalOnly} onChange={(event) => setEditInternalOnly(event.target.checked)} className="accent-[#b42343]" />
                  <span>不可对客（内部记录，导出客户版时排除）</span>
                </label>
              )}
              <div className="flex justify-end gap-1.5"><button type="button" onClick={() => setEditingId(null)} className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer"><X className="h-3 w-3" />取消</button><button type="button" disabled={updatingId === entry.id || revisionLoadingId === entry.id || !editContent.trim() || !editDate || editBaseRevision === undefined || teamWriteDisabled || editPending} onClick={() => void saveEdit(entry.id)} className="brand-primary flex items-center gap-1 px-2.5 py-1 text-[11px] text-white disabled:opacity-50 cursor-pointer"><Check className="h-3 w-3" />{updatingId === entry.id ? '保存中…' : editPending ? '待核实' : '保存修改'}</button></div>
            </div> : <>
              <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex min-w-0 flex-wrap items-center gap-2"><time dateTime={entry.date} className="font-medium text-slate-600">{entry.date}</time><span className="text-slate-400">{entry.authorName || '未署名'}</span>{entry.revision !== undefined && <span className="text-[10px] text-slate-400">v{entry.revision}</span>}
                {remote ? <span className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 text-[10px] text-teal-700">{receipt ? `已同步 · ${new Date(receipt.at).toLocaleTimeString('zh-CN')}` : '团队正式版本'}</span> : !entry.teamReadOnly && <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-600">仅本机</span>}
                {!remote && entry.teamReadOnly && <span className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 text-[10px] text-teal-700">团队 · 只读</span>}
                {!remote && view.shared.includes(entry.id) && <span className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 text-[10px] text-teal-700" title="删除时将追加撤回通知，共享原文仍保留">已加入同步</span>}
                {entryDraft && <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">本机草稿 v{entryDraft.version}</span>}
                {pending && <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-800">待核实</span>}
                {conflict?.logId === entry.id && <span className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] text-rose-800">发生冲突</span>}
                {entry.sourceDeadlineId && <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">源自待办</span>}
                {entry.clientVisible === false && <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-800">内部记录 · 不对客</span>}
              </div>
              <div className="flex items-center gap-1"><button type="button" onClick={() => setHistoryTarget({ log: entry })} title="版本历史" aria-label={`版本历史 ${entry.date}`} className="rounded border border-slate-200 p-1 text-slate-400 hover:bg-slate-50 hover:text-slate-700 cursor-pointer"><History className="h-3 w-3" /></button>{writable && <><button type="button" onClick={() => void openEdit(entry)} title="编辑该条日志" aria-label={`编辑日志 ${entry.date}`} className="rounded border border-slate-200 p-1 text-slate-400 hover:bg-slate-50 hover:text-slate-700 cursor-pointer"><Pencil className="h-3 w-3" /></button><button type="button" disabled={revisionLoadingId === entry.id} onClick={() => void beginDelete(entry)} title="删除该条日志" aria-label={`删除日志 ${entry.date}`} className="rounded border border-slate-200 p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"><Trash2 className="h-3 w-3" /></button></>}</div></div>
              <p className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed text-slate-800">{entry.content}</p>
              {entryDraft && !isEditing && <button type="button" onClick={() => void openEdit(entry)} className="mt-1 text-[11px] text-blue-700 underline cursor-pointer">继续本机草稿（基于第 {entryDraft.baseRevision ?? '未知'} 版）</button>}
              {isConfirmingDelete && deleteConfirmation && <div className="mt-2.5 space-y-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px]"><span className="text-rose-800">{caseLogDeleteNotice(!remote && view.shared.includes(entry.id))} 固定所见第 {deleteConfirmation.expectedRevision} 版，操作号 {deleteConfirmation.operationId}。</span><textarea aria-label="删除原因" rows={1} value={deleteReason} disabled={Boolean(pendingOperations.current[deleteConfirmation.operationId])} onChange={(event) => setDeleteReason(event.target.value)} placeholder="删除原因（可选，提交后固定）" className="field-control w-full bg-white px-2 py-1" /><div className="flex justify-end gap-1.5"><button type="button" disabled={deletingId === entry.id} onClick={() => setDeleteConfirmation(null)} className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-600 cursor-pointer">取消</button><button type="button" disabled={deletingId === entry.id || Boolean(pending && pendingStates[pending.operation.operationId] !== 'not_found')} onClick={() => void executeDelete()} className="rounded bg-rose-700 px-2 py-0.5 font-medium text-white disabled:opacity-50 cursor-pointer">{deletingId === entry.id ? '删除中…' : '确认删除所见版本'}</button></div></div>}
            </>}
          </article>;
        })}
      </div>
    </div>
    {timelineSidebar && <footer className="flex h-9 shrink-0 items-center justify-between border-t border-[#edf0f4] bg-[#fafbfc] px-4 text-[11px] text-slate-400"><span>私有记录仅本机 · 中央回执确认才标已同步</span><span className="tabular-nums">共 {view.totalCount} 条</span></footer>}
    {deletedOpen && <DeletedCaseLogs caseId={caseId} scope={scope} onClose={() => setDeletedOpen(false)} onRestore={(version) => { setDeletedOpen(false); setHistoryTarget({ log: { id: version.logId, caseName: version.caseName }, deletedVersion: version }); }} />}
    {historyTarget && <CaseLogHistory caseId={caseId} log={historyTarget.log} scope={scope} deletedVersion={historyTarget.deletedVersion} onClose={() => setHistoryTarget(null)} onRestored={async () => { await load(); setRemoteRevision((value) => value + 1); onDataChanged?.(); }} onNotify={onNotify} />}
    <FolderCollabPanel
      open={folderCollabOpen && visible && timelineSidebar}
      caseId={caseId}
      caseName={view.timeline[0]?.caseName || initialLogs?.[0]?.caseName || personalV2?.caseName || folderCaseName || caseId}
      initialTab="logs"
      onClose={() => setFolderCollabOpen(false)}
    />
  </section>;
}
