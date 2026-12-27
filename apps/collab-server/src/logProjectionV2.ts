import type { WorkLogActionV2 } from '@litigation/shared';
import type { DbClient, DbPool } from './db.js';
import type { LogPolicyRow, PolicyLogRow } from './logPolicy.js';

export function toV2LogPayload(log: PolicyLogRow, policy: LogPolicyRow | undefined) {
  const effectivePolicy = policy;
  return {
    logId: log.log_id,
    portableCaseId: log.portable_case_id ?? '',
    caseName: log.case_name,
    caseNumber: log.case_number,
    logDate: log.log_date,
    content: log.deleted ? null : log.content,
    authorMemberUuid: log.author_member_uuid,
    revision: Number(log.current_revision),
    deleted: log.deleted,
    audience: (effectivePolicy?.audience ?? log.audience ?? 'personal') as 'personal' | 'team' | 'channel',
    clientVisible: effectivePolicy ? effectivePolicy.client_visible === true : log.client_visible !== false,
    lastSeq: Number(log.last_seq),
    ...(log.created_at ? { createdAt: new Date(log.created_at).toISOString() } : {}),
    ...(log.updated_at ? { updatedAt: new Date(log.updated_at).toISOString() } : {})
  };
}

export function personalOwnerAllowedActions(flags: { personalSync: boolean }): WorkLogActionV2[] {
  if (!flags.personalSync) return [];
  return ['read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
    'client_export', 'log_backup', 'mark_client', 'audit_read'];
}

export async function latestLogPolicy(
  client: DbPool | DbClient,
  workspaceId: string,
  logId: string
): Promise<LogPolicyRow | undefined> {
  const result = await client.query<LogPolicyRow>(
    'SELECT * FROM log_policy_versions WHERE workspace_id = $1 AND log_id = $2 ORDER BY revision DESC LIMIT 1',
    [workspaceId, logId]
  );
  return result.rows[0];
}
