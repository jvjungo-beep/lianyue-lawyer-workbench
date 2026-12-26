import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AppError } from './errors.js';
import { assertWriteRole, requireCase, requireResourceAction, requireTodoWrite } from './permissions.js';
import type { WriteContext } from './writer.js';

export type TodoEventType = 'created' | 'accepted' | 'completed' | 'reopened' | 'comment' | 'cancelled' | 'reassigned';

export interface TodoRow {
  todo_id: string;
  portable_case_id: string | null;
  title: string;
  content: string;
  creator_member_uuid: string;
  assignee_member_uuid: string | null;
  status: 'pending' | 'completed' | 'cancelled';
  status_version: string;
  current_status_event_id: string | null;
  last_event_id: string;
  source_daily_item_id: string | null;
  due_at: Date | null;
  source: 'workbench' | 'wechat';
  case_name_snapshot: string | null;
  last_seq: string;
  created_at: Date;
  updated_at: Date;
}

export interface TodoCreateInput {
  todoId: string;
  portableCaseId: string | null;
  title: string;
  content: string;
  assigneeMemberUuid: string | null;
  aliases?: string[];
  sourceDailyItemId?: string | null;
  dueAt?: string;
  source?: 'workbench' | 'wechat';
  caseNameSnapshot?: string;
}

export function todoPayload(row: TodoRow): Record<string, unknown> {
  return {
    todoId: row.todo_id,
    portableCaseId: row.portable_case_id,
    title: row.title,
    content: row.content,
    creatorMemberUuid: row.creator_member_uuid,
    assigneeMemberUuid: row.assignee_member_uuid,
    status: row.status,
    statusVersion: Number(row.status_version),
    currentStatusEventId: row.current_status_event_id,
    lastEventId: row.last_event_id,
    sourceDailyItemId: row.source_daily_item_id,
    dueAt: row.due_at?.toISOString() ?? null,
    source: row.source,
    caseNameSnapshot: row.case_name_snapshot,
    lastSeq: Number(row.last_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function lockTodos(client: PoolClient, workspaceId: string, ids: string[]): Promise<void> {
  const sorted = [...new Set(ids)].sort();
  if (!sorted.length) return;
  await client.query(`
    SELECT todo_id FROM team_todos WHERE workspace_id = $1 AND todo_id = ANY($2::text[])
    ORDER BY todo_id FOR UPDATE
  `, [workspaceId, sorted]);
}

async function requireActiveAssignee(context: WriteContext, memberUuid: string | null): Promise<void> {
  if (memberUuid === null) return;
  const result = await context.client.query(`
    SELECT 1 FROM members WHERE workspace_id = $1 AND member_uuid = $2 AND status = 'active'
  `, [context.auth.workspaceId, memberUuid]);
  if (result.rowCount !== 1) throw new AppError(400, 'VALIDATION_ERROR', 'Assignee must be an active workspace member.');
}

export async function createTodo(context: WriteContext, input: TodoCreateInput): Promise<Record<string, unknown>> {
  assertWriteRole(context.auth);
  if (input.portableCaseId !== null) await requireCase(context.client, context.auth, input.portableCaseId, 'append');
  else await requireResourceAction(context.client, context.auth, 'append', {
    portableCaseId: null, objectType: 'todo', objectId: input.todoId
  });
  await requireActiveAssignee(context, input.assigneeMemberUuid);
  const duplicate = await context.client.query(
    'SELECT 1 FROM team_todos WHERE workspace_id = $1 AND todo_id = $2',
    [context.auth.workspaceId, input.todoId]
  );
  if (duplicate.rowCount) throw new AppError(409, 'ALREADY_EXISTS', 'The stable todoId already exists.');
  const eventId = randomUUID();
  const basePayload = {
    todoId: input.todoId,
    portableCaseId: input.portableCaseId,
    title: input.title,
    content: input.content,
    creatorMemberUuid: context.auth.memberUuid,
    assigneeMemberUuid: input.assigneeMemberUuid,
    status: 'pending',
    statusVersion: 0,
    currentStatusEventId: null,
    lastEventId: eventId,
    sourceDailyItemId: input.sourceDailyItemId ?? null,
    dueAt: input.dueAt ?? null,
    source: input.source ?? 'workbench',
    caseNameSnapshot: input.caseNameSnapshot ?? null,
    operationId: context.operationId,
    eventType: 'created'
  };
  const collabEvent = await context.emit({
    objectType: 'team_todo', objectId: input.todoId,
    previousRevision: null, newRevision: 0, action: 'created', payload: basePayload
  });
  await context.client.query(`
    INSERT INTO team_todos(
      workspace_id, todo_id, portable_case_id, title, content, creator_member_uuid,
      assignee_member_uuid, status, status_version, current_status_event_id,
      last_event_id, source_daily_item_id, due_at, source, case_name_snapshot, last_seq
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',0,NULL,$8,$9,$10,$11,$12,$13)
  `, [
    context.auth.workspaceId, input.todoId, input.portableCaseId, input.title, input.content,
    context.auth.memberUuid, input.assigneeMemberUuid, eventId, input.sourceDailyItemId ?? null,
    input.dueAt ?? null, input.source ?? 'workbench', input.caseNameSnapshot ?? null, collabEvent.seq
  ]);
  await context.client.query(`
    INSERT INTO team_todo_events(
      workspace_id, todo_id, event_id, collab_event_id, event_type,
      parent_status_event_id, status_version_before, status_version_after,
      assignee_member_uuid, actor_member_uuid
    ) VALUES ($1,$2,$3,$4,'created',NULL,0,0,$5,$6)
  `, [context.auth.workspaceId, input.todoId, eventId, collabEvent.eventId, input.assigneeMemberUuid, context.auth.memberUuid]);
  for (const alias of [...new Set(input.aliases ?? [])].sort()) {
    await context.client.query(`
      INSERT INTO team_todo_aliases(workspace_id, alias, todo_id) VALUES ($1,$2,$3)
    `, [context.auth.workspaceId, alias, input.todoId]);
  }
  return { ...basePayload, lastSeq: collabEvent.seq };
}

export interface TodoEventInput {
  eventId: string;
  type: Exclude<TodoEventType, 'created'>;
  baseStatusEventId?: string | null;
  expectedStatusVersion?: number;
  comment?: string | null;
  assigneeMemberUuid?: string | null;
}

export async function appendTodoEvent(context: WriteContext, todoId: string, input: TodoEventInput): Promise<Record<string, unknown>> {
  const result = await context.client.query<TodoRow>(
    'SELECT * FROM team_todos WHERE workspace_id = $1 AND todo_id = $2',
    [context.auth.workspaceId, todoId]
  );
  const current = result.rows[0];
  if (!current) throw new AppError(404, 'NOT_FOUND', 'Todo not found in the authorized scope.');
  await requireTodoWrite(context.client, context.auth, current, input.type === 'reassigned' ? 'assign' : 'append');
  const duplicate = await context.client.query(`
    SELECT 1 FROM team_todo_events WHERE workspace_id = $1 AND todo_id = $2 AND event_id = $3
  `, [context.auth.workspaceId, todoId, input.eventId]);
  if (duplicate.rowCount) throw new AppError(409, 'ALREADY_EXISTS', 'The todo eventId already exists.');
  const currentStatusVersion = Number(current.status_version);
  const isComment = input.type === 'comment';
  if (!isComment) {
    if (input.baseStatusEventId === undefined || input.expectedStatusVersion === undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Status events require an explicit base and expected status version.');
    }
    if (currentStatusVersion !== input.expectedStatusVersion
      || current.current_status_event_id !== input.baseStatusEventId) {
      throw new AppError(409, 'STATUS_CONFLICT', 'The todo status changed; reopen the current state before applying this action.', {
        current: todoPayload(current)
      });
    }
    const valid =
      (input.type === 'accepted' && current.status === 'pending' && current.assignee_member_uuid === context.auth.memberUuid)
      || (input.type === 'completed' && current.status === 'pending')
      || (input.type === 'cancelled' && current.status === 'pending')
      || (input.type === 'reopened' && current.status !== 'pending')
      || (input.type === 'reassigned' && current.status === 'pending');
    if (input.type === 'accepted' && current.assignee_member_uuid !== context.auth.memberUuid) {
      throw new AppError(403, 'FORBIDDEN', 'Only the current assignee can accept this todo.');
    }
    if (!valid) throw new AppError(409, 'STATUS_CONFLICT', 'The requested status transition is not valid.', { current: todoPayload(current) });
    if (input.type !== 'reassigned' && input.assigneeMemberUuid !== undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Only reassigned events may carry assigneeMemberUuid.');
    }
    if (input.type === 'accepted' && input.comment) {
      throw new AppError(400, 'VALIDATION_ERROR', 'accepted events must not carry comment text.');
    }
  }
  if (input.type === 'reassigned') {
    if (input.assigneeMemberUuid === undefined) throw new AppError(400, 'VALIDATION_ERROR', 'reassigned requires an explicit assigneeMemberUuid, including null.');
    await requireActiveAssignee(context, input.assigneeMemberUuid);
  }
  const nextStatus = input.type === 'completed' ? 'completed'
    : input.type === 'cancelled' ? 'cancelled'
      : input.type === 'reopened' ? 'pending' : current.status;
  const nextVersion = isComment ? currentStatusVersion : currentStatusVersion + 1;
  const nextStatusEventId = isComment ? current.current_status_event_id : input.eventId;
  const nextAssignee = input.type === 'reassigned' ? input.assigneeMemberUuid! : current.assignee_member_uuid;
  const payload = {
    todoId,
    portableCaseId: current.portable_case_id,
    title: current.title,
    content: current.content,
    creatorMemberUuid: current.creator_member_uuid,
    assigneeMemberUuid: nextAssignee,
    status: nextStatus,
    statusVersion: nextVersion,
    currentStatusEventId: nextStatusEventId,
    lastEventId: input.eventId,
    sourceDailyItemId: current.source_daily_item_id,
    dueAt: current.due_at?.toISOString() ?? null,
    source: current.source,
    caseNameSnapshot: current.case_name_snapshot,
    operationId: context.operationId,
    eventType: input.type,
    comment: input.comment ?? null,
    baseStatusEventId: input.baseStatusEventId ?? null
  };
  const collabEvent = await context.emit({
    objectType: 'team_todo', objectId: todoId,
    previousRevision: currentStatusVersion, newRevision: nextVersion,
    action: input.type, payload
  });
  await context.client.query(`
    INSERT INTO team_todo_events(
      workspace_id, todo_id, event_id, collab_event_id, event_type,
      parent_status_event_id, status_version_before, status_version_after,
      comment, assignee_member_uuid, actor_member_uuid
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
  `, [
    context.auth.workspaceId, todoId, input.eventId, collabEvent.eventId, input.type,
    input.baseStatusEventId ?? null, currentStatusVersion, nextVersion, input.comment ?? null,
    input.type === 'reassigned' ? nextAssignee : null, context.auth.memberUuid
  ]);
  const updated = await context.client.query<TodoRow>(`
    UPDATE team_todos SET status = $3, status_version = $4, current_status_event_id = $5,
      assignee_member_uuid = $6, last_event_id = $7, last_seq = $8, updated_at = now()
    WHERE workspace_id = $1 AND todo_id = $2
    RETURNING *
  `, [
    context.auth.workspaceId, todoId, nextStatus, nextVersion, nextStatusEventId,
    nextAssignee, input.eventId, collabEvent.seq
  ]);
  return { eventId: input.eventId, todo: todoPayload(updated.rows[0]!), comment: input.comment ?? null };
}
