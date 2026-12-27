import { WECHAT_UNBOUND_PERSON_KEY, WECHAT_UNBOUND_PERSON_NAME } from '@litigation/shared';
import type {
  AddTeamTodoEventInput,
  CreateTeamTodoInput,
  TeamPerson,
  TeamTodoConfig,
  TeamTodoEvent,
  TeamTodoItem,
  TeamTodoMemberFolderCandidate,
  TeamTodoOverview
} from '@litigation/shared';

export type {
  AddTeamTodoEventInput,
  CreateTeamTodoInput,
  TeamPerson,
  TeamTodoConfig,
  TeamTodoConfigPatch,
  TeamTodoEvent,
  TeamTodoEventType,
  TeamTodoItem,
  TeamTodoMemberFolderCandidate,
  TeamTodoOverview,
  TeamTodoStatus
} from '@litigation/shared';

export type TeamTodoDisplayStatus = 'active' | 'completed' | 'reopened' | 'cancelled' | 'conflict' | 'unknown';

export const TEAM_TODO_CONTENT_MAX_LENGTH = 4000;

export interface TeamTodoColumn {
  /** 写请求仍使用服务端 TeamPerson.personKey。 */
  personKey: string;
  /** 展示与拖拽键优先使用跨设备稳定 memberUuid，绝不用显示名合列。 */
  memberUuid?: string;
  name: string;
  items: TeamTodoItem[];
}

export function teamTodoColumnKey(column: Pick<TeamTodoColumn, 'personKey' | 'memberUuid'>): string {
  return column.memberUuid?.trim() || column.personKey;
}

export interface TeamTodoHistoryFilters {
  query?: string;
  personKey?: string;
  status?: 'all' | TeamTodoDisplayStatus;
}

export interface TeamTodoOperationRef {
  formSession: number;
  operationId: string;
}

export interface TeamTodoCreateRequestRef {
  formSession: number;
  request: CreateTeamTodoInput;
}

export interface TeamScheduleErrorChannels {
  readError: string;
  operationError: string;
}

/** 后台读取只清理读取错误；其余字段（操作错误、failedEvents）原样保留。 */
export function beginTeamScheduleBackgroundRead<T extends TeamScheduleErrorChannels>(state: T): T {
  return { ...state, readError: '' };
}

export const TEAM_TODO_SETTINGS_CHANGED_EVENT = 'litigation:team-todo-settings-changed';

export function subscribeTeamTodoSettingsChanged(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(TEAM_TODO_SETTINGS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(TEAM_TODO_SETTINGS_CHANGED_EVENT, handler);
}

export function teamTodoMemberName(members: TeamPerson[], personKey?: string | null): string {
  if (!personKey) return '未指定';
  if (personKey === WECHAT_UNBOUND_PERSON_KEY) return WECHAT_UNBOUND_PERSON_NAME;
  const idMatches = members.filter((item) => item.personKey === personKey || item.memberUuid === personKey);
  if (idMatches.length === 1) return idMatches[0].name;
  if (idMatches.length > 1) return `${personKey}（同名待核对）`;
  // 旧别名/姓名只在唯一精确命中时归人；共享别名显示待核对，不取首个成员。
  const aliasMatches = members.filter((item) => item.aliases?.includes(personKey) || item.name === personKey);
  if (aliasMatches.length === 1) return aliasMatches[0].name;
  if (aliasMatches.length > 1) return `${personKey}（同名待核对）`;
  return personKey;
}

function compareInstants(left: string, right: string): number {
  const leftEpoch = Date.parse(left);
  const rightEpoch = Date.parse(right);
  if (Number.isFinite(leftEpoch) && Number.isFinite(rightEpoch) && leftEpoch !== rightEpoch) return leftEpoch - rightEpoch;
  return left.localeCompare(right);
}

export function getTeamTodoUpdatedAt(item: TeamTodoItem): string {
  return item.events.reduce((latest, event) => compareInstants(event.createdAt, latest) > 0 ? event.createdAt : latest, item.createdAt);
}

/** 并发 base 链包含所有非 comment 事件，尤其不能漏掉 reassigned。 */
export function getLatestTeamTodoStatusEvent(item: TeamTodoItem): TeamTodoEvent | null {
  for (let index = item.events.length - 1; index >= 0; index -= 1) {
    const event = item.events[index];
    if (event.type !== 'comment') return event;
  }
  return null;
}

/** 展示“已恢复”等生命周期状态时，只认真正改变完成状态的事件。 */
export function getLatestTeamTodoLifecycleEvent(item: TeamTodoItem): TeamTodoEvent | null {
  for (let index = item.events.length - 1; index >= 0; index -= 1) {
    const event = item.events[index];
    if (event.type === 'completed' || event.type === 'reopened' || event.type === 'cancelled') return event;
  }
  return null;
}

export function getTeamTodoBaseStatusEventId(item: TeamTodoItem): string | undefined {
  return getLatestTeamTodoStatusEvent(item)?.eventId;
}

/** 接手只推进状态版本；旧端没有 statusVersion 时按非评论事件数回退显示。 */
export function getTeamTodoStatusVersion(item: TeamTodoItem): number {
  if (typeof item.statusVersion === 'number' && Number.isFinite(item.statusVersion)) return item.statusVersion;
  return item.events.filter((event) => event.type !== 'comment').length;
}

export type TeamTodoTakeoverState = 'none' | 'unassigned' | 'pending' | 'accepted';

export function getTeamTodoTakeoverState(item: TeamTodoItem): TeamTodoTakeoverState {
  if (!item.active || item.status !== 'pending') return 'none';
  if (!item.assignee || item.assignee === 'unassigned') return 'unassigned';
  const latest = getLatestTeamTodoStatusEvent(item);
  return latest?.type === 'accepted' ? 'accepted' : 'pending';
}

export function canAcceptTeamTodo(
  item: TeamTodoItem,
  operatorPersonKey: string,
  localConflictIds?: ReadonlySet<string>
): boolean {
  return Boolean(operatorPersonKey)
    && item.active
    && item.status === 'pending'
    && item.assignee === operatorPersonKey
    && getTeamTodoTakeoverState(item) === 'pending'
    && !hasTeamTodoConflict(item, localConflictIds);
}

export function hasTeamTodoConflict(item: TeamTodoItem, localConflictIds?: ReadonlySet<string>): boolean {
  return item.status === 'conflict' || Boolean(localConflictIds?.has(item.todoId));
}

export const ACTING_COMPLETE_CONFIRM_MESSAGE = '你不是当前负责人，将代为办结该任务。';

/** 非当前负责人代为办结前必须二次轻确认；负责人本人直接办结。 */
export function isActingForOtherAssignee(item: TeamTodoItem, operatorPersonKey: string): boolean {
  return Boolean(operatorPersonKey)
    && item.active
    && item.status === 'pending'
    && item.assignee !== operatorPersonKey;
}

export function getTeamTodoCompleteActionLabel(item: TeamTodoItem, operatorPersonKey: string): string {
  return isActingForOtherAssignee(item, operatorPersonKey) ? '代为办结' : '完成待办';
}

/** 排期卡与详情共用的接手/核对徽标文案。 */
export function getTeamTodoTakeoverBadgeLabel(
  item: TeamTodoItem,
  localConflictIds?: ReadonlySet<string>
): string {
  if (hasTeamTodoConflict(item, localConflictIds)) return '待核对';
  const takeover = getTeamTodoTakeoverState(item);
  if (takeover === 'accepted') return '已接手';
  if (takeover === 'pending') return '待接手';
  if (takeover === 'unassigned') return '待分配';
  return getTeamTodoStatusLabel(item, localConflictIds);
}

export function getTeamTodoDisplayStatus(
  item: TeamTodoItem,
  localConflictIds?: ReadonlySet<string>
): TeamTodoDisplayStatus {
  if (hasTeamTodoConflict(item, localConflictIds)) return 'conflict';
  if (item.status === 'completed' || item.status === 'cancelled') return item.status;
  if (item.active && getLatestTeamTodoLifecycleEvent(item)?.type === 'reopened') return 'reopened';
  if (item.active && item.status === 'pending') return 'active';
  if (item.status === 'pending') return 'active';
  return 'unknown';
}

export function getTeamTodoStatusLabel(
  item: TeamTodoItem,
  localConflictIds?: ReadonlySet<string>
): string {
  const labels: Record<TeamTodoDisplayStatus, string> = {
    active: '进行中',
    completed: '已完成',
    reopened: '已恢复',
    cancelled: '已取消',
    conflict: '状态待核对',
    unknown: '状态待核对'
  };
  return labels[getTeamTodoDisplayStatus(item, localConflictIds)];
}

export function getTeamTodoSourceLabel(item: TeamTodoItem): string {
  return item.source === 'wechat' ? '微信' : item.source === 'workbench' ? '派活' : item.source;
}

export function isTeamTodoCurrent(item: TeamTodoItem, localConflictIds?: ReadonlySet<string>): boolean {
  // conflict 永远只留在历史；本地 409 与服务端 conflict 的当前栏行为必须一致。
  if (hasTeamTodoConflict(item, localConflictIds)) return false;
  if (item.status === 'completed' || item.status === 'cancelled') return false;
  return item.active;
}

function compareActiveTodo(a: TeamTodoItem, b: TeamTodoItem): number {
  if (a.dueAt && b.dueAt) {
    const dueOrder = compareInstants(a.dueAt, b.dueAt);
    if (dueOrder) return dueOrder;
  } else if (a.dueAt) return -1;
  else if (b.dueAt) return 1;
  return compareInstants(a.createdAt, b.createdAt) || a.todoId.localeCompare(b.todoId);
}

/** 保留成员目录顺序；同名但 personKey/memberUuid 不同的成员永远分列。 */
export function groupTeamTodosByAssignee(
  items: TeamTodoItem[],
  members: TeamPerson[],
  localConflictIds?: ReadonlySet<string>
): TeamTodoColumn[] {
  const columns = new Map<string, TeamTodoColumn>();
  for (const member of members) {
    const columnKey = member.memberUuid?.trim() || member.personKey;
    if (!columnKey || columns.has(columnKey)) continue;
    columns.set(columnKey, {
      personKey: member.personKey,
      ...(member.memberUuid ? { memberUuid: member.memberUuid } : {}),
      name: member.name,
      items: []
    });
  }
  for (const item of items) {
    if (!isTeamTodoCurrent(item, localConflictIds)) continue;
    const key = item.assignee || '';
    const idMatches = members.filter((candidate) => candidate.personKey === key || candidate.memberUuid === key);
    const aliasMatches = idMatches.length === 0
      ? members.filter((candidate) => candidate.aliases?.includes(key))
      : [];
    const member = idMatches.length === 1 ? idMatches[0] : aliasMatches.length === 1 ? aliasMatches[0] : undefined;
    const columnKey = member ? member.memberUuid?.trim() || member.personKey : key;
    if (!columns.has(columnKey)) {
      columns.set(columnKey, { personKey: key, name: teamTodoMemberName(members, key), items: [] });
    }
    columns.get(columnKey)?.items.push(item);
  }
  return [...columns.values()].map((column) => ({ ...column, items: [...column.items].sort(compareActiveTodo) }));
}

function newestTodo(a: TeamTodoItem, b: TeamTodoItem): TeamTodoItem {
  return compareInstants(getTeamTodoUpdatedAt(a), getTeamTodoUpdatedAt(b)) >= 0 ? a : b;
}

/** 历史页汇总当前与历史数据；同一事项只保留最新快照。 */
export function collectTeamTodoHistory(overview: TeamTodoOverview): TeamTodoItem[] {
  const byId = new Map<string, TeamTodoItem>();
  for (const item of [...overview.historyItems, ...overview.activeItems]) {
    const previous = byId.get(item.todoId);
    byId.set(item.todoId, previous ? newestTodo(previous, item) : item);
  }
  return [...byId.values()].sort((a, b) =>
    compareInstants(getTeamTodoUpdatedAt(b), getTeamTodoUpdatedAt(a)) || a.todoId.localeCompare(b.todoId)
  );
}

export function filterTeamTodoHistory(
  items: TeamTodoItem[],
  filters: TeamTodoHistoryFilters,
  members: TeamPerson[] = [],
  localConflictIds?: ReadonlySet<string>
): TeamTodoItem[] {
  const query = filters.query?.trim().toLocaleLowerCase('zh-CN') || '';
  const personKey = filters.personKey || '';
  const status = filters.status || 'all';
  return items.filter((item) => {
    if (personKey && item.assignee !== personKey && item.recordedBy !== personKey) return false;
    if (status !== 'all' && getTeamTodoDisplayStatus(item, localConflictIds) !== status) return false;
    if (!query) return true;
    const haystack = [
      item.content,
      item.assignee,
      item.recordedBy,
      teamTodoMemberName(members, item.assignee),
      teamTodoMemberName(members, item.recordedBy),
      item.caseNameSnapshot,
      item.caseId,
      getTeamTodoSourceLabel(item),
      getTeamTodoStatusLabel(item, localConflictIds)
    ].filter(Boolean).join('\n').toLocaleLowerCase('zh-CN');
    return haystack.includes(query);
  });
}

/** 只有收到服务端更新快照才调整当前栏；completed/cancelled 离开，reopened 回到当前栏。 */
export function applyTeamTodoMutation(overview: TeamTodoOverview, updated: TeamTodoItem): TeamTodoOverview {
  const activeItems = overview.activeItems.filter((item) => item.todoId !== updated.todoId);
  if (isTeamTodoCurrent(updated)) activeItems.push(updated);
  activeItems.sort(compareActiveTodo);
  const historyItems = [updated, ...overview.historyItems.filter((item) => item.todoId !== updated.todoId)]
    .sort((a, b) => compareInstants(getTeamTodoUpdatedAt(b), getTeamTodoUpdatedAt(a)));
  return { ...overview, activeItems, historyItems };
}

/** 同一表单会话复用 operationId；重新打开表单时由新的 formSession 生成新值。 */
export function reuseTeamTodoOperation(
  current: TeamTodoOperationRef | null,
  formSession: number,
  generate: () => string
): TeamTodoOperationRef {
  if (current?.formSession === formSession && current.operationId.trim()) return current;
  return { formSession, operationId: generate() };
}

/** 创建失败重试不得读取已编辑的新表单内容；同一表单会话始终复用完整请求。 */
export function reuseTeamTodoCreateRequest(
  current: TeamTodoCreateRequestRef | null,
  formSession: number,
  create: () => CreateTeamTodoInput
): TeamTodoCreateRequestRef {
  if (current?.formSession === formSession) return current;
  return { formSession, request: create() };
}

/** 同一动作失败重试复用 operationId；成功后清除，下一次主动操作会生成新值。 */
export function reuseTeamTodoEventOperation(
  operations: Record<string, string>,
  key: string,
  generate: () => string
): { operationId: string; operations: Record<string, string> } {
  const existing = operations[key]?.trim();
  if (existing) return { operationId: existing, operations };
  const operationId = generate();
  return { operationId, operations: { ...operations, [key]: operationId } };
}

export function hasTeamTodoDirectoryDegradation(overview: TeamTodoOverview): boolean {
  return overview.issues.some((issue) => [
    'worklog_root_unavailable', 'todo_root_unavailable', 'items_unavailable', 'events_unavailable'
  ].includes(issue.code));
}

export type TeamTodoEventDraft = Pick<AddTeamTodoEventInput, 'type'> & Partial<Omit<AddTeamTodoEventInput, 'type' | 'operatorPersonKey' | 'operationId'>>;

/** 排期与待办面板共用同一事件请求契约，避免初始 base 被省略或误用当前最新值。 */
export function buildTeamTodoEventRequest(
  todo: TeamTodoItem,
  input: TeamTodoEventDraft,
  operatorPersonKey: string,
  operationId: string
): AddTeamTodoEventInput {
  const request: AddTeamTodoEventInput = {
    type: input.type,
    operatorPersonKey,
    operationId,
    content: input.content,
    assigneePersonKey: input.assigneePersonKey
  };
  if (input.type !== 'comment') {
    request.requireCurrentBase = true;
    request.baseStatusEventId = input.baseStatusEventId === undefined
      ? getTeamTodoBaseStatusEventId(todo) ?? null
      : input.baseStatusEventId;
    request.expectedStatusVersion = input.expectedStatusVersion ?? getTeamTodoStatusVersion(todo);
  }
  return request;
}

/** currentOperator 必须同时由服务端明确指定，且仍存在于可用成员目录中。 */
export function getAvailableTeamTodoOperator(overview: TeamTodoOverview | null): string {
  const current = overview?.currentOperator;
  if (!current?.available || !current.personKey) return '';
  return overview?.members.some((member) => member.personKey === current.personKey && member.available)
    ? current.personKey
    : '';
}

export function hasTeamTodoOverviewConflict(
  overview: TeamTodoOverview,
  localConflictIds?: ReadonlySet<string>
): boolean {
  return Boolean(localConflictIds?.size)
    || [...overview.activeItems, ...overview.historyItems].some((item) => item.status === 'conflict');
}

export function canCreateTeamTodo(
  overview: TeamTodoOverview,
  operatorPersonKey: string,
  localConflictIds?: ReadonlySet<string>
): boolean {
  return overview.configured
    && Boolean(operatorPersonKey)
    && !hasTeamTodoDirectoryDegradation(overview)
    && !hasTeamTodoOverviewConflict(overview, localConflictIds);
}

/** 任一未决冲突或目录 degraded 均整体锁写；回复也不能绕过权威状态核对。 */
export function canWriteTeamTodoEvent(
  overview: TeamTodoOverview,
  todo: TeamTodoItem,
  operatorPersonKey: string,
  localConflictIds?: ReadonlySet<string>
): boolean {
  return canCreateTeamTodo(overview, operatorPersonKey, localConflictIds)
    && !hasTeamTodoConflict(todo, localConflictIds);
}

export interface TeamWorkLogRootSelection {
  workLogRoot: string;
  memberFolders: string[];
  currentOperatorPersonKey: string;
  excludedMemberFolders?: string[];
}

/** 设置页勾选「作为团队成员」：纳入时从排除名单移除，取消勾选时加入排除名单（NFC 去重）。 */
export function setTeamTodoMemberFolderIncluded(
  excludedFolders: string[],
  folderName: string,
  included: boolean
): string[] {
  const name = folderName.trim().normalize('NFC');
  if (!name) return [...(excludedFolders || [])];
  const next = (excludedFolders || []).map((item) => item.normalize('NFC'));
  if (included) return next.filter((item) => item !== name);
  return next.includes(name) ? next : [...next, name];
}

/** 仅用于设置页非阻塞提示：两个配置目录去掉末尾分隔符后相同。 */
export function sameTeamTodoRootPath(left: string | undefined, right: string | undefined): boolean {
  const normalize = (value: string | undefined) => (value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const leftPath = normalize(left);
  const rightPath = normalize(right);
  return Boolean(leftPath && rightPath && leftPath === rightPath);
}

export function teamTodoCandidateFolders(config: TeamTodoConfig | null | undefined): TeamTodoMemberFolderCandidate[] {
  if (!config?.memberFolderCandidates) return [];
  const excluded = new Set((config.excludedMemberFolders || []).map((name) => name.normalize('NFC')));
  return config.memberFolderCandidates.map((candidate) => ({
    ...candidate,
    excluded: excluded.has(candidate.name.normalize('NFC')) || candidate.excluded
  }));
}

/** 更换根目录会解除独立目录映射并清空排除名单；确认框逐项列出对象，取消返回原对象引用。 */
export function resolveTeamWorkLogRootSelection(
  current: TeamWorkLogRootSelection,
  nextRoot: string,
  confirm: (message: string) => boolean
): TeamWorkLogRootSelection {
  if (nextRoot === current.workLogRoot) return current;
  const excluded = current.excludedMemberFolders || [];
  if (current.memberFolders.length > 0 || excluded.length > 0) {
    const message = [
      ...(current.memberFolders.length > 0
        ? ['更换工作日志根目录将解除以下独立成员目录映射：', ...current.memberFolders.map((folder) => `· ${folder}`)]
        : []),
      ...(excluded.length > 0
        ? ['更换工作日志根目录将清空以下已排除的成员文件夹：', ...excluded.map((folder) => `· ${folder}`)]
        : []),
      '只解除本机映射，不删除任何文件。确认继续更换根目录吗？'
    ].join('\n');
    if (!confirm(message)) return current;
  }
  return { workLogRoot: nextRoot, memberFolders: [], currentOperatorPersonKey: '', excludedMemberFolders: [] };
}

/** 创建和事件写入都会推进代际，使此前启动的轮询/刷新无法再覆盖 mutation 快照。 */
export function createTeamTodoOverviewGuard() {
  let generation = 0;
  return {
    beginRead(): number {
      generation += 1;
      return generation;
    },
    invalidateReads(): void {
      generation += 1;
    },
    isCurrent(token: number): boolean {
      return token === generation;
    }
  };
}

/** 缓存完整原事件请求；网络重试不能重新读取新 base，也不能把原动作换成“完成”。 */
export function reuseTeamTodoEventRequest(
  requests: Record<string, AddTeamTodoEventInput>,
  key: string,
  create: () => AddTeamTodoEventInput
): { request: AddTeamTodoEventInput; requests: Record<string, AddTeamTodoEventInput> } {
  const existing = requests[key];
  if (existing) return { request: existing, requests };
  const request = create();
  return { request, requests: { ...requests, [key]: request } };
}

export function getTeamTodoEventActionText(eventType: string): string {
  switch (eventType) {
    case 'reassigned': return '改派';
    case 'accepted': return '接手';
    case 'completed': return '办结';
    case 'comment': return '回复';
    case 'reopened': return '恢复';
    default: return '操作';
  }
}

export function getTeamTodoEventLabel(event: TeamTodoEvent): string {
  const labels: Record<string, string> = {
    comment: '回复',
    accepted: '确认接手',
    completed: '完成待办',
    reopened: '恢复到当前待办',
    cancelled: '取消待办',
    reassigned: '改派负责人'
  };
  return labels[event.type] || event.type || '状态记录';
}
