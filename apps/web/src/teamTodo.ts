import type {
  AddTeamTodoEventInput,
  TeamPerson,
  TeamTodoEvent,
  TeamTodoItem,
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
  TeamTodoOverview,
  TeamTodoStatus
} from '@litigation/shared';

export type TeamTodoDisplayStatus = 'active' | 'completed' | 'reopened' | 'cancelled' | 'conflict' | 'unknown';

export interface TeamTodoColumn {
  personKey: string;
  name: string;
  items: TeamTodoItem[];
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

export function teamTodoMemberName(members: TeamPerson[], personKey?: string | null): string {
  if (!personKey) return '未指定';
  return members.find((item) => item.personKey === personKey)?.name || personKey;
}

export function getTeamTodoUpdatedAt(item: TeamTodoItem): string {
  return item.events.reduce((latest, event) => event.createdAt > latest ? event.createdAt : latest, item.createdAt);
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

export function hasTeamTodoConflict(item: TeamTodoItem, localConflictIds?: ReadonlySet<string>): boolean {
  return item.status === 'conflict' || Boolean(localConflictIds?.has(item.todoId));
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
  return item.source === 'wechat' ? '微信' : item.source === 'workbench' ? '工作台' : item.source;
}

export function isTeamTodoCurrent(item: TeamTodoItem, localConflictIds?: ReadonlySet<string>): boolean {
  if (item.status === 'completed' || item.status === 'cancelled') return false;
  if (item.status === 'conflict') return true;
  return item.active || Boolean(localConflictIds?.has(item.todoId) && item.status === 'pending');
}

function compareActiveTodo(a: TeamTodoItem, b: TeamTodoItem): number {
  const aDue = a.dueAt || '9999-12-31';
  const bDue = b.dueAt || '9999-12-31';
  return aDue.localeCompare(bDue) || a.createdAt.localeCompare(b.createdAt) || a.todoId.localeCompare(b.todoId);
}

/** 保留成员目录顺序，并为已不在目录中的负责人补栏，避免待办消失。 */
export function groupTeamTodosByAssignee(
  items: TeamTodoItem[],
  members: TeamPerson[],
  localConflictIds?: ReadonlySet<string>
): TeamTodoColumn[] {
  const columns = new Map<string, TeamTodoColumn>();
  for (const member of members) {
    if (!member.personKey || columns.has(member.personKey)) continue;
    columns.set(member.personKey, {
      personKey: member.personKey,
      name: teamTodoMemberName(members, member.personKey),
      items: []
    });
  }
  for (const item of items) {
    if (!isTeamTodoCurrent(item, localConflictIds)) continue;
    const key = item.assignee || '';
    if (!columns.has(key)) columns.set(key, { personKey: key, name: teamTodoMemberName(members, key), items: [] });
    columns.get(key)?.items.push(item);
  }
  return [...columns.values()].map((column) => ({ ...column, items: [...column.items].sort(compareActiveTodo) }));
}

function newestTodo(a: TeamTodoItem, b: TeamTodoItem): TeamTodoItem {
  return getTeamTodoUpdatedAt(a) >= getTeamTodoUpdatedAt(b) ? a : b;
}

/** 历史页汇总当前与历史数据；同一事项只保留最新快照。 */
export function collectTeamTodoHistory(overview: TeamTodoOverview): TeamTodoItem[] {
  const byId = new Map<string, TeamTodoItem>();
  for (const item of [...overview.historyItems, ...overview.activeItems]) {
    const previous = byId.get(item.todoId);
    byId.set(item.todoId, previous ? newestTodo(previous, item) : item);
  }
  return [...byId.values()].sort((a, b) =>
    getTeamTodoUpdatedAt(b).localeCompare(getTeamTodoUpdatedAt(a)) || a.todoId.localeCompare(b.todoId)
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
    .sort((a, b) => getTeamTodoUpdatedAt(b).localeCompare(getTeamTodoUpdatedAt(a)));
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

export type TeamTodoEventDraft = Pick<AddTeamTodoEventInput, 'type'> & Partial<Omit<AddTeamTodoEventInput, 'type' | 'operatorPersonKey' | 'operationId'>>;

export function getTeamTodoEventLabel(event: TeamTodoEvent): string {
  const labels: Record<string, string> = {
    comment: '回复',
    completed: '完成待办',
    reopened: '恢复到当前待办',
    cancelled: '取消待办',
    reassigned: '改派负责人'
  };
  return labels[event.type] || event.type || '状态记录';
}
