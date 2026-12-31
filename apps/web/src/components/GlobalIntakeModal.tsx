import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  FileUp,
  FolderPlus,
  Inbox,
  Loader2,
  MessageSquareText,
  Send,
  Sparkles,
  Target,
  Trash2,
  X
} from 'lucide-react';
import {
  getAllValidFolderPaths,
  recommendArchiveFolder,
  type ArchiveFolderSuggestion,
  type CaseFileNode,
  type CaseSummary,
  type IntakeCommitStep,
  type IntakeStagedItem,
  type IntakeStagingSnapshot,
  type SuggestedNewCaseInfo
} from '@litigation/shared';
import { api } from '../api';
import { beginIntakePendingRead, createIntakePendingState, failIntakePendingRead, nextIntakePendingRequestSeq, succeedIntakePendingRead } from '../intakePendingState';
import { getMainCaseListEligibleCases } from '../mainCaseList';
import { SearchableCaseSelect } from './SearchableCaseSelect';

interface GlobalIntakeModalProps {
  open: boolean;
  cases: CaseSummary[];
  initialMode?: 'auto' | 'manual';
  initialManualCaseId?: string;
  initialFiles?: File[];
  focusIntakeId?: string;
  initialSms?: { requestId: string; text: string; autoProcess: boolean; onAccepted?: () => void };
  activeCaseId?: string | null;
  activeThreadId?: string;
  onClose: () => void;
  onCommitted: (affectedCaseIds: string[]) => Promise<void>;
  onJumpToCase: (caseId: string, docId?: string) => void;
  onNotify: (msg: string) => void;
}

const CREATE_NEW_SENTINEL = '__CREATE_NEW_CASE__';
const COMMIT_OPERATIONS_STORAGE_KEY = 'litigation.intake.commitOperations.v1';

function loadStoredCommitOperations(): Map<string, string> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(COMMIT_OPERATIONS_STORAGE_KEY) || '[]') as unknown;
    if (!Array.isArray(raw)) return new Map();
    return new Map(raw.filter((entry): entry is [string, string] => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'));
  } catch {
    return new Map();
  }
}

function persistStoredCommitOperations(map: Map<string, string>): void {
  try {
    if (map.size === 0) window.localStorage.removeItem(COMMIT_OPERATIONS_STORAGE_KEY);
    else window.localStorage.setItem(COMMIT_OPERATIONS_STORAGE_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // 本机存储不可用时仍保留内存映射
  }
}

function stepNeedsAttention(step: IntakeCommitStep): boolean {
  if (['not_applied', 'needs_review', 'unknown'].includes(step.state)) return true;
  return step.dateStatus === 'needs_review' && step.state !== 'not_selected' && step.state !== 'not_applicable';
}

const INTAKE_STEP_STATE_LABEL: Record<IntakeCommitStep['state'], string> = {
  committed: '已登记',
  reused: '复用原件',
  already_exists: '已存在',
  not_selected: '未选择',
  not_applicable: '不适用',
  needs_review: '待核实',
  not_applied: '未登记',
  unknown: '结果待核实'
};

const INTAKE_KIND_LABEL: Record<IntakeCommitStep['kind'], string> = {
  file: '原件',
  hearing: '开庭提醒',
  preservation: '保全到期提醒',
  appeal: '上诉提醒'
};

interface PendingIntakeOperation {
  operationId: string;
  intakeId: string;
  caseId: string;
  caseName: string;
  docId: string;
  fileName: string;
  folderPath: string;
  updatedAt: string;
  steps: IntakeCommitStep[];
}
interface PendingIntakeFile {
  id: string;
  file: File;
}
interface IntakeClearScope {
  snapshotToken: string;
  items: Array<{ intakeId: string; version: string }>;
  pendingFileIds: string[];
  stagedCount: number;
  stagedBytes: number;
  blockedCount: number;
  blockedNames: string[];
  clearableCount: number;
}
type IntakeResult = Awaited<ReturnType<typeof api.commitIntake>>['results'][number];

function makePendingIntakeFile(file: File): PendingIntakeFile {
  return { id: `pending_${crypto.randomUUID()}`, file };
}

function collectFolderPaths(nodes: CaseFileNode[]): string[] {
  const dirs: string[] = [];
  for (const node of nodes) {
    if (node.kind === 'directory') {
      dirs.push(node.relPath);
      if (node.children?.length) dirs.push(...collectFolderPaths(node.children));
    }
  }
  return dirs;
}

interface ItemOverride {
  /** 归档：把原件复制到案件目录并登记材料。 */
  archive?: boolean;
  /** 添加待办：未立项时也可只登记“未立项待办”，原件留在收件箱暂存。 */
  addTodo?: boolean;
  /** 未立项待办已创建，避免重复点击。 */
  todoAdded?: boolean;
  ourPartyNames?: string;
  opponentNames?: string;
  position?: SuggestedNewCaseInfo['ourPosition'];
  caseSelection: string; // caseId | '__CREATE_NEW_CASE__' | ''
  targetFolderPath: string;
  fileName: string;
  newCaseName: string;
  newCaseNumber: string;
  newCourt: string;
  /** 模型最初给出的标准目录，用于案件切换/真实目录加载后重新推荐。 */
  suggestedFolderPath: string;
  folderDocType: string;
  folderOriginalFileName: string;
  folderSuggestion?: ArchiveFolderSuggestion;
}

interface IntakeChatEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  applied?: Array<{ intakeId: string; summary: string }>;
  rejected?: Array<{ intakeId: string; reason: string }>;
}

export const GlobalIntakeModal: React.FC<GlobalIntakeModalProps> = ({
  open,
  cases: allCases,
  initialMode = 'auto',
  initialManualCaseId = '',
  initialFiles,
  focusIntakeId,
  initialSms,
  activeCaseId,
  activeThreadId = 'default',
  onClose,
  onCommitted,
  onJumpToCase,
  onNotify
}) => {
  const cases = useMemo(() => getMainCaseListEligibleCases(allCases), [allCases]);
  const [mode, setMode] = useState<'auto' | 'manual'>(initialMode);
  const [manualCaseId, setManualCaseId] = useState(initialManualCaseId);
  const [forceMineru, setForceMineru] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClearScope, setConfirmClearScope] = useState<IntakeClearScope | null>(null);
  const [confirmClearPending, setConfirmClearPending] = useState(false);
  const [confirmRemovePendingId, setConfirmRemovePendingId] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<{ intakeId: string; version: string } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [batchIds, setBatchIds] = useState<string[]>([]);

  const [stagedItems, setStagedItems] = useState<IntakeStagedItem[]>([]);
  const [stagedSnapshot, setStagedSnapshot] = useState<IntakeStagingSnapshot | null>(null);
  // Files are collected first and analyzed as one batch on an explicit click:
  // lawyers typically drop several same-matter files in succession.
  const [pendingFiles, setPendingFiles] = useState<PendingIntakeFile[]>([]);
  const [overrides, setOverrides] = useState<Record<string, ItemOverride>>({});
  const [commitSummary, setCommitSummary] = useState<IntakeResult[] | null>(null);
  const [pendingState, setPendingState] = useState(() => createIntakePendingState<PendingIntakeOperation>());
  const [pendingAttempt, setPendingAttempt] = useState(0);
  const pendingSeqRef = useRef(0);
  /** 同一归档选择的冻结操作号：重试沿用原号，目标/选择变化才换新号。 */
  const commitOperationsRef = useRef<Map<string, string>>(loadStoredCommitOperations());

  const [sms, setSms] = useState('');
  const [preparedInitialSmsId, setPreparedInitialSmsId] = useState('');
  const [chatMessages, setChatMessages] = useState<IntakeChatEntry[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [guidanceSelection, setGuidanceSelection] = useState<Record<string, boolean>>({});
  const [guidanceRenameOnly, setGuidanceRenameOnly] = useState(true);
  const [guidanceVersions, setGuidanceVersions] = useState<Record<string, string>>({});
  const guidanceSeq = useRef(0);
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;
  const chatListRef = useRef<HTMLDivElement>(null);
  const [caseFoldersCache, setCaseFoldersCache] = useState<Record<string, string[]>>({});
  const [caseFolderErrors, setCaseFolderErrors] = useState<Record<string, string>>({});
  const [creatingFolderForItem, setCreatingFolderForItem] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolderBusy, setCreatingFolderBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const validFolders = useMemo(() => getAllValidFolderPaths('civil_first'), []);
  const processedInitialFilesRef = useRef<File[] | undefined>(undefined);
  const processedInitialSmsRef = useRef<string | undefined>(undefined);
  const folderRequests = useRef(new Set<string>());
  const busy = restoring || analyzing || committing || clearing;
  const governanceById = useMemo(
    () => new Map((stagedSnapshot?.items || []).map((item) => [item.intakeId, item])),
    [stagedSnapshot]
  );
  const resetStagedDeleteConfirmations = useCallback(() => {
    setConfirmClearScope(null);
    setConfirmDiscard(null);
  }, []);
  const resetPendingFileConfirmations = useCallback(() => {
    setConfirmClearPending(false);
    setConfirmRemovePendingId(null);
    setConfirmClearScope(null);
  }, []);
  const resetAllDeleteConfirmations = useCallback(() => {
    setConfirmClearScope(null);
    setConfirmClearPending(false);
    setConfirmRemovePendingId(null);
    setConfirmDiscard(null);
  }, []);
  const requestClose = useCallback(() => {
    resetAllDeleteConfirmations();
    onClose();
  }, [onClose, resetAllDeleteConfirmations]);
  const refreshStagedSnapshot = useCallback(async () => {
    try {
      const res = await api.listStagedIntake();
      if (res.snapshot) setStagedSnapshot(res.snapshot);
    } catch {
      // 快照读取失败不影响当前列表；后续单条清理会主动重读快照后进入二次确认。
    }
  }, []);
  const ensureStagedSnapshot = useCallback(async (): Promise<IntakeStagingSnapshot | null> => {
    try {
      const res = await api.listStagedIntake();
      const snapshot = res.snapshot ?? null;
      setStagedSnapshot(snapshot);
      if (res.items) setStagedItems((prev) => {
        const visible = new Set(res.items.map((item) => item.intakeId));
        return prev.filter((item) => item.status === 'error' || visible.has(item.intakeId)).map((item) => res.items.find((next) => next.intakeId === item.intakeId) || item);
      });
      return snapshot;
    } catch (error) {
      onNotify(`读取暂存清单失败：${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }, [onNotify]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (busy) return;
        event.preventDefault();
        requestClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, busy, requestClose]);

  const applyCaseFolderSuggestions = (caseId: string, dirs: string[]) => {
    setOverrides((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const [id, ov] of Object.entries(next)) {
        if (ov.caseSelection !== caseId) continue;
        const suggestion = recommendArchiveFolder({
          targetFolderPath: ov.suggestedFolderPath || ov.targetFolderPath,
          docType: ov.folderDocType,
          fileName: ov.folderOriginalFileName,
          realDirs: dirs
        });
        // 当前选择已真实存在（或已采用推荐的新建目录）时保留；否则落到推荐目录。
        const shouldReplace =
          !dirs.includes(ov.targetFolderPath) && ov.targetFolderPath !== suggestion.folderPath;
        if (shouldReplace || ov.folderSuggestion?.folderPath !== suggestion.folderPath) {
          next[id] = {
            ...ov,
            folderSuggestion: suggestion,
            targetFolderPath: shouldReplace ? suggestion.folderPath : ov.targetFolderPath
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const ensureCaseFoldersLoaded = async (caseId: string) => {
    if (!caseId || caseId === CREATE_NEW_SENTINEL) return;
    const cached = caseFoldersCache[caseId];
    if (cached) {
      applyCaseFolderSuggestions(caseId, cached);
      return;
    }
    if (folderRequests.current.has(caseId)) return;
    folderRequests.current.add(caseId);
    try {
      const res = await api.listCaseFiles(caseId);
      const dirs = collectFolderPaths(res.files);
      setCaseFoldersCache((prev) => ({ ...prev, [caseId]: dirs }));
      setCaseFolderErrors((prev) => {
        if (!(caseId in prev)) return prev;
        const next = { ...prev };
        delete next[caseId];
        return next;
      });
      applyCaseFolderSuggestions(caseId, dirs);
    } catch (error) {
      // 读取失败时不把模板目录冒充为已核实的真实目录，显式提示并保留重试入口。
      setCaseFolderErrors((prev) => ({
        ...prev,
        [caseId]: error instanceof Error ? error.message : String(error)
      }));
    } finally {
      folderRequests.current.delete(caseId);
    }
  };

  useEffect(() => {
    if (!open) {
      resetAllDeleteConfirmations();
      return;
    }
    setMode(initialMode);
    setManualCaseId(initialManualCaseId);
    resetAllDeleteConfirmations();
  }, [open, initialMode, initialManualCaseId, resetAllDeleteConfirmations]);

  // If opened via dropping files onto overview banner / case card, queue them
  // for review instead of auto-analyzing — the lawyer decides when to start.
  useEffect(() => {
    if (!open || !initialFiles || initialFiles.length === 0) return;
    if (processedInitialFilesRef.current === initialFiles) return;
    processedInitialFilesRef.current = initialFiles;
    setPendingFiles((prev) => [...prev, ...Array.from(initialFiles).map(makePendingIntakeFile)]);
    resetPendingFileConfirmations();
  }, [open, initialFiles, resetPendingFileConfirmations]);

  useEffect(() => {
    if (!open || !initialSms || preparedInitialSmsId === initialSms.requestId) return;
    setPreparedInitialSmsId(initialSms.requestId);
    setSms(initialSms.text);
  }, [open, initialSms, preparedInitialSmsId]);

  useEffect(() => {
    chatListRef.current?.scrollTo({ top: chatListRef.current.scrollHeight });
  }, [chatMessages, chatBusy]);

  const initOverridesForItems = useCallback((items: IntakeStagedItem[], preserveUserFields = false, restoredTodoIds?: Set<string>) => {
    setOverrides((prev) => {
      const next = { ...prev };
      for (const it of items) {
        if (restoredTodoIds && next[it.intakeId]) {
          next[it.intakeId] = { ...next[it.intakeId], todoAdded: restoredTodoIds.has(it.intakeId) };
          continue;
        }
        const old = preserveUserFields ? next[it.intakeId] : undefined;
        const defaultNewName =
          it.suggestedNewCase?.caseName ||
          (it.extractedParties.length >= 2
            ? `${it.extractedParties[0]}与${it.extractedParties[1]}${it.extractedCauseOfAction || '纠纷'}`
            : it.extractedCaseNumber || it.docType || '新诉讼案件');

        next[it.intakeId] = {
          caseSelection: it.matchedCaseId
            ? it.matchedCaseId
            : preserveUserFields && it.suggestedNewCase
              ? CREATE_NEW_SENTINEL
              : '',
          targetFolderPath: it.targetFolderPath,
          fileName: it.suggestedFileName,
          newCaseName: defaultNewName,
          newCaseNumber: it.suggestedNewCase?.caseNumber || it.extractedCaseNumber || '',
          newCourt: it.suggestedNewCase?.court || it.extractedCourt || '',
          suggestedFolderPath: it.targetFolderPath,
          folderDocType: it.docType || '',
          folderOriginalFileName: it.originalFileName,
          folderSuggestion: old?.suggestedFolderPath === it.targetFolderPath ? old.folderSuggestion : undefined,
          // The lawyer's own confirmations (hearing, position, party roles) survive AI adjustments.
          // 已匹配案件默认归档；未匹配默认不归档，但文书有明确日期时默认添加待办。
          archive: old?.archive ?? Boolean(it.matchedCaseId),
          addTodo: old?.addTodo ?? Boolean(it.hearing || it.preservationExpiries?.length),
          todoAdded: restoredTodoIds?.has(it.intakeId) ?? old?.todoAdded,
          position: old?.position,
          ourPartyNames: old?.ourPartyNames,
          opponentNames: old?.opponentNames
        };
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!open || analyzing || committing || clearing) return;
    const controller = new AbortController();
    setRestoring(true);
    setRestoreError('');
    void api.listStagedIntake(controller.signal).then(async (res) => {
      if (controller.signal.aborted) return;
      setStagedSnapshot(res.snapshot ?? null);
      initOverridesForItems(res.items, false, new Set(res.todoAddedIds));
      // 服务端现已返回错误项：按 intakeId 去重合并，避免每次重开把错误卡片指数倍增。
      setStagedItems((prev) => {
        const merged = new Map<string, IntakeStagedItem>();
        for (const item of prev) if (item.status === 'error') merged.set(item.intakeId, item);
        for (const item of res.items) merged.set(item.intakeId, item);
        return Array.from(merged.values());
      });
      const caseIds = new Set(res.items.flatMap((item) => item.matchedCaseId ? [item.matchedCaseId] : []));
      await Promise.all([...caseIds].map(ensureCaseFoldersLoaded));
    }).catch((error) => {
      if (!controller.signal.aborted) setRestoreError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (!controller.signal.aborted) setRestoring(false);
    });
    return () => controller.abort();
  }, [open, restoreAttempt, initOverridesForItems]);

  useEffect(() => {
    if (!open) {
      pendingSeqRef.current += 1;
      return;
    }
    let disposed = false;
    let controller: AbortController | null = null;
    const readPending = () => {
      controller?.abort();
      controller = new AbortController();
      const requestController = controller;
      const pendingSeq = nextIntakePendingRequestSeq(pendingSeqRef);
      setPendingState((current) => beginIntakePendingRead(current, pendingSeq));
      void api.listPendingIntakeOperations(requestController.signal).then((res) => {
        if (disposed || requestController.signal.aborted || pendingSeqRef.current !== pendingSeq) return;
        const operations = res.operations as PendingIntakeOperation[];
        setPendingState((current) => succeedIntakePendingRead(
          current, pendingSeq, operations, res.unreadableCount || 0, new Date().toISOString(), res.readStatus
        ));
      }).catch((error) => {
        if (!disposed && !requestController.signal.aborted && pendingSeqRef.current === pendingSeq) {
          setPendingState((current) => failIntakePendingRead(current, pendingSeq, error));
        }
      });
    };
    const onVisibility = () => { if (!document.hidden) readPending(); };
    readPending();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      pendingSeqRef.current += 1;
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [open, pendingAttempt]);

  const focusedItem = stagedItems.find((item) => item.intakeId === focusIntakeId);
  const focusedArchiveRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!open) focusedArchiveRef.current = undefined;
    if (open && !restoring && focusedItem) {
      document.getElementById(`staged-${focusedItem.intakeId}`)?.focus();
      const id = focusedItem.intakeId;
      if (focusedArchiveRef.current !== id) {
        focusedArchiveRef.current = id;
        setOverrides(previous => previous[id] ? { ...previous, [id]: { ...previous[id], archive: true } } : previous);
      }
    }
  }, [open, restoring, focusedItem]);

  const handleAnalyzeFiles = async (
    batch: PendingIntakeFile[],
    runMode: 'auto' | 'manual' = mode,
    runManualCaseId: string = manualCaseId
  ) => {
    if (!batch.length) return;
    if (runMode === 'manual' && !runManualCaseId) {
      onNotify('请先在下拉框中选择要关联的目标案件');
      return;
    }
    setAnalyzing(true);
    setCommitSummary(null);
    try {
      const res = await api.analyzeIntake(batch.map((entry) => entry.file), {
        mode: runMode,
        manualCaseId: runMode === 'manual' ? runManualCaseId : undefined,
        forceMineru
      });
      setStagedItems((prev) => [...prev, ...res.items]);
      initOverridesForItems(res.items);
      const caseIds = new Set(res.items.flatMap((item) => item.matchedCaseId ? [item.matchedCaseId] : []));
      await Promise.all([...caseIds].map(ensureCaseFoldersLoaded));
      void refreshStagedSnapshot();
    } catch (err) {
      // Transport-level failure: return the batch to the pending queue so the
      // lawyer can retry without re-dropping the files.
      setPendingFiles((prev) => [...batch, ...prev]);
      resetPendingFileConfirmations();
      onNotify(`解析识别失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  /** 分析已暂存材料：按 intakeId 复用同一份原件，不再重新上传。 */
  const handleAnalyzeStaged = async (intakeId: string) => {
    if (analyzing) return;
    setAnalyzing(true);
    setCommitSummary(null);
    try {
      const res = await api.analyzeStagedIntake([intakeId], {
        mode,
        manualCaseId: mode === 'manual' ? manualCaseId : undefined,
        forceMineru
      });
      setStagedItems((prev) => prev.map((item) => res.items.find((next) => next.intakeId === item.intakeId) || item));
      initOverridesForItems(res.items);
      const caseIds = new Set(res.items.flatMap((item) => item.matchedCaseId ? [item.matchedCaseId] : []));
      await Promise.all([...caseIds].map(ensureCaseFoldersLoaded));
      void refreshStagedSnapshot();
    } catch (err) {
      onNotify(`解析识别失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  /** 只补办确认未生效的一步；不重做成功项，共享总控只提示人工核对。 */
  const retryIntakeStep = async (operationId: string, stepId: string) => {
    if (busy) return;
    setCommitting(true);
    try {
      const outcome = await api.retryIntakeStep(operationId, stepId);
      const updateSteps = (steps?: IntakeCommitStep[]) => outcome.steps?.length
        ? outcome.steps
        : (steps || []).map((step) => step.stepId === stepId && outcome.step ? outcome.step : step);
      const stateOfSteps = (steps?: IntakeCommitStep[]): 'committed' | 'partial' =>
        (steps || []).some((step) => stepNeedsAttention(step)) ? 'partial' : 'committed';
      setCommitSummary((prev) => prev ? prev.map((item) => item.operationId === operationId
        ? {
            ...item,
            steps: updateSteps(item.steps),
            // 补办最后一项成功后总态必须回到 committed，不再永久卡在 partial。
            state: stateOfSteps(updateSteps(item.steps))
          }
        : item) : prev);
      setPendingState((current) => ({
        ...current,
        items: current.items
          .map((op) => op.operationId === operationId ? { ...op, steps: updateSteps(op.steps) } : op)
          .filter((op) => op.steps.some(stepNeedsAttention))
      }));
      setPendingAttempt((value) => value + 1);
      onNotify(outcome.message || outcome.error || (outcome.ok ? '该步骤已补办成功' : '该步骤仍未完成，请核对'));
    } catch (err) {
      onNotify(`补办失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCommitting(false);
    }
  };

  const queueFiles = (files: File[]) => {
    if (files.length > 0) {
      setPendingFiles((prev) => [...prev, ...files.map(makePendingIntakeFile)]);
      resetPendingFileConfirmations();
    }
  };

  const handleStartAnalyze = () => {
    if (pendingFiles.length === 0 || busy) return;
    if (mode === 'manual' && !manualCaseId) {
      onNotify('请先在下拉框中选择要关联的目标案件');
      return;
    }
    const batch = pendingFiles;
    setPendingFiles([]);
    resetPendingFileConfirmations();
    setConfirmClearScope(null);
    void handleAnalyzeFiles(batch);
  };

  const selectedGuidanceItems = stagedItems.filter((it) =>
    it.status === 'staged' && guidanceSelection[it.intakeId] !== false);

  const handleSendGuidance = async () => {
    const text = chatInput.trim();
    const selectedItems = selectedGuidanceItems;
    if (!text || chatBusy || busy || selectedItems.length === 0) return;
    const selectedIds = selectedItems.map((it) => it.intakeId);
    const history = chatMessages.slice(-10).map((m) => ({ role: m.role, content: m.content }));
    const seq = ++guidanceSeq.current;
    const overridesSnapshot = JSON.stringify(overridesRef.current);
    const allFields = ['suggestedBaseName', 'matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase'] as const;
    const lockOthers = allFields.filter((field) => field !== 'suggestedBaseName');
    setChatMessages((prev) => [...prev, { id: crypto.randomUUID(), role: 'user', content: text }]);
    setChatInput('');
    setChatBusy(true);
    try {
      const res = await api.guideIntake({
        message: text,
        history,
        intakeIds: selectedIds,
        allowedFields: guidanceRenameOnly ? ['suggestedBaseName'] : [...allFields],
        lockedFields: guidanceRenameOnly ? [...lockOthers] : [],
        items: selectedItems.map((it) => ({
          intakeId: it.intakeId,
          allowedFields: guidanceRenameOnly ? ['suggestedBaseName'] : [...allFields],
          lockedFields: guidanceRenameOnly ? [...lockOthers] : [],
          ...(guidanceVersions[it.intakeId] ? { editVersion: guidanceVersions[it.intakeId] } : {})
        }))
      });
      if (seq !== guidanceSeq.current) return;
      void refreshStagedSnapshot();
      if (res.versions) {
        setGuidanceVersions((prev) => ({ ...prev, ...res.versions }));
      }
      const changedIds = new Set((res.appliedChanges || res.applied).map((a) => a.intakeId));
      const selectedSet = new Set(selectedIds);
      const staleByManualEdit = JSON.stringify(overridesRef.current) !== overridesSnapshot;
      if (staleByManualEdit) {
        // 迟到/越界响应不得覆盖用户在请求期间刚手动修改的案件、目录或文件名。
        setChatMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: `${res.reply}\n（你在指导期间已手动修改案件/目录/文件名；迟到的 AI 建议未覆盖你的选择，原人工值保持不变。）`,
            applied: [],
            rejected: res.rejected
          }
        ]);
        return;
      }
      setStagedItems((prev) => prev.map((it) => {
        if (!selectedSet.has(it.intakeId)) return it;
        const next = res.items.find((item) => item.intakeId === it.intakeId);
        return next ? { ...it, ...next } : it;
      }));
      const changes = res.appliedChanges || [];
      if (changes.length > 0) {
        setOverrides((prev) => {
          const next = { ...prev };
          for (const change of changes) {
            const item = res.items.find((it) => it.intakeId === change.intakeId);
            const old = next[change.intakeId];
            if (!item || !old) continue;
            let updated = { ...old };
            if (change.fields.suggestedBaseName !== undefined) {
              updated = { ...updated, fileName: item.suggestedFileName };
            }
            if (change.fields.targetFolderPath !== undefined) {
              updated = {
                ...updated,
                targetFolderPath: item.targetFolderPath,
                suggestedFolderPath: item.targetFolderPath,
                folderSuggestion: undefined
              };
            }
            if (change.fields.matchedCaseId !== undefined || change.fields.suggestedNewCase !== undefined) {
              const caseSelection = item.matchedCaseId
                ? item.matchedCaseId
                : item.suggestedNewCase ? CREATE_NEW_SENTINEL : '';
              updated = {
                ...updated,
                caseSelection,
                targetFolderPath: item.targetFolderPath,
                suggestedFolderPath: item.targetFolderPath,
                folderSuggestion: undefined,
                archive: Boolean(item.matchedCaseId),
                todoAdded: undefined,
                newCaseName: item.suggestedNewCase?.caseName || updated.newCaseName,
                newCaseNumber: item.suggestedNewCase?.caseNumber || item.extractedCaseNumber || '',
                newCourt: item.suggestedNewCase?.court || item.extractedCourt || ''
              };
              // 改案使旧确认计划全部失效。
              for (const key of Array.from(commitOperationsRef.current.keys())) {
                try {
                  const parsed = JSON.parse(key) as unknown[];
                  if (parsed[0] === change.intakeId) commitOperationsRef.current.delete(key);
                } catch { /* ignore malformed stored key */ }
              }
              persistStoredCommitOperations(commitOperationsRef.current);
            }
            next[change.intakeId] = updated;
          }
          return next;
        });
        for (const change of changes) {
          if (change.fields.matchedCaseId !== undefined) {
            const item = res.items.find((it) => it.intakeId === change.intakeId);
            if (item?.matchedCaseId) void ensureCaseFoldersLoaded(item.matchedCaseId);
          }
        }
      }
      setChatMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: res.reply,
          applied: res.applied,
          rejected: res.rejected
        }
      ]);
      if (changedIds.size === 0 && res.rejected.length > 0) {
        onNotify('AI 建议未通过范围校验，人工值保持不变');
      }
    } catch (err) {
      if (seq !== guidanceSeq.current) return;
      setChatMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: `指导失败：${err instanceof Error ? err.message : String(err)}`
        }
      ]);
    } finally {
      if (seq === guidanceSeq.current) setChatBusy(false);
    }
  };

  const handleSmsIntake = async (providedText?: string) => {
    const text = (providedText ?? sms).trim();
    if (!text || busy) return;
    setAnalyzing(true);
    setCommitSummary(null);
    try {
      const res = await api.processSmsIntake(text);
      // 服务端已受理（落库/暂存或自动归档，含手动点重试）后通知原输入框清理原文与草稿。
      if (initialSms && text === initialSms.text.trim() && initialSms.onAccepted) {
        try { initialSms.onAccepted(); } catch { /* 回调失败不影响收件结果 */ }
      }
      if (res.items.length > 0) {
        setStagedItems((prev) => [...prev, ...res.items]);
        initOverridesForItems(res.items);
        for (const it of res.items) {
          if (it.matchedCaseId) void ensureCaseFoldersLoaded(it.matchedCaseId);
        }
        void refreshStagedSnapshot();
      }
      if (res.autoResults.length > 0) {
        setCommitSummary(res.autoResults);
        const affectedIds = Array.from(
          new Set(res.autoResults.filter((r) => r.ok && r.caseId).map((r) => r.caseId as string))
        );
        if (affectedIds.length > 0) await onCommitted(affectedIds);
      }
      // Download outcomes and per-material questions land in the chat thread.
      if (res.notices.length > 0) {
        setChatMessages((prev) => [
          ...prev,
          ...res.notices.map((content) => ({ id: crypto.randomUUID(), role: 'assistant' as const, content }))
        ]);
      }
      onNotify(
        res.downloaded > 0
          ? `已下载 ${res.downloaded} 份法院文书：自动归档 ${res.autoResults.filter((r) => r.ok).length} 份，待确认 ${res.items.length} 份`
          : '短信识别完成'
      );
      setSms('');
    } catch (err) {
      onNotify(`短信处理失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  useEffect(() => {
    if (!open || busy || !initialSms?.autoProcess || preparedInitialSmsId !== initialSms.requestId || processedInitialSmsRef.current === initialSms.requestId) return;
    processedInitialSmsRef.current = initialSms.requestId;
    void handleSmsIntake(initialSms.text);
  }, [open, busy, initialSms, preparedInitialSmsId]);

  const handleRemoveStaged = async (intakeId: string) => {
    const scope = confirmDiscard?.intakeId === intakeId ? confirmDiscard : null;
    const version = scope?.version || governanceById.get(intakeId)?.version;
    if (!version) {
      onNotify('暂存清单尚未刷新完成，请稍后重试');
      setConfirmDiscard(null);
      return;
    }
    try {
      const res = await api.discardIntake(intakeId, version);
      setConfirmDiscard((prev) => (prev?.intakeId === intakeId ? null : prev));
      setConfirmClearScope(null);
      setStagedItems((prev) => prev.filter((x) => x.intakeId !== intakeId));
      setBatchIds((prev) => prev.filter((id) => id !== intakeId));
      if (res.snapshot) setStagedSnapshot(res.snapshot);
    } catch (error) {
      const details = (error as { details?: { snapshot?: IntakeStagingSnapshot; code?: string } }).details;
      setConfirmDiscard(null);
      if (details?.snapshot) {
        setStagedSnapshot(details.snapshot);
        if (details.code === 'INTAKE_STAGING_CHANGED') setRestoreAttempt((value) => value + 1);
      }
      onNotify(`移除失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleRequestClear = async () => {
    if (busy) return;
    setConfirmDiscard(null);
    setConfirmClearPending(false);
    setConfirmRemovePendingId(null);
    try {
      const res = await api.listStagedIntake();
      setStagedSnapshot(res.snapshot ?? null);
      setStagedItems(res.items);
      initOverridesForItems(res.items, true, new Set(res.todoAddedIds));
      const snapshotItems = res.snapshot?.items || [];
      const blocked = snapshotItems.filter((item) => item.blocked);
      const clearable = snapshotItems.filter((item) => !item.blocked);
      if (snapshotItems.length === 0 && pendingFiles.length === 0) return;
      setConfirmClearScope({
        snapshotToken: res.snapshot?.token || '',
        items: snapshotItems.map((item) => ({ intakeId: item.intakeId, version: item.version })),
        pendingFileIds: pendingFiles.map((entry) => entry.id),
        stagedCount: snapshotItems.length,
        stagedBytes: snapshotItems.reduce((sum, item) => sum + Math.max(0, item.sizeBytes || 0), 0),
        blockedCount: blocked.length,
        blockedNames: blocked.slice(0, 3).map((item) => item.originalFileName),
        clearableCount: clearable.length
      });
    } catch (error) {
      onNotify(`读取收件箱清单失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleClearAll = async () => {
    if (busy || !confirmClearScope) return;
    const scope = confirmClearScope;
    setConfirmClearScope(null);
    setClearing(true);
    try {
      const res = await api.clearIntake({ snapshotToken: scope.snapshotToken, items: scope.items });
      const clearedSet = new Set(res.clearedIds);
      setStagedSnapshot(res.snapshot ?? null);
      setStagedItems((prev) => prev.filter((item) => !clearedSet.has(item.intakeId)));
      setOverrides((prev) => {
        const next = { ...prev };
        for (const intakeId of res.clearedIds) delete next[intakeId];
        return next;
      });
      setBatchIds((prev) => prev.filter((id) => !clearedSet.has(id)));
      setPendingFiles((prev) => prev.filter((entry) => !scope.pendingFileIds.includes(entry.id)));
      setConfirmClearPending(false);
      setConfirmRemovePendingId(null);
      if (res.clearedIds.length > 0) {
        setCommitSummary(null);
        setChatMessages([]);
      }
      const parts: string[] = [];
      if (res.clearedIds.length > 0) parts.push(`已清空 ${res.clearedIds.length} 份暂存材料`);
      if (res.preserved.length > 0) {
        parts.push(`保留 ${res.preserved.length} 份（${res.preserved[0].reason}）`);
      }
      if (res.failed.length > 0) parts.push(`${res.failed.length} 份移除失败`);
      onNotify(parts.length ? parts.join('；') : '收件箱已清空');
    } catch (err) {
      const details = (err as { details?: { snapshot?: IntakeStagingSnapshot; code?: string } }).details;
      if (details?.snapshot) setStagedSnapshot(details.snapshot);
      if (details?.code === 'INTAKE_STAGING_CHANGED') setRestoreAttempt((value) => value + 1);
      onNotify(`清空失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearing(false);
    }
  };

  const batchEligibleIds = new Set(stagedItems.filter((item) => {
    const override = overrides[item.intakeId];
    return item.status === 'staged' && override?.archive &&
      cases.some((entry) => entry.id === override.caseSelection);
  }).map((item) => item.intakeId));
  const selectedBatchIds = batchIds.filter((id) => batchEligibleIds.has(id));
  const exactBatchIds = stagedItems
    .filter((item) => (item.matchMethod === 'case_number' || item.matchMethod === 'manual') &&
      overrides[item.intakeId]?.caseSelection === item.matchedCaseId && batchEligibleIds.has(item.intakeId))
    .map((item) => item.intakeId);
  const frozenCommitOperationId = (
    it: IntakeStagedItem,
    input: {
      threadId: string; caseId: string | null; confirmHearing: boolean; confirmPreservation: boolean;
      targetFolderPath: string; fileName: string; createKey?: string;
    }
  ): string => {
    const key = JSON.stringify([it.intakeId, input.threadId, input.caseId, input.confirmHearing, input.confirmPreservation,
      input.targetFolderPath, input.fileName, input.createKey || '']);
    const existing = commitOperationsRef.current.get(key);
    if (existing) return existing;
    const operationId = `intake-commit:${it.intakeId}:${crypto.randomUUID()}`;
    commitOperationsRef.current.set(key, operationId);
    persistStoredCommitOperations(commitOperationsRef.current);
    return operationId;
  };

  const commitItems = async (selectedIds: string[]) => {
    if (busy) return;
    const selection = new Set(selectedIds);
    const validStaged = stagedItems.filter((it) => selection.has(it.intakeId) && it.status === 'staged');
    if (validStaged.length === 0) return;
    const getSelection = (it: IntakeStagedItem) =>
      overrides[it.intakeId] !== undefined ? overrides[it.intakeId].caseSelection : it.matchedCaseId || '';
    const actionOf = (it: IntakeStagedItem) => {
      const ov = overrides[it.intakeId];
      return {
        ov,
        archive: ov?.archive ?? Boolean(it.matchedCaseId),
        addTodo: ov?.addTodo ?? Boolean(it.hearing || it.preservationExpiries?.length)
      };
    };

    if (validStaged.some((it) => {
      const action = actionOf(it);
      return !action.archive && !action.addTodo;
    })) {
      onNotify('请至少勾选「归档」或「添加待办」');
      return;
    }

    const toArchive = validStaged.filter((it) => actionOf(it).archive);
    const unassigned = toArchive.filter((it) => {
      const target = getSelection(it);
      return target !== CREATE_NEW_SENTINEL && !cases.some((entry) => entry.id === target);
    });
    if (unassigned.length > 0) {
      onNotify(`还有 ${unassigned.length} 份材料未明确选择案件；如暂不归档，请取消「归档」并只勾选「添加待办」`);
      return;
    }
    if (toArchive.some(it => getSelection(it) === CREATE_NEW_SENTINEL && !overrides[it.intakeId]?.position)) {
      onNotify('请先确认新案的我方诉讼地位');
      return;
    }

    setCommitting(true);
    try {
      // 未立项路径：只创建“未立项待办”，不复制原件、不删除收件箱暂存。
      const todoOnly = validStaged.filter((it) => !actionOf(it).archive && actionOf(it).addTodo);
      const todoResults: Array<{ fileName: string; ok: boolean; detail: string }> = [];
      for (const it of todoOnly) {
        try {
          const result = await api.addIntakeTodo(it.intakeId);
          setOverrides((prev) => ({
            ...prev,
            [it.intakeId]: { ...(prev[it.intakeId] || {}), todoAdded: true }
          }));
          const first = result.todos[0];
          todoResults.push({
            fileName: it.originalFileName || it.suggestedFileName || '材料',
            ok: true,
            detail: first ? `${first.eventDate}${first.eventTime ? ` ${first.eventTime}` : ''} ${first.title}` : '已添加'
          });
        } catch (error) {
          todoResults.push({
            fileName: it.originalFileName || it.suggestedFileName || '材料',
            ok: false,
            detail: error instanceof Error ? error.message : String(error)
          });
        }
      }
      if (todoOnly.length > 0) {
        void refreshStagedSnapshot();
        try { await onCommitted([]); } catch { /* 保留逐项回执，可手动刷新 */ }
        const succeeded = todoResults.filter((item) => item.ok);
        const failed = todoResults.filter((item) => !item.ok);
        const okText = succeeded.length
          ? `已添加 ${succeeded.length} 条未立项待办${succeeded[0]?.detail ? `（如 ${succeeded[0].detail}）` : ''}`
          : '未添加未立项待办';
        const failedText = failed.length
          ? `；${failed.length} 条失败/待核实：${failed.map((item) => `${item.fileName}（${item.detail}）`).join('；')}`
          : '';
        onNotify(`${okText}${failedText}；原件仍暂存在收件箱`);
      }

      if (toArchive.length === 0) return;

      const assignments = toArchive.map((it) => {
        const action = actionOf(it);
        const ov = action.ov;
        const selection = getSelection(it);
        if (selection === CREATE_NEW_SENTINEL) {
          const createNewCase: SuggestedNewCaseInfo = {
            caseName: ov?.newCaseName?.trim() || it.suggestedNewCase?.caseName || '新建诉讼案件',
            caseNumber: ov?.newCaseNumber?.trim() || it.extractedCaseNumber || '',
            court: ov?.newCourt?.trim() || it.extractedCourt || '',
            causeOfAction: it.suggestedNewCase?.causeOfAction || it.extractedCauseOfAction || '',
            ourPosition: ov.position!,
            ourParties: (ov.ourPartyNames || '').split('、').map(s => s.trim()).filter(Boolean).map(name => ({ name, aliases: [] })),
            opponentParties: (ov.opponentNames || '').split('、').map(s => s.trim()).filter(Boolean).map(name => ({ name, aliases: [] }))
          };
          return {
            intakeId: it.intakeId,
            operationId: frozenCommitOperationId(it, {
              threadId: 'default', caseId: null,
              confirmHearing: action.addTodo && Boolean(it.hearing),
              confirmPreservation: action.addTodo && Boolean(it.preservationExpiries?.length),
              targetFolderPath: ov?.targetFolderPath || it.targetFolderPath,
              fileName: ov?.fileName || it.suggestedFileName,
              createKey: JSON.stringify(createNewCase)
            }),
            threadId: 'default',
            confirmHearing: action.addTodo && Boolean(it.hearing),
            confirmPreservation: action.addTodo && Boolean(it.preservationExpiries?.length),
            createNewCase,
            targetFolderPath: ov?.targetFolderPath || it.targetFolderPath,
            fileName: ov?.fileName || it.suggestedFileName
          };
        }
        return {
          intakeId: it.intakeId,
          operationId: frozenCommitOperationId(it, {
            threadId: selection === activeCaseId ? activeThreadId : 'default', caseId: selection,
            confirmHearing: action.addTodo && Boolean(it.hearing),
            confirmPreservation: action.addTodo && Boolean(it.preservationExpiries?.length),
            targetFolderPath: ov?.targetFolderPath || it.targetFolderPath,
            fileName: ov?.fileName || it.suggestedFileName
          }),
          threadId: selection === activeCaseId ? activeThreadId : 'default',
          confirmHearing: action.addTodo && Boolean(it.hearing),
          confirmPreservation: action.addTodo && Boolean(it.preservationExpiries?.length),
          caseId: selection,
          targetFolderPath: ov?.targetFolderPath || it.targetFolderPath,
          fileName: ov?.fileName || it.suggestedFileName
        };
      });

      const res = await api.commitIntake(assignments);
      setCommitSummary((prev) => {
        const updated = new Set(res.results.map((item) => item.intakeId));
        return [...(prev || []).filter((item) => !updated.has(item.intakeId)), ...res.results];
      });
      const completedIds = new Set(res.results.filter((r) => r.ok).map((r) => r.intakeId));
      for (const key of Array.from(commitOperationsRef.current.keys())) {
        const parsed = JSON.parse(key) as unknown[];
        if (typeof parsed[0] === 'string' && completedIds.has(parsed[0])) commitOperationsRef.current.delete(key);
      }
      persistStoredCommitOperations(commitOperationsRef.current);
      setStagedItems((prev) => prev.filter((item) => !completedIds.has(item.intakeId)));
      setBatchIds((prev) => prev.filter((id) => !completedIds.has(id)));
      setConfirmClearScope(null);
      setConfirmDiscard(null);
      void refreshStagedSnapshot();
      const affectedIds = Array.from(
        new Set(res.results.filter((r) => r.ok && r.caseId).map((r) => r.caseId as string))
      );
      const failed = res.results.length - completedIds.size;
      onNotify(failed ? `已归档 ${completedIds.size} 份，${failed} 份需重试，失败材料仍保留` : `已归档 ${completedIds.size} 份材料`);
      if (affectedIds.length) await onCommitted(affectedIds).catch(() => onNotify('归档结果已保存，工作台刷新失败，请稍后刷新'));
    } catch (err) {
      onNotify(`提交归档失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCommitting(false);
    }
  };

  const matchBadge = (it: IntakeStagedItem) => {
    if (it.matchMethod === 'manual') {
      return <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px]">手动指定</span>;
    }
    if (it.matchMethod === 'case_number') {
      return <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-medium">案号一致</span>;
    }
    if (it.matchMethod === 'parties' || (it.matchedCaseId && it.matchConfidence >= 0.75)) {
      return <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 text-[11px] font-medium">当事人匹配，请确认</span>;
    }
    return <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-medium">未确认案件，请选择或新建</span>;
  };

  const renderStagedDiscardControls = (it: IntakeStagedItem) => {
    if (confirmDiscard?.intakeId === it.intakeId) {
      const governance = governanceById.get(it.intakeId);
      if (governance?.blocked) {
        return (
          <span role="alert" className="inline-flex max-w-xl flex-wrap items-center gap-1 text-[11px]">
            <span className="text-rose-700">
              {governance.blockReason}
              {governance.linkedPendingTodoTitles.length > 0 ? `（关联待办：${governance.linkedPendingTodoTitles.join('、')}）` : ''}
            </span>
            <button type="button" disabled={busy} onClick={() => setConfirmDiscard(null)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 cursor-pointer">知道了</button>
          </span>
        );
      }
      return (
        <span className="inline-flex items-center gap-1">
          <button type="button" disabled={busy} onClick={() => setConfirmDiscard(null)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 cursor-pointer">取消</button>
          <button type="button" disabled={busy} onClick={() => void handleRemoveStaged(it.intakeId)} className="rounded bg-rose-700 px-1.5 py-0.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-40">确认移除</button>
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={() => {
          const openConfirm = (snapshot: IntakeStagingSnapshot | null) => {
            const governance = snapshot?.items.find((item) => item.intakeId === it.intakeId);
            if (!governance) {
              onNotify('暂存清单已更新，该材料可能已不在暂存区，请核对列表后重试');
              return;
            }
            setConfirmClearScope(null);
            setConfirmClearPending(false);
            setConfirmRemovePendingId(null);
            setConfirmDiscard({ intakeId: it.intakeId, version: governance.version });
          };
          if (stagedSnapshot?.items.some((item) => item.intakeId === it.intakeId)) {
            openConfirm(stagedSnapshot);
            return;
          }
          void ensureStagedSnapshot().then(openConfirm);
        }}
        title="移除此条"
        aria-label={`移除 ${it.originalFileName}`}
        disabled={busy}
        className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer shrink-0"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    );
  };

  if (!open) return null;

  return (
    <div
      className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label="收件窗口" className="modal-panel flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white">
        {/* Header */}
        <div className="modal-header flex items-center justify-between gap-3 border-b border-[#e2e7ee] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#ead8de] bg-[#f9edf0]">
              <Inbox className="h-4 w-4 text-[#b42343]" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">收件箱 · 材料识别与归档</h3>
              <p className="text-[11px] text-slate-500">
                拖入法院文书、证据、合同或截图；识别完成后，由你确认案件与归档位置
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRequestClear()}
              disabled={busy || (!stagedItems.length && !pendingFiles.length)}
              className="flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 cursor-pointer"
            >
              {clearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              清空收件箱
            </button>
            <button
              onClick={requestClose}
              title="关闭收件箱"
              aria-label="关闭收件箱"
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {confirmClearScope && <div role="alert" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-5 py-2 text-xs text-rose-900">
          <span>
            清空收件箱？将处理 {confirmClearScope.stagedCount} 份暂存材料
            {confirmClearScope.pendingFileIds.length > 0 ? `、${confirmClearScope.pendingFileIds.length} 份待分析文件` : ''}
            {confirmClearScope.stagedBytes > 0
              ? `（共 ${confirmClearScope.stagedBytes >= 1024 * 1024
                ? `${(confirmClearScope.stagedBytes / 1024 / 1024).toFixed(1)} MB`
                : `${Math.max(1, Math.round(confirmClearScope.stagedBytes / 1024))} KB`}）`
              : ''}。
            {confirmClearScope.blockedCount > 0
              ? `其中 ${confirmClearScope.blockedCount} 份仍关联未立项待办或待处理归档操作，将保留${confirmClearScope.blockedNames.length ? `（${confirmClearScope.blockedNames.join('、')}${confirmClearScope.blockedCount > confirmClearScope.blockedNames.length ? ' 等' : ''}）` : ''}。`
              : '已归档原件和已登记待办不受影响。'}
          </span>
          <div className="flex gap-2">
            <button type="button" className="btn-secondary px-2 py-1" onClick={() => setConfirmClearScope(null)}>取消</button>
            <button
              type="button"
              className="rounded bg-rose-700 px-2 py-1 text-white disabled:opacity-45"
              disabled={busy || (confirmClearScope.clearableCount === 0 && confirmClearScope.pendingFileIds.length === 0)}
              onClick={() => void handleClearAll()}
            >
              确认清空
            </button>
          </div>
        </div>}

        {/* Court SMS / delivery-link entry: emphasize the editable field, not its container */}
        <div className="mx-5 mt-4 space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#ead8de] bg-white">
              <MessageSquareText className="h-4 w-4 text-[#b42343]" />
            </div>
            <span className="text-xs font-semibold text-slate-900">法院短信 / 送达链接</span>
            <span className="px-1.5 py-0.5 rounded bg-[#f3e2e7] text-[#b42343] text-[11px] font-medium">自动下载文书</span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-medium">案号精准匹配自动归档</span>
          </div>
          <label htmlFor="court-sms-input" className="block text-[11px] leading-relaxed text-slate-500">
            请在下方输入框粘贴法院短信或送达链接，自动下载文书并分析。只有案号与已有案件唯一精确匹配时才自动归档；匹配不上会逐条单独向你确认，绝不猜。
          </label>
          <textarea
            id="court-sms-input"
            aria-label="法院短信"
            placeholder="例如：【xx人民法院】…您有（2025）粤0307民初50070号案件文书送达，请点击链接查收：https://zxfw.court.gov.cn/…"
            value={sms}
            onChange={(e) => setSms(e.target.value)}
            rows={2}
            className="field-control w-full rounded-lg border border-[#8996a8] bg-[#f9edf0] px-3 py-2 text-xs leading-relaxed text-slate-800 placeholder:text-slate-500"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">支持全国法院统一送达平台（zxfw.court.gov.cn）；其他平台会给出人工下载指引</span>
            <button
              type="button"
              className="brand-primary flex shrink-0 items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-45 cursor-pointer"
              disabled={busy || !sms.trim()}
              onClick={() => void handleSmsIntake()}
            >
              {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageSquareText className="h-3.5 w-3.5" />}
              下载文书并识别归档
            </button>
          </div>
        </div>
        <div className="px-5 py-3 bg-stone-50 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-slate-600">系统先识别案号与当事人；你可以在确认清单中改选案件、目录和文件名。</span>
          <span className="text-[11px] text-slate-400">未明确选择案件的材料不会被归档</span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto thin-scroll p-5 space-y-4">
          {/* Drop Area: collect files first, analyze as one batch on click */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files?.length) {
                queueFiles(Array.from(e.dataTransfer.files));
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors cursor-pointer ${
              isDragging
                ? 'border-blue-600 bg-blue-50'
                : 'border-slate-300 bg-stone-50/70 hover:border-slate-400 hover:bg-stone-50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  queueFiles(Array.from(e.target.files));
                  e.target.value = '';
                }
              }}
            />
            {analyzing ? (
              <div className="flex flex-col items-center gap-2 py-2">
                <Loader2 className="w-7 h-7 text-blue-700 animate-spin" />
                <div className="text-xs font-medium text-slate-800">
                  正在解析文档并比对全部案件的案号、法院与当事人信息...
                </div>
                <div className="text-[11px] text-slate-500">分析期间仍可继续拖入新文件，收齐后统一点击分析</div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-1.5">
                <FileUp className="w-7 h-7 text-slate-500" />
                <div className="text-xs font-semibold text-slate-800">
                  将传票、诉状、证据 PDF / Word / 截图拖入此处，或点击选择文件
                </div>
                <div className="text-[11px] text-slate-500">
                  可陆续拖入多份（同案材料建议一批），收齐后点下方「开始分析」统一识别
                </div>
              </div>
            )}
          </div>

          {/* Pending queue: files wait here until the lawyer starts the batch */}
          {pendingFiles.length > 0 && (
            <div className="rounded-xl border-2 border-blue-300 bg-blue-50/70 p-3.5 space-y-2.5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-blue-900">
                  已收集 {pendingFiles.length} 份材料，待统一分析
                </span>
                <div className="flex items-center gap-2">
                  {confirmClearPending ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setConfirmClearPending(false)}
                        disabled={busy}
                        className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-600 cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPendingFiles([]);
                          setConfirmClearPending(false);
                          setConfirmRemovePendingId(null);
                          setConfirmClearScope(null);
                        }}
                        disabled={busy}
                        className="rounded bg-rose-700 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-40"
                      >
                        确认清空
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClearScope(null);
                        setConfirmDiscard(null);
                        setConfirmRemovePendingId(null);
                        setConfirmClearPending(true);
                      }}
                      disabled={busy}
                      className="text-[11px] text-slate-500 hover:text-rose-600 cursor-pointer disabled:opacity-40"
                    >
                      清空待分析
                    </button>
                  )}
                </div>
              </div>
              <ul className="space-y-1 text-xs">
                {pendingFiles.map((entry) => {
                  const f = entry.file;
                  return (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-blue-100 bg-white px-2.5 py-1.5"
                  >
                    <span className="min-w-0 truncate text-slate-800">
                      {f.name}
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        {f.size >= 1024 * 1024 ? `${(f.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}
                      </span>
                    </span>
                    {confirmRemovePendingId === entry.id ? (
                      <span className="flex shrink-0 items-center gap-1 text-[11px]">
                        <span className="text-rose-700">确认移出《{f.name}》？</span>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingFiles((prev) => prev.filter((item) => item.id !== entry.id));
                            setConfirmRemovePendingId(null);
                            setConfirmClearPending(false);
                            setConfirmClearScope(null);
                          }}
                          className="rounded bg-rose-700 px-2 py-0.5 font-medium text-white cursor-pointer"
                        >
                          确认移出
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemovePendingId(null)}
                          className="btn-secondary px-2 py-0.5 cursor-pointer"
                        >
                          保留
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        title="移出待分析（需二次确认）"
                        aria-label={`移出 ${f.name}`}
                        onClick={() => {
                          setConfirmClearScope(null);
                          setConfirmDiscard(null);
                          setConfirmClearPending(false);
                          setConfirmRemovePendingId(entry.id);
                        }}
                        className="p-0.5 text-slate-400 hover:text-rose-600 rounded cursor-pointer shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>
                  );
                })}
              </ul>
              {mode === 'manual' && <div className="max-w-md">
                <span className="mb-1 block text-xs font-medium text-slate-700">这批材料关联到</span>
                <SearchableCaseSelect cases={cases} value={manualCaseId} onChange={setManualCaseId} />
              </div>}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">可继续拖入追加；点击后整批一次分析</span>
                <button
                  type="button"
                  onClick={handleStartAnalyze}
                  disabled={busy || (mode === 'manual' && !manualCaseId)}
                  className="brand-primary flex shrink-0 items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-45 cursor-pointer"
                >
                  {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  开始分析 {pendingFiles.length} 份材料
                </button>
              </div>
            </div>
          )}

          {restoring && <p role="status" className="text-xs text-slate-600">正在读取暂存材料…</p>}
          {focusIntakeId && !restoring && !restoreError && !focusedItem && (
            <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">这条待办关联的材料已不在暂存清单，可查看其余待处理材料。</p>
          )}
          {restoreError && <div role="alert" className="flex items-center justify-between gap-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800">
            <span>暂存材料读取失败：{restoreError}</span>
            <button type="button" className="btn-secondary shrink-0" onClick={() => setRestoreAttempt((value) => value + 1)}>重试读取</button>
          </div>}
          {/* 需补办 / 待核实的归档回执：关闭重开后仍可见 */}
          {(true) && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-2 text-xs">
              <div className="font-semibold text-amber-900">待补办 / 待核实（已读取 {pendingState.items.length} 项）</div>
              {(pendingState.phase === 'idle' || pendingState.phase === 'loading') && <p role="status">正在读取待补办记录</p>}
              {pendingState.error && <div role="alert" className="flex items-center justify-between gap-2 rounded bg-rose-50 p-2 text-rose-800"><span>{pendingState.error}</span><button type="button" className="btn-secondary shrink-0" onClick={() => setPendingAttempt((value) => value + 1)}>重新读取</button></div>}
              {pendingState.phase === 'partial' && pendingState.unreadableCount > 0 && <p role="alert" className="text-amber-900">另有 {pendingState.unreadableCount} 条记录无法核实；仅展示可读项，不明记录不可补写。</p>}
              {pendingState.phase === 'partial' && pendingState.completeness === 'unknown' && <p role="alert" className="text-amber-900">待补办来源完整性待核实，不能据此认定没有其他待补办记录。</p>}
              {pendingState.phase === 'ready' && pendingState.items.length === 0 && <p>暂无待补办记录</p>}
              {pendingState.lastSuccessAt && pendingState.phase === 'stale' && <p>上次读取 {pendingState.lastSuccessAt}，当前未更新；补写已锁定。</p>}
              {pendingState.items.map((op) => (
                <div key={op.operationId} className="rounded-lg border border-amber-200 bg-white p-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-900">{op.fileName}</span>
                    <span className="text-slate-500">{op.caseName} · {op.folderPath}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">操作号 {op.operationId}</div>
                  {op.steps.filter(stepNeedsAttention).map((step) => (
                    <div key={step.stepId} className="flex flex-wrap items-center justify-between gap-2 rounded bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                      <span>
                        {INTAKE_KIND_LABEL[step.kind]} · {INTAKE_STEP_STATE_LABEL[step.state]}
                        {step.title ? `「${step.title}」` : ''}{step.date ? ` ${step.date}` : ''}
                        {step.dateStatus === 'needs_review' ? ' · 日期待核实' : ''}
                        {step.message ? ` · ${step.message}` : ''}
                      </span>
                      {step.state === 'not_applied' ? (
                        <button
                          type="button"
                          disabled={busy || pendingState.phase === 'stale' || pendingState.phase === 'error'}
                          onClick={() => void retryIntakeStep(op.operationId, step.stepId)}
                          className="rounded border border-amber-300 bg-white px-2 py-0.5 cursor-pointer disabled:opacity-45"
                        >
                          补办这一步
                        </button>
                      ) : (
                        <span className="text-slate-500">请在原提醒中核对实际日期</span>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {/* Commit Result Summary */}
          {commitSummary && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-emerald-900 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>归档结果 · 成功 {commitSummary.filter((item) => item.ok).length} 份，失败 {commitSummary.filter((item) => !item.ok).length} 份</span>
                </div>
                <button type="button" onClick={() => setCommitSummary(null)} className="shrink-0 rounded border border-emerald-200 bg-white px-2 py-0.5 text-[11px] text-emerald-800 hover:bg-emerald-50 cursor-pointer">收起结果</button>
              </div>
              <div className="space-y-1.5">
                {commitSummary.map((r) => (
                  <div
                    key={`${r.intakeId}:${r.operationId || ''}`}
                    className="rounded-lg bg-white border border-emerald-100 px-3 py-2 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        {r.ok ? (
                          <>
                            <span className="font-medium text-slate-900">{r.fileName}</span>
                            <span className="text-slate-500 mx-1.5">→</span>
                            <span className="text-blue-800 font-medium">{r.caseName}</span>
                            <span className="text-slate-400 ml-1.5">({r.folderPath})</span>
                            {r.fileState && (
                              <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                                {r.fileState === 'committed' ? '已入卷' : r.fileState === 'reused' ? '复用原件' : '未写入'}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-rose-700">{stagedItems.find((item) => item.intakeId === r.intakeId)?.originalFileName || '材料'}归档失败：{r.error}（未写入，不建关联提醒）</span>
                        )}
                      </div>
                      {r.ok && r.caseId && (
                        <button
                          onClick={() => {
                            onJumpToCase(r.caseId!, r.docId);
                            requestClose();
                          }}
                          className="brand-primary flex shrink-0 items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                        >
                          <span>进入查看</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {r.ok && r.steps && r.steps.length > 0 && (
                      <div className="space-y-1 border-t border-slate-100 pt-1.5">
                        {r.steps.map((step) => (
                          <div key={step.stepId} className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className={step.state === 'committed' || step.state === 'reused' || step.state === 'already_exists'
                              ? 'text-emerald-700'
                              : step.state === 'not_selected' || step.state === 'not_applicable'
                                ? 'text-slate-500'
                                : 'text-amber-800'}>
                              {INTAKE_KIND_LABEL[step.kind]} · {INTAKE_STEP_STATE_LABEL[step.state]}
                              {step.kind !== 'file' && step.title ? `「${step.title}」` : ''}
                              {step.date ? ` ${step.date}` : ''}
                              {step.dateStatus === 'needs_review' ? ' · 日期待核实' : ''}
                              {step.message ? ` · ${step.message}` : ''}
                            </span>
                            {r.operationId && ['not_applied', 'needs_review', 'unknown'].includes(step.state) && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void retryIntakeStep(r.operationId!, step.stepId)}
                                className="rounded border border-amber-300 bg-white px-2 py-0.5 text-amber-900 cursor-pointer disabled:opacity-45"
                              >
                                只补这一步
                              </button>
                            )}
                          </div>
                        ))}
                        <div className="text-[11px] text-slate-400">操作号：{r.operationId}</div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Staged Review List */}
          {stagedItems.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800">
                  待处理材料（{stagedItems.length} 份）
                </span>
                {batchEligibleIds.size > 1 && <div className="flex flex-wrap gap-2">
                  {exactBatchIds.length > 1 && <button type="button" disabled={busy} className="btn-secondary px-2 py-1"
                    onClick={() => setBatchIds((prev) => [...new Set([...prev, ...exactBatchIds])])}>选中明确关联的 {exactBatchIds.length} 份</button>}
                  <button type="button" disabled={busy || !selectedBatchIds.length} className="brand-primary px-2 py-1 text-white disabled:opacity-45"
                    onClick={() => void commitItems(selectedBatchIds)}>归档所选 {selectedBatchIds.length} 份</button>
                </div>}
              </div>

              {stagedItems.map((it) => {
                if (it.status === 'pending_analysis' || it.status === 'error') {
                  const sourceLabel = it.source === 'paste' ? '粘贴' : it.source === 'sms' ? '法院短信' : it.source === 'wechat' ? '微信' : '上传';
                  return (
                    <div
                      key={it.intakeId}
                      id={`staged-${it.intakeId}`}
                      tabIndex={it.intakeId === focusIntakeId ? -1 : undefined}
                      className={`rounded-xl border bg-white p-3.5 space-y-2 text-xs shadow-2xs ${it.intakeId === focusIntakeId ? 'border-[#b42343]' : 'border-slate-200'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900 truncate">{it.originalFileName}</span>
                            <span className={`rounded px-1.5 py-0.5 text-[11px] ${it.status === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-800'}`}>
                              {it.status === 'error' ? '解析失败（原件已保留）' : '已存本机，待分析'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                            <span>原始名称：{it.sourceName || it.originalFileName}</span>
                            <span>来源：{sourceLabel}</span>
                            <span>时间：{it.createdAt ? new Date(it.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
                            <span>分析状态：{it.status === 'error' ? '解析失败' : '尚未分析'}</span>
                          </div>
                          {it.status === 'error' && it.errorMessage && (
                            <div className="text-[11px] text-rose-700">失败原因：{it.errorMessage}</div>
                          )}
                          {governanceById.get(it.intakeId)?.blocked && (
                            <div className="text-[11px] text-amber-800">{governanceById.get(it.intakeId)?.blockReason}</div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <a href={`/api/intake/${encodeURIComponent(it.intakeId)}/raw`} target="_blank" rel="noreferrer"
                            className="text-[11px] font-medium text-blue-700 underline underline-offset-2">查看原件</a>
                          {renderStagedDiscardControls(it)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={analyzing || busy}
                          onClick={() => void handleAnalyzeStaged(it.intakeId)}
                          className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-45"
                        >
                          {analyzing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                          {it.status === 'error' ? '重试分析' : '预览后开始分析'}
                        </button>
                        <span className="text-[11px] text-slate-400">分析前可先查看原件；不会自动调用模型或 OCR</span>
                      </div>
                    </div>
                  );
                }
                const ov = overrides[it.intakeId];
                const isNewCase = ov?.caseSelection === CREATE_NEW_SENTINEL;
                const hasTargetCase = isNewCase || cases.some((entry) => entry.id === ov?.caseSelection);
                const archiveChecked = ov?.archive ?? Boolean(it.matchedCaseId);
                const hasTodo = Boolean(it.hearing || it.preservationExpiries?.length);
                const addTodoChecked = ov?.addTodo ?? hasTodo;
                return (
                  <div
                    key={it.intakeId}
                    id={`staged-${it.intakeId}`}
                    tabIndex={it.intakeId === focusIntakeId ? -1 : undefined}
                    className={`rounded-xl border bg-white p-3.5 space-y-2.5 text-xs shadow-2xs ${it.intakeId === focusIntakeId ? 'border-[#b42343]' : 'border-slate-200'}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-slate-900 truncate">{it.originalFileName}</span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]">
                            {it.docType}
                          </span>
                          {matchBadge(it)}
                          {batchEligibleIds.size > 1 && batchEligibleIds.has(it.intakeId) && <label className="flex items-center gap-1 text-slate-600">
                            <input type="checkbox" aria-label={`批量选中 ${it.originalFileName}`} disabled={busy}
                              checked={selectedBatchIds.includes(it.intakeId)}
                              onChange={(event) => setBatchIds((prev) => event.target.checked
                                ? [...prev, it.intakeId] : prev.filter((id) => id !== it.intakeId))} />
                            批量选中
                          </label>}
                        </div>
                        <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                          {it.extractedCaseNumber && <span>案号：<strong className="text-slate-700 font-mono">{it.extractedCaseNumber}</strong></span>}
                          {it.extractedCourt && <span>法院：{it.extractedCourt}</span>}
                          {it.extractedParties.length > 0 && <span>当事人：{it.extractedParties.join(' / ')}</span>}
                        </div>
                        <div className="text-[11px] text-slate-600">匹配依据：{it.matchReason}</div>
                        {it.visualNotes && (
                          <div className="text-[11px] text-slate-500">识读说明：{it.visualNotes}</div>
                        )}
                        {governanceById.get(it.intakeId)?.blocked && (
                          <div className="text-[11px] text-amber-800">{governanceById.get(it.intakeId)?.blockReason}</div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {it.status === 'staged' && /\.(pdf|png|jpe?g|webp)$/i.test(it.originalFileName) && (
                          <a href={`/api/intake/${encodeURIComponent(it.intakeId)}/preview`} target="_blank" rel="noreferrer"
                            className="text-[11px] font-medium text-blue-700 underline underline-offset-2">查看原件</a>
                        )}
                        {it.status === 'staged' && <a href={`/api/intake/${encodeURIComponent(it.intakeId)}/raw`}
                          download={it.originalFileName} className="text-[11px] font-medium text-blue-700 underline underline-offset-2">下载原件</a>}
                        {renderStagedDiscardControls(it)}
                      </div>
                    </div>

                    {it.status === 'staged' && <>
                      <div className="flex flex-wrap items-center gap-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                        <label className="flex items-center gap-1.5 font-medium text-slate-700">
                          <input
                            type="checkbox"
                            checked={archiveChecked}
                            onChange={(event) => setOverrides((prev) => ({
                              ...prev,
                              [it.intakeId]: { ...(prev[it.intakeId] || ov), archive: event.target.checked }
                            }))}
                          />
                          归档
                        </label>
                        {hasTodo && <label className="flex items-center gap-1.5 font-medium text-slate-700">
                          <input
                            type="checkbox"
                            checked={addTodoChecked}
                            onChange={(event) => setOverrides((prev) => ({
                              ...prev,
                              [it.intakeId]: { ...(prev[it.intakeId] || ov), addTodo: event.target.checked, todoAdded: false }
                            }))}
                          />
                          添加待办
                        </label>}
                        {!archiveChecked && (
                          <span className="text-[11px] text-amber-700">原件暂存在收件箱，不复制到案件目录</span>
                        )}
                      </div>

                      {archiveChecked && isNewCase && (
                        <label className="block text-xs font-medium text-slate-600">
                          确认我方身份
                          <select
                            className="select-control mt-1 w-full max-w-xs px-2.5 py-1.5 text-xs font-normal"
                            value={ov?.position || ''}
                            onChange={e => setOverrides(prev => ({...prev, [it.intakeId]: {...(prev[it.intakeId] || ov), position: e.target.value as ItemOverride['position']}}))}
                          >
                            <option value="">请选择</option><option value="plaintiff">原告</option><option value="defendant">被告</option><option value="third_party">第三人</option><option value="appellant">上诉人</option><option value="appellee">被上诉人</option>
                          </select>
                        </label>
                      )}
                      {archiveChecked && isNewCase && (
                        <div className="flex gap-2">
                          <input className="field-control min-w-0 flex-1 px-2.5 py-1.5 text-xs" aria-label="我方当事人" placeholder="我方当事人（可后补）" value={ov.ourPartyNames || ''} onChange={e=>setOverrides(prev=>({...prev,[it.intakeId]:{...(prev[it.intakeId] || ov),ourPartyNames:e.target.value}}))}/>
                          <input className="field-control min-w-0 flex-1 px-2.5 py-1.5 text-xs" aria-label="对方当事人" placeholder="对方当事人（可后补）" value={ov.opponentNames || ''} onChange={e=>setOverrides(prev=>({...prev,[it.intakeId]:{...(prev[it.intakeId] || ov),opponentNames:e.target.value}}))}/>
                        </div>
                      )}
                      {addTodoChecked && it.hearing && (
                        <div className="rounded bg-blue-50 p-2 text-[11px] text-slate-700">
                          将添加待办：{it.hearing.eventDate} {it.hearing.eventTime} · {it.hearing.sourceLabel || `第${it.hearing.sourcePage}页`}：{it.hearing.quote}
                        </div>
                      )}
                      {addTodoChecked && it.preservationExpiries && it.preservationExpiries.length > 0 && (
                        <div className="rounded bg-amber-50 p-2 text-[11px] text-slate-700">
                          将添加保全到期待办（到期前 30/15/7/1 天提醒）：
                          {it.preservationExpiries.map((p, index) => (
                            <span key={p.candidateId || index} className="mr-2">
                              {p.eventDate}{p.propertySummary ? `（${p.propertySummary}）` : ''}
                            </span>
                          ))}
                          <span className="block text-slate-500">
                            文书明示到期日，系统不推算；同日不同对象分别登记，不合并
                          </span>
                        </div>
                      )}
                      {it.appeal && (
                        <div className="rounded bg-rose-50 p-2 text-[11px] text-slate-700">
                          上诉相关提醒（自动候选）：{it.appeal.title} · {it.appeal.eventDate}
                          {it.appeal.receiptDateConfirmed === false && (
                            <span className="ml-1 font-medium text-amber-800">送达日待核实：未用落款日代填实际送达日</span>
                          )}
                          {it.appeal.notes && <span className="block text-slate-500">{it.appeal.notes}</span>}
                        </div>
                      )}
                      <div className="rounded bg-slate-50 p-2 text-[11px] text-slate-500">
                        确认前核对：原文件 {it.originalFileName}；若案卷内已有相同内容将复用原件、不重复入卷；未勾选的提醒不会登记；文件写入失败不会建立任何关联提醒。
                      </div>
                      <button
                        disabled={busy || (archiveChecked ? !hasTargetCase : (!addTodoChecked || Boolean(ov?.todoAdded)))}
                        onClick={() => void commitItems([it.intakeId])}
                        className="btn-secondary px-3 py-1"
                      >
                        {archiveChecked
                          ? (addTodoChecked ? '归档并添加待办' : '确认归档')
                          : addTodoChecked
                            ? (ov?.todoAdded ? '已添加未立项待办' : '暂存并添加待办')
                            : '请选择归档或添加待办'}
                      </button>
                    </>}
                    {archiveChecked ? (
                      <div className="p-2.5 rounded-lg bg-stone-50 border border-slate-200/80 space-y-2">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-1">关联案件（支持名称、案号或法院关键词搜索）</label>
                            <SearchableCaseSelect
                              cases={cases}
                              value={ov?.caseSelection ?? ''}
                              createValue={CREATE_NEW_SENTINEL}
                              onChange={(caseSelection) => {
                                setBatchIds((prev) => prev.filter((id) => id !== it.intakeId));
                                setOverrides((prev) => ({
                                  ...prev,
                                  [it.intakeId]: {
                                    ...(prev[it.intakeId] || ov),
                                    caseSelection,
                                    // 换案后先回到模型原始建议，再按目标案件真实目录重新推荐。
                                    targetFolderPath: it.targetFolderPath,
                                    suggestedFolderPath: it.targetFolderPath,
                                    folderDocType: it.docType || '',
                                    folderOriginalFileName: it.originalFileName,
                                    folderSuggestion: undefined
                                  }
                                }));
                                if (caseSelection && caseSelection !== CREATE_NEW_SENTINEL) {
                                  void ensureCaseFoldersLoaded(caseSelection);
                                }
                              }}
                            />
                            {!hasTargetCase && (
                              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-700">
                                <span>未确认案件：请选择已有案件或明确新建，避免跨案误归档</span>
                              </div>
                            )}
                          </div>

                          <div>
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <label className="text-[11px] text-slate-500">归入案件子目录</label>
                              {ov?.caseSelection && ov.caseSelection !== CREATE_NEW_SENTINEL && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCreatingFolderForItem(creatingFolderForItem === it.intakeId ? null : it.intakeId);
                                    setNewFolderName('');
                                  }}
                                  className="text-[11px] text-[#a61e3c] hover:underline cursor-pointer"
                                >
                                  + 新建目录
                                </button>
                              )}
                            </div>
                            <select
                              value={ov?.targetFolderPath || it.targetFolderPath}
                              onChange={(e) =>
                                setOverrides((prev) => {
                                  const cur = prev[it.intakeId] || ov;
                                  return {
                                    ...prev,
                                    [it.intakeId]: {
                                      ...cur,
                                      targetFolderPath: e.target.value,
                                      folderSuggestion:
                                        cur?.folderSuggestion?.folderPath === e.target.value
                                          ? cur.folderSuggestion
                                          : undefined
                                    }
                                  };
                                })
                              }
                              className="w-full px-2.5 py-1.5 rounded-md bg-white border border-slate-300 text-xs text-slate-900"
                            >
                              {(() => {
                                const realDirs =
                                  ov?.caseSelection && ov.caseSelection !== CREATE_NEW_SENTINEL
                                    ? caseFoldersCache[ov.caseSelection] || []
                                    : [];
                                const selectedValue = ov?.targetFolderPath || it.targetFolderPath;
                                const suggestion = ov?.folderSuggestion;
                                const templateOnly = validFolders.filter((vf) => !realDirs.includes(vf.path));
                                const shownPaths = new Set([
                                  ...realDirs,
                                  ...templateOnly.map((vf) => vf.path)
                                ]);
                                const newSuggestion =
                                  suggestion &&
                                  suggestion.kind === 'new' &&
                                  !shownPaths.has(suggestion.folderPath)
                                    ? suggestion
                                    : null;
                                if (realDirs.length === 0) {
                                  return (
                                    <>
                                      {validFolders.map((vf) => (
                                        <option key={vf.path} value={vf.path}>
                                          {vf.label}
                                        </option>
                                      ))}
                                      {selectedValue &&
                                        !validFolders.some((vf) => vf.path === selectedValue) && (
                                          <option value={selectedValue}>{selectedValue}（当前选择）</option>
                                        )}
                                    </>
                                  );
                                }
                                return (
                                  <>
                                    <optgroup label="本案已有真实目录">
                                      {realDirs.map((dir) => (
                                        <option key={dir} value={dir}>
                                          {dir}
                                        </option>
                                      ))}
                                    </optgroup>
                                    {newSuggestion && (
                                      <optgroup label="按文书类型推荐">
                                        <option value={newSuggestion.folderPath}>
                                          {newSuggestion.folderPath}（建议新建）
                                        </option>
                                      </optgroup>
                                    )}
                                    <optgroup label="标准目录（不存在时将新建）">
                                      {templateOnly.map((vf) => (
                                        <option key={vf.path} value={vf.path}>
                                          {vf.label}
                                        </option>
                                      ))}
                                    </optgroup>
                                    {selectedValue &&
                                      !shownPaths.has(selectedValue) &&
                                      selectedValue !== newSuggestion?.folderPath && (
                                        <option value={selectedValue}>{selectedValue}（当前选择）</option>
                                      )}
                                  </>
                                );
                              })()}
                            </select>
                            {ov?.caseSelection && ov.caseSelection !== CREATE_NEW_SENTINEL && caseFolderErrors[ov.caseSelection] && (
                              <p role="alert" className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-amber-800">
                                本案真实目录读取失败（{caseFolderErrors[ov.caseSelection]}），以下显示模板/建议路径，尚未核实真实目录。
                                <button type="button" onClick={() => { void ensureCaseFoldersLoaded(ov.caseSelection); }} className="underline cursor-pointer">重新读取</button>
                              </p>
                            )}
                            {ov?.folderSuggestion?.kind === 'new' && (
                              <p className="mt-1 text-[11px] text-slate-500">
                                {ov.folderSuggestion.reason}；确认归档时自动创建
                              </p>
                            )}
                            {creatingFolderForItem === it.intakeId && ov?.caseSelection && ov.caseSelection !== CREATE_NEW_SENTINEL && (
                              <div className="mt-1.5 flex items-center gap-1.5">
                                <input
                                  autoFocus
                                  value={newFolderName}
                                  onChange={(e) => setNewFolderName(e.target.value)}
                                  placeholder="输入本案子目录名称"
                                  aria-label="新建案件子目录名称"
                                  className="min-w-0 flex-1 rounded border border-[#d7b4be] bg-white px-2 py-1 text-xs text-slate-800 outline-none focus:border-[#b42343]"
                                />
                                <button
                                  type="button"
                                  disabled={creatingFolderBusy || !newFolderName.trim()}
                                  onClick={async () => {
                                    const caseId = ov.caseSelection;
                                    if (!caseId || caseId === CREATE_NEW_SENTINEL) return;
                                    setCreatingFolderBusy(true);
                                    try {
                                      const created = await api.createCaseFolder(caseId, '', newFolderName.trim());
                                      const res = await api.listCaseFiles(caseId);
                                      setCaseFoldersCache((prev) => ({ ...prev, [caseId]: collectFolderPaths(res.files) }));
                                      setOverrides((prev) => ({
                                        ...prev,
                                        [it.intakeId]: {
                                          ...(prev[it.intakeId] || ov),
                                          targetFolderPath: created.folder.relPath,
                                          folderSuggestion: undefined
                                        }
                                      }));
                                      setCreatingFolderForItem(null);
                                      setNewFolderName('');
                                    } catch (err) {
                                      onNotify(`新建目录失败：${err instanceof Error ? err.message : String(err)}`);
                                    } finally {
                                      setCreatingFolderBusy(false);
                                    }
                                  }}
                                  className="brand-primary shrink-0 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-45 cursor-pointer"
                                >
                                  创建
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCreatingFolderForItem(null)}
                                  className="btn-secondary shrink-0 px-2 py-1 text-[11px] cursor-pointer"
                                >
                                  取消
                                </button>
                              </div>
                            )}
                          </div>
                        </div>

                        {isNewCase && (
                          <div className="p-2.5 rounded-md bg-blue-50/70 border border-blue-200 grid grid-cols-1 md:grid-cols-3 gap-2">
                            <div>
                              <label className="block text-[11px] text-blue-900 mb-0.5 flex items-center gap-1">
                                <FolderPlus className="w-3 h-3" /> 新建案件名称
                              </label>
                              <input
                                value={ov?.newCaseName || ''}
                                onChange={(e) =>
                                  setOverrides((prev) => ({
                                    ...prev,
                                    [it.intakeId]: { ...(prev[it.intakeId] || ov), newCaseName: e.target.value }
                                  }))
                                }
                                className="w-full px-2 py-1 rounded bg-white border border-blue-200 text-xs"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-blue-900 mb-0.5">案号</label>
                              <input
                                value={ov?.newCaseNumber || ''}
                                onChange={(e) =>
                                  setOverrides((prev) => ({
                                    ...prev,
                                    [it.intakeId]: { ...(prev[it.intakeId] || ov), newCaseNumber: e.target.value }
                                  }))
                                }
                                className="w-full px-2 py-1 rounded bg-white border border-blue-200 text-xs font-mono"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-blue-900 mb-0.5">管辖法院</label>
                              <input
                                value={ov?.newCourt || ''}
                                onChange={(e) =>
                                  setOverrides((prev) => ({
                                    ...prev,
                                    [it.intakeId]: { ...(prev[it.intakeId] || ov), newCourt: e.target.value }
                                  }))
                                }
                                className="w-full px-2 py-1 rounded bg-white border border-blue-200 text-xs"
                              />
                            </div>
                          </div>
                        )}

                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-500 shrink-0">规范文件名:</span>
                          <input
                            value={ov?.fileName || it.suggestedFileName}
                            onChange={(e) =>
                              setOverrides((prev) => ({
                                ...prev,
                                [it.intakeId]: { ...(prev[it.intakeId] || ov), fileName: e.target.value }
                              }))
                            }
                            className="flex-1 px-2 py-1 rounded bg-white border border-slate-200 text-xs text-slate-900"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                        未勾选「归档」：本次不会把原件复制到任何案件目录；PDF 仍保留在收件箱暂存，之后可随时回来归档。
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Conversational guidance: steer the inbox AI; SMS notices land here too */}
          {(stagedItems.length > 0 || chatMessages.length > 0) && (
            <div className="rounded-xl border border-slate-200 bg-white shadow-2xs">
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3.5 py-2.5">
                <Sparkles className="h-3.5 w-3.5 text-[#b42343]" />
                <span className="text-xs font-semibold text-slate-800">对话指导 AI 分拣</span>
                <span className="text-[11px] text-slate-400">
                  建议有误直接告诉它，例如「这份属于张三案，不是李四案」
                </span>
              </div>
              {(chatMessages.length > 0 || chatBusy) && (
                <div ref={chatListRef} className="max-h-60 space-y-2.5 overflow-y-auto thin-scroll px-3.5 py-3">
                  {chatMessages.map((m) => (
                    <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                      <div
                        className={`max-w-[85%] rounded-lg px-3 py-2 text-xs ${
                          m.role === 'user'
                            ? 'bg-[#b42343] text-white'
                            : 'bg-stone-50 border border-slate-200/80 text-slate-800'
                        }`}
                      >
                        <div className="whitespace-pre-wrap break-words">{m.content}</div>
                        {m.applied && m.applied.length > 0 && (
                          <ul className="mt-1.5 space-y-0.5 border-t border-emerald-100 pt-1.5 text-[11px] text-emerald-800">
                            {m.applied.map((a) => (
                              <li key={a.intakeId}>
                                已调整「{stagedItems.find((it) => it.intakeId === a.intakeId)?.originalFileName || a.intakeId}
                                」：{a.summary}
                              </li>
                            ))}
                          </ul>
                        )}
                        {m.rejected && m.rejected.length > 0 && (
                          <ul className="mt-1.5 space-y-0.5 border-t border-amber-100 pt-1.5 text-[11px] text-amber-800">
                            {m.rejected.map((r, idx) => (
                              <li key={`${r.intakeId}-${idx}`}>
                                未执行（{r.intakeId || '未知材料'}）：{r.reason}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  ))}
                  {chatBusy && (
                    <div className="flex items-center gap-2 text-[11px] text-slate-500">
                      <Loader2 className="h-3 w-3 animate-spin" /> 正在理解你的指示并调整建议...
                    </div>
                  )}
                </div>
              )}
              <div className="space-y-1.5 border-b border-slate-100 px-3.5 py-2 text-[11px] text-slate-600">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-700">仅指导选中材料（未选不发送）</span>
                  <label className="ml-auto flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={guidanceRenameOnly}
                      onChange={(e) => setGuidanceRenameOnly(e.target.checked)}
                      className="accent-[#b42343]"
                    />
                    仅允许改文件名（锁定案件/目录/提醒/原文）
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {stagedItems.filter((it) => it.status === 'staged').map((it) => (
                    <label key={it.intakeId} className={`flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 ${guidanceSelection[it.intakeId] === false ? 'border-slate-200 bg-white text-slate-400' : 'border-[#e3bac4] bg-[#fdf5f7] text-[#9f1e3a]'}`}>
                      <input
                        type="checkbox"
                        checked={guidanceSelection[it.intakeId] !== false}
                        onChange={(e) => setGuidanceSelection((prev) => ({ ...prev, [it.intakeId]: e.target.checked }))}
                        className="accent-[#b42343]"
                      />
                      {it.originalFileName}
                    </label>
                  ))}
                  {stagedItems.filter((it) => it.status === 'staged').length === 0 && <span className="text-slate-400">暂无可指导的已分析材料</span>}
                </div>
              </div>
              <div className="flex items-end gap-2 px-3.5 py-2.5">
                <textarea
                  aria-label="指导收件箱 AI"
                  rows={1}
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendGuidance();
                    }
                  }}
                  placeholder={
                    stagedItems.length > 0
                      ? '输入对 AI 的指示，Enter 发送，Shift+Enter 换行；最终归档仍需你逐条确认'
                      : '拖入材料或识别短信后，可在此指导分拣'
                  }
                  className="field-control flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  disabled={chatBusy}
                />
                <button
                  type="button"
                  onClick={() => void handleSendGuidance()}
                  disabled={busy || chatBusy || !chatInput.trim() || selectedGuidanceItems.length === 0}
                  className="brand-primary flex shrink-0 items-center gap-1 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-45 cursor-pointer"
                >
                  {chatBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  发送
                </button>
              </div>
            </div>
          )}


        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
          <span className="text-[11px] text-slate-500">
            确认前原件仅暂存在独立隔离区，点击确认后才写入对应案件的真实硬盘目录
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={requestClose}
              className="px-3.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              关闭
            </button>

          </div>
        </div>
      </div>
    </div>
  );
};
