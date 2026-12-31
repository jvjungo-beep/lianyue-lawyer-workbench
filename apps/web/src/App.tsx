import { pollingReviewId, reviewRequest } from './criminalReviewPolling';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CaseDocument,
  DeadlineParseResult,
  CaseProfile,
  CaseSummary,
  ChatMessageRecord,
  ChatThreadRecord,
  CriminalReviewOperationView,
  QwenReasoningEffort,
  RuntimeSettingsPublic,
  IncrementalScanStatus,
  LogExportPreview,
  TaskRunRecord,
  SkillInfo
} from '@litigation/shared';
import {
  api,
  CaseActivationEpoch,
  CHAT_CANCEL_CONFIRMED,
  CHAT_CASE_ACTIVATION_ABORT,
  selectCurrentCaseDocument,
  type CaseActivationToken,
  type LedgerStatus
} from './api';
import { readCaseLogCount } from './caseLogTeam';
import { ThreadMessageCoordinator } from './chatThreadLifecycle';
import { leaveGuard, protectDirtyPreview as requestPreviewLeave } from './leaveGuard';
import { flushProtectedDrafts } from './useProtectedDraft';
import { AUTHOR_CHANGE_PENDING_EVENT, readWorkAuthor, useWorkAuthor } from './workAuthor';
import { useTaskRun, notifyTaskChange } from './useTaskRun';
import { beginRead, failRead, succeedRead, createConversationReads, conversationIssue, readConversation, exactTask, taskAnchor } from './caseConversationLoad';
import { createTaskStore, type WorkbenchTaskStore } from './taskStore';
import { resolveLastThread, clearLastThread, readLastThread, rememberLastThread } from './lastThread';
import { commandDraftOwnerKey } from './commandDraft';
import type { CommandOptions } from './components/CaseCommandBar';
import type { BulkCaseViewSnapshot } from './bulkCaseActions';
import { createCaseCommandController } from './caseCommandController';
import type { CommandPrefillRequest } from './commandPrefill';
import { LedgerOnboarding } from './components/LedgerOnboarding';
import { TopBar } from './components/TopBar';
import { FolderTree } from './components/FolderTree';
import { ChatWorkspace } from './components/ChatWorkspace';
import { PreviewPane } from './components/PreviewPane';
import { GlobalIntakeModal } from './components/GlobalIntakeModal';
import { LocalScanModal } from './components/LocalScanModal';
import { SyncManagerModal } from './components/SyncManagerModal';
import { ManualCaseRegisterModal } from './components/ManualCaseRegisterModal';
import { TodayDashboard } from './components/TodayDashboard';
import { TeamTodoPanel } from './components/TeamTodoPanel';
import { CaseIntakeWizard } from './components/CaseIntakeWizard';
import { SuspectDismissModal } from './components/SuspectDismissModal';
import { TaskCenter } from './components/TaskCenter';
import { CaseInfoPanel } from './components/CaseInfoPanel';
import { CaseTodosView } from './components/CaseTodosView';
import { CaseLogsView } from './components/CaseLogsView';
import { ContractReviewView } from './components/ContractReviewView';
import { CaseFactWorkbenchView } from './components/CaseFactWorkbenchView';
import {
  normalizeCaseFactWorkbenchCaseId,
  readCaseFactWorkbenchRequest
} from './caseFactWorkbench';
import { FactChronologyPanel } from './components/FactChronologyPanel';
import { CaseCommandBar } from './components/CaseCommandBar';
import { CaseContextBar } from './components/CaseContextBar';
import { ChatThreadBar } from './components/ChatThreadBar';
import {
  DEFAULT_CASE_TAB,
  DEFAULT_TAB_PANEL_LAYOUT,
  normalizeCaseWorkspaceTab,
  type CaseWorkspaceTab,
  type LegacyCaseWorkspaceTab,
  type TabPanelLayout
} from './caseWorkspace';
import {
  resolveDroppedFileRefs,
  sameExternalRef,
  formatExternalRefs,
  type ExternalFileRef
} from './externalFileRefs';

const PANEL_PREFS_KEY_PREFIX = 'litigation.v5.panel-layout.v1:';

interface PanelPrefs {
  leftWidth: number;
  rightWidth: number;
  byTab: Record<CaseWorkspaceTab, TabPanelLayout>;
}

function panelPrefsKey(): string {
  const id = typeof window !== 'undefined' ? readWorkAuthor()?.id?.trim() : '';
  return `${PANEL_PREFS_KEY_PREFIX}${id || 'unattributed'}`;
}

function readPanelPrefs(): PanelPrefs {
  const defaults: PanelPrefs = {
    leftWidth: 236,
    rightWidth: 480,
    byTab: {
      assistant: { ...DEFAULT_TAB_PANEL_LAYOUT.assistant },
      'fact-chronology': { ...DEFAULT_TAB_PANEL_LAYOUT['fact-chronology'] },
      todos: { ...DEFAULT_TAB_PANEL_LAYOUT.todos },
      logs: { ...DEFAULT_TAB_PANEL_LAYOUT.logs },
      info: { ...DEFAULT_TAB_PANEL_LAYOUT.info }
    }
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(panelPrefsKey());
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PanelPrefs>;
    return {
      leftWidth: typeof parsed.leftWidth === 'number' ? Math.min(380, Math.max(190, parsed.leftWidth)) : defaults.leftWidth,
      rightWidth: typeof parsed.rightWidth === 'number' ? Math.min(720, Math.max(320, parsed.rightWidth)) : defaults.rightWidth,
      byTab: {
        assistant: parsed.byTab?.assistant ?? defaults.byTab.assistant,
        'fact-chronology': parsed.byTab?.['fact-chronology'] ?? defaults.byTab['fact-chronology'],
        todos: parsed.byTab?.todos ?? defaults.byTab.todos,
        logs: parsed.byTab?.logs ?? defaults.byTab.logs,
        info: parsed.byTab?.info ?? defaults.byTab.info
      }
    };
  } catch {
    return defaults;
  }
}

export const App: React.FC = () => {
  const owner = useWorkAuthor();
  return <Workbench key={owner?.id || 'session'} />;
};

const Workbench: React.FC = () => {
  const ownerKey = commandDraftOwnerKey();
  const viewEpoch = useRef(0);
  const [readyFile, setReadyFile] = useState<{ caseId: string; id?: string; path?: string; name?: string }>();
  const [conversation, setConversation] = useState(() => createConversationReads(''));
  const issue = conversationIssue(conversation);
  const readSeq = useRef(0);
  const [focusThreadId, setFocusThreadId] = useState<string>();
  const [focusOrigin, setFocusOrigin] = useState<string>();
  const [caseFactRequestedCaseId, setCaseFactRequestedCaseId] = useState<string | undefined>(() => {
    if (typeof window === 'undefined') return undefined;
    return readCaseFactWorkbenchRequest(window.location.search)?.caseId;
  });
  const [viewMode, setViewMode] = useState<'today' | 'overview' | 'case' | 'tasks' | 'contract' | 'case-fact'>(() => {
    const requested = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('view');
    // 入口位置由 A 侧决定：模块 4 合同审查与模块 6 事实整理都只留隐藏验收直链，不占主导航。
    if (requested === 'contract') return 'contract';
    if (requested === 'case-fact') return 'case-fact';
    return 'today';
  });
  const [contractReviewInitialFile, setContractReviewInitialFile] = useState<File | null>(null);
  // 2026-12-21 用户明确：合同审查入口位置暂不确定、暂不显示；功能仍可经 ?view=contract 验收直链查看。
  const contractReviewEntryVisible = false;
  const [caseTab, setCaseTab] = useState<CaseWorkspaceTab>(DEFAULT_CASE_TAB);
  const [panelPrefs, setPanelPrefs] = useState<PanelPrefs>(() => readPanelPrefs());
  const [todoPendingCount, setTodoPendingCount] = useState<number>(0);
  const [logCount, setLogCount] = useState<number>(0);
  const [focusDeadlineId, setFocusDeadlineId] = useState<string>();
  const [focusTaskId, setFocusTaskId] = useState<string>();
  const [deadlineCommandRequest, setDeadlineCommandRequest] = useState<{ text: string; nonce: number; result?: DeadlineParseResult }>();
  const [clientExportPlanRequest, setClientExportPlanRequest] = useState<{ caseId: string; plan: LogExportPreview; nonce: number } | null>(null);
  const [settings, setSettings] = useState<RuntimeSettingsPublic | null>(null);
  const [ledgerStatus, setLedgerStatus] = useState<LedgerStatus | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [dashboardRefreshKey, setDashboardRefreshKey] = useState(0);
  const [bulkCaseSnapshot, setBulkCaseSnapshot] = useState<BulkCaseViewSnapshot | null>(null);
  const [caseDeadlineRefreshKey, setCaseDeadlineRefreshKey] = useState(0);
  const [currentCaseId, setCurrentCaseId] = useState<string | null>(null);
  const [currentProfile, setCurrentProfile] = useState<CaseProfile | null>(null);
  const [currentRootPath, setCurrentRootPath] = useState<string>('');
  const [documents, setDocuments] = useState<CaseDocument[]>([]);
  const [chatThreads, setChatThreads] = useState<ChatThreadRecord[]>([]);
  const [activeThreadId, setActiveThreadState] = useState<string>('default');
  const activeThreadRef = useRef(activeThreadId);
  activeThreadRef.current = activeThreadId;
  const setActiveThread = useCallback((threadId: string) => {
    activeThreadRef.current = threadId;
    setActiveThreadState(threadId);
  }, []);
  const [previousThread, setPreviousThread] = useState<{ id: string; title: string; rounds: number } | null>(null);
  const [composerPrefill, setComposerPrefill] = useState<CommandPrefillRequest>();
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [preparing, setPreparing] = useState<{ operationId: string; threadId: string; label: string }>();
  const taskStoreRef = useRef<WorkbenchTaskStore | null>(null);
  if (!taskStoreRef.current) taskStoreRef.current = createTaskStore({ loadOverview: (bucket, cursor, limit) => api.getTaskOverview(bucket, cursor, limit) });
  const commandControllerRef = useRef<ReturnType<typeof createCaseCommandController> | null>(null);
  if (!commandControllerRef.current) commandControllerRef.current = createCaseCommandController();

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState<number>(1);
  const [highlightToken, setHighlightToken] = useState<number>(0);
  const [showPreview, setShowPreview] = useState<boolean>(false);
  const [modifiedDocId, setModifiedDocId] = useState<string | null>(null);

  const [createModalSignal, setCreateModalSignal] = useState(0);
  const [intakeWizardOpen, setIntakeWizardOpen] = useState(false);
  const [suspectAuditOpen, setSuspectAuditOpen] = useState(false);
  const [letterAuthority, setLetterAuthority] = useState<string | undefined>();
  const [intakeCaseId, setIntakeCaseId] = useState<string | null>(null);
  const [intakeWizardSession, setIntakeWizardSession] = useState(0);
  const [intakeDocumentsOnly, setIntakeDocumentsOnly] = useState(false);
  const [settingsModalSignal, setSettingsModalSignal] = useState(0);
  const [localScanOpen, setLocalScanOpen] = useState(false);
  const [syncManagerOpen, setSyncManagerOpen] = useState(false);
  const [localScanMode, setLocalScanMode] = useState<'manual' | 'incremental'>('manual');
  const [manualRegisterOpen, setManualRegisterOpen] = useState(false);
  const [incrementalStatus, setIncrementalStatus] = useState<IncrementalScanStatus | null>(null);
  const autoReconcileChangedAtRef = useRef('');
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [teamTodoOpen, setTeamTodoOpen] = useState(false);
  const [teamTodoSettingsRequested, setTeamTodoSettingsRequested] = useState(false);
  const [intakePreset, setIntakePreset] = useState<{
    mode: 'auto' | 'manual';
    manualCaseId?: string;
    initialFiles?: File[];
    focusIntakeId?: string;
    initialSms?: { requestId: string; text: string; autoProcess: boolean; onAccepted?: () => void };
  }>({ mode: 'auto' });

  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadStatusText, setUploadStatusText] = useState<string>('');
  const threadMessagesRef = useRef(new ThreadMessageCoordinator());
  const threadMutationRef = useRef(false);
  const threadSwitchingRef = useRef<Promise<void> | null>(null);
  const activationRef = useRef(new CaseActivationEpoch());
  const reviewActionRef = useRef(0);
  const reviewCompletedRef = useRef<string | null>(null);
  const lastDoc = useRef<CaseDocument | null>(null);
  const leaveCase = () => {
    viewEpoch.current++;
    activationRef.current.invalidate();
    threadMessagesRef.current.invalidate();
    setPreparing(undefined);
    setComposerPrefill(undefined);
  };
  useEffect(() => () => {
    activationRef.current.invalidate();
    commandControllerRef.current?.invalidateScope('');
  }, []);
  const [initError, setInitError] = useState<string | null>(null);
  const [reviewSelectedPaths, setReviewSelectedPaths] = useState<string[]>([]);
  const [reviewOperation, setReviewOperation] = useState<CriminalReviewOperationView>({ status: 'idle' });
  const [toast, setToast] = useState<string | null>(null);

  // Files dropped into the dialog are references only: they never touch the
  // case folder, the parser or the ledger until the lawyer sends a command.
  // 引用只在当前窗口内存中按 署名 + 案件 + 频道 + 线程 隔离保存，绝不写入草稿或共享盘。
  const [externalRefsByThread, setExternalRefsByThread] = useState<Record<string, ExternalFileRef[]>>({});
  const externalRefsByThreadRef = useRef<Record<string, ExternalFileRef[]>>({});
  const externalRefsScopeKey = (scopeCaseId: string, scopeThreadId: string) =>
    JSON.stringify([ownerKey, scopeCaseId, 'assistant', scopeThreadId]);
  const activeExternalRefsKey = currentCaseId ? externalRefsScopeKey(currentCaseId, activeThreadId) : '';
  const externalRefs = activeExternalRefsKey ? (externalRefsByThread[activeExternalRefsKey] || []) : [];
  const updateExternalRefsForKey = (scopeKey: string, updater: (refs: ExternalFileRef[]) => ExternalFileRef[]) => {
    const current = externalRefsByThreadRef.current[scopeKey] || [];
    const next = updater(current);
    if (next === current) return;
    const nextMap = { ...externalRefsByThreadRef.current };
    if (next.length === 0) delete nextMap[scopeKey];
    else nextMap[scopeKey] = next;
    externalRefsByThreadRef.current = nextMap;
    setExternalRefsByThread(nextMap);
  };
  const addExternalRefs = (files: File[], transfer: DataTransfer) => {
    if (!currentCaseId) return;
    const incoming = resolveDroppedFileRefs(files, transfer);
    if (!incoming.length) return;
    const scopeKey = externalRefsScopeKey(currentCaseId, activeThreadId);
    updateExternalRefsForKey(scopeKey, (current) => {
      const added = incoming.filter((ref) => !current.some((existing) => sameExternalRef(existing, ref)));
      return added.length ? [...current, ...added] : current;
    });
    notify(`已引用 ${incoming.length} 个外部文件（未加入案卷、未解析）`);
  };
  const removeExternalRef = (id: string) => {
    if (!activeExternalRefsKey) return;
    updateExternalRefsForKey(activeExternalRefsKey, (current) => {
      const remaining = current.filter((ref) => ref.id !== id);
      return remaining.length === current.length ? current : remaining;
    });
  };

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    const onPendingAuthorChange = () => notify('检测到其他窗口切换了工作署名；当前页面仍有未保存内容，已暂停切换。请先保存或放弃修改后再切换署名。');
    window.addEventListener(AUTHOR_CHANGE_PENDING_EVENT, onPendingAuthorChange);
    return () => window.removeEventListener(AUTHOR_CHANGE_PENDING_EVENT, onPendingAuthorChange);
  }, [notify]);

  const persistPanelPrefs = useCallback((updater: (prev: PanelPrefs) => PanelPrefs) => {
    setPanelPrefs((prev) => {
      const next = updater(prev);
      try {
        window.localStorage.setItem(panelPrefsKey(), JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  }, []);

  const currentTabLayout = panelPrefs.byTab[caseTab] ?? DEFAULT_TAB_PANEL_LAYOUT[caseTab];
  const updateCurrentTabLayout = useCallback((patch: Partial<TabPanelLayout>) => {
    persistPanelPrefs((prev) => ({
      ...prev,
      byTab: {
        ...prev.byTab,
        [caseTab]: { ...(prev.byTab[caseTab] ?? DEFAULT_TAB_PANEL_LAYOUT[caseTab]), ...patch }
      }
    }));
  }, [caseTab, persistPanelPrefs]);

  const setShowPreviewSynced = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setShowPreview((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      persistPanelPrefs((prefs) => ({
        ...prefs,
        byTab: {
          ...prefs.byTab,
          [caseTab]: { ...(prefs.byTab[caseTab] ?? DEFAULT_TAB_PANEL_LAYOUT[caseTab]), showPreview: value }
        }
      }));
      return value;
    });
  }, [caseTab, persistPanelPrefs]);

  const startPaneResize = useCallback((side: 'left' | 'right', event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = side === 'left' ? panelPrefs.leftWidth : panelPrefs.rightWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientX - startX;
      persistPanelPrefs((prev) => ({
        ...prev,
        ...(side === 'left'
          ? { leftWidth: Math.min(380, Math.max(190, startWidth + delta)) }
          : { rightWidth: Math.min(720, Math.max(320, startWidth - delta)) })
      }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [panelPrefs.leftWidth, panelPrefs.rightWidth, persistPanelPrefs]);

  const protectDirtyPreview = useCallback(() => requestPreviewLeave(notify), [notify]);
  const selectCaseTab = useCallback(async (nextTab: CaseWorkspaceTab) => {
    if (caseTab === nextTab) return true;
    const saved = panelPrefs.byTab[nextTab] ?? DEFAULT_TAB_PANEL_LAYOUT[nextTab];
    if (!(await protectDirtyPreview())) return false;
    viewEpoch.current++;
    setPreparing(undefined);
    setFocusTaskId(undefined);
    setFocusThreadId(undefined);
    setCaseTab(nextTab);
    setShowPreview(saved.showPreview);
    return true;
  }, [panelPrefs.byTab, caseTab, protectDirtyPreview]);

  const showNewFile = useCallback((caseId: string, id: string, name?: string) => {
    if (activationRef.current.currentCaseId !== caseId) return;
    if (leaveGuard.hasDirtyEditor()) { setReadyFile({ caseId, id, name }); return; }
    setSelectedDocId(id);
    setPreviewPage(1);
    setShowPreview(true);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3400);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshCasesList = useCallback(async () => {
    const res = await api.listCases();
    setCases(res.cases);
    setDashboardRefreshKey((key) => key + 1);
    return res.cases;
  }, []);

  useEffect(() => {
    const store = taskStoreRef.current!;
    const visible = () => document.visibilityState === 'visible';
    void store.refresh();
    store.startPolling(visible);
    const onVisibility = () => {
      if (visible()) { void store.refresh(); store.startPolling(visible); }
      else store.stopPolling();
    };
    const onOnline = () => { if (visible()) void store.refresh(); };
    window.addEventListener('litigation:task-change', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      store.stopPolling();
      window.removeEventListener('litigation:task-change', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  const caseRequest = useCallback((caseId: string) => {
    const token = activationRef.current.current();
    if (!token || token.caseId !== caseId) return null;
    return { token, isCurrent: () => activationRef.current.isCurrent(token) };
  }, []);

  const threadRequest = useCallback((caseId: string, threadId: string) => {
    const request = caseRequest(caseId);
    if (!request) return null;
    const selection = threadMessagesRef.current.current(caseId, threadId);
    if (selection.epoch < 0) return null;
    return {
      ...request,
      selection
    };
  }, [caseRequest]);

  const refreshThreadMessages = useCallback(async (request: NonNullable<ReturnType<typeof threadRequest>>) => {
    const { caseId, threadId, epoch } = request.selection;
    const seq = ++readSeq.current;
    const valid = () => request.isCurrent() && threadMessagesRef.current.current(caseId, threadId).epoch === epoch;
    if (!valid()) return false;
    setConversation(prev => ({ ...prev, messages: beginRead(prev.messages, seq) }));
    try {
      return await threadMessagesRef.current.read(request.selection, async selection => {
        const result = await readConversation(api.listMessages(selection.caseId, 'assistant', selection.threadId));
        return result.messages;
      }, valid, list => {
        setMessages(list);
        setConversation(prev => ({ ...prev, messages: succeedRead(prev.messages, seq, list, new Date().toISOString()) }));
      });
    } catch (error) {
      if (valid()) setConversation(prev => ({ ...prev, messages: failRead(prev.messages, seq, error) }));
      return false;
    }
  }, []);

  const readThreads = useCallback(async (token: CaseActivationToken, explicitThreadId?: string, onlyMessages = false) => {
    const { caseId } = token;
    const ownerKey = commandDraftOwnerKey();
    const valid = () => activationRef.current.isCurrent(token) && ownerKey === commandDraftOwnerKey();
    if (!valid()) return;
    const preference = { ownerKey, caseId, channel: 'assistant' as const };
    let threadId = explicitThreadId || activeThreadRef.current;
    if (!onlyMessages) {
      const seq = ++readSeq.current;
      setConversation(prev => ({ ...prev, threads: beginRead(prev.threads, seq) }));
      try {
        const { threads } = await readConversation(api.listChatThreads(caseId, 'assistant'));
        if (!valid() || seq !== readSeq.current) return;
        const choice = resolveLastThread({ explicitThreadId, rememberedThreadId: readLastThread(preference)?.threadId,
          availableThreadIds: threads.map(thread => thread.id) });
        threadId = choice.threadId;
        if (choice.expired) {
          clearLastThread(preference);
          notify('上次会话已不可用，已打开最近会话');
        }
        setChatThreads(threads);
        setConversation(prev => ({ ...prev, threads: succeedRead(prev.threads, seq, threads, new Date().toISOString()) }));
      } catch (error) {
        if (valid()) setConversation(prev => ({ ...prev, threads: failRead(prev.threads, seq, error) }));
        return;
      }
    }
    const selection = threadMessagesRef.current.select(caseId, threadId);
    setActiveThread(threadId);
    setMessages([]);
    if (await refreshThreadMessages({ token, selection, isCurrent: valid }) && valid()) {
      if (!rememberLastThread({ ...preference, threadId })) notify('当前窗口可继续使用，浏览器未能记住会话');
    }
  }, [notify, refreshThreadMessages, setActiveThread]);

  const activateCurrentCase = useCallback((caseId: string): CaseActivationToken => {
    const token = activationRef.current.activate(caseId);
    threadMessagesRef.current.invalidate();
    threadMutationRef.current = false;
    threadSwitchingRef.current = null;
    viewEpoch.current++;
    setReadyFile(undefined);
    setConversation(createConversationReads(caseId));
    setComposerPrefill(undefined);
    setPreparing(undefined);
    reviewActionRef.current += 1;
    reviewCompletedRef.current = null;
    setCurrentCaseId(caseId);
    setCurrentProfile(null);
    setCurrentRootPath('');
    setDocuments([]);
    setChatThreads([]);
    setActiveThread('default');
    setPreviousThread(null);
    setTodoPendingCount(0);
    setLogCount(0);
    setClientExportPlanRequest(null);
    setMessages([]);
    setSelectedDocId(null);
    setShowPreview(false);
    setModifiedDocId(null);
    setReviewSelectedPaths([]);
    setReviewOperation({ status: 'idle' });
    setUploading(false);
    setUploadStatusText('');
    return token;
  }, []);

  const loadCaseDetail = useCallback(
    async (
      caseId: string,
      options?: { deadlineId?: string; focusDocId?: string; focusRelPath?: string; focusInbox?: boolean; tab?: LegacyCaseWorkspaceTab; threadId?: string; channel?: 'assistant' | 'todos_logs'; approvalId?: string; focusTaskId?: string }
    ) => {
      if (!(await protectDirtyPreview())) return;
      const token = activateCurrentCase(caseId);
      const reviewAction = reviewActionRef.current;
      const isCurrent = () => activationRef.current.isCurrent(token);
      try {
        const detail = await api.getCase(caseId);
        if (!isCurrent()) return;
        if (detail.profile.caseId !== caseId) throw new Error('案件详情响应与当前案件不一致');
        const caseDocuments = detail.documents.filter((doc) => doc.caseId === caseId);
        const nextTab = normalizeCaseWorkspaceTab(options?.tab);
        setDeadlineCommandRequest(undefined);
        setFocusDeadlineId(options?.deadlineId);
        setFocusTaskId(options?.focusTaskId);
        setCurrentProfile(detail.profile);
        setCurrentRootPath(detail.rootPath);
        setDocuments(caseDocuments);
        setViewMode('case');
        setCaseTab(nextTab);
        setFocusThreadId(options?.threadId);
        setFocusOrigin(nextTab);
        void readThreads(token, options?.channel === 'todos_logs' ? undefined : options?.threadId);
        const inboxDoc = options?.focusInbox
          ? caseDocuments.find((doc) => doc.folderPath.startsWith('06_') || doc.needsReview)
          : undefined;
        const focusDoc = inboxDoc || caseDocuments.find((doc) =>
          doc.id === options?.focusDocId || doc.relPath === options?.focusRelPath);
        setSelectedDocId(focusDoc?.id || caseDocuments[0]?.id || null);
        setPreviewPage(1);
        const savedLayout = panelPrefs.byTab[nextTab] ?? DEFAULT_TAB_PANEL_LAYOUT[nextTab];
        setShowPreview(Boolean(focusDoc) || savedLayout.showPreview);
        if (detail.profile.businessCategory === 'criminal') {
          void api.getCriminalReviewStatus(caseId).then((result) => {
            if (!isCurrent() || reviewActionRef.current !== reviewAction) return;
            const run = result.run;
            if (!run) return;
            setReviewSelectedPaths(run.scopeSnapshot.sourceRelativePaths);
            setReviewOperation({
              status: run.status,
              runId: run.runId,
              run,
              progress: run.progress,
              message: run.progress.action,
              error: run.error
            });
          }).catch((error) => {
            if (!isCurrent() || reviewActionRef.current !== reviewAction) return;
            setReviewOperation({ status: 'failed', error: error instanceof Error ? error.message : String(error) });
          });
        }
        return Boolean(focusDoc);
      } catch (error) {
        if (isCurrent()) notify(`案件加载失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [activateCurrentCase, protectDirtyPreview, notify, readThreads, panelPrefs.byTab]
  );

  const taskNavigation = useRef(0);
  const openTask = async (task: TaskRunRecord) => {
    const seq = ++taskNavigation.current;
    const epoch = viewEpoch.current;
    if (!exactTask(task)) { notify('旧任务缺定位，仅只读'); return; }
    try {
      const [list, result] = await Promise.all([
        readConversation(api.listChatThreads(task.caseId, task.channel)),
        readConversation(api.listMessages(task.caseId, task.channel, task.threadId))
      ]);
      if (seq !== taskNavigation.current || epoch !== viewEpoch.current || ownerKey !== commandDraftOwnerKey()) return;
      if ((task.threadId !== 'default' && !list.threads.some(t => t.id === task.threadId)) || !taskAnchor(task, result.messages)) {
        throw new Error('原会话已删除或不可用');
      }
      await loadCaseDetail(task.caseId, { channel: task.channel, threadId: task.threadId,
        tab: task.originTab as CaseWorkspaceTab, focusTaskId: task.id });
    } catch { notify('原会话已删除或不可用，已保留任务详情'); }
  };

  const taskRun = useTaskRun({
    caseId: currentCaseId || '', originTab: 'assistant', threadId: activeThreadId, messages,
    visible: viewMode === 'case' && caseTab === 'assistant' && Boolean(currentProfile),
    focusTaskId: focusOrigin === 'assistant' ? focusTaskId : undefined,
    onTerminal: async () => {
      if (!currentCaseId) return;
      const request = threadRequest(currentCaseId, activeThreadId);
      if (!request) return;
      await Promise.allSettled([
        refreshThreadMessages(request), refreshCasesList(),
        api.listDocuments(currentCaseId).then(res => {
          if (request.isCurrent()) setDocuments(res.documents.filter(doc => doc.caseId === currentCaseId));
        }),
        api.listChatThreads(currentCaseId, 'assistant').then(res => {
          if (request.isCurrent()) setChatThreads(res.threads);
        })
      ]);
    }
  });
  const { isStreaming, streamingText, streamingStatus, streamingTools, streamingStartedAt, streamingError } = taskRun;

  const loadInitialState = useCallback(async () => {
    setInitError(null);
    try {
      const [s, sk, , ledger] = await Promise.all([api.getSettings(), api.listSkills(), refreshCasesList(), api.getLedgerStatus()]);
      setSettings(s);
      setSkills(sk.skills);
      setLedgerStatus(ledger);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setInitError(msg);
      notify(`初始化加载失败：${msg}`);
    }
  }, [refreshCasesList, notify]);

  // Initial load: land on Overview page (so user sees all cases & global intake immediately)
  useEffect(() => {
    void loadInitialState();
  }, [loadInitialState]);

  // Poll lightweight scan metadata only; no directory traversal or model calls from the browser.
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [status, auto] = await Promise.all([
          api.getIncrementalScanStatus(),
          api.getAutoReconcileStatus().catch(() => null)
        ]);
        if (!active) return;
        setIncrementalStatus(status);
        if (auto?.lastChangedAt && auto.lastChangedAt !== autoReconcileChangedAtRef.current) {
          const hadPrevious = Boolean(autoReconcileChangedAtRef.current);
          autoReconcileChangedAtRef.current = auto.lastChangedAt;
          if (hadPrevious) {
            void refreshCasesList();
            const count = auto.lastRunChangeCount || 0;
            if (count > 0) notify(`已自动梳理案卷 ${count} 条：路径、归类与办理阶段已同步`);
          }
        }
      } catch { /* server may be restarting; retain the last known status */ }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [refreshCasesList, notify]);

  // Subscribe to real-time SSE events for the active case
  useEffect(() => {
    if (!currentCaseId || viewMode !== 'case') return;
    const caseId = currentCaseId;
    const token = activationRef.current.current();
    if (!token || token.caseId !== caseId) return;
    const isCurrent = () => activationRef.current.isCurrent(token);
    const es = new EventSource(`/api/cases/${encodeURIComponent(caseId)}/events`);
    let materialRefresh: ReturnType<typeof setTimeout> | undefined;
    let todosLogsRefresh: ReturnType<typeof setTimeout> | undefined;
    es.addEventListener('case_update', (ev) => {
      if (!isCurrent()) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          type: string;
          docId?: string;
          message?: string;
          fileName?: string;
        };
        if (data.type === 'parse_progress' && data.message) {
          setUploadStatusText(`${data.fileName || ''}：${data.message}`);
        } else if (data.type === 'file_modified_externally' && data.docId) {
          setModifiedDocId(data.docId);
          notify(`检测到本地外部修改：${data.fileName}`);
        } else if (['doc_moved', 'doc_deleted', 'doc_created', 'batch_uploaded'].includes(data.type)) {
          if (materialRefresh !== undefined) return;
          materialRefresh = setTimeout(() => {
            materialRefresh = undefined;
            if (!isCurrent()) return;
            api.listDocuments(caseId).then((r) => {
              if (isCurrent()) setDocuments(r.documents.filter((doc) => doc.caseId === caseId));
            }).catch(() => {});
            refreshCasesList().catch(() => {});
          }, 120);
        } else if (['deadline_created', 'deadline_updated', 'deadline_completed', 'log_updated', 'todos_logs_updated'].includes(data.type)) {
          if (todosLogsRefresh !== undefined) return;
          todosLogsRefresh = setTimeout(() => {
            todosLogsRefresh = undefined;
            if (!isCurrent()) return;
            setCaseDeadlineRefreshKey((n) => n + 1);
          }, 120);
        }
      } catch {
        // ignore
      }
    });
    return () => {
      clearTimeout(materialRefresh);
      clearTimeout(todosLogsRefresh);
      es.close();
    };
  }, [currentCaseId, viewMode, refreshCasesList, notify]);

  const selected = selectCurrentCaseDocument(documents, selectedDocId, currentCaseId);
  if (selected) lastDoc.current = selected;
  const selectedDoc = selected || (leaveGuard.hasDirtyEditor() && lastDoc.current?.id === selectedDocId &&
    lastDoc.current?.caseId === currentCaseId ? lastDoc.current : null);

  const handleUploadFiles = async (
    files: File[],
    opts: { autoApply: boolean; forceMineru: boolean; targetFolderPath?: string }
  ) => {
    if (!currentCaseId) return;
    const request = threadRequest(currentCaseId, activeThreadId);
    if (!request) return;
    const caseId = currentCaseId;
    const isCurrent = request.isCurrent;
    setUploading(true);
    setUploadStatusText(
      opts.targetFolderPath
        ? `正在将 ${files.length} 份材料直接解析存入「${opts.targetFolderPath}」...`
        : `正在接入 ${files.length} 份材料并进行解析与归档...`
    );
    try {
      const res = await api.uploadFiles(caseId, files, { ...opts, threadId: activeThreadId });
      const messagesRead = refreshThreadMessages(request);
      const [docsRes] = await Promise.all([
        api.listDocuments(caseId),
        refreshCasesList(),
        messagesRead
      ]);
      if (!isCurrent()) return;
      setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
      if (res.proposals[0]?.docId) {
        const id = res.proposals[0].docId;
        showNewFile(caseId, id, docsRes.documents.find(d => d.id === id)?.fileName);
      }
      notify(
        opts.targetFolderPath
          ? `已将 ${res.proposals.length} 份材料直接归档至指定目录`
          : `完成 ${res.proposals.length} 份材料解析与归档`
      );
    } catch (err) {
      if (isCurrent()) notify(`上传解析失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (isCurrent()) {
        setUploading(false);
        setUploadStatusText('');
      }
    }
  };

  const handleConfirmProposal = async (
    messageId: string,
    docId: string,
    targetFolderPath: string,
    newFileName: string
  ) => {
    if (!currentCaseId) return;
    const request = threadRequest(currentCaseId, activeThreadId);
    if (!request) return;
    const caseId = currentCaseId;
    const isCurrent = request.isCurrent;
    try {
      await api.confirmArchiveProposal(caseId, {
        messageId,
        docId,
        targetFolderPath,
        newFileName
      });
      const messagesRead = refreshThreadMessages(request);
      const [docsRes] = await Promise.all([
        api.listDocuments(caseId),
        refreshCasesList(),
        messagesRead
      ]);
      if (!isCurrent()) return;
      setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
      notify('已归档并同步写入本地案件目录');
    } catch (err) {
      if (isCurrent()) notify(`归档确认失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRevertBatch = async (batchId: string, messageId: string) => {
    if (!currentCaseId) return;
    const request = threadRequest(currentCaseId, activeThreadId);
    if (!request) return;
    const caseId = currentCaseId;
    const isCurrent = request.isCurrent;
    try {
      const res = await api.revertArchiveBatch(caseId, batchId, messageId);
      const messagesRead = refreshThreadMessages(request);
      const [docsRes] = await Promise.all([
        api.listDocuments(caseId),
        refreshCasesList(),
        messagesRead
      ]);
      if (!isCurrent()) return;
      setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
      notify(`已撤销 ${res.revertedCount} 份材料的自动归档并退回待确认收件箱`);
    } catch (err) {
      if (isCurrent()) notify(`撤销失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Full rollback of an ingest batch: move the copied files to the on-disk
  // trash, drop the ledger rows and mark the confirmation card as removed.
  const handleRemoveIngestedDocuments = async (docIds: string[], messageId: string) => {
    if (!currentCaseId || docIds.length === 0) return;
    const request = threadRequest(currentCaseId, activeThreadId);
    if (!request) return;
    const caseId = currentCaseId;
    const isCurrent = request.isCurrent;
    try {
      if (selectedDocId && docIds.includes(selectedDocId) && !(await protectDirtyPreview())) return;
      await api.dismissIngestedDocuments(caseId, { docIds, messageId });
      const messagesRead = refreshThreadMessages(request);
      const [docsRes] = await Promise.all([
        api.listDocuments(caseId),
        refreshCasesList(),
        messagesRead
      ]);
      if (!isCurrent()) return;
      setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
      if (selectedDocId && docIds.includes(selectedDocId)) {
        setSelectedDocId(null);
        setShowPreview(false);
      }
      notify(`已撤销 ${docIds.length} 份材料的收录，文件已移入本机回收站（可恢复）`);
    } catch (err) {
      if (isCurrent()) notify(`撤销收录失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRunCriminalReview = async () => {
    if (!currentCaseId) return;
    const caseId = currentCaseId;
    const req = reviewRequest(caseRequest(caseId), reviewActionRef);
    if (!req) return;
    const paths = reviewSelectedPaths;
    if (!paths.length) {
      notify('请先在左栏逐份勾选需要阅卷的 PDF；不会读取未勾选文件');
      return;
    }
    setReviewOperation({ status: 'preflight', message: '正在只读核对所选 PDF，不会调用模型或 OCR' });
    try {
      const preflight = await api.preflightCriminalReview(caseId, paths);
      if (!req.isCurrent()) return;
      setReviewOperation({
        status: preflight.needsOcr.length ? 'awaiting_ocr' : 'ready',
        preflight,
        message: `预检完成：可读 ${preflight.readable.length} 份，需 OCR ${preflight.needsOcr.length} 份`
      });
    } catch (error) {
      if (!req.isCurrent()) return;
      setReviewOperation({ status: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleStartReadableCriminalReview = async (reasoningEffort: QwenReasoningEffort = 'high') => {
    if (!currentCaseId) return;
    const caseId = currentCaseId;
    const req = reviewRequest(caseRequest(caseId), reviewActionRef);
    if (!req) return;
    const preflight = reviewOperation.preflight;
    const paths = preflight?.sourceRelativePaths || reviewSelectedPaths;
    const readable = preflight?.readable.map((file) => file.path);
    if (readable && !readable.length) {
      setReviewOperation({ status: 'awaiting_ocr', preflight, error: '没有可直接阅读的文本 PDF，请先确认需要 OCR 的扫描件' });
      return;
    }
    reviewCompletedRef.current = null;
    setReviewOperation({ status: 'running', preflight, message: '正在冻结所选文件与 SHA 快照…' });
    try {
      const result = await api.startCriminalReview(caseId, paths, readable, reasoningEffort);
      if (!req.isCurrent()) return;
      const run = result.run;
      if (!run) throw new Error('阅卷批次未返回运行记录');
      setReviewSelectedPaths(run.scopeSnapshot.sourceRelativePaths);
      setReviewOperation({ status: run.status, runId: run.runId, run, preflight, progress: run.progress, message: run.progress.action });
    } catch (error) {
      if (!req.isCurrent()) return;
      setReviewOperation({ status: 'failed', preflight, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleConfirmCriminalReviewOcr = async (ocrPaths: string[], retryFailed = false) => {
    if (!currentCaseId || !ocrPaths.length) return;
    const caseId = currentCaseId;
    const req = reviewRequest(caseRequest(caseId), reviewActionRef);
    if (!req) return;
    const paths = reviewOperation.preflight?.sourceRelativePaths || reviewSelectedPaths;
    setReviewOperation({ status: 'ocr', preflight: reviewOperation.preflight, message: `正在串行处理已确认的 ${ocrPaths.length} 份扫描 PDF…` });
    try {
      const result = await api.runCriminalReviewOcr(caseId, paths, ocrPaths, retryFailed);
      if (!req.isCurrent()) return;
      setReviewOperation({
        status: result.preflight.needsOcr.length ? 'awaiting_ocr' : 'ready',
        preflight: result.preflight,
        message: `OCR 处理结束：成功 ${result.convertedFiles.length} 份，失败 ${result.failedFiles.length} 份；已重新预检，请核对后继续阅卷`
      });
      const docsRes = await api.listDocuments(caseId);
      if (!req.isCurrent()) return;
      setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
    } catch (error) {
      if (!req.isCurrent()) return;
      setReviewOperation({ status: 'awaiting_ocr', preflight: reviewOperation.preflight, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleCancelCriminalReview = async () => {
    if (!currentCaseId) return;
    const caseId = currentCaseId;
    const req = reviewRequest(caseRequest(caseId), reviewActionRef, false);
    if (!req) return;
    if (!reviewOperation.runId && reviewOperation.status !== 'running') {
      setReviewOperation({ status: 'idle' });
      return;
    }
    try {
      const result = await api.cancelCriminalReview(caseId);
      if (!req.isCurrent()) return;
      const run = result.run;
      setReviewOperation({ status: run?.status || 'cancelled', runId: run?.runId, run, progress: run?.progress, message: '已请求取消，正在保存最近检查点' });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (!req.isCurrent()) return;
      const latest = await api.getCriminalReviewStatus(caseId);
      if (!req.isCurrent()) return;
      setReviewOperation({ status: latest.run?.status || 'cancelled', runId: latest.run?.runId, run: latest.run, progress: latest.run?.progress, message: latest.run?.progress.action, error: latest.run?.error });
      const docsRes = await api.listDocuments(caseId);
      if (!req.isCurrent()) return;
      setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
    } catch (error) {
      if (!req.isCurrent()) return;
      setReviewOperation((previous) => ({ ...previous, error: error instanceof Error ? error.message : String(error) }));
    }
  };

  const handleAbandonCriminalReview = async () => {
    if (!currentCaseId) return;
    const caseId = currentCaseId;
    const req = reviewRequest(caseRequest(caseId), reviewActionRef);
    if (!req) return;
    try {
      await api.abandonCriminalReview(caseId, reviewOperation.runId);
      if (!req.isCurrent()) return;
      reviewCompletedRef.current = null;
      setReviewOperation({ status: 'idle', message: '已放弃续阅并清除未完成批次' });
    } catch (error) {
      if (!req.isCurrent()) return;
      setReviewOperation((previous) => ({ ...previous, error: error instanceof Error ? error.message : String(error) }));
    }
  };

  const handleResumeCriminalReview = async (reasoningEffort: QwenReasoningEffort = 'high') => {
    if (!currentCaseId || !reviewOperation.runId) return;
    const caseId = currentCaseId;
    const req = reviewRequest(caseRequest(caseId), reviewActionRef);
    if (!req) return;
    reviewCompletedRef.current = null;
    setReviewOperation((previous) => ({ ...previous, status: 'running', run: null, progress: undefined, message: '正在从已保存检查点续阅…', error: undefined }));
    try {
      const result = await api.resumeCriminalReview(caseId, reviewOperation.runId, reasoningEffort);
      if (!req.isCurrent()) return;
      const run = result.run;
      if (!run) throw new Error('未找到可续阅批次');
      setReviewOperation({ status: run.status, runId: run.runId, run, progress: run.progress, message: run.progress.action });
    } catch (error) {
      if (!req.isCurrent()) return;
      setReviewOperation({ ...reviewOperation, status: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  };

  const pollingRunId = pollingReviewId(reviewOperation);
  useEffect(() => {
    const caseId = currentCaseId;
    if (!caseId || !pollingRunId) return;
    const req = reviewRequest(caseRequest(caseId), reviewActionRef, false);
    if (!req) return;
    let disposed = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight || disposed || !req.isCurrent()) return;
      inFlight = true;
      try {
        const result = await api.getCriminalReviewStatus(caseId);
        if (disposed || !req.isCurrent()) return;
        const run = result.run;
        if (run && run.runId !== pollingRunId) return;
        if (!run) {
          setReviewOperation({ status: 'idle' });
          return;
        }
        const terminal = ['completed', 'cancelled', 'failed', 'interrupted'].includes(run.status);
        let completedDocs: CaseDocument[] | null = null;
        let summary: CaseDocument | undefined;
        if (terminal && run.artifacts.length && reviewCompletedRef.current !== run.runId) {
          reviewCompletedRef.current = run.runId;
          const summaryPath = run.artifactFiles.summary;
          try {
            // run.status is set just before artifact registration. Wait for the summary
            // document to become visible before stopping the polling lifecycle.
            for (let attempt = 0; attempt < 6; attempt++) {
              if (disposed || !req.isCurrent()) return;
              completedDocs = (await api.listDocuments(caseId)).documents.filter((doc) => doc.caseId === caseId);
              summary = completedDocs.find((doc) => doc.relPath === summaryPath);
              if (run.status !== 'completed' || summary) break;
              await new Promise((resolve) => setTimeout(resolve, 250));
            }
            if (disposed || !req.isCurrent()) return;
            if (completedDocs) setDocuments(completedDocs);
            await refreshCasesList();
            if (disposed || !req.isCurrent()) return;
          } catch (artifactErr) {
            if (!disposed && req.isCurrent()) reviewCompletedRef.current = null;
            throw artifactErr;
          }
        }
        setReviewOperation((previous) => ({
          ...previous,
          status: run.status,
          runId: run.runId,
          run,
          progress: run.progress,
          message: run.progress.action,
          error: run.error
        }));
        if (summary && !disposed && req.isCurrent()) {
          showNewFile(caseId, summary.id, summary.fileName);
        }
      } catch (error) {
        if (!disposed && req.isCurrent()) {
          setReviewOperation((previous) => ({ ...previous, error: error instanceof Error ? error.message : String(error) }));
        }
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => { disposed = true; clearInterval(timer); };
  }, [currentCaseId, pollingRunId, refreshCasesList, caseRequest]);

  useEffect(() => {
    if (!currentCaseId || viewMode !== 'case') return;
    let active = true;
    const caseId = currentCaseId;
    Promise.all([
      api.listDeadlines(caseId).catch(() => ({ deadlines: [] })),
      readCaseLogCount(
        caseId,
        async () => {
          try {
            return (await api.listCaseLogs(caseId)).logs;
          } catch {
            return [];
          }
        },
        async () => {
          try {
            const result = await api.teamLogs(caseId);
            return { caseId, logs: result.logs, shared: result.shared };
          } catch {
            return { caseId, logs: [], shared: [] };
          }
        }
      ).catch(() => 0)
    ]).then(([dlRes, combinedLogCount]) => {
      if (!active) return;
      setTodoPendingCount(dlRes.deadlines.filter((d) => d.status === 'pending').length);
      setLogCount(combinedLogCount);
    });
    return () => { active = false; };
  }, [currentCaseId, viewMode, caseDeadlineRefreshKey]);

  const handleSelectThread = async (threadId: string) => {
    if (!currentCaseId || isStreaming || issue || threadMutationRef.current) return;
    const req = caseRequest(currentCaseId);
    if (!req) return;
    const caseId = currentCaseId;
    if ((await flushProtectedDrafts()) === false || !req.isCurrent()) { notify('当前草稿尚未保存'); return; }
    const previousThreadId = activeThreadId;
    const previousMessages = messages;
    const previousConversation = conversation;
    viewEpoch.current++;
    setPreparing(undefined);
    setFocusTaskId(undefined);
    setActiveThread(threadId);
    setMessages([]);
    const selection = threadMessagesRef.current.select(caseId, threadId);
    const request = { ...req, selection };
    const operation = (async () => {
      try {
        const loaded = await refreshThreadMessages(request);
        if (!req.isCurrent()) return;
        if (!loaded) {
          // 切换失败保留原会话、原消息快照与原线程引用：不在故障网络上清空重拉。
          threadMessagesRef.current.select(caseId, previousThreadId);
          setActiveThread(previousThreadId);
          setMessages(previousMessages);
          setConversation(previousConversation);
          if (req.isCurrent()) notify('切换对话失败，已保留原对话；请稍后重试');
          return;
        }
        setActiveThread(selection.threadId);
        rememberLastThread({ ownerKey: commandDraftOwnerKey(), caseId: req.token.caseId, channel: 'assistant', threadId: selection.threadId });
        setPreviousThread(null);

      } catch (err) {
        if (req.isCurrent()) notify(`切换对话失败：${err instanceof Error ? err.message : String(err)}`);
      }
    })();
    threadSwitchingRef.current = operation;
    try {
      await operation;
    } finally {
      if (threadSwitchingRef.current === operation) threadSwitchingRef.current = null;
    }
  };

  const handleNewThread = async () => {
    if (!currentCaseId || isStreaming || issue || threadMutationRef.current || threadSwitchingRef.current) return;
    const req = caseRequest(currentCaseId);
    if (!req) return;
    const caseId = currentCaseId;
    if (!await flushProtectedDrafts() || !req.isCurrent()) { notify('当前草稿尚未保存'); return; }
    viewEpoch.current++;
    setPreparing(undefined);
    setFocusTaskId(undefined);
    const selection = threadMessagesRef.current.select(caseId, activeThreadId);
    const isSelectionCurrent = () => threadMessagesRef.current.current(caseId, selection.threadId).epoch === selection.epoch;
    const prevMeta = chatThreads.find((t) => t.id === activeThreadId);
    const savedPrev = messages.length > 0
      ? { id: activeThreadId, title: prevMeta?.title || '上一条对话', rounds: Math.ceil(messages.length / 2) }
      : null;
    threadMutationRef.current = true;
    try {
      const { thread } = await api.createChatThread(caseId, { channel: 'assistant' });
      if (!req.isCurrent() || !isSelectionCurrent()) return;
      threadMessagesRef.current.select(caseId, thread.id);
      setChatThreads((prev) => [thread, ...prev]);
      setActiveThread(thread.id);
      rememberLastThread({ ownerKey: commandDraftOwnerKey(), caseId, channel: 'assistant', threadId: thread.id });
      setPreviousThread(savedPrev);
      setMessages([]);

      notify('已开启新对话，旧对话已保存在「历史」中');
    } catch (err) {
      if (req.isCurrent()) notify(`新建对话失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      threadMutationRef.current = false;
    }
  };

  const handleRenameThread = async (threadId: string, title: string) => {
    if (!currentCaseId || isStreaming || threadMutationRef.current) return;
    const req = caseRequest(currentCaseId);
    if (!req) return;
    const { thread } = await api.renameChatThread(currentCaseId, threadId, { channel: 'assistant', title });
    if (!req.isCurrent()) return;
    setChatThreads((prev) => prev.map((t) => (t.id === threadId ? thread : t)));
    notify('已更新对话标题');
  };

  const handleClearThread = async (threadId: string) => {
    if (!currentCaseId || isStreaming || issue || threadMutationRef.current || threadSwitchingRef.current) return;
    const req = caseRequest(currentCaseId);
    if (!req) return;
    const caseId = currentCaseId;
    const selection = threadMessagesRef.current.select(caseId, threadId);
    const isSelectionCurrent = () => threadMessagesRef.current.current(caseId, threadId).epoch === selection.epoch;
    threadMutationRef.current = true;
    try {
      await api.clearMessages(caseId, 'assistant', threadId);
      if (!req.isCurrent() || !isSelectionCurrent()) return;
      setMessages([]);
      const threadRes = await api.listChatThreads(caseId, 'assistant').catch(() => ({ threads: chatThreads }));
      if (!req.isCurrent() || !isSelectionCurrent()) return;
      setChatThreads(threadRes.threads);
      notify('已清空本条对话（其他历史对话不受影响）');
    } finally {
      threadMutationRef.current = false;
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    if (!currentCaseId || isStreaming || issue || threadMutationRef.current || threadSwitchingRef.current) return;
    const req = caseRequest(currentCaseId);
    if (!req) return;
    const caseId = currentCaseId;
    const selection = threadMessagesRef.current.select(caseId, threadId);
    const isSelectionCurrent = () => threadMessagesRef.current.current(caseId, threadId).epoch === selection.epoch;
    threadMutationRef.current = true;
    try {
      await api.deleteChatThread(caseId, threadId, 'assistant');
      if (!req.isCurrent() || !isSelectionCurrent()) return;
      await readThreads(req.token);
      if (!req.isCurrent()) return;
      setPreviousThread(null);
      notify('上次会话已不可用，已打开最近会话');
    } finally {
      threadMutationRef.current = false;
    }
  };

  const handleExportThread = () => {
    const activeMeta = chatThreads.find((t) => t.id === activeThreadId);
    const mdLines = [
      `# ${currentProfile?.caseName || '案件'} — ${activeMeta?.title || '办案对话'}`,
      '',
      ...messages.flatMap((m) => [`## ${m.role === 'user' ? '律师' : 'AI 副驾驶'}`, '', m.content, ''])
    ];
    const blob = new Blob([mdLines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(activeMeta?.title || '办案对话').replace(/[\\/:*?"<>|]/g, '_')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleJumpCitation = async (docId: string, pageNumber: number) => {
    if (selectedDocId !== docId && !(await protectDirtyPreview())) return;
    setReadyFile(undefined);
    setSelectedDocId(docId);
    setPreviewPage(pageNumber || 1);
    setShowPreviewSynced(true);
    setHighlightToken((n) => n + 1);
  };

  const openGlobalIntake = (preset?: {
    mode: 'auto' | 'manual';
    manualCaseId?: string;
    initialFiles?: File[];
    focusIntakeId?: string;
    initialSms?: { requestId: string; text: string; autoProcess: boolean; onAccepted?: () => void };
  }) => {
    setIntakePreset(preset || { mode: 'auto' });
    setIntakeOpen(true);
  };

  const openCaseIntakeWizard = (caseId: string | null, documentsOnly = false, authority?: string) => {
    setIntakeCaseId(caseId);
    setIntakeDocumentsOnly(documentsOnly);
    setLetterAuthority(authority);
    setIntakeWizardSession((value) => value + 1);
    setIntakeWizardOpen(true);
  };

  const continueFrozenAssistant = async (caseId: string, payload: Parameters<typeof api.streamChat>[1], accepted: (id: string) => void) => {
    // 离开原视图后只把冻结请求交给后台，收到接单回执即解除本地订阅。
    const controller = new AbortController();
    let taskId = '';
    const outcome = await api.streamChat(caseId, payload, {
      onStart: id => { taskId = id; accepted(id); controller.abort(); }
    }, controller.signal);
    if (!taskId) throw new Error(outcome.error || '正在核实是否已接单');
    notifyTaskChange();
    return { taskId, outcome: outcome.outcome };
  };

  const handleCaseCommand = async (text: string, options: CommandOptions): Promise<'review' | 'done' | 'accepted'> => {
    const { operationId, threadId: commandThreadId, caseId } = options.clientContext;
    if (!currentCaseId || currentCaseId !== caseId || issue || isStreaming || threadMutationRef.current ||
        activeThreadRef.current !== commandThreadId || ownerKey !== commandDraftOwnerKey()) throw new Error('当前会话已变化，尚未提交');
    const request = caseRequest(caseId);
    if (!request || request.token.epoch !== options.activationEpoch) throw new Error('原案件已切换，尚未提交');
    const controller = commandControllerRef.current!;
    const epoch = viewEpoch.current;
    const here = () => request.isCurrent() && epoch === viewEpoch.current && activeThreadRef.current === commandThreadId;
    const valid = () => ownerKey === commandDraftOwnerKey() && controller.isLatest(operationId);
    controller.begin({ scopeKey: ownerKey, caseId, threadId: commandThreadId, operationId, text });
    setPreparing({ operationId, threadId: commandThreadId, label: '正在识别指令' });
    let submitted = false;
    try {
      await options.write({ phase: 'routing' });
      if (!valid()) throw new Error('已取消识别，尚未提交');
      const route = options.retryEvidence ? { kind: 'artifact', action: 'evidence-list', skillId: 'evidence-list' } as const : await api.routeCaseCommand(caseId, text, options?.clientContext ? {
        threadId: options.clientContext.threadId,
        draftId: options.clientContext.draftId,
        draftRevision: options.clientContext.draftRevision,
        operationId: options.clientContext.operationId,
        referencedDocIds: options.clientContext.referencedDocIds,
        reasoningEffort: options?.reasoningEffort
      } : undefined);
      if (!valid()) throw new Error('已取消识别或署名已切换，尚未提交');
      controller.mark(operationId, 'routed');
      const kind = route.kind === 'artifact' ? route.action : route.kind;
      const skillId = route.skillId || 'case-qa';
      const refs = options.referencedDocIds?.length ? [...options.referencedDocIds] :
        here() && skillId === 'doc-deep-read' && selectedDocId ? [selectedDocId] : [];
      const sourceVersions = options.sourceVersions || Object.fromEntries(documents.filter(d => refs.includes(d.id)).map(d => [d.id, d.sha256]));
      // 与 api.generateEvidenceList 首发载荷保持严格同构：未指定引用文件时省略 documentIds。
      const evidenceRequestBody = kind === 'evidence-list'
        ? {
            operationId,
            ...(refs.length ? {
              documentIds: [...refs],
              sourceVersions: refs
                .map(docId => ({ docId, sha256: sourceVersions[docId] }))
                .filter((item): item is { docId: string; sha256: string } => typeof item.sha256 === 'string')
            } : {})
          }
        : undefined;
      await options.write({ phase: 'routed', skillId, referencedDocIds: refs, kind, sourceVersions,
        ...(evidenceRequestBody ? { requestBody: evidenceRequestBody } : {}) });
      if (!valid()) throw new Error('已取消识别或署名已切换，尚未提交');
      if (!here() && route.kind !== 'assistant') throw new Error('已离开原案，尚未提交，请回原案继续');
      if (route.kind === 'criminal-review') {
        if (currentProfile?.businessCategory !== 'criminal') {
          notify('请在刑事案件中使用阅卷面板');
          throw new Error('当前非刑事案件，尚未提交');
        }
        if (route.action === 'review-preflight') await handleRunCriminalReview();
        else notify('请在刑事阅卷面板查看进度、续阅或停止');
        return 'review';
      }
      if (route.kind === 'deadline') {
        if (!(await selectCaseTab('todos')) || !valid() || !request.isCurrent()) throw new Error('尚未提交，请回原案继续');
        setDeadlineCommandRequest({ text, nonce: Date.now(), result: route.deadline });
        const dl = route.deadline;
        if (dl?.drafts?.length) {
          notify(`已识别 ${dl.drafts.length} 条待办草稿，请在「待办与日志」核对并点击确认写入`);
        } else if (dl?.intent === 'clarify') {
          notify(
            dl.message?.includes('二审/终审/再审')
              ? '检测到二审/终审/再审判决，已拦截自动生成上诉期'
              : dl.message?.includes('收到/送达判决书')
                ? '请在「待办与日志」先确认实际收到判决书日期（勿填落款日期）'
                : '已在「待办与日志」打开新增表单，请补充明确日期'
          );
        } else if (dl?.intent === 'cancel') {
          notify('已切换到「待办与日志」，请在对应事项上确认取消');
        } else if (dl?.intent === 'reschedule') {
          notify('已切换到「待办与日志」，请核对改期信息');
        } else {
          notify('已切换到「待办与日志」');
        }
        return 'review';
      }
      if (route.action === 'work-log-export') {
        // 自然语言导出只做预览：必须由律师在日志页核对实际清单后确认生成，禁止 AI 自行批准。
        const collabStatus = await api.getCollabStatus().catch(() => null);
        if (!here() || !valid()) throw new Error('尚未提交，请回原案继续');
        const plan = await api.createLogExportPreview({
          scope: collabStatus?.mode === 'remote' ? 'team' : 'private',
          purpose: 'client_report',
          caseIds: [caseId],
          destinationId: `case-client-report:${caseId}`
        });
        if (!here() || !valid() || !(await selectCaseTab('logs'))) throw new Error('请回原案继续核对');
        setClientExportPlanRequest({ caseId, plan, nonce: Date.now() });
        notify(`已生成客户版预览：${plan.caseName || currentProfile?.caseName || '当前案件'} ${plan.caseNumber || ''} · 共 ${plan.entryCount} 条（${plan.dateRange ? `${plan.dateRange.from} 至 ${plan.dateRange.to}` : '无日期'}）。已在日志页展开逐条确认清单，请核对后确认生成；尚未生成或发送任何文件。`);
        return 'review';
      }
      if (route.kind !== 'assistant' && route.action !== 'evidence-list') throw new Error('指令分流未能识别，尚未提交');
      await options.write({ phase: 'submitting' });
      if (!valid()) throw new Error('已取消识别，尚未提交');
      controller.mark(operationId, 'submitting');
      if (here()) setPreparing({ operationId, threadId: commandThreadId, label: '正在提交，尚未接单' });
      if (route.action === 'evidence-list') {
        let created: Awaited<ReturnType<typeof api.generateEvidenceList>>;
        try {
          if (!here()) throw new Error('请回原案继续，尚未生成');
          submitted = true;
          created = await api.generateEvidenceList(caseId, options.referencedDocIds, operationId,
            refs.length ? refs.map(docId => ({ docId, sha256: sourceVersions[docId] })) : undefined);
          if (created.state !== 'committed' || created.receipt?.caseId !== caseId || created.receipt.documentId !== created.document.id) {
            throw new Error('证据清单生成结果待核实');
          }
        } catch (error) {
          (error as { operationKind?: string }).operationKind = 'evidence-list';
          throw error;
        }
        const receipt = created.receipt!;
        if (!here()) {
          await options.write({ phase: 'review', receipt, refreshState: 'ready' }).catch(() => {});
          return 'review';
        }
        try {
          const docsRes = await api.listDocuments(caseId);
          if (!here()) {
            await options.write({ phase: 'review', receipt, refreshState: 'ready' }).catch(() => {});
            return 'review';
          }
          setDocuments(docsRes.documents.filter(doc => doc.caseId === caseId));
          showNewFile(caseId, created.document.id, created.document.fileName);
          notify('证据清单已生成，请核对内容');
          await options.write({ phase: 'review', receipt, refreshState: 'ready' }).catch(() => {});
        } catch (error) {
          notify(`证据清单已生成 · 文件列表刷新失败：${error instanceof Error ? error.message : String(error)}；请只刷新文件列表，不要重新生成`);
          await options.write({ phase: 'review', receipt, refreshState: 'failed' }).catch(() => {});
        }
        return 'review';
      }
      const payload = {
        message: text, channel: 'assistant' as const, threadId: commandThreadId, skillId, referencedDocIds: refs,
        externalReferences: formatExternalRefs(options.externalReferences || []), reasoningEffort: options.reasoningEffort,
        draftId: options.clientContext.draftId, draftRevision: options.clientContext.draftRevision, operationId, originTab: 'assistant'
      };
      const accepted = (taskId: string) => {
        controller.complete(operationId, 'accepted', taskId);
        options.onAccepted(taskId);
        // 迟到接单回执也必须按原线程键清理本次已发送引用，即使已切离原线程或经冻结请求后台提交。
        const sent = new Set(options.externalReferences?.map(r => r.id));
        if (sent.size > 0) {
          updateExternalRefsForKey(externalRefsScopeKey(caseId, commandThreadId), (refs) => {
            const remaining = refs.filter(ref => !sent.has(ref.id));
            return remaining.length === refs.length ? refs : remaining;
          });
        }
        if (!here()) return;
        setPreparing(prev => prev?.operationId === operationId ? undefined : prev);
        setPreviousThread(null);
        const read = threadRequest(caseId, commandThreadId);
        if (read) void refreshThreadMessages(read);
      };
      submitted = true;
      const result = here() ? await taskRun.send(payload, accepted) : await continueFrozenAssistant(caseId, payload, accepted);
      return result.outcome === 'done' ? 'done' : 'accepted';
    } catch (err) {
      const unknown = submitted && !(err as { unsubmitted?: boolean }).unsubmitted;
      controller.complete(operationId, unknown ? 'pending_verification' : 'failed');
      await options.write({ phase: unknown ? 'pending_verification' : 'frozen', error: unknown ? '结果待核实' : '尚未提交，继续办理' }).catch(() => {});
      throw err;
    } finally {
      setPreparing(prev => prev?.operationId === operationId ? undefined : prev);
    }
  };

  // 模块 4 方案 B 的首页快捷卡片：点击（无文件）或拖入 .docx 后都进入顶栏同一份合同审查主视图。
  const openContractReview = async (file?: File) => {
    if (!(await protectDirtyPreview())) return;
    leaveCase();
    refreshCasesList().catch(() => {});
    setContractReviewInitialFile(file || null);
    setViewMode('contract');
  };

  // 模块 6 入口具体位置由 A 侧决定；B 侧预先把打开方式收口为这一处，任何候选入口
  // 拍板后只需按钮/页签调用本函数（带 caseId 即进入 B 案件深链），无需再改状态接线。
  const openCaseFactWorkbench = useCallback((caseId?: string | null) => {
    void (async () => {
      if (!(await protectDirtyPreview())) return;
      leaveCase();
      refreshCasesList().catch(() => {});
      setCaseFactRequestedCaseId(normalizeCaseFactWorkbenchCaseId(caseId));
      setViewMode('case-fact');
    })();
  }, [protectDirtyPreview, refreshCasesList, viewMode]);

  if (!ledgerStatus) {
    if (initError) {
      return (
        <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-3 bg-[#f7f8fa] px-6 text-center text-xs text-slate-600">
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-rose-700">
            初始化加载失败：{initError}
          </div>
          <button
            type="button"
            onClick={() => void loadInitialState()}
            className="brand-primary px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
          >
            重新加载
          </button>
        </div>
      );
    }
    return <div className="flex min-h-[100dvh] items-center justify-center bg-[#f7f8fa] text-xs text-slate-500">正在检查本地台账…</div>;
  }
  if (!ledgerStatus.initialized) {
    return (
      <LedgerOnboarding
        status={ledgerStatus}
        onInitialized={async () => {
          const [ledger, nextSettings, nextCases] = await Promise.all([api.getLedgerStatus(), api.getSettings(), refreshCasesList()]);
          setLedgerStatus(ledger);
          setSettings(nextSettings);
          setCases(nextCases);
          notify('本地台账已就绪');
        }}
      />
    );
  }

  return (
    <div className="app-shell flex h-[100dvh] min-h-[100dvh] flex-col overflow-hidden text-slate-900">
      <TopBar
        viewMode={viewMode}
        cases={cases}
        currentCase={currentProfile}
        settings={settings}
        showPreview={showPreview}
        createModalSignal={createModalSignal}
        openSettingsSignal={settingsModalSignal}
        requestedSettingsSection={teamTodoSettingsRequested ? 'teamTodos' : undefined}
        onTeamTodosChanged={() => setDashboardRefreshKey((key) => key + 1)}
        onSettingsClosed={() => setTeamTodoSettingsRequested(false)}
        onCasesChanged={async () => {
          await refreshCasesList();
          setDashboardRefreshKey((key) => key + 1);
        }}
        onGoOverview={async () => {
          if (!(await protectDirtyPreview())) return;
          leaveCase();
          refreshCasesList().catch(() => {});
          setViewMode('today');
        }}
        onOpenGlobalIntake={() => openGlobalIntake({ mode: 'auto' })}
        onSelectCase={(id) => loadCaseDetail(id)}
        onCaseCreated={async (id) => {
          await refreshCasesList();
          await loadCaseDetail(id);
        }}
        onSettingsUpdated={(s) => setSettings(s)}
        onOpenTasks={async () => {
          if (!(await protectDirtyPreview())) return;
          leaveCase();
          setViewMode('tasks');
        }}
        taskStore={taskStoreRef.current}
        onOpenTask={openTask}
        onOpenContractReview={contractReviewEntryVisible ? () => { openContractReview(); } : undefined}
        onTogglePreview={async () => {
          if (showPreview && !(await protectDirtyPreview())) return;
          setShowPreviewSynced((v) => !v);
        }}
        hidePreviewToggle={viewMode === 'case'}
        onNotify={notify}
      />

      {settings && !settings.hasChatKey && !settings.hasVisionKey && !settings.hasMineruKey && (
        <div className="border-b border-amber-200 bg-amber-50 px-5 py-2 flex items-center justify-between gap-4 text-xs text-amber-950 shrink-0">
          <span>尚未配置个人密钥：只需填写 1 个律所个人 Key，即可同时启用千问对话、图片识图与 PRO 4000 扫描件 OCR。</span>
          <button
            type="button"
            onClick={() => setSettingsModalSignal((n) => n + 1)}
            className="shrink-0 rounded bg-[#a61e3c] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#8e1833] cursor-pointer"
          >
            立即填写个人 Key
          </button>
        </div>
      )}

      {viewMode === 'case-fact' ? (
        <CaseFactWorkbenchView caseId={caseFactRequestedCaseId} />
      ) : viewMode === 'contract' ? (
        <ContractReviewView
          cases={cases}
          onCasesChanged={async () => { await refreshCasesList(); }}
          onOpenCase={(caseId) => { void loadCaseDetail(caseId); }}
          notify={notify}
          initialFile={contractReviewInitialFile}
          onInitialFileConsumed={() => setContractReviewInitialFile(null)}
        />
      ) : viewMode === 'tasks' ? (
        <TaskCenter
          store={taskStoreRef.current}
          cases={cases}
          onEnterCase={(id) => loadCaseDetail(id, { tab: 'assistant' })}
          onOpenTask={openTask}
          onBackToWorkbench={async () => {
            if (!(await protectDirtyPreview())) return;
            leaveCase();
            setViewMode('today');
          }}
        />
      ) : viewMode === 'today' || !currentCaseId || !currentProfile ? (
        // 模块 6 入口由 A 侧决定；若选「更多工具」，只需向 TodayDashboard 传 onOpenCaseFactWorkbench 回调。
        <TodayDashboard
          cases={cases}
          dashboardRefreshKey={dashboardRefreshKey}
          onEnterCase={(id, tab, deadlineId) => loadCaseDetail(id, { tab, deadlineId })}
          onEnterPendingReviewCase={(id, docId) => loadCaseDetail(id, { tab: 'assistant', focusDocId: docId, focusInbox: !docId })}
          onBulkDismiss={(caseIds) => api.bulkDismissCases(caseIds)}
          onBulkClose={(caseIds) => api.bulkCloseCases(caseIds)}
          onCasesChanged={refreshCasesList}
          bulkCaseSnapshot={bulkCaseSnapshot}
          onBulkCaseSnapshotChange={setBulkCaseSnapshot}
          onOpenIntakeItem={(focusIntakeId) => openGlobalIntake({ mode: 'auto', focusIntakeId })}
          onOpenUniversalIntake={(request) => {
            if (request.kind === 'court-sms') {
              openGlobalIntake({
                mode: 'auto',
                initialSms: { requestId: crypto.randomUUID(), text: request.text, autoProcess: true, onAccepted: request.onAccepted }
              });
              return;
            }
            const file = new File([request.text], `粘贴材料-${new Date().toLocaleDateString('sv-SE')}.txt`, { type: 'text/plain;charset=utf-8' });
            openGlobalIntake({ mode: 'auto', initialFiles: [file] });
          }}
          onOpenTeamTodos={() => setTeamTodoOpen(true)}
          onOpenSyncManager={() => setSyncManagerOpen(true)}
          onOpenCreateCase={() => openCaseIntakeWizard(null)}
          onOpenLocalScan={() => { setLocalScanMode('manual'); setLocalScanOpen(true); }}
          onOpenContractReview={contractReviewEntryVisible ? openContractReview : undefined}
          onOpenManualRegister={() => setManualRegisterOpen(true)}
          onOpenSuspectAudit={() => setSuspectAuditOpen(true)}
          incrementalCandidateCount={incrementalStatus?.pendingCount || 0}
          onOpenIncrementalScan={() => { setLocalScanMode('incremental'); setLocalScanOpen(true); }}
          onNotify={notify}
          onReconcileCases={async () => {
            const res = await api.reconcileCases();
            setCases(res.cases);
            setDashboardRefreshKey((key) => key + 1);
            const abnormal = res.items.filter((item) => item.status !== 'ok');
            notify(
              abnormal.length
                ? `已检查 ${res.checkedCount} 个案件目录：${abnormal.length} 个需要核对位置（未改动任何登记或文件）`
                : `已检查 ${res.checkedCount} 个案件目录，全部正常`
            );
            return res;
          }}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          <CaseContextBar
            profile={currentProfile}
            activeTab={caseTab}
            showTree={currentTabLayout.showTree}
            showPreview={showPreview}
            todoPendingCount={todoPendingCount}
            logCount={logCount}
            onSelectTab={selectCaseTab}
            onToggleTree={() => updateCurrentTabLayout({ showTree: !currentTabLayout.showTree })}
            onTogglePreview={async () => {
              if (showPreview && !(await protectDirtyPreview())) return;
              setShowPreviewSynced((v) => !v);
            }}
          />

          <div className="workspace-shell flex min-h-0 flex-1 overflow-hidden">
            {currentTabLayout.showTree && (
              <>
                <FolderTree
                  caseId={currentCaseId}
                  rootPath={currentRootPath}
                  templateKey={currentProfile.templateKey}
                  documents={documents}
                  selectedDocId={selectedDocId}
                  widthPx={panelPrefs.leftWidth}
                  onCollapse={() => updateCurrentTabLayout({ showTree: false })}
                  reviewSelectionEnabled={currentProfile.businessCategory === 'criminal'}
                  reviewSelectedPaths={reviewSelectedPaths}
                  onReviewSelectionChange={(paths) => {
                    setReviewSelectedPaths(paths);
                    setReviewOperation({ status: 'idle' });
                  }}
                  reviewSelectionLocked={['preflight', 'ocr', 'running'].includes(reviewOperation.status)}
                  onSelectDoc={(id) => void handleJumpCitation(id, 1)}
                  onMoveDoc={async (docId, targetFolder) => {
                    const caseId = currentCaseId;
                    const req = caseRequest(caseId);
                    if (!req) return;
                    await api.moveDocument(docId, { targetFolderPath: targetFolder, needsReview: false });
                    if (!req.isCurrent()) return;
                    const docsRes = await api.listDocuments(caseId);
                    if (!req.isCurrent()) return;
                    setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
                    refreshCasesList();
                    notify(`已移动至 ${targetFolder}`);
                  }}
                  onDropExternalFilesToFolder={async (files, targetFolder) => {
                    await handleUploadFiles(files, {
                      autoApply: true,
                      forceMineru: false,
                      targetFolderPath: targetFolder
                    });
                  }}
                  onRenameDoc={async (docId, newName) => {
                    const caseId = currentCaseId;
                    const req = caseRequest(caseId);
                    if (!req) return;
                    const doc = documents.find((d) => d.id === docId);
                    if (!doc) return;
                    await api.moveDocument(docId, { targetFolderPath: doc.folderPath, newFileName: newName });
                    if (!req.isCurrent()) return;
                    const docsRes = await api.listDocuments(caseId);
                    if (!req.isCurrent()) return;
                    setDocuments(docsRes.documents.filter((item) => item.caseId === caseId));
                    notify('文件已重命名并同步磁盘');
                  }}
                  onDeleteDoc={async (docId) => {
                    const caseId = currentCaseId;
                    const req = caseRequest(caseId);
                    if (!req) return;
                    if (selectedDocId === docId && !(await protectDirtyPreview())) return;
                    await api.deleteDocument(docId);
                    if (!req.isCurrent()) return;
                    const docsRes = await api.listDocuments(caseId);
                    if (!req.isCurrent()) return;
                    const filtered = docsRes.documents.filter((item) => item.caseId === caseId);
                    setDocuments(filtered);
                    if (selectedDocId === docId) setSelectedDocId(filtered[0]?.id || null);
                    refreshCasesList();
                    notify('已移至本案回收站');
                  }}
                  onRegisterFile={async (relPath) => {
                    const caseId = currentCaseId;
                    const req = caseRequest(caseId);
                    if (!req) return;
                    try {
                      const result = await api.registerCaseFile(caseId, relPath);
                      if (!req.isCurrent()) return;
                      const docsRes = await api.listDocuments(caseId);
                      if (!req.isCurrent()) return;
                      setDocuments(docsRes.documents.filter((item) => item.caseId === caseId));
                      showNewFile(caseId, result.document.id, result.document.fileName);
                    } catch (err) {
                      if (!req.isCurrent()) return;
                      const extension = relPath.split('.').pop()?.toLowerCase();
                      const fileType = extension === 'pdf' ? 'PDF' : ['doc', 'docx', 'wps', 'rtf'].includes(extension || '') ? 'Word' : '文件';
                      notify(`${fileType}预览加载失败：${err instanceof Error ? err.message : String(err)}`);
                      throw err;
                    }
                  }}
                  onRevealCaseFolder={() =>
                    api.revealCaseFolder(currentCaseId)
                      .then(() => notify('已在访达中打开案件文件夹'))
                      .catch((err) => notify(`打开案件文件夹失败：${err instanceof Error ? err.message : String(err)}`))
                  }
                />
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调整案卷目录宽度"
                  onPointerDown={(event) => startPaneResize('left', event)}
                  className="flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-r border-[#e4e8ee] bg-[#f1f4f8] hover:bg-[#dfe5ee]"
                >
                  <span className="h-7 w-0.5 rounded bg-slate-300" />
                </div>
              </>
            )}

            <div className="flex min-w-0 min-h-0 flex-1 flex-col bg-white overflow-hidden">
              <section
                id="case-panel-assistant"
                role="tabpanel"
                aria-labelledby="case-tab-assistant"
                className={caseTab === 'assistant' ? 'flex h-full min-h-0 flex-col' : 'hidden'}
              >
                <ChatThreadBar
                  title={chatThreads.find((t) => t.id === activeThreadId)?.title || (messages.length ? '办案对话' : '新对话')}
                  threads={chatThreads}
                  activeThreadId={activeThreadId}
                  messageCount={messages.length}
                  disabled={isStreaming || Boolean(issue)}
                  onSelectThread={(id) => void handleSelectThread(id)}
                  onNewThread={() => void handleNewThread()}
                  onRenameThread={handleRenameThread}
                  onClearThread={handleClearThread}
                  onDeleteThread={handleDeleteThread}
                  onExportThread={handleExportThread}
                />
                <ChatWorkspace
                  key={`${currentCaseId}:${activeThreadId}`}
                  templateKey={currentProfile.templateKey}
                  messages={messages}
                  skills={skills}
                  uploading={uploading}
                  uploadStatusText={uploadStatusText}
                  focusTaskId={focusOrigin === 'assistant' ? focusTaskId : undefined}
                  conversationIssue={issue}
                  onRetryRead={() => {
                    const token = activationRef.current.current();
                    if (token) void readThreads(token, issue?.part === 'messages' ? activeThreadId : undefined, issue?.part === 'messages');
                  }}
                  isPreparing={preparing?.threadId === activeThreadId}
                  preparingStatus={preparing?.label}
                  streamingText={streamingText}
                  streamingStatus={streamingStatus}
                  streamingTools={streamingTools}
                  isStreaming={isStreaming}
                  onStop={taskRun.stop}
                  streamingStartedAt={streamingStartedAt}
                  streamingError={streamingError}
                  onReferenceFiles={addExternalRefs}
                  onRemoveIngestedDocuments={handleRemoveIngestedDocuments}
                  onConfirmProposal={handleConfirmProposal}
                  onRevertBatch={handleRevertBatch}
                  onJumpCitation={handleJumpCitation}
                  previousThread={previousThread}
                  onSwitchThread={(id) => void handleSelectThread(id)}
                  onStartNewThread={() => void handleNewThread()}
                  onPrefillPrompt={(text) => {
                    const activation = activationRef.current.current();
                    if (!currentCaseId || !activation) return;
                    setComposerPrefill({
                      scopeKey: commandDraftOwnerKey(), caseId: currentCaseId, channel: 'assistant', threadId: activeThreadId,
                      originTab: 'assistant', activationEpoch: activation.epoch, nonce: Date.now(), text
                    });
                  }}
                  showLongContextHint={messages.length >= 16}
                />
                <CaseCommandBar
                  key={JSON.stringify([ownerKey, currentCaseId, activeThreadId])}
                  blocked={Boolean(issue || isStreaming || taskRun.submitting)}
                  onCancelRouting={(operationId) => {
                    if (commandControllerRef.current?.cancel(operationId)) {
                      setPreparing(prev => prev?.operationId === operationId ? undefined : prev);
                      return true;
                    }
                    return false;
                  }}
                  caseId={currentCaseId}
                  threadId={activeThreadId}
                  onCommand={handleCaseCommand}
                  hideClearButton
                  prefillRequest={composerPrefill}
                  onPrefillConsumed={(nonce) => setComposerPrefill((current) => current?.nonce === nonce ? undefined : current)}
                  currentActivationEpoch={activationRef.current.current()?.epoch ?? -1}
                  criminalReviewEnabled={currentProfile.businessCategory === 'criminal'}
                  reviewSelectedPaths={reviewSelectedPaths}
                  reviewOperation={reviewOperation}
                  onRunCriminalReview={handleRunCriminalReview}
                  onRemoveReviewFile={(path) => {
                    setReviewSelectedPaths((paths) => paths.filter((item) => item !== path));
                    setReviewOperation({ status: 'idle' });
                  }}
                  onClearReviewFiles={() => {
                    setReviewSelectedPaths([]);
                    setReviewOperation({ status: 'idle' });
                  }}
                  onStartReadableCriminalReview={handleStartReadableCriminalReview}
                  onConfirmCriminalReviewOcr={handleConfirmCriminalReviewOcr}
                  onCancelCriminalReview={handleCancelCriminalReview}
                  onAbandonCriminalReview={handleAbandonCriminalReview}
                  onResumeCriminalReview={handleResumeCriminalReview}
                  selectedDoc={selectedDoc}
                  externalRefs={externalRefs}
                  onReferenceFiles={addExternalRefs}
                  onRemoveExternalRef={removeExternalRef}
                  messageCount={messages.length}
                  onClearChat={() => handleClearThread(activeThreadId)}
                  onDocumentsUpdated={(docs) => setDocuments(docs)}
                  onOpenDocument={(documentId) => showNewFile(currentCaseId, documentId)}
                />
              </section>

              <section
                id="case-panel-fact-chronology"
                role="tabpanel"
                aria-labelledby="case-tab-fact-chronology"
                className={caseTab === 'fact-chronology' ? 'h-full min-h-0 overflow-hidden' : 'hidden'}
              >
                <FactChronologyPanel
                  key={`fact-${currentCaseId}`}
                  caseId={currentCaseId}
                  documents={documents}
                  onNotify={notify}
                  onJumpCitation={handleJumpCitation}
                />
              </section>

              <section
                id="case-panel-todos"
                role="tabpanel"
                aria-labelledby="case-tab-todos"
                className={caseTab === 'todos' ? 'h-full min-h-0 overflow-hidden' : 'hidden'}
              >
                <CaseTodosView
                  key={`todos-${currentCaseId}`}
                  caseId={currentCaseId}
                  caseName={currentProfile.caseName}
                  visible={caseTab === 'todos'}
                  focusDeadlineId={focusDeadlineId}
                  focusTaskId={caseTab === 'todos' && focusOrigin === 'todos' ? focusTaskId : undefined}
                  refreshKey={caseDeadlineRefreshKey}
                  deadlineCommandRequest={deadlineCommandRequest}
                  onOpenSource={handleJumpCitation}
                  onDataChanged={() => setCaseDeadlineRefreshKey((k) => k + 1)}
                  onNotify={notify}
                />
              </section>

              <section
                id="case-panel-logs"
                role="tabpanel"
                aria-labelledby="case-tab-logs"
                className={caseTab === 'logs' ? 'h-full min-h-0 overflow-hidden' : 'hidden'}
              >
                <CaseLogsView
                  key={`logs-${currentCaseId}`}
                  caseId={currentCaseId}
                  visible={caseTab === 'logs'}
                  focusThreadId={focusOrigin === 'logs' ? focusThreadId : undefined}
                  focusTaskId={caseTab === 'logs' && focusOrigin === 'logs' ? focusTaskId : undefined}
                  refreshKey={caseDeadlineRefreshKey}
                  onDocumentsChanged={async () => {
                    const caseId = currentCaseId;
                    const req = caseRequest(caseId);
                    if (!req) return;
                    const docsRes = await api.listDocuments(caseId);
                    if (!req.isCurrent()) return;
                    setDocuments(docsRes.documents.filter((doc) => doc.caseId === caseId));
                  }}
                  onPreviewDocument={(docId) => void handleJumpCitation(docId, 1)}
                  onDataChanged={() => setCaseDeadlineRefreshKey((k) => k + 1)}
                  onLogsLoaded={(_logs, view) => setLogCount(view.totalCount)}
                  onNotify={notify}
                  initialClientExportPlan={clientExportPlanRequest?.caseId === currentCaseId ? clientExportPlanRequest.plan : null}
                  onClientExportPlanConsumed={() => setClientExportPlanRequest(null)}
                />
              </section>

              <section
                id="case-panel-info"
                role="tabpanel"
                aria-labelledby="case-tab-info"
                className={caseTab === 'info' ? 'h-full overflow-y-auto thin-scroll bg-[#f6f7f9]' : 'hidden'}
              >
                <CaseInfoPanel
                  key={currentCaseId}
                  embedded
                  profile={currentProfile}
                  rootPath={currentRootPath}
                  documentCount={documents.length}
                  onProfileUpdated={(profile) => {
                    setCurrentProfile(profile);
                    refreshCasesList().catch(() => {});
                  }}
                  onStatusChange={async (workStatus) => {
                    const caseId = currentCaseId;
                    const req = caseRequest(caseId);
                    if (!req) return;
                    const result = await api.updateCaseWorkStatus(caseId, workStatus);
                    if (!req.isCurrent()) return;
                    setCurrentProfile(result.profile);
                    setCurrentRootPath(result.rootPath);
                    await refreshCasesList();
                    notify(`案件状态已更新为${workStatus === 'preparing' ? '准备立案' : workStatus === 'active' ? '在办' : workStatus === 'pending_archive' ? '结案待归档' : '已归档'}，目录位置保持不变`);
                  }}
                  onOpenFiling={() => openCaseIntakeWizard(currentCaseId)}
                  kinglexEnabled={settings?.kinglexEnabled === true}
                  onGenerateRetainer={() => openCaseIntakeWizard(currentCaseId, true)}
                  onGenerateLetter={(authority) => openCaseIntakeWizard(currentCaseId, true, authority)}
                  onDismissCase={async (impactDigest: string) => {
                    const caseId = currentCaseId;
                    const req = caseRequest(caseId);
                    if (!req) return false;
                    if (!(await protectDirtyPreview())) return false;
                    const result = await api.dismissCase(caseId, { confirmed: true, impactDigest });
                    const rename = result.folderRename;
                    if (!req.isCurrent()) {
                      refreshCasesList().catch(() => undefined);
                      return false;
                    }
                    const renameText = rename?.renamed && rename.newPath
                      ? `；目录已去除案件类型标记并重命名为「${rename.newPath}」`
                      : '';
                    notify(`已从平台移出「${result.caseName}」：清理 ${result.documentCount} 份材料索引，材料原件未删除、未移动；已写入跨机排除标记，可在设置中恢复登记${renameText}`);
                    setCurrentProfile(null);
                    setCurrentCaseId(null);
                    setCurrentRootPath('');
                    try {
                      await refreshCasesList();
                    } catch (error) {
                      notify(`已移出平台，但案件列表刷新失败：${error instanceof Error ? error.message : String(error)}；请稍后手动刷新核对`);
                    }
                    return true;
                  }}
                />
              </section>
            </div>

            {showPreview && (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调整原件预览宽度"
                  onPointerDown={(event) => startPaneResize('right', event)}
                  className="flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-l border-[#e4e8ee] bg-[#f1f4f8] hover:bg-[#dfe5ee]"
                >
                  <span className="h-7 w-0.5 rounded bg-slate-300" />
                </div>
                <PreviewPane
                  key={selectedDoc?.id}
                  doc={selectedDoc}
                  targetPage={previewPage}
                  highlightToken={highlightToken}
                  externalModifiedNotice={Boolean(selectedDoc && modifiedDocId === selectedDoc.id)}
                  widthPx={panelPrefs.rightWidth}
                  onClose={async () => {
                    if (await protectDirtyPreview()) setShowPreviewSynced(false);
                  }}
                  onPageChange={setPreviewPage}
                  onReparseDone={(updatedDoc) => {
                    setDocuments((prev) => prev.map((d) => (d.id === updatedDoc.id ? updatedDoc : d)));
                    setModifiedDocId(null);
                  }}
                  onNotify={notify}
                />
              </>
            )}
          </div>
        </div>
      )}

      {readyFile && <button className="fixed bottom-6 right-8 z-50 flex max-w-md cursor-pointer items-center gap-1.5 rounded-lg border border-[#e7c9d2] bg-white px-4 py-3 text-left text-sm text-[#17243a] shadow-lg hover:bg-[#fdf6f8]"
        onClick={async () => {
          if (readyFile.id && currentCaseId === readyFile.caseId) await handleJumpCitation(readyFile.id, 1);
          else await loadCaseDetail(readyFile.caseId, { focusRelPath: readyFile.path, tab: 'info' });
        }}><span>新文件已就绪，</span><span className="font-medium text-[#b42343]">点击查看{readyFile.name && '《' + readyFile.name + '》'}</span></button>}

      {localScanOpen && (
        <LocalScanModal
          open={localScanOpen}
          initialMode={localScanMode}
          defaultRootPath={settings?.caseStorageRoot || ''}
          onClose={() => setLocalScanOpen(false)}
          onRegistered={async () => {
            await refreshCasesList();
            const status = await api.getIncrementalScanStatus().catch(() => null);
            if (status) setIncrementalStatus(status);
          }}
          onCasesChanged={async () => { await refreshCasesList(); }}
          onNotify={notify}
        />
      )}

      {syncManagerOpen && (
        <SyncManagerModal
          open={syncManagerOpen}
          defaultRootPath={settings?.caseStorageRoot || ''}
          onClose={() => setSyncManagerOpen(false)}
          onCasesChanged={async () => { await refreshCasesList(); }}
          onNotify={notify}
        />
      )}

      {manualRegisterOpen && (
        <ManualCaseRegisterModal
          open={manualRegisterOpen}
          defaultRootPath={settings?.caseStorageRoot || ''}
          onClose={() => setManualRegisterOpen(false)}
          onRegistered={async () => { await refreshCasesList(); }}
          onNotify={notify}
        />
      )}

      {/* 疑似误扫批量核查：勾选批量移出平台，物理文件夹零改动 */}
      <SuspectDismissModal
        open={suspectAuditOpen}
        onClose={() => setSuspectAuditOpen(false)}
        onDismissed={async () => { await refreshCasesList(); }}
        onNotify={notify}
      />

      {/* 三步立案向导：建立案件 → 生成委托手续 → 金助理立案 */}
      <CaseIntakeWizard
        key={intakeWizardSession}
        open={intakeWizardOpen}
        caseId={intakeCaseId}
        letterAuthority={letterAuthority}
        documentsOnly={intakeDocumentsOnly}
        kinglexEnabled={settings?.kinglexEnabled === true}
        defaultStorageRoot={settings?.caseStorageRoot}
        onClose={() => setIntakeWizardOpen(false)}
        onCaseCreated={async (id) => {
          await refreshCasesList();
          await loadCaseDetail(id);
        }}
        onPreviewGenerated={async (id, result) => {
          setIntakeWizardOpen(false);
          const first = result.files.find((file) => file.relPath);
          if (leaveGuard.hasDirtyEditor()) {
            setReadyFile({ caseId: id, path: first?.relPath, name: first?.relPath?.split('/').pop() });
            return;
          }
          const previewed = await loadCaseDetail(id, { focusRelPath: first?.relPath, tab: 'info' });
          if (previewed) {
            notify(`已在右侧打开首份委托手续；共生成 ${result.files.length} 份`);
          } else {
            notify(`委托手续已保存到 ${result.batchDirRelPath || '所选目录'}；案卷外文件请在保存位置打开`);
          }
        }}
        onNotify={notify}
      />

      <TeamTodoPanel
        open={teamTodoOpen}
        cases={cases}
        onClose={() => setTeamTodoOpen(false)}
        onOpenSettings={() => {
          setTeamTodoOpen(false);
          setTeamTodoSettingsRequested(true);
          setSettingsModalSignal((value) => value + 1);
        }}
        onChanged={() => setDashboardRefreshKey((key) => key + 1)}
      />

      {/* Global Cross-Case Intake Modal */}
      <GlobalIntakeModal
        open={intakeOpen}
        cases={cases}
        initialMode={intakePreset.mode}
        initialManualCaseId={intakePreset.manualCaseId}
        initialFiles={intakePreset.initialFiles}
        focusIntakeId={intakePreset.focusIntakeId}
        initialSms={intakePreset.initialSms}
        activeCaseId={currentCaseId}
        activeThreadId={activeThreadId}
        onClose={() => setIntakeOpen(false)}
        onCommitted={async (affectedCaseIds) => {
          const request = currentCaseId && affectedCaseIds.includes(currentCaseId)
            ? threadRequest(currentCaseId, activeThreadId)
            : null;
          const refreshCurrent = async () => {
            if (!request || !currentCaseId) return;
            const [updatedDocs] = await Promise.all([
              api.listDocuments(currentCaseId),
              refreshThreadMessages(request)
            ]);
            if (!request.isCurrent()) return;
            setDocuments(updatedDocs.documents.filter((doc) => doc.caseId === currentCaseId));
            setCaseDeadlineRefreshKey((value) => value + 1);
          };
          await Promise.all([refreshCasesList(), refreshCurrent()]);
        }}
        onJumpToCase={(caseId, docId) => loadCaseDetail(caseId, { focusDocId: docId })}
        onNotify={notify}
      />

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-[#e7c9d2] bg-[#fffafb] px-4 py-2.5 text-xs font-medium text-[#84203a] shadow-[0_10px_30px_rgba(70,36,48,0.12)]" role="status">
          {toast}
        </div>
      )}
    </div>
  );
};
