import type { AuthContext } from './auth.js';
import type { DbClient, DbPool } from './db.js';
import { AppError } from './errors.js';

export type GrantAction =
  | 'read' | 'append' | 'edit' | 'delete' | 'restore' | 'history' | 'view_deleted'
  | 'client_export' | 'log_backup' | 'assign' | 'manage';

export type ResourceScope = 'workspace' | 'case' | 'log' | 'todo' | 'unassigned';

export interface ResourceReference {
  portableCaseId: string | null;
  objectType?: 'log' | 'todo';
  objectId?: string;
}

export async function hasGrant(
  client: DbPool | DbClient,
  auth: AuthContext,
  action: GrantAction,
  resource: ResourceReference,
  additionalScope?: { type: ResourceScope; id: string }
): Promise<boolean> {
  const scopes: Array<{ type: ResourceScope; id: string }> = [];
  if (resource.objectType && resource.objectId) scopes.push({ type: resource.objectType, id: resource.objectId });
  if (resource.portableCaseId !== null) scopes.push({ type: 'case', id: resource.portableCaseId });
  else scopes.push({ type: 'unassigned', id: '*' });
  if (additionalScope) scopes.push(additionalScope);
  if (scopes.length === 0) return false;
  const values: unknown[] = [auth.workspaceId, auth.memberUuid, action];
  const conditions = scopes.map((scope) => {
    values.push(scope.type, scope.id);
    return `(scope_type = $${values.length - 1} AND scope_id = $${values.length})`;
  });
  const result = await client.query(`
    SELECT 1 FROM resource_grants
    WHERE workspace_id = $1 AND member_uuid = $2 AND action = $3
      AND revoked_at IS NULL AND valid_from <= now()
      AND (valid_until IS NULL OR valid_until > now())
      AND (${conditions.join(' OR ')})
    LIMIT 1
  `, values);
  return result.rowCount === 1;
}

export function assertWriteRole(auth: AuthContext): void {
  if (auth.role === 'read_only') throw new AppError(403, 'FORBIDDEN', 'Read-only members cannot write.');
}

export async function requireCase(
  client: DbPool | DbClient,
  auth: AuthContext,
  portableCaseId: string,
  action: GrantAction = 'read'
): Promise<{ portable_case_id: string; case_name: string; case_number: string | null }> {
  const allowed = await hasGrant(client, auth, action, { portableCaseId });
  if (!allowed) throw new AppError(403, 'FORBIDDEN', 'The requested case action is not authorized.');
  const result = await client.query<{
    portable_case_id: string; case_name: string; case_number: string | null;
  }>(`
    SELECT portable_case_id, case_name, case_number FROM case_bindings
    WHERE workspace_id = $1 AND portable_case_id = $2 AND status = 'active'
  `, [auth.workspaceId, portableCaseId]);
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Case not found in the authorized workspace.');
  return row;
}

export async function requireResourceAction(
  client: DbPool | DbClient,
  auth: AuthContext,
  action: GrantAction,
  resource: ResourceReference
): Promise<void> {
  if (!await hasGrant(client, auth, action, resource)) {
    throw new AppError(403, 'FORBIDDEN', 'The requested resource action is not authorized.');
  }
}

export async function canReadResource(
  client: DbPool | DbClient,
  auth: AuthContext,
  resource: ResourceReference
): Promise<boolean> {
  return hasGrant(client, auth, 'read', resource);
}

export async function requireLogRead(
  client: DbPool | DbClient,
  auth: AuthContext,
  logId: string
): Promise<{ portable_case_id: string | null; author_member_uuid: string }> {
  const result = await client.query<{ portable_case_id: string | null; author_member_uuid: string }>(
    'SELECT portable_case_id, author_member_uuid FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
    [auth.workspaceId, logId]
  );
  const row = result.rows[0];
  if (!row || !await canReadResource(client, auth, {
    portableCaseId: row.portable_case_id,
    objectType: 'log',
    objectId: logId
  })) throw new AppError(404, 'NOT_FOUND', 'Log not found in the authorized scope.');
  return row;
}

export async function requireLogHistory(
  client: DbPool | DbClient,
  auth: AuthContext,
  logId: string
): Promise<void> {
  const log = await requireLogRead(client, auth, logId);
  await requireResourceAction(client, auth, 'history', {
    portableCaseId: log.portable_case_id,
    objectType: 'log',
    objectId: logId
  });
}

export async function requireLogEdit(
  client: DbPool | DbClient,
  auth: AuthContext,
  log: { log_id: string; portable_case_id: string | null; author_member_uuid: string },
  action: 'edit' | 'delete' | 'restore'
): Promise<void> {
  assertWriteRole(auth);
  const resource: ResourceReference = {
    portableCaseId: log.portable_case_id,
    objectType: 'log',
    objectId: log.log_id
  };
  if (!await canReadResource(client, auth, resource)) throw new AppError(403, 'FORBIDDEN', 'Log access is not authorized.');
  // Authorship never substitutes for a revocable action grant. Read access only
  // establishes that the target exists; every mutation is authorized separately.
  await requireResourceAction(client, auth, action, resource);
}

export async function requireTodoRead(
  client: DbPool | DbClient,
  auth: AuthContext,
  todoId: string
): Promise<{ portable_case_id: string | null }> {
  const result = await client.query<{ portable_case_id: string | null }>(
    'SELECT portable_case_id FROM team_todos WHERE workspace_id = $1 AND todo_id = $2',
    [auth.workspaceId, todoId]
  );
  const row = result.rows[0];
  if (!row || !await canReadResource(client, auth, {
    portableCaseId: row.portable_case_id,
    objectType: 'todo',
    objectId: todoId
  })) throw new AppError(404, 'NOT_FOUND', 'Todo not found in the authorized scope.');
  return row;
}

export async function requireTodoWrite(
  client: DbPool | DbClient,
  auth: AuthContext,
  todo: { todo_id: string; portable_case_id: string | null },
  action: 'append' | 'assign' = 'append'
): Promise<void> {
  assertWriteRole(auth);
  await requireResourceAction(client, auth, action, {
    portableCaseId: todo.portable_case_id,
    objectType: 'todo',
    objectId: todo.todo_id
  });
}

export async function assertOperationRead(
  client: DbPool | DbClient,
  auth: AuthContext,
  targetType: string,
  targetId: string | null,
  receipt: { objectVersions: Array<{ objectType: string; objectId: string }> } | null
): Promise<void> {
  const objects = (receipt?.objectVersions ?? [])
    .filter((entry) => ['work_log', 'team_todo', 'daily_batch', 'daily_item'].includes(entry.objectType))
    .map((entry) => ({ type: entry.objectType, id: entry.objectId }));
  if (!objects.some((entry) => entry.type === targetType && entry.id === targetId) && targetId) {
    objects.push({ type: targetType, id: targetId });
  }
  for (const object of objects) {
    let portableCaseId: string | null | undefined;
    let resourceType: 'log' | 'todo' | undefined;
    if (object.type === 'work_log') {
      const result = await client.query<{ portable_case_id: string | null }>(
        'SELECT portable_case_id FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
        [auth.workspaceId, object.id]
      );
      portableCaseId = result.rows[0]?.portable_case_id;
      resourceType = 'log';
    } else if (object.type === 'team_todo') {
      const result = await client.query<{ portable_case_id: string | null }>(
        'SELECT portable_case_id FROM team_todos WHERE workspace_id = $1 AND todo_id = $2',
        [auth.workspaceId, object.id]
      );
      portableCaseId = result.rows[0]?.portable_case_id;
      resourceType = 'todo';
    } else if (object.type === 'daily_batch') {
      const result = await client.query<{ portable_case_id: string | null }>(
        'SELECT portable_case_id FROM daily_log_batches WHERE workspace_id = $1 AND batch_id = $2',
        [auth.workspaceId, object.id]
      );
      portableCaseId = result.rows[0]?.portable_case_id;
    } else if (object.type === 'daily_item') {
      const result = await client.query<{ portable_case_id: string | null }>(
        'SELECT portable_case_id FROM daily_log_items WHERE workspace_id = $1 AND item_id = $2',
        [auth.workspaceId, object.id]
      );
      portableCaseId = result.rows[0]?.portable_case_id;
    }
    if (portableCaseId === undefined || !await canReadResource(client, auth, {
      portableCaseId,
      ...(resourceType ? { objectType: resourceType, objectId: object.id } : {})
    })) throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'The operation is outside the current authorized scope.');
  }
}
