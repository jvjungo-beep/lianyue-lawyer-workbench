import type {
  FolderCollabCreateLogInput,
  FolderCollabCreateTodoInput,
  FolderCollabSnapshot,
  FolderCollabTodoEventInput,
  FolderCollabTodoEventType,
  FolderCollabWriteResult,
  TeamPerson,
  TeamTodoEvent,
  TeamTodoItem
} from '@litigation/shared';
import { appendTeamTodoEventRecord, createTeamTodoItemRecord, validateTeamTodoDueAt } from '../../teamTodoStore.js';
import { withTeamTodoDirectoryLock } from '../../teamTodoService.js';
import { localPath } from '../../nutstoreGuard.js';
import { publishChange, checkChange, type LogChange } from './logFiles.js';
import {
  analyzeFolderCollab,
  ensureAuthorReady,
  ensureFolderCollabDirectory,
  FolderCollabError,
  folderCollabWriteStatusForIssues,
  persistLocalAuthorMapping,
  readFolderCollabSnapshot,
  resolveLocalAuthor,
  folderCollabShortUuid,
  type FolderCollabAnalysis,
  type FolderCollabResolvedCase,
  type ReadyAuthor,
  type ResolvedLocalAuthor
} from './folderCollabStore.js';

const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_LOG_CONTENT = 20_000;
const MAX_TODO_CONTENT = 4_000;
const COMMON_KEYS = ['rootRevision', 'authorId', 'operationId'] as const;
const LOG_KEYS = [...COMMON_KEYS, 'date', 'content'] as const;
const TODO_KEYS = [...COMMON_KEYS, 'content', 'assigneePersonKey', 'dueAt'] as const;
const EVENT_KEYS = [...COMMON_KEYS, 'type', 'requireCurrentBase', 'baseStatusEventId'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertBody(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new FolderCollabError('请求体必须是 JSON 对象', 400, 'INVALID_INPUT');
  }
  return value;
}

function assertWhitelisted(body: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(body).filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) {
    throw new FolderCollabError(`请求包含未允许的字段：${unknown.join('、')}`, 400, 'INVALID_FIELD');
  }
}

function requiredString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new FolderCollabError(`${label}不能为空`, 400, 'INVALID_INPUT');
  }
  const text = value.trim();
  if (Array.from(text).length > maxLength) {
    throw new FolderCollabError(`${label}超过 ${maxLength} 字`, 400, 'INVALID_INPUT');
  }
  return text;
}

function normalizeContent(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new FolderCollabError(`${label}必须是文本`, 400, 'INVALID_INPUT');
  }
  const normalized = value.replace(/\r\n?/g, '\n').normalize('NFC').trim();
  if (!normalized) throw new FolderCollabError(`${label}不能为空`, 400, 'INVALID_INPUT');
  if (Array.from(normalized).length > maxLength) {
    throw new FolderCollabError(`${label}超过 ${maxLength} 字`, 400, 'INVALID_INPUT');
  }
  // 共享文件禁止携带本机绝对路径；由 nutstoreGuard.localPath 统一判定。
  if (localPath.test(normalized)) {
    throw new FolderCollabError(`${label}包含本机路径，请改用相对路径后再共享`, 400, 'LOCAL_PATH_FORBIDDEN');
  }
  return normalized;
}

function validateOperationId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new FolderCollabError('operationId 必须是标准 UUID', 400, 'INVALID_INPUT');
  }
  return value;
}

function validateRootRevision(value: unknown): string {
  // 空字符串是离线快照的合法呈现（GET 会置空），交由写前目录可用性校验返回 503。
  if (typeof value !== 'string' || value.length > 200) {
    throw new FolderCollabError('缺少有效的目录版本 rootRevision', 400, 'INVALID_INPUT');
  }
  return value;
}

function validateDateFormat(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new FolderCollabError('date 必须是有效的 YYYY-MM-DD', 400, 'INVALID_DATE');
  }
  const probe = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== value) {
    throw new FolderCollabError('date 不是真实存在的日历日期', 400, 'INVALID_DATE');
  }
  return value;
}

interface CommonWrite {
  rootRevision: string;
  authorId: string;
  operationId: string;
}

function parseCommon(body: Record<string, unknown>): CommonWrite {
  return {
    rootRevision: validateRootRevision(body.rootRevision),
    authorId: requiredString(body.authorId, 'authorId', 200),
    operationId: validateOperationId(body.operationId)
  };
}

function lockKey(caseId: string): string {
  return `folder-collab:case:${caseId}`;
}

function refreshCacheAfterWrite(caseId: string): void {
  try {
    analyzeFolderCollab(caseId, { updateCache: true });
  } catch {
    // 写成功后的私有快照刷新是尽力而为，不改变已发布共享文件的成功结果。
  }
}

function assertCanWrite(analysis: FolderCollabAnalysis, common: CommonWrite): void {
  const resolved = analysis.resolved;
  if (!resolved.rootAvailable) {
    throw new FolderCollabError('案件文件夹不可用，已停止写入', 503, 'ROOT_UNAVAILABLE');
  }
  if (!resolved.rootRevision || resolved.rootRevision !== common.rootRevision) {
    throw new FolderCollabError('案件文件夹或登记已变化，已刷新请重新确认', 409, 'ROOT_REVISION_MISMATCH');
  }
  if (resolved.identityConflict || resolved.identityInvalid) {
    const first = resolved.issues.find((item) =>
      ['identity_conflict', 'identity_conflict_copy', 'identity_marker_invalid', 'case_metadata_invalid', 'identity_binding_invalid', 'identity_id_invalid'].includes(item.code));
    throw new FolderCollabError(first?.message || '案件标识证据冲突，请到原案件管理入口核对', 409, 'IDENTITY_CONFLICT');
  }
  if (resolved.legacyConflict) {
    throw new FolderCollabError('旧团队目录配置会与本案文件夹协作目录混用，已停止写入', 409, 'LEGACY_CONFIG_CONFLICT');
  }
  if (!resolved.portableCaseId) {
    throw new FolderCollabError('尚未取得可用的可移植案件标识，请先在原案件入口完成登记再写', 409, 'PORTABLE_ID_REQUIRED');
  }
  if (!resolved.rootWritable) {
    throw new FolderCollabError('案件文件夹当前只读，已停止写入', 503, 'ROOT_READ_ONLY');
  }
  if (analysis.snapshot.degraded) {
    const status = folderCollabWriteStatusForIssues(analysis.snapshot.issues);
    if (status) throw new FolderCollabError(status.message, status.status, status.code);
    throw new FolderCollabError('案件文件夹当前不可写，请查看诊断后重试', 503, 'DIRECTORY_DEGRADED');
  }
}

interface OperationRecord {
  kind: 'log' | 'todo' | 'event';
  id: string;
  memberUuid: string | null;
  fingerprint: string;
}

function memberUuidFromPersonKey(personKey: string): string | null {
  const match = /^person_([0-9a-f]{32})$/.exec(personKey || '');
  if (!match) return null;
  const hex = match[1];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function logFingerprint(input: {
  memberUuid: string | null;
  portableCaseId: string;
  date: string;
  content: string;
  logId: string;
  changeKind: string;
  parent: string | null;
}): string {
  return JSON.stringify({
    kind: 'log',
    changeKind: input.changeKind,
    logId: input.logId,
    parent: input.parent,
    memberUuid: input.memberUuid,
    portableCaseId: input.portableCaseId,
    date: input.date,
    content: input.content
  });
}

function todoFingerprint(input: {
  memberUuid: string | null;
  portableCaseId: string;
  content: string;
  assignee: string;
  dueAt: string | null;
  source: string;
}): string {
  return JSON.stringify({
    kind: 'todo',
    memberUuid: input.memberUuid,
    portableCaseId: input.portableCaseId,
    content: input.content,
    assignee: input.assignee,
    dueAt: input.dueAt,
    source: input.source
  });
}

function eventFingerprint(input: {
  memberUuid: string | null;
  todoId: string;
  type: string;
  baseStatusEventId: string | null;
}): string {
  return JSON.stringify({
    kind: 'event',
    memberUuid: input.memberUuid,
    todoId: input.todoId,
    type: input.type,
    baseStatusEventId: input.baseStatusEventId
  });
}

function collectOperations(analysis: FolderCollabAnalysis): Map<string, OperationRecord> {
  const result = new Map<string, OperationRecord>();
  const record = (operationId: string, entry: OperationRecord) => {
    if (!operationId) return;
    const existing = result.get(operationId);
    if (!existing) {
      result.set(operationId, entry);
    } else if (existing.fingerprint !== entry.fingerprint || existing.kind !== entry.kind || existing.memberUuid !== entry.memberUuid) {
      result.set(operationId, { ...existing, kind: existing.kind, fingerprint: '\0conflict', memberUuid: existing.memberUuid });
    }
  };
  for (const change of analysis.logChanges) {
    record(change.operationId, {
      kind: 'log',
      id: change.logId,
      memberUuid: change.memberUuid,
      fingerprint: logFingerprint({
        memberUuid: change.memberUuid,
        portableCaseId: change.portableCaseId,
        date: change.date,
        content: change.content,
        logId: change.logId,
        changeKind: change.kind,
        parent: change.parent
      })
    });
  }
  for (const raw of analysis.rawRecords) {
    const item = raw.item;
    record(item.operationId, {
      kind: 'todo',
      id: analysis.todoAliases[item.todoId] || item.todoId,
      memberUuid: memberUuidFromPersonKey(item.recordedBy),
      fingerprint: todoFingerprint({
        memberUuid: memberUuidFromPersonKey(item.recordedBy),
        portableCaseId: item.portableCaseId || item.caseId || '',
        content: item.content,
        assignee: item.assignee,
        dueAt: item.dueAt ?? null,
        source: item.source
      })
    });
    for (const event of raw.events) {
      record(event.operationId, {
        kind: 'event',
        id: event.eventId,
        memberUuid: memberUuidFromPersonKey(event.operator),
        fingerprint: eventFingerprint({
          memberUuid: memberUuidFromPersonKey(event.operator),
          todoId: analysis.todoAliases[item.todoId] || item.todoId,
          type: event.type,
          baseStatusEventId: event.baseStatusEventId ?? null
        })
      });
    }
  }
  return result;
}

function reuseOrConflict(
  operations: Map<string, OperationRecord>,
  operationId: string,
  expected: Omit<OperationRecord, 'id'>
): FolderCollabWriteResult | null {
  const existing = operations.get(operationId);
  if (!existing) return null;
  if (existing.kind === expected.kind && existing.memberUuid === expected.memberUuid && existing.fingerprint === expected.fingerprint) {
    return { operationId, id: existing.id };
  }
  throw new FolderCollabError('operationId 已用于不同人、动作或内容，不能覆盖或复用', 409, 'OPERATION_CONFLICT');
}

function wrapStoreWriteError(error: unknown): never {
  if (error instanceof FolderCollabError) throw error;
  const typed = error as { code?: string; statusCode?: number; cause?: { code?: string } };
  const code = typed?.code || typed?.cause?.code;
  if (code === 'EEXIST') {
    throw new FolderCollabError('共享文件已存在或发生冲突，已拒绝覆盖', 409, 'FILE_CONFLICT');
  }
  if (typed?.statusCode === 409) {
    throw new FolderCollabError('共享文件内容冲突，请刷新后核对', 409, 'FILE_CONFLICT');
  }
  if (typed?.statusCode === 400) {
    throw new FolderCollabError('共享记录格式无效，已拒绝写入', 400, 'INVALID_SHARED_RECORD');
  }
  throw new FolderCollabError('案件文件夹暂时不可写，请检查挂载与权限', 503, 'DIRECTORY_UNAVAILABLE');
}

function teamPersonForWrite(resolved: FolderCollabResolvedCase, author: ReadyAuthor): TeamPerson {
  void resolved;
  return {
    personKey: author.personKey,
    memberUuid: author.memberUuid,
    identityConfirmed: true,
    aliases: [],
    name: author.name,
    workLogFolder: author.authorDir,
    available: true
  };
}

function ensureLocalAuthorReady(
  resolved: FolderCollabResolvedCase,
  localAuthor: ResolvedLocalAuthor
): ReadyAuthor {
  persistLocalAuthorMapping(resolved, localAuthor);
  return ensureAuthorReady(resolved, localAuthor);
}

function validateDueAtInput(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  try {
    return validateTeamTodoDueAt(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'dueAt 无效';
    throw new FolderCollabError(message, 400, 'INVALID_DUE_AT');
  }
}

function validateTodoContent(value: unknown): string {
  return normalizeContent(value, '任务正文', MAX_TODO_CONTENT);
}

function validateLogContent(value: unknown): string {
  return normalizeContent(value, '日志正文', MAX_LOG_CONTENT);
}

export function getFolderCollabSnapshot(caseId: string): FolderCollabSnapshot {
  return readFolderCollabSnapshot(caseId);
}

export async function createFolderCollabLog(
  caseId: string,
  rawBody: unknown
): Promise<FolderCollabWriteResult> {
  const body = assertBody(rawBody);
  assertWhitelisted(body, LOG_KEYS);
  const common = parseCommon(body);
  const date = validateDateFormat(body.date);
  const content = validateLogContent(body.content);
  const input: FolderCollabCreateLogInput = {
    rootRevision: common.rootRevision,
    authorId: common.authorId,
    operationId: common.operationId,
    date,
    content
  };
  void input;

  return withTeamTodoDirectoryLock(lockKey(caseId), async () => {
    const analysis = analyzeFolderCollab(caseId, { updateCache: false });
    const resolved = analysis.resolved;
    assertCanWrite(analysis, common);
    const localAuthor = resolveLocalAuthor(resolved, common.authorId, analysis.snapshot.authors);
    const operations = collectOperations(analysis);
    const expected = {
      kind: 'log' as const,
      memberUuid: localAuthor.memberUuid,
      fingerprint: logFingerprint({
        memberUuid: localAuthor.memberUuid,
        portableCaseId: resolved.portableCaseId!,
        date,
        content,
        logId: common.operationId,
        changeKind: 'create',
        parent: null
      })
    };
    const reused = reuseOrConflict(operations, common.operationId, expected);
    if (reused) {
      refreshCacheAfterWrite(caseId);
      return reused;
    }

    const ready = ensureLocalAuthorReady(resolved, localAuthor);
    const change: LogChange = {
      version: 1,
      operationId: common.operationId,
      logId: common.operationId,
      memberUuid: ready.memberUuid,
      portableCaseId: resolved.portableCaseId!,
      caseName: resolved.caseName,
      caseNumber: resolved.caseNumber,
      author: ready.name,
      date,
      createdAt: new Date().toISOString(),
      kind: 'create',
      parent: null,
      content
    };
    const member = teamPersonForWrite(resolved, ready);
    try {
      checkChange(change, member);
    } catch (error) {
      if (error instanceof FolderCollabError) throw error;
      const message = error instanceof Error ? error.message : '日志格式无效';
      throw new FolderCollabError(message, 400, 'INVALID_LOG');
    }
    try {
      ensureFolderCollabDirectory(resolved, ['authors', ready.memberUuid, 'logs', date.slice(0, 7)]);
      publishChange(change, member, { createParents: false });
    } catch (error) {
      if (error instanceof FolderCollabError) throw error;
      const message = error instanceof Error ? error.message : '';
      if (message.includes('已有不同内容，拒绝覆盖共享日志')) {
        throw new FolderCollabError('日志文件已存在不同内容，已拒绝覆盖', 409, 'OPERATION_CONFLICT');
      }
      wrapStoreWriteError(error);
    }
    refreshCacheAfterWrite(caseId);
    return { operationId: common.operationId, id: common.operationId };
  });
}

export async function createFolderCollabTodo(
  caseId: string,
  rawBody: unknown
): Promise<FolderCollabWriteResult> {
  const body = assertBody(rawBody);
  assertWhitelisted(body, TODO_KEYS);
  const common = parseCommon(body);
  const content = validateTodoContent(body.content);
  const requestedAssignee = body.assigneePersonKey === undefined
    ? undefined
    : requiredString(body.assigneePersonKey, 'assigneePersonKey', 200);
  const dueAt = validateDueAtInput(body.dueAt);
  const input: FolderCollabCreateTodoInput = {
    rootRevision: common.rootRevision,
    authorId: common.authorId,
    operationId: common.operationId,
    content,
    ...(requestedAssignee ? { assigneePersonKey: requestedAssignee } : {}),
    ...(dueAt ? { dueAt } : {})
  };

  return withTeamTodoDirectoryLock(lockKey(caseId), async () => {
    const analysis = analyzeFolderCollab(caseId, { updateCache: false });
    const resolved = analysis.resolved;
    assertCanWrite(analysis, common);
    const localAuthor = resolveLocalAuthor(resolved, common.authorId, analysis.snapshot.authors);
    const assignee = requestedAssignee || localAuthor.personKey;
    if (assignee !== localAuthor.personKey && !analysis.snapshot.authors.some((author) => author.personKey === assignee)) {
      throw new FolderCollabError('负责人必须是本案已留下有效署名的人', 400, 'ASSIGNEE_UNKNOWN');
    }
    const operations = collectOperations(analysis);
    const expected = {
      kind: 'todo' as const,
      memberUuid: localAuthor.memberUuid,
      fingerprint: todoFingerprint({
        memberUuid: localAuthor.memberUuid,
        portableCaseId: resolved.portableCaseId!,
        content: input.content,
        assignee,
        dueAt: input.dueAt ?? null,
        source: 'workbench'
      })
    };
    const reused = reuseOrConflict(operations, common.operationId, expected);
    if (reused) {
      refreshCacheAfterWrite(caseId);
      return reused;
    }

    const ready = ensureLocalAuthorReady(resolved, localAuthor);
    const tasksRoot = ensureFolderCollabDirectory(resolved, ['tasks']);
    const item: TeamTodoItem = {
      todoId: `todo_${common.operationId}`,
      content: input.content,
      recordedBy: ready.personKey,
      assignee,
      status: 'pending',
      active: true,
      createdAt: new Date().toISOString(),
      events: [],
      portableCaseId: resolved.portableCaseId!,
      ...(input.dueAt ? { dueAt: input.dueAt } : {}),
      source: 'workbench',
      operationId: common.operationId
    };
    try {
      createTeamTodoItemRecord(tasksRoot, item);
    } catch (error) {
      wrapStoreWriteError(error);
    }
    refreshCacheAfterWrite(caseId);
    return { operationId: common.operationId, id: item.todoId };
  });
}

export async function addFolderCollabTodoEvent(
  caseId: string,
  todoId: string,
  rawBody: unknown
): Promise<FolderCollabWriteResult> {
  if (typeof todoId !== 'string' || !/^todo_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(todoId)) {
    throw new FolderCollabError('待办编号无效', 400, 'INVALID_TODO_ID');
  }
  const body = assertBody(rawBody);
  assertWhitelisted(body, EVENT_KEYS);
  const common = parseCommon(body);
  if (body.requireCurrentBase !== true) {
    throw new FolderCollabError('客户端版本过旧：状态操作必须传 requireCurrentBase=true，请刷新后重试', 426, 'CURRENT_BASE_REQUIRED');
  }
  const type = body.type;
  if (type !== 'completed' && type !== 'reopened') {
    throw new FolderCollabError('事件类型只允许 completed 或 reopened', 400, 'INVALID_EVENT_TYPE');
  }
  if (!Object.prototype.hasOwnProperty.call(body, 'baseStatusEventId')) {
    throw new FolderCollabError('状态操作必须显式携带 baseStatusEventId（初始状态为 null）', 409, 'BASE_STATUS_EVENT_ID_REQUIRED');
  }
  let baseStatusEventId: string | null;
  if (body.baseStatusEventId === null) {
    baseStatusEventId = null;
  } else if (typeof body.baseStatusEventId === 'string' && body.baseStatusEventId.trim()) {
    baseStatusEventId = body.baseStatusEventId.trim();
    if (baseStatusEventId.length > 200) {
      throw new FolderCollabError('baseStatusEventId 无效', 400, 'INVALID_INPUT');
    }
  } else {
    throw new FolderCollabError('baseStatusEventId 必须是 null 或事件编号', 400, 'INVALID_INPUT');
  }
  const input: FolderCollabTodoEventInput = {
    rootRevision: common.rootRevision,
    authorId: common.authorId,
    operationId: common.operationId,
    type: type as FolderCollabTodoEventType,
    requireCurrentBase: true,
    baseStatusEventId
  };

  return withTeamTodoDirectoryLock(lockKey(caseId), async () => {
    const analysis = analyzeFolderCollab(caseId, { updateCache: false });
    const resolved = analysis.resolved;
    assertCanWrite(analysis, common);
    const localAuthor = resolveLocalAuthor(resolved, common.authorId, analysis.snapshot.authors);
    const canonicalRequestedTodoId = analysis.todoAliases[todoId] || todoId;
    const todo = analysis.snapshot.todos.find((item) => item.todoId === canonicalRequestedTodoId);
    if (!todo) {
      throw new FolderCollabError('待办不存在或创建记录损坏', 404, 'TODO_NOT_FOUND');
    }
    const canonicalTodoId = todo.todoId;
    const operations = collectOperations(analysis);
    const expected = {
      kind: 'event' as const,
      memberUuid: localAuthor.memberUuid,
      fingerprint: eventFingerprint({
        memberUuid: localAuthor.memberUuid,
        todoId: canonicalTodoId,
        type: input.type,
        baseStatusEventId: input.baseStatusEventId
      })
    };
    const reused = reuseOrConflict(operations, common.operationId, expected);
    if (reused) {
      refreshCacheAfterWrite(caseId);
      return reused;
    }
    if (todo.status === 'conflict') {
      throw new FolderCollabError('该待办存在并发状态冲突，待核对；禁止继续改状态', 409, 'TODO_CONFLICT');
    }
    const currentBase = todo.currentStatusEventId ?? null;
    if (input.baseStatusEventId !== currentBase) {
      throw new FolderCollabError('待办状态已变化，请刷新后重新确认操作', 409, 'STALE_BASE');
    }
    if (input.type === 'completed' && !(todo.status === 'pending' && todo.active)) {
      throw new FolderCollabError('仅待处理任务可以办结', 409, 'INVALID_TODO_TRANSITION');
    }
    if (input.type === 'reopened' && todo.status !== 'completed') {
      throw new FolderCollabError('仅已办结任务可以重新打开', 409, 'INVALID_TODO_TRANSITION');
    }

    const ready = ensureLocalAuthorReady(resolved, localAuthor);
    const tasksRoot = ensureFolderCollabDirectory(resolved, ['tasks']);
    const eventId = `event_${common.operationId}`;
    const event: TeamTodoEvent = {
      eventId,
      type: input.type,
      operator: ready.personKey,
      createdAt: new Date().toISOString(),
      operationId: common.operationId,
      ...(input.baseStatusEventId ? { baseStatusEventId: input.baseStatusEventId } : {})
    };
    try {
      appendTeamTodoEventRecord(tasksRoot, canonicalTodoId, event);
    } catch (error) {
      wrapStoreWriteError(error);
    }
    refreshCacheAfterWrite(caseId);
    return { operationId: common.operationId, id: eventId };
  });
}

// 保持少量内部标识可用于测试/诊断，不对外泄露共享文件绝对路径。
export { FolderCollabError, folderCollabShortUuid };
