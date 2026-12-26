import type { PoolClient } from 'pg';
import { AppError } from './errors.js';
import { logVersionDigest } from './fingerprint.js';
import { assertWriteRole, requireCase, requireResourceAction } from './permissions.js';
import type { WriteContext } from './writer.js';

export interface LogCreateInput {
  logId: string;
  portableCaseId: string | null;
  logDate: string;
  content: string;
  sourceTodoId?: string | null;
  sourceReference?: string | null;
  sourceDailyItemId?: string | null;
  reason?: string | null;
  clientVisible?: boolean;
}

export interface LogRow {
  log_id: string;
  portable_case_id: string | null;
  case_name: string | null;
  case_number: string | null;
  log_date: string;
  content: string | null;
  author_member_uuid: string;
  current_revision: string;
  deleted: boolean;
  source_todo_id: string | null;
  source_reference: string | null;
  source_daily_item_id: string | null;
  last_seq: string;
  client_visible?: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export function logPayload(row: LogRow): Record<string, unknown> {
  return {
    logId: row.log_id,
    portableCaseId: row.portable_case_id,
    caseName: row.case_name,
    caseNumber: row.case_number,
    logDate: row.log_date,
    content: row.content,
    authorMemberUuid: row.author_member_uuid,
    revision: Number(row.current_revision),
    deleted: row.deleted,
    sourceTodoId: row.source_todo_id,
    sourceReference: row.source_reference,
    sourceDailyItemId: row.source_daily_item_id,
    clientVisible: row.client_visible !== false,
    lastSeq: Number(row.last_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at
  };
}

export async function lockLogs(client: PoolClient, workspaceId: string, ids: string[]): Promise<void> {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length === 0) return;
  await client.query(`
    SELECT log_id FROM work_logs
    WHERE workspace_id = $1 AND log_id = ANY($2::text[])
    ORDER BY log_id FOR UPDATE
  `, [workspaceId, sorted]);
}

export async function getLogForUpdate(context: WriteContext, logId: string): Promise<LogRow> {
  const result = await context.client.query<LogRow>(`
    SELECT * FROM work_logs WHERE workspace_id = $1 AND log_id = $2
  `, [context.auth.workspaceId, logId]);
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Log not found in the authorized scope.');
  return row;
}

export async function createLog(context: WriteContext, input: LogCreateInput): Promise<Record<string, unknown>> {
  assertWriteRole(context.auth);
  let caseName: string | null = null;
  let caseNumber: string | null = null;
  if (input.portableCaseId !== null) {
    const binding = await requireCase(context.client, context.auth, input.portableCaseId, 'append');
    caseName = binding.case_name;
    caseNumber = binding.case_number;
  } else {
    await requireResourceAction(context.client, context.auth, 'append', {
      portableCaseId: null,
      objectType: 'log',
      objectId: input.logId
    });
  }
  const duplicate = await context.client.query('SELECT 1 FROM work_logs WHERE workspace_id = $1 AND log_id = $2', [
    context.auth.workspaceId, input.logId
  ]);
  if (duplicate.rowCount) throw new AppError(409, 'ALREADY_EXISTS', 'The stable logId already exists.');
  const sourceValues = [input.sourceTodoId, input.sourceReference, input.sourceDailyItemId].filter((v): v is string => typeof v === 'string');
  if (sourceValues.length) {
    const used = await context.client.query(`
      SELECT log_id FROM work_logs
      WHERE workspace_id = $1 AND (source_todo_id = ANY($2::text[])
        OR source_reference = ANY($2::text[]) OR source_daily_item_id = ANY($2::text[]))
      LIMIT 1
    `, [context.auth.workspaceId, sourceValues]);
    if (used.rowCount) throw new AppError(409, 'SOURCE_ALREADY_USED', 'A source item has already produced a log.');
  }
  const revision = 1;
  const basePayload = {
    logId: input.logId,
    portableCaseId: input.portableCaseId,
    caseName,
    caseNumber,
    logDate: input.logDate,
    content: input.content,
    authorMemberUuid: context.auth.memberUuid,
    revision,
    deleted: false,
    sourceTodoId: input.sourceTodoId ?? null,
    sourceReference: input.sourceReference ?? null,
    sourceDailyItemId: input.sourceDailyItemId ?? null,
    clientVisible: input.clientVisible !== false
  };
  const event = await context.emit({
    objectType: 'work_log', objectId: input.logId,
    previousRevision: null, newRevision: revision, action: 'created', payload: basePayload
  });
  const payload = { ...basePayload, lastSeq: event.seq };
  await context.client.query(`
    INSERT INTO work_logs(
      workspace_id, log_id, portable_case_id, case_name, case_number, log_date, content,
      author_member_uuid, current_revision, deleted, source_todo_id, source_reference,
      source_daily_item_id, last_seq, client_visible
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,false,$9,$10,$11,$12,$13)
  `, [
    context.auth.workspaceId, input.logId, input.portableCaseId, caseName, caseNumber,
    input.logDate, input.content, context.auth.memberUuid, input.sourceTodoId ?? null,
    input.sourceReference ?? null, input.sourceDailyItemId ?? null, event.seq,
    input.clientVisible !== false
  ]);
  await context.client.query(`
    INSERT INTO work_log_versions(
      workspace_id, log_id, revision, event_id, portable_case_id, case_name, case_number,
      log_date, content, author_member_uuid, operator_member_uuid, deleted,
      source_digest, reason, source_todo_id, source_reference, source_daily_item_id
    ) VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$9,false,$10,$11,$12,$13,$14)
  `, [
    context.auth.workspaceId, input.logId, event.eventId, input.portableCaseId, caseName, caseNumber,
    input.logDate, input.content, context.auth.memberUuid, logVersionDigest(input.logDate, input.content),
    input.reason ?? null, input.sourceTodoId ?? null, input.sourceReference ?? null, input.sourceDailyItemId ?? null
  ]);
  return payload;
}

export async function appendLogVersion(options: {
  context: WriteContext;
  current: LogRow;
  action: 'updated' | 'deleted' | 'restored';
  logDate: string;
  content: string | null;
  deleted: boolean;
  reason?: string | null;
  sourceRevision?: number | null;
  sourceDigest?: string | null;
}): Promise<{ revision: number; payload: Record<string, unknown> }> {
  const { context, current } = options;
  const revision = Number(current.current_revision) + 1;
  const basePayload = {
    logId: current.log_id,
    portableCaseId: current.portable_case_id,
    caseName: current.case_name,
    caseNumber: current.case_number,
    logDate: options.logDate,
    content: options.content,
    authorMemberUuid: current.author_member_uuid,
    revision,
    deleted: options.deleted,
    sourceTodoId: current.source_todo_id,
    sourceReference: current.source_reference,
    sourceDailyItemId: current.source_daily_item_id,
    clientVisible: current.client_visible !== false,
    reason: options.reason ?? null,
    sourceRevision: options.sourceRevision ?? null,
    sourceDigest: options.sourceDigest ?? null
  };
  const event = await context.emit({
    objectType: 'work_log', objectId: current.log_id,
    previousRevision: Number(current.current_revision), newRevision: revision,
    action: options.action, payload: basePayload
  });
  await context.client.query(`
    INSERT INTO work_log_versions(
      workspace_id, log_id, revision, event_id, portable_case_id, case_name, case_number,
      log_date, content, author_member_uuid, operator_member_uuid, deleted,
      source_revision, source_digest, reason, source_todo_id, source_reference, source_daily_item_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
  `, [
    context.auth.workspaceId, current.log_id, revision, event.eventId, current.portable_case_id,
    current.case_name, current.case_number, options.logDate, options.content, current.author_member_uuid,
    context.auth.memberUuid, options.deleted, options.sourceRevision ?? null, options.sourceDigest ?? null,
    options.reason ?? null, current.source_todo_id, current.source_reference, current.source_daily_item_id
  ]);
  const updated = await context.client.query<LogRow>(`
    UPDATE work_logs SET
      log_date = $3, content = $4, current_revision = $5, deleted = $6,
      last_seq = $7, updated_at = now(), deleted_at = CASE WHEN $6 THEN now() ELSE NULL END
    WHERE workspace_id = $1 AND log_id = $2 AND current_revision = $8
    RETURNING *
  `, [
    context.auth.workspaceId, current.log_id, options.logDate, options.content, revision,
    options.deleted, event.seq, Number(current.current_revision)
  ]);
  if (updated.rowCount !== 1 || !updated.rows[0]) throw new AppError(409, 'REVISION_CONFLICT', 'The log changed concurrently.');
  return { revision, payload: logPayload(updated.rows[0]) };
}
