import type { DatabaseSync } from 'node:sqlite';
import type {
  AddTeamTodoEventInput,
  CreateTeamTodoInput,
  TeamPerson,
  TeamTodoItem,
  TeamTodoOverview
} from '@litigation/shared';
import { readTeamTodoConfig } from '../../teamTodoStore.js';
import { getDb } from '../../db.js';
import { portableCase } from './cases.js';
import { getCollabSyncStatus, readRemoteCollabConfig } from './remoteConfig.js';
import { RemoteCollabError, submitRemoteOperation } from './remoteClient.js';
import { syncRemoteCollab } from './remoteTeamLogService.js';
import { stableOperationUuid } from './operationIds.js';
import { ensureCollabLocalSchema } from './localStore.js';

function configRequired() {
  const config = readRemoteCollabConfig();
  if (!config) throw new RemoteCollabError('尚未配置中央协作身份', 503, 'REMOTE_NOT_CONFIGURED');
  return config;
}

function memberUuidFor(personKey: string, members: TeamPerson[]): string {
  const member = members.find(item => item.personKey === personKey || item.memberUuid === personKey);
  return member?.memberUuid || (/^[0-9a-f-]{36}$/i.test(personKey) ? personKey : '');
}

function writableIdentity(db: DatabaseSync): { epoch: number; authzVersion: number } {
  const status = getCollabSyncStatus(db);
  if (status.degraded || status.epoch === undefined || status.authzVersion === undefined) {
    throw new RemoteCollabError('离线或尚未初始化快照，禁止团队待办写入', 503, 'COLLAB_DEGRADED');
  }
  return { epoch: status.epoch, authzVersion: status.authzVersion };
}

export async function createRemoteTeamTodo(input: CreateTeamTodoInput): Promise<TeamTodoItem> {
  const db = getDb();
  const config = configRequired();
  const { epoch, authzVersion } = writableIdentity(db);
  const local = readTeamTodoConfig();
  const assignee = input.assigneePersonKey ? memberUuidFor(input.assigneePersonKey, local.members) : config.memberUuid;
  if (!assignee) throw new RemoteCollabError('负责人尚未绑定中央成员 UUID', 400, 'MEMBER_MAPPING_REQUIRED');
  const todoId = stableOperationUuid(`${config.memberUuid}:${input.operationId}:todo`);
  const title = Array.from(input.content.trim().split(/\r?\n/, 1)[0] || '团队待办').slice(0, 200).join('');
  const body = {
    operationId: input.operationId,
    epoch,
    authzVersion,
    todoId,
    portableCaseId: input.caseId ? portableCase(input.caseId) : null,
    title,
    content: input.content,
    assigneeMemberUuid: assignee,
    source: input.source,
    ...(input.dueAt ? { dueAt: input.dueAt } : {}),
    ...(input.caseNameSnapshot ? { caseNameSnapshot: input.caseNameSnapshot } : {})
  };
  const receipt = await submitRemoteOperation(db, {
    action: 'todo.create', method: 'POST', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/todos`,
    operationId: input.operationId, epoch, body
  });
  return {
    todoId, content: input.content, recordedBy: config.memberUuid, assignee,
    status: 'pending', active: true, createdAt: receipt.committedAt, events: [],
    ...(input.caseId ? { caseId: input.caseId, portableCaseId: portableCase(input.caseId) } : {}),
    ...(input.caseNameSnapshot ? { caseNameSnapshot: input.caseNameSnapshot } : {}),
    ...(input.dueAt ? { dueAt: input.dueAt } : {}), source: input.source, operationId: input.operationId
  };
}

export async function addRemoteTeamTodoEvent(todoId: string, input: AddTeamTodoEventInput): Promise<TeamTodoItem> {
  const db = getDb();
  const config = configRequired();
  const { epoch, authzVersion } = writableIdentity(db);
  const local = readTeamTodoConfig();
  const assignee = input.assigneePersonKey ? memberUuidFor(input.assigneePersonKey, local.members) : undefined;
  if (input.assigneePersonKey && !assignee) throw new RemoteCollabError('新负责人尚未绑定中央成员 UUID', 400, 'MEMBER_MAPPING_REQUIRED');
  const current = cachedItems(db).find(item => item.todoId === todoId) as (TeamTodoItem & { statusVersion?: number }) | undefined;
  if (!current) throw new RemoteCollabError('本机没有该待办的已核验快照，请先同步', 409, 'SNAPSHOT_REQUIRED');
  if (input.type === 'accepted') {
    const currentMember = local.members.find((member) => member.memberUuid === config.memberUuid)?.personKey || config.memberUuid;
    if (current.assignee !== currentMember && current.assignee !== config.memberUuid) {
      throw new RemoteCollabError('只有当前受派人可以确认接手', 403, 'NOT_CURRENT_ASSIGNEE');
    }
    if (!current.active || current.status !== 'pending') {
      throw new RemoteCollabError('待办已办结或取消，不能确认接手', 409, 'TODO_NOT_ACTIVE');
    }
  }
  const body = {
    operationId: input.operationId,
    epoch,
    authzVersion,
    eventId: stableOperationUuid(`${config.memberUuid}:${input.operationId}:todo-event`),
    type: input.type,
    ...(input.type !== 'comment' ? {
      baseStatusEventId: input.baseStatusEventId === undefined ? undefined : input.baseStatusEventId,
      expectedStatusVersion: input.expectedStatusVersion ?? Number(current.statusVersion || 0)
    } : {}),
    ...(input.type === 'comment' ? { comment: input.content } : {}),
    ...(assignee !== undefined ? { assigneeMemberUuid: assignee } : {})
  };
  const receipt = await submitRemoteOperation(db, {
    action: 'todo.event', targetId: todoId, method: 'POST',
    path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/todos/${encodeURIComponent(todoId)}/events`,
    operationId: input.operationId, epoch, body
  });
  await syncRemoteCollab(db).catch(() => undefined);
  const updated = cachedItems(db).find(item => item.todoId === todoId);
  return updated || {
    todoId, content: '', recordedBy: config.memberUuid, assignee: assignee || config.memberUuid,
    status: input.type === 'completed' ? 'completed' : input.type === 'cancelled' ? 'cancelled' : 'pending',
    active: input.type === 'accepted' || input.type === 'reopened' || input.type === 'comment' || input.type === 'reassigned',
    createdAt: receipt.committedAt, events: [], source: input.type === 'comment' ? 'workbench' : 'workbench', operationId: input.operationId
  };
}

function cachedItems(db: DatabaseSync): TeamTodoItem[] {
  const config = configRequired();
  ensureCollabLocalSchema(db);
  const status = getCollabSyncStatus(db);
  if (!status.configured || status.epoch === undefined || status.authzVersion === undefined) return [];
  if (status.stale) return [];
  const rows = db.prepare(`SELECT payload_json FROM remote_todo_cache
    WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=? ORDER BY todo_id`)
    .all(config.workspaceId, config.memberUuid, status.epoch, status.authzVersion) as Array<{ payload_json: string }>;
  const local = readTeamTodoConfig();
  const personKey = (id: unknown) => {
    const text = String(id || '');
    return local.members.find(member => member.memberUuid === text)?.personKey || text;
  };
  return rows.map(row => {
    const item = JSON.parse(row.payload_json) as TeamTodoItem & {
      creatorMemberUuid?: string;
      assigneeMemberUuid?: string | null;
      history?: Array<{
        eventId: string; action: string; operationId: string; actorMemberUuid: string; committedAt: string;
        payload: { comment?: string | null; baseStatusEventId?: string | null; assigneeMemberUuid?: string | null };
      }>;
    };
    const historyEvents = (item.history || []).filter(event => event.action !== 'created').map(event => ({
      eventId: event.eventId,
      type: event.action as TeamTodoItem['events'][number]['type'],
      operator: personKey(event.actorMemberUuid),
      ...(event.payload.comment ? { content: event.payload.comment } : {}),
      createdAt: event.committedAt,
      operationId: event.operationId,
      ...(event.payload.baseStatusEventId ? { baseStatusEventId: event.payload.baseStatusEventId } : {}),
      ...(event.payload.assigneeMemberUuid ? { assigneePersonKey: personKey(event.payload.assigneeMemberUuid) } : {})
    }));
    const events = historyEvents.length ? historyEvents : (item.events || []).map(event => ({
      ...event,
      operator: personKey(event.operator),
      ...(event.assigneePersonKey ? { assigneePersonKey: personKey(event.assigneePersonKey) } : {})
    }));
    return {
      ...item,
      todoId: String(item.todoId),
      recordedBy: personKey(item.creatorMemberUuid || item.recordedBy),
      assignee: personKey(item.assigneeMemberUuid || item.assignee),
      active: item.status === 'pending',
      source: item.source || 'workbench',
      operationId: item.operationId || item.history?.[0]?.operationId || item.todoId,
      events
    };
  });
}

export async function getRemoteTeamTodoOverview(): Promise<TeamTodoOverview> {
  const db = getDb();
  const config = configRequired();
  const items = cachedItems(db);
  const local = readTeamTodoConfig();
  const ids = new Set(items.flatMap(item => [item.recordedBy, item.assignee]));
  const members = local.members
    .filter(member => !member.excluded)
    .map(({ excluded: _excluded, ...member }) => member);
  for (const id of ids) {
    if (!members.some(member => member.personKey === id || member.memberUuid === id)) {
      members.push({ personKey: id, memberUuid: id, name: id, workLogFolder: '', available: false });
    }
  }
  const current = members.find(member => member.memberUuid === config.memberUuid);
  const status = getCollabSyncStatus(db);
  return {
    configured: status.configured,
    members,
    activeItems: items.filter(item => item.active && item.status === 'pending'),
    historyItems: items.filter(item => !item.active || item.status !== 'pending'),
    issues: status.message ? [{ code: 'remote_degraded', message: status.message }] : [],
    todoRoot: '',
    workLogRoot: '',
    ...(current ? { currentOperator: current } : {})
  };
}

export async function syncRemoteTeamTodos(): Promise<TeamTodoOverview> {
  await syncRemoteCollab(getDb());
  return getRemoteTeamTodoOverview();
}
