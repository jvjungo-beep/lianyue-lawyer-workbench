import type { FastifyRequest } from 'fastify';
import type { WorkLogActionV2 } from '@litigation/shared';
import type { DbClient, DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { recordAccessAudit } from '../accessAudit.js';
import type { AuthorizeResult } from '../logPolicy.js';

export function policyDenialError(result: AuthorizeResult): AppError {
  const reason = result.reasonCode;
  switch (reason) {
    case 'FEATURE_DISABLED':
      return new AppError(403, 'FEATURE_DISABLED', '该工作区尚未开启个人工作日志同步。', { reason });
    case 'SCOPE_REQUIRED':
      return new AppError(400, 'SCOPE_REQUIRED', '必须明确已核验的案件范围。', { reason });
    case 'LOG_NOT_FOUND':
    case 'CASE_NOT_FOUND':
    case 'NOT_OWNER':
    case 'NOT_AUTHOR':
    case 'DENY_RULE':
    case 'POLICY_MISSING':
    case 'AUDIENCE_NOT_IMPLEMENTED':
      return new AppError(404, 'NOT_FOUND', 'The requested log is not available in the authorized scope.');
    case 'DELETED':
      return new AppError(410, 'DELETED', 'The log is deleted; explicitly restore it first.', { reason });
    case 'ALREADY_EXISTS':
      return new AppError(409, 'ALREADY_EXISTS', 'The stable logId already exists.');
    case 'CASE_SCOPE_VIOLATION':
      return new AppError(403, 'CASE_SCOPE_VIOLATION', 'The request case does not own this log.');
    case 'CLIENT_VISIBLE_REQUIRED':
      return new AppError(403, 'FORBIDDEN', 'The log is not approved for client delivery.', { reason });
    case 'AI_USE_DISABLED':
      return new AppError(403, 'FORBIDDEN', 'Agent content access is disabled for this phase.', { reason });
    case 'TEAM_NOT_IMPLEMENTED':
    case 'ACTION_NOT_GRANTED':
    case 'CASE_FROZEN':
    case 'CASE_ARCHIVED':
      return new AppError(403, 'FORBIDDEN', 'The requested action is not allowed.', { reason });
    case 'SESSION_INVALID':
    case 'MEMBER_DISABLED':
    case 'ACCOUNT_DISABLED':
    case 'WORKSPACE_POLICY_MISMATCH':
    case 'IDENTITY_NOT_FOUND':
      return new AppError(401, 'SESSION_INVALID', 'The V2 session is no longer valid.', { reason });
    case 'NO_IDENTITY':
      return new AppError(401, 'SESSION_INVALID', 'V2 identity is required.', { reason });
    default:
      return new AppError(403, 'FORBIDDEN', 'The requested action is not allowed.', { reason });
  }
}

export async function recordPolicyDeny(input: {
  client: DbPool | DbClient;
  request: FastifyRequest;
  workspaceId: string;
  auth?: FastifyRequest['collabAuth'];
  action: WorkLogActionV2 | string;
  result: AuthorizeResult;
  objectType?: string;
  objectId?: string;
  visibleCount?: number;
}): Promise<void> {
  await recordAccessAudit({
    client: input.client,
    workspaceId: input.workspaceId,
    requestId: input.request.id,
    actorMemberUuid: input.auth?.memberUuid ?? null,
    deviceId: input.auth?.deviceId ?? null,
    channel: 'http',
    action: `worklog.${input.action}`,
    result: 'deny',
    reasonCode: input.result.reasonCode,
    purpose: 'worklog',
    objectType: input.objectType ?? null,
    objectId: input.objectId ?? null,
    visibleCount: input.visibleCount ?? null,
    policyVersionBefore: input.result.policyVersion
  });
}

export function assertV2Protocol(request: FastifyRequest): void {
  const raw = request.headers['x-collab-protocol'];
  if (raw !== undefined && raw !== '2') {
    throw new AppError(426, 'CLIENT_UPGRADE_REQUIRED', 'The V2 protocol header is required.');
  }
}
