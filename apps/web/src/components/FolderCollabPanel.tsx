import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, BookText, ClipboardList, Loader2, RefreshCw, Users, X } from 'lucide-react';
import type {
  FolderCollabAuthor,
  FolderCollabCreateLogInput,
  FolderCollabCreateTodoInput,
  FolderCollabLog,
  FolderCollabSnapshot,
  FolderCollabTodo,
  FolderCollabTodoEventInput,
  FolderCollabTodoEventType
} from '@litigation/shared';
import { api } from '../api';
import { readWorkAuthor, useWorkAuthor, type WorkAuthor } from '../workAuthor';
import {
  TEAM_TODO_CONTENT_MAX_LENGTH,
  createTeamTodoOverviewGuard,
  getTeamTodoBaseStatusEventId,
  getTeamTodoDisplayStatus,
  getTeamTodoEventLabel,
  getTeamTodoStatusLabel
} from '../teamTodo';

export type FolderCollabTab = 'todos' | 'logs';

export const FOLDER_COLLAB_LOG_MAX_LENGTH = 20_000;
export const FOLDER_COLLAB_NOTICE = '保存到本案文件夹。现在和以后同步此文件夹的人都能看到全部记录。';

export interface FolderCollabPanelProps {
  caseId: string;
  caseName: string;
  open: boolean;
  initialTab?: FolderCollabTab;
  onClose: () => void;
}

export function folderCollabShortCode(memberUuid: string): string {
  return (memberUuid || '').slice(0, 8);
}

export function folderCollabAuthorLabel(
  author: FolderCollabAuthor,
  authors: FolderCollabAuthor[] = [],
  expandFull = false
): string {
  const name = (author.name || '').trim() || folderCollabShortCode(author.memberUuid);
  const idPart = expandFull ? author.memberUuid : folderCollabShortCode(author.memberUuid);
  return `${name} · ${idPart}`;
}

export function folderCollabHasDuplicateNames(authors: FolderCollabAuthor[]): boolean {
  return authors.length !== new Set(authors.map((author) => author.name)).size;
}

export function folderCollabAuthorName(
  authors: FolderCollabAuthor[],
  personKey: string
): string {
  const found = authors.find((author) => author.personKey === personKey);
  if (found) return found.name || folderCollabShortCode(found.memberUuid);
  return personKey || '未知署名';
}

/** 任务卡片、事件操作人与确认框统一显示「姓名 · UUID 短码」，重名也能区分。 */
export function folderCollabPersonLabel(
  authors: FolderCollabAuthor[],
  personKey: string,
  expandFull = false
): string {
  const found = authors.find((author) => author.personKey === personKey || author.memberUuid === personKey);
  if (found) return folderCollabAuthorLabel(found, authors, expandFull);
  const match = /^person_([0-9a-f]{32})$/.exec(personKey || '');
  if (match) {
    const hex = match[1];
    const dashed = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
    return `未知署名 · ${folderCollabShortCode(dashed)}`;
  }
  return personKey || '未知署名';
}

/** 起草内容绑定的目录版本与当前读取版本不同，或上次版本非空且已变化。 */
export function folderCollabRootRevisionChanged(
  previousRevision: string | null | undefined,
  nextRevision: string | null | undefined
): boolean {
  return Boolean(previousRevision) && previousRevision !== nextRevision;
}

export function folderCollabDraftRevisionMismatch(
  boundRevision: string | null | undefined,
  currentRevision: string | null | undefined
): boolean {
  return Boolean(boundRevision) && boundRevision !== currentRevision;
}

export interface FolderCollabTodoGroups {
  pending: FolderCollabTodo[];
  completed: FolderCollabTodo[];
  conflict: FolderCollabTodo[];
}

export function groupFolderCollabTodos(todos: FolderCollabTodo[]): FolderCollabTodoGroups {
  const pending: FolderCollabTodo[] = [];
  const completed: FolderCollabTodo[] = [];
  const conflict: FolderCollabTodo[] = [];
  for (const todo of todos) {
    const status = getTeamTodoDisplayStatus(todo);
    if (status === 'conflict' || status === 'unknown') conflict.push(todo);
    else if (status === 'completed' || status === 'cancelled') completed.push(todo);
    else pending.push(todo);
  }
  return { pending, completed, conflict };
}

export function buildFolderCollabLogRequest(input: {
  rootRevision: string;
  authorId: string;
  operationId: string;
  date: string;
  content: string;
}): FolderCollabCreateLogInput {
  return {
    rootRevision: input.rootRevision,
    authorId: input.authorId,
    operationId: input.operationId,
    date: input.date,
    content: input.content
  };
}

export function buildFolderCollabTodoRequest(input: {
  rootRevision: string;
  authorId: string;
  operationId: string;
  content: string;
  assigneePersonKey?: string;
  dueAt?: string;
}): FolderCollabCreateTodoInput {
  return {
    rootRevision: input.rootRevision,
    authorId: input.authorId,
    operationId: input.operationId,
    content: input.content,
    ...(input.assigneePersonKey ? { assigneePersonKey: input.assigneePersonKey } : {}),
    ...(input.dueAt ? { dueAt: input.dueAt } : {})
  };
}

export function buildFolderCollabEventRequest(
  todo: Pick<FolderCollabTodo, 'currentStatusEventId' | 'events'>,
  type: FolderCollabTodoEventType,
  base: { rootRevision: string; authorId: string; operationId: string }
): FolderCollabTodoEventInput {
  const baseStatusEventId = todo.currentStatusEventId ?? getTeamTodoBaseStatusEventId(todo as FolderCollabTodo) ?? null;
  return {
    rootRevision: base.rootRevision,
    authorId: base.authorId,
    operationId: base.operationId,
    type,
    requireCurrentBase: true,
    baseStatusEventId
  };
}

export function folderCollabConfirmMessage(
  todo: FolderCollabTodo,
  type: FolderCollabTodoEventType,
  authors: FolderCollabAuthor[]
): string {
  const action = type === 'completed' ? '办结' : '重新打开';
  return [
    `确认${action}该任务？`,
    `动作：${action}`,
    `对象：${todo.content.slice(0, 80)}`,
    `负责人：${folderCollabPersonLabel(authors, todo.assignee)}`
  ].join('\n');
}

export function isSameWorkAuthor(draft: WorkAuthor | null, current: WorkAuthor | null): boolean {
  if (!draft || !current) return false;
  return draft.id === current.id && draft.name.normalize('NFC') === current.name.normalize('NFC');
}

export function sortFolderCollabLogs(logs: FolderCollabLog[]): FolderCollabLog[] {
  return [...logs].sort((left, right) =>
    right.date.localeCompare(left.date)
    || right.createdAt.localeCompare(left.createdAt)
    || left.logId.localeCompare(right.logId));
}

export function folderCollabWriteBlockedReason(
  snapshot: FolderCollabSnapshot | null,
  author: WorkAuthor | null
): string {
  if (!snapshot) return '正在读取本案文件夹';
  if (snapshot.degraded) return '案件文件夹当前降级或异常，已停止写入';
  if (snapshot.issues.some((issue) => issue.code === 'portable_id_missing')) {
    return '尚未取得可用的可移植案件标识，请先在原案件入口完成登记';
  }
  if (!snapshot.rootRevision) return '案件文件夹当前不可用';
  if (!author) return '请先在「设置 → 我的署名」选择当前署名';
  return '';
}

function localToday(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface FolderCollabDraftState {
  taskContent: string;
  taskAssignee: string;
  taskDue: string;
  logDate: string;
  logContent: string;
}

function folderDraftKey(caseId: string, authorId: string): string {
  return `litigation.folder-collab.draft.v1:${caseId}:${authorId}`;
}

function readFolderDraft(caseId: string, authorId: string): Partial<FolderCollabDraftState> | null {
  try {
    const raw = window.localStorage.getItem(folderDraftKey(caseId, authorId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FolderCollabDraftState>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      taskContent: typeof parsed.taskContent === 'string' ? parsed.taskContent : '',
      taskAssignee: typeof parsed.taskAssignee === 'string' ? parsed.taskAssignee : '',
      taskDue: typeof parsed.taskDue === 'string' ? parsed.taskDue : '',
      logDate: typeof parsed.logDate === 'string' && parsed.logDate ? parsed.logDate : localToday(),
      logContent: typeof parsed.logContent === 'string' ? parsed.logContent : ''
    };
  } catch {
    return null;
  }
}

function writeFolderDraft(caseId: string, authorId: string, draft: FolderCollabDraftState): void {
  try {
    if (!draft.taskContent && !draft.logContent && !draft.taskAssignee && !draft.taskDue) {
      window.localStorage.removeItem(folderDraftKey(caseId, authorId));
      return;
    }
    window.localStorage.setItem(folderDraftKey(caseId, authorId), JSON.stringify(draft));
  } catch { /* 存储不可用时保留内存输入 */ }
}

function formatTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorStatus(error: unknown): number | undefined {
  return typeof (error as { status?: unknown })?.status === 'number'
    ? (error as { status: number }).status
    : undefined;
}

function errorCode(error: unknown): string | undefined {
  return typeof (error as { code?: unknown })?.code === 'string'
    ? (error as { code: string }).code
    : undefined;
}

export const FolderCollabPanel: React.FC<FolderCollabPanelProps> = ({
  caseId,
  caseName,
  open,
  initialTab = 'todos',
  onClose
}) => {
  const author = useWorkAuthor();
  const [snapshot, setSnapshot] = useState<FolderCollabSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState('');
  const [lastSuccessAt, setLastSuccessAt] = useState('');
  const [activeTab, setActiveTab] = useState<FolderCollabTab>(initialTab);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showFullIds, setShowFullIds] = useState(false);

  const [taskContent, setTaskContent] = useState('');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [logDate, setLogDate] = useState(localToday);
  const [logContent, setLogContent] = useState('');
  const [pendingCreateTodo, setPendingCreateTodo] = useState<FolderCollabCreateTodoInput | null>(null);
  const [pendingCreateLog, setPendingCreateLog] = useState<FolderCollabCreateLogInput | null>(null);
  const [pendingEvents, setPendingEvents] = useState<Record<string, FolderCollabTodoEventInput>>({});

  const readGuard = useRef(createTeamTodoOverviewGuard());
  const readGuardRef = useRef<number | null>(null);
  const caseIdRef = useRef(caseId);
  const openRef = useRef(open);
  const authorRef = useRef<WorkAuthor | null>(author);
  const draftAuthorRef = useRef<WorkAuthor | null>(author);
  const previousAuthorIdRef = useRef<string>('');
  const mutationEpochRef = useRef(0);
  const busyRef = useRef('');
  const createTodoRequestRef = useRef<FolderCollabCreateTodoInput | null>(null);
  const createLogRequestRef = useRef<FolderCollabCreateLogInput | null>(null);
  const eventRequestsRef = useRef<Record<string, FolderCollabTodoEventInput>>({});
  const snapshotRootRevisionRef = useRef('');
  const draftRootRevisionRef = useRef('');
  const draftLoadedKeyRef = useRef('');

  openRef.current = open;
  authorRef.current = author;

  const isolateDraftForRootChange = useCallback((message: string) => {
    // 换根/换目录版本：保留用户输入，只隔离旧重试键与旧 base 请求，迟到响应按 mutationEpoch 丢弃。
    createTodoRequestRef.current = null;
    createLogRequestRef.current = null;
    eventRequestsRef.current = {};
    setPendingCreateTodo(null);
    setPendingCreateLog(null);
    setPendingEvents({});
    draftRootRevisionRef.current = '';
    mutationEpochRef.current += 1;
    setNotice('');
    setActionError(message);
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!openRef.current) return;
    const token = readGuard.current.beginRead();
    readGuardRef.current = token;
    if (!quiet) setLoading(true);
    setReadError('');
    const targetCaseId = caseId;
    try {
      const next = await api.getFolderCollabSnapshot(targetCaseId);
      if (!readGuard.current.isCurrent(token) || caseIdRef.current !== targetCaseId || !openRef.current) return;
      const nextRevision = next.rootRevision || '';
      const previousRevision = snapshotRootRevisionRef.current;
      if (
        folderCollabRootRevisionChanged(previousRevision, nextRevision)
        || (draftRootRevisionRef.current && draftRootRevisionRef.current !== nextRevision)
      ) {
        isolateDraftForRootChange('案件目录版本已变化，原草稿与重试已隔离；请重新确认后再填写。');
      }
      snapshotRootRevisionRef.current = nextRevision;
      setLastSuccessAt(new Date().toISOString());
      setSnapshot(next);
    } catch (error) {
      if (readGuard.current.isCurrent(token) && caseIdRef.current === targetCaseId && openRef.current) {
        const status = errorStatus(error);
        if (status === 401 || status === 403) {
          // 无权访问时立即清掉旧私有内容，避免继续在旧快照上写入。
          setSnapshot(null);
          setTaskContent('');
          setTaskAssignee('');
          setTaskDue('');
          setLogContent('');
          setLogDate(localToday());
          draftRootRevisionRef.current = '';
          const authorId = readWorkAuthor()?.id;
          if (authorId) {
            try { window.localStorage.removeItem(folderDraftKey(targetCaseId, authorId)); } catch { /* ignore */ }
          }
        }
        setReadError(errorText(error));
      }
    } finally {
      if (readGuard.current.isCurrent(token) && caseIdRef.current === targetCaseId) setLoading(false);
    }
  }, [caseId, isolateDraftForRootChange]);

  const resetDraftAndRetries = useCallback(() => {
    createTodoRequestRef.current = null;
    createLogRequestRef.current = null;
    eventRequestsRef.current = {};
    setPendingCreateTodo(null);
    setPendingCreateLog(null);
    setPendingEvents({});
    setActionError('');
    setNotice('');
    draftRootRevisionRef.current = '';
    mutationEpochRef.current += 1;
  }, []);

  const hydrateDraft = useCallback((targetCaseId: string, authorId: string) => {
    const key = `${targetCaseId}:${authorId}`;
    draftLoadedKeyRef.current = key;
    const stored = readFolderDraft(targetCaseId, authorId);
    setTaskContent(stored?.taskContent || '');
    setTaskAssignee(stored?.taskAssignee || '');
    setTaskDue(stored?.taskDue || '');
    setLogContent(stored?.logContent || '');
    setLogDate(stored?.logDate || localToday());
  }, []);

  useEffect(() => {
    if (!open) return;
    const currentAuthor = readWorkAuthor();
    if (!currentAuthor) {
      draftLoadedKeyRef.current = '';
      return;
    }
    const key = `${caseId}:${currentAuthor.id}`;
    if (draftLoadedKeyRef.current === key) return;
    hydrateDraft(caseId, currentAuthor.id);
  }, [caseId, open, author?.id, hydrateDraft]);

  useEffect(() => {
    if (!open || !author?.id) return;
    if (draftLoadedKeyRef.current !== `${caseId}:${author.id}`) return;
    writeFolderDraft(caseId, author.id, { taskContent, taskAssignee, taskDue, logDate, logContent });
  }, [open, caseId, author?.id, taskContent, taskAssignee, taskDue, logDate, logContent]);

  useEffect(() => {
    caseIdRef.current = caseId;
    readGuard.current.invalidateReads();
    snapshotRootRevisionRef.current = '';
    draftRootRevisionRef.current = '';
    setSnapshot(null);
    setExpanded(new Set());
    setShowFullIds(false);
    setActiveTab(initialTab);
    setReadError('');
    setLastSuccessAt('');
    resetDraftAndRetries();
    draftAuthorRef.current = readWorkAuthor();
    if (open) void load();
    return () => {
      readGuard.current.invalidateReads();
      mutationEpochRef.current += 1;
    };
    // initialTab intentionally captured on open/case change; tab toggling stays local.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, open]);

  useEffect(() => {
    if (!open) {
      readGuard.current.invalidateReads();
      mutationEpochRef.current += 1;
      return;
    }
    setActiveTab(initialTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab]);

  useEffect(() => {
    const currentId = author?.id || '';
    if (previousAuthorIdRef.current && previousAuthorIdRef.current !== currentId) {
      // 切人时隔离输入、重试键和迟到响应；旧请求已经按原署名发出。
      resetDraftAndRetries();
      draftAuthorRef.current = readWorkAuthor();
      readGuard.current.invalidateReads();
    } else if (!previousAuthorIdRef.current) {
      draftAuthorRef.current = readWorkAuthor();
    }
    previousAuthorIdRef.current = currentId;
  }, [author?.id, resetDraftAndRetries]);

  const blockedReason = folderCollabWriteBlockedReason(snapshot, author);
  const canWrite = Boolean(snapshot && !blockedReason && !readError && !loading);
  const authors = useMemo(() => snapshot?.authors || [], [snapshot]);
  const groups = useMemo(() => groupFolderCollabTodos(snapshot?.todos || []), [snapshot]);
  const logs = useMemo(() => sortFolderCollabLogs(snapshot?.logs || []), [snapshot]);
  const hasDuplicateNames = useMemo(() => folderCollabHasDuplicateNames(authors), [authors]);

  async function runMutation<T>(
    key: string,
    operation: () => Promise<T>,
    onSuccess: (result: T) => void,
    options: { clearPending?: () => void; refreshOnError?: boolean } = {}
  ): Promise<void> {
    if (busyRef.current) return;
    const epoch = mutationEpochRef.current;
    busyRef.current = key;
    setBusyKey(key);
    setActionError('');
    setNotice('');
    try {
      const result = await operation();
      if (mutationEpochRef.current !== epoch || !openRef.current || caseIdRef.current !== caseId) return;
      options.clearPending?.();
      onSuccess(result);
      setNotice('已写入本案文件夹');
      readGuard.current.invalidateReads();
      await load(true);
    } catch (error) {
      if (mutationEpochRef.current !== epoch || !openRef.current || caseIdRef.current !== caseId) return;
      const status = errorStatus(error);
      const code = errorCode(error);
      setActionError(`${errorText(error)}${status ? `（HTTP ${status}${code ? ` · ${code}` : ''}）` : ''}`);
      if (status === 409 && code === 'ROOT_REVISION_MISMATCH') {
        isolateDraftForRootChange('案件目录版本已变化，原草稿与重试已隔离；请重新确认后再填写。');
      }
      if (status === 409 || options.refreshOnError) {
        if (status === 409) options.clearPending?.();
        readGuard.current.invalidateReads();
        await load(true);
      }
    } finally {
      if (busyRef.current === key) {
        busyRef.current = '';
        setBusyKey('');
      }
    }
  }

  function noteDraftAuthor() {
    if (!draftAuthorRef.current) draftAuthorRef.current = readWorkAuthor();
    if (!draftRootRevisionRef.current && snapshotRootRevisionRef.current) {
      draftRootRevisionRef.current = snapshotRootRevisionRef.current;
    }
  }

  function currentRootRevision(): string {
    return snapshotRootRevisionRef.current || snapshot?.rootRevision || '';
  }

  function draftRevisionStillCurrent(): boolean {
    const currentRevision = currentRootRevision();
    if (!currentRevision) {
      setActionError('案件文件夹当前不可用，无法提交');
      return false;
    }
    const boundRevision = draftRootRevisionRef.current;
    if (folderCollabDraftRevisionMismatch(boundRevision, currentRevision)) {
      isolateDraftForRootChange('案件目录版本已变化，原草稿与重试已隔离；请重新确认后再填写。');
      return false;
    }
    if (!boundRevision) draftRootRevisionRef.current = currentRevision;
    return true;
  }

  function authorStillMatchesDraft(): boolean {
    const current = readWorkAuthor();
    if (!current) {
      setActionError('请先在「设置 → 我的署名」选择当前署名');
      return false;
    }
    if (!isSameWorkAuthor(draftAuthorRef.current, current)) {
      setActionError('署名已切换，已阻止本次提交；请核对当前署名后重新填写。');
      return false;
    }
    return true;
  }

  async function submitTask(event: React.FormEvent) {
    event.preventDefault();
    if (busyRef.current || !snapshot || !canWrite) return;
    if (!authorStillMatchesDraft()) return;
    if (!draftRevisionStillCurrent()) return;
    const currentAuthor = readWorkAuthor()!;
    let request = createTodoRequestRef.current;
    if (request && request.rootRevision !== currentRootRevision()) {
      isolateDraftForRootChange('案件目录版本已变化，原草稿与重试已隔离；请重新确认后再填写。');
      return;
    }
    if (!request) {
      const content = taskContent.trim();
      if (!content) return;
      request = buildFolderCollabTodoRequest({
        rootRevision: draftRootRevisionRef.current || currentRootRevision(),
        authorId: currentAuthor.id,
        operationId: crypto.randomUUID(),
        content,
        assigneePersonKey: taskAssignee || undefined,
        dueAt: taskDue || undefined
      });
      createTodoRequestRef.current = request;
      setPendingCreateTodo(request);
    }
    await runMutation(
      'create-todo',
      () => api.createFolderCollabTodo(caseId, request!),
      () => {
        createTodoRequestRef.current = null;
        setPendingCreateTodo(null);
        setTaskContent('');
        setTaskAssignee('');
        setTaskDue('');
      },
      {
        clearPending: () => {
          createTodoRequestRef.current = null;
          setPendingCreateTodo(null);
        }
      }
    );
  }

  async function submitLog(event: React.FormEvent) {
    event.preventDefault();
    if (busyRef.current || !snapshot || !canWrite) return;
    if (!authorStillMatchesDraft()) return;
    if (!draftRevisionStillCurrent()) return;
    const currentAuthor = readWorkAuthor()!;
    let request = createLogRequestRef.current;
    if (request && request.rootRevision !== currentRootRevision()) {
      isolateDraftForRootChange('案件目录版本已变化，原草稿与重试已隔离；请重新确认后再填写。');
      return;
    }
    if (!request) {
      const content = logContent.trim();
      if (!content || !logDate) return;
      request = buildFolderCollabLogRequest({
        rootRevision: draftRootRevisionRef.current || currentRootRevision(),
        authorId: currentAuthor.id,
        operationId: crypto.randomUUID(),
        date: logDate,
        content
      });
      createLogRequestRef.current = request;
      setPendingCreateLog(request);
    }
    await runMutation(
      'create-log',
      () => api.createFolderCollabLog(caseId, request!),
      () => {
        createLogRequestRef.current = null;
        setPendingCreateLog(null);
        setLogContent('');
      },
      {
        clearPending: () => {
          createLogRequestRef.current = null;
          setPendingCreateLog(null);
        }
      }
    );
  }

  async function submitEvent(todo: FolderCollabTodo, type: FolderCollabTodoEventType) {
    if (busyRef.current || !snapshot || !canWrite) return;
    if (!authorStillMatchesDraft()) return;
    const currentAuthor = readWorkAuthor()!;
    const actionKey = `${todo.todoId}:${type}`;
    let request = eventRequestsRef.current[actionKey];
    if (request && request.rootRevision !== currentRootRevision()) {
      isolateDraftForRootChange('案件目录版本已变化，原草稿与重试已隔离；请重新确认后再填写。');
      return;
    }
    if (!request) {
      if (typeof window !== 'undefined' && !window.confirm(folderCollabConfirmMessage(todo, type, authors))) return;
      request = buildFolderCollabEventRequest(todo, type, {
        rootRevision: currentRootRevision(),
        authorId: currentAuthor.id,
        operationId: crypto.randomUUID()
      });
      eventRequestsRef.current = { ...eventRequestsRef.current, [actionKey]: request };
      setPendingEvents(eventRequestsRef.current);
    }
    await runMutation(
      `event:${actionKey}`,
      () => api.addFolderCollabTodoEvent(caseId, todo.todoId, request!),
      () => {
        const next = { ...eventRequestsRef.current };
        delete next[actionKey];
        eventRequestsRef.current = next;
        setPendingEvents(next);
      },
      {
        clearPending: () => {
          const next = { ...eventRequestsRef.current };
          delete next[actionKey];
          eventRequestsRef.current = next;
          setPendingEvents(next);
        }
      }
    );
  }

  function toggleExpanded(todoId: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(todoId)) next.delete(todoId);
      else next.add(todoId);
      return next;
    });
  }

  function renderTodoCard(todo: FolderCollabTodo) {
    const groupsForTodo = groupFolderCollabTodos([todo]);
    const isConflict = groupsForTodo.conflict.length > 0;
    const isPending = groupsForTodo.pending.length > 0;
    const actionKey = isPending ? `${todo.todoId}:completed` : `${todo.todoId}:reopened`;
    const pendingRequest = pendingEvents[actionKey];
    const busy = busyKey === `event:${actionKey}`;
    const statusLabel = getTeamTodoStatusLabel(todo);
    const openDetail = expanded.has(todo.todoId);
    return (
      <article key={todo.todoId} data-todo-id={todo.todoId} className={`rounded-lg border bg-white p-3 ${isConflict ? 'border-amber-300' : 'border-slate-200'}`}>
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-xs leading-5 text-slate-800">{todo.content}</p>
          <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
            isConflict ? 'bg-amber-100 text-amber-800'
              : isPending ? 'bg-emerald-50 text-emerald-700'
                : 'bg-slate-100 text-slate-600'
          }`}>{statusLabel}</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-slate-500">
          <span>负责人：{folderCollabPersonLabel(authors, todo.assignee, showFullIds)}</span>
          <span>派活人：{folderCollabPersonLabel(authors, todo.recordedBy, showFullIds)}</span>
          {todo.dueAt && <span>日期：{todo.dueAt}</span>}
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <button type="button" onClick={() => toggleExpanded(todo.todoId)} className="text-[11px] text-slate-500 underline cursor-pointer">
            {openDetail ? '收起详情' : '展开详情'}
          </button>
          {!isConflict && (
            pendingRequest ? (
              <button
                type="button"
                disabled={Boolean(busyKey) || !canWrite}
                onClick={() => void submitEvent(todo, pendingRequest.type)}
                className="btn-secondary px-2 py-1 text-[11px] cursor-pointer disabled:opacity-40"
              >{busy ? '提交中…' : '重试原操作'}</button>
            ) : isPending ? (
              <button
                type="button"
                disabled={Boolean(busyKey) || !canWrite}
                onClick={() => void submitEvent(todo, 'completed')}
                className="rounded border border-[#d9aeb9] bg-[#fdf4f6] px-2 py-1 text-[11px] text-[#9f1e3a] cursor-pointer disabled:opacity-40"
              >{busy ? '提交中…' : '办结'}</button>
            ) : (
              <button
                type="button"
                disabled={Boolean(busyKey) || !canWrite}
                onClick={() => void submitEvent(todo, 'reopened')}
                className="btn-secondary px-2 py-1 text-[11px] cursor-pointer disabled:opacity-40"
              >{busy ? '提交中…' : '重新打开'}</button>
            )
          )}
          {isConflict && <span className="text-[10px] text-amber-800">待核对，禁止继续改状态</span>}
        </div>
        {openDetail && (
          <div className="mt-2 space-y-1 rounded-md border border-slate-100 bg-slate-50 p-2 text-[11px] text-slate-600">
            <p>编号：<span className="font-mono">{todo.todoId}</span></p>
            <p>创建：{formatTime(todo.createdAt)}</p>
            {todo.events.length === 0 ? <p className="text-slate-400">暂无操作记录</p> : (
              <ul className="space-y-1">
                {todo.events.map((event) => (
                  <li key={event.eventId} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium text-slate-700">{getTeamTodoEventLabel(event)}</span>
                    <span>{folderCollabPersonLabel(authors, event.operator, showFullIds)}</span>
                    <span className="font-mono text-[10px] text-slate-400">{formatTime(event.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </article>
    );
  }

  if (!open) return null;

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="文件夹协作"
        className="relative flex max-h-[92vh] h-full w-full max-w-[1100px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-[#f7f8fa] shadow-2xl"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Users className="h-4 w-4 text-[#a61e3c]" />文件夹协作
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
              <span className="max-w-full truncate">案件：<strong className="font-medium text-slate-700">{caseName}</strong></span>
              <span>当前署名：<strong className={author ? 'font-medium text-slate-800' : 'text-amber-700'}>{author?.name || '未设置'}</strong></span>
              <span>最近读取：{snapshot ? formatTime(snapshot.readAt) : '—'}</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={() => void load()} disabled={loading} className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-xs cursor-pointer disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </button>
            <button type="button" onClick={onClose} aria-label="关闭文件夹协作" className="cursor-pointer rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-[11px] leading-5 text-amber-900">
          {FOLDER_COLLAB_NOTICE}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
          <div className="flex rounded-md bg-slate-100 p-0.5" role="tablist" aria-label="文件夹协作视图">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'todos'}
              onClick={() => setActiveTab('todos')}
              className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs cursor-pointer ${activeTab === 'todos' ? 'bg-white font-medium text-[#9f1e3a] shadow-sm' : 'text-slate-500'}`}
            ><ClipboardList className="h-3.5 w-3.5" />任务（{snapshot?.todos.length ?? 0}）</button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'logs'}
              onClick={() => setActiveTab('logs')}
              className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs cursor-pointer ${activeTab === 'logs' ? 'bg-white font-medium text-[#9f1e3a] shadow-sm' : 'text-slate-500'}`}
            ><BookText className="h-3.5 w-3.5" />日志（{snapshot?.logs.length ?? 0}）</button>
          </div>
          {authors.length > 0 && (
            <div className="flex min-w-0 flex-wrap items-center gap-1 text-[10px] text-slate-500">
              <span className="shrink-0">本案署名：</span>
              {authors.map((item) => (
                <span key={item.memberUuid} title={item.memberUuid} className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5">
                  {folderCollabAuthorLabel(item, authors, showFullIds)}
                </span>
              ))}
              {hasDuplicateNames && (
                <button type="button" onClick={() => setShowFullIds((value) => !value)} className="text-[#9f1e3a] underline cursor-pointer">
                  {showFullIds ? '收起完整 ID' : '展开完整 ID'}
                </button>
              )}
              {!hasDuplicateNames && (
                <button type="button" onClick={() => setShowFullIds((value) => !value)} className="text-slate-400 underline cursor-pointer">
                  {showFullIds ? '收起完整 ID' : '展开完整 ID'}
                </button>
              )}
            </div>
          )}
        </div>

        {notice && <div role="status" className="shrink-0 border-b border-emerald-100 bg-emerald-50 px-4 py-2 text-xs text-emerald-800">{notice}</div>}
        {actionError && (
          <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-700">
            <span>{actionError}</span>
            {pendingCreateTodo && <button type="button" onClick={() => void submitTask({ preventDefault: () => {} } as React.FormEvent)} className="shrink-0 underline cursor-pointer">重试原提交</button>}
            {pendingCreateLog && <button type="button" onClick={() => void submitLog({ preventDefault: () => {} } as React.FormEvent)} className="shrink-0 underline cursor-pointer">重试原提交</button>}
          </div>
        )}
        {readError && (
          <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-700">
            <span>本案文件夹读取失败：{readError}；已暂停写入{lastSuccessAt ? `，仅显示 ${formatTime(lastSuccessAt)} 的只读快照` : ''}</span>
            <button type="button" onClick={() => void load()} className="shrink-0 underline cursor-pointer">重试</button>
          </div>
        )}
        {snapshot && (snapshot.degraded || snapshot.issues.length > 0) && (
          <div role="alert" className="max-h-32 shrink-0 overflow-y-auto border-b border-amber-200 bg-amber-50 px-4 py-2 text-[11px] leading-5 text-amber-900">
            {snapshot.degraded && <p className="font-medium">案件文件夹当前不可写或需要核对，已停止写入。</p>}
            {snapshot.issues.map((issue, index) => (
              <p key={`${issue.code}-${issue.path || index}`}>{issue.message}{issue.path ? `（${issue.path}）` : ''}</p>
            ))}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto thin-scroll p-4">
          {!snapshot && loading && (
            <div className="flex h-full items-center justify-center text-xs text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />正在读取本案文件夹协作记录…
            </div>
          )}
          {snapshot && activeTab === 'todos' && (
            <div className="mx-auto max-w-4xl space-y-4">
              <form onSubmit={(event) => void submitTask(event)} className="rounded-lg border border-slate-200 bg-white p-3">
                <h3 className="text-xs font-semibold text-slate-800">新建任务</h3>
                <label className="mt-2 block text-xs text-slate-600">
                  任务内容
                  <textarea
                    aria-label="任务内容"
                    rows={2}
                    maxLength={TEAM_TODO_CONTENT_MAX_LENGTH}
                    value={taskContent}
                    disabled={!canWrite || Boolean(pendingCreateTodo)}
                    onChange={(event) => { noteDraftAuthor(); setTaskContent(event.target.value); }}
                    placeholder="只写清楚要做什么；负责人默认当前署名"
                    className="field-control mt-1 w-full px-3 py-2 text-xs"
                  />
                </label>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <label className="block text-xs text-slate-600">
                    负责人
                    <select
                      aria-label="任务负责人"
                      value={taskAssignee}
                      disabled={!canWrite || Boolean(pendingCreateTodo)}
                      onChange={(event) => { noteDraftAuthor(); setTaskAssignee(event.target.value); }}
                      className="select-control mt-1 w-full px-2 py-2 text-xs"
                    >
                      <option value="">当前署名（{author?.name || '未设置'}）</option>
                      {authors.map((item) => (
                        <option key={item.memberUuid} value={item.personKey}>{folderCollabAuthorLabel(item, authors, showFullIds)}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-xs text-slate-600">
                    截止日期（可选）
                    <input
                      aria-label="截止日期（可选）"
                      type="date"
                      value={taskDue}
                      disabled={!canWrite || Boolean(pendingCreateTodo)}
                      onChange={(event) => { noteDraftAuthor(); setTaskDue(event.target.value); }}
                      className="field-control mt-1 w-full px-2 py-2 text-xs"
                    />
                  </label>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    {blockedReason || (pendingCreateTodo ? '上次提交未确认，重试会复用原请求与操作号' : '办结与重开前会列出对象并请确认')}
                  </span>
                  <button
                    type="submit"
                    disabled={!canWrite || busyKey === 'create-todo' || (!taskContent.trim() && !pendingCreateTodo)}
                    className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-xs text-white cursor-pointer disabled:opacity-40"
                  >
                    {busyKey === 'create-todo' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {pendingCreateTodo ? '重试原提交' : '新建任务'}
                  </button>
                </div>
              </form>

              {groups.pending.length > 0 && (
                <section aria-label="待办任务">
                  <h3 className="mb-2 text-xs font-semibold text-slate-800">待办（{groups.pending.length}）</h3>
                  <div className="space-y-2">{groups.pending.map(renderTodoCard)}</div>
                </section>
              )}
              {groups.completed.length > 0 && (
                <section aria-label="已办任务">
                  <h3 className="mb-2 text-xs font-semibold text-slate-800">已办（{groups.completed.length}）</h3>
                  <div className="space-y-2">{groups.completed.map(renderTodoCard)}</div>
                </section>
              )}
              {groups.conflict.length > 0 && (
                <section aria-label="待核对任务">
                  <h3 className="mb-2 text-xs font-semibold text-amber-800">待核对（{groups.conflict.length}）</h3>
                  <div className="space-y-2">{groups.conflict.map(renderTodoCard)}</div>
                </section>
              )}
              {snapshot.todos.length === 0 && <p className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-xs text-slate-400">本案文件夹暂无协作任务。</p>}
            </div>
          )}

          {snapshot && activeTab === 'logs' && (
            <div className="mx-auto max-w-4xl space-y-4">
              <form onSubmit={(event) => void submitLog(event)} className="rounded-lg border border-slate-200 bg-white p-3">
                <h3 className="text-xs font-semibold text-slate-800">追加日志</h3>
                <div className="mt-2 flex flex-wrap items-end gap-3">
                  <label className="block text-xs text-slate-600">
                    办理日期
                    <input
                      aria-label="办理日期"
                      type="date"
                      required
                      value={logDate}
                      disabled={!canWrite || Boolean(pendingCreateLog)}
                      onChange={(event) => { noteDraftAuthor(); setLogDate(event.target.value); }}
                      className="field-control mt-1 px-2 py-1.5 text-xs"
                    />
                  </label>
                  <span className="pb-1.5 text-[11px] text-slate-500">署名：{author?.name || '未设置'}</span>
                </div>
                <label className="mt-2 block text-xs text-slate-600">
                  日志正文
                  <textarea
                    aria-label="日志正文"
                    rows={4}
                    maxLength={FOLDER_COLLAB_LOG_MAX_LENGTH}
                    value={logContent}
                    disabled={!canWrite || Boolean(pendingCreateLog)}
                    onChange={(event) => { noteDraftAuthor(); setLogContent(event.target.value); }}
                    placeholder="记录一条要写入本案文件夹的工作日志"
                    className="field-control mt-1 w-full px-3 py-2 text-xs"
                  />
                </label>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    {blockedReason || (pendingCreateLog ? '上次提交未确认，重试会复用原请求与操作号' : '写错时另写更正说明；共享记录不支持原地编辑、撤回或删除。')}
                  </span>
                  <button
                    type="submit"
                    disabled={!canWrite || busyKey === 'create-log' || (!logContent.trim() && !pendingCreateLog)}
                    className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-xs text-white cursor-pointer disabled:opacity-40"
                  >
                    {busyKey === 'create-log' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {pendingCreateLog ? '重试原提交' : '写入日志'}
                  </button>
                </div>
              </form>
              <p className="text-[11px] text-slate-400">日志按办理日期倒序展示；写错时请另写一条更正说明。</p>
              <div className="space-y-2">
                {logs.map((log) => (
                  <article key={`${log.memberUuid}:${log.logId}`} data-log-id={log.logId} className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                      <time dateTime={log.date} className="font-medium text-slate-700">{log.date}</time>
                      <span>{log.author} · {showFullIds ? log.memberUuid : folderCollabShortCode(log.memberUuid)}</span>
                      <span className="font-mono text-[10px] text-slate-400">{formatTime(log.createdAt)}</span>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-5 text-slate-800">{log.content}</p>
                  </article>
                ))}
                {logs.length === 0 && <p className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-xs text-slate-400">本案文件夹暂无协作日志。</p>}
              </div>
            </div>
          )}
        </div>

        <footer className="flex h-9 shrink-0 items-center justify-between border-t border-slate-200 bg-white px-4 text-[11px] text-slate-400">
          <span>仅显示当前案件；新面板只发布你在这里提交的记录。</span>
          <span>{snapshot ? `根版本 ${snapshot.rootRevision ? snapshot.rootRevision.slice(0, 12) : '离线'}` : ''}</span>
        </footer>
      </section>
    </div>
  );
};
