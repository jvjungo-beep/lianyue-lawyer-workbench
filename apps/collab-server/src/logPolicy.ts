import type { WorkLogActionV2, WorkLogAudienceV2, WorkLogAuthorizeDecision } from '@litigation/shared';
import type { AuthContext } from './auth.js';
import type { DbClient, DbPool } from './db.js';
import { getWorkspaceFeatureFlags } from './features.js';
import { WORK_LOG_COLUMNS_SQL } from './logDomain.js';

export interface LogPolicyRow {
  workspace_id: string;
  log_id: string;
  revision: string;
  event_id: string;
  audience: WorkLogAudienceV2;
  channel_id: string | null;
  client_visible: boolean;
  classification: string;
  policy_revision: string;
  writer_member_uuid: string;
  actor_member_uuid: string;
}

export interface PolicyLogRow {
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
  audience?: WorkLogAudienceV2;
  created_at?: Date;
  updated_at?: Date;
  deleted_at?: Date | null;
}

export interface AuthorizeResource {
  logId?: string;
  portableCaseId?: string | null;
  revision?: number;
  channelId?: string;
}

export interface AuthorizeResult extends WorkLogAuthorizeDecision {
  log?: PolicyLogRow;
  policy?: LogPolicyRow;
  logDate?: string;
}

const EXTRA_ACTIONS: ReadonlySet<WorkLogActionV2> = new Set([
  'client_export', 'log_backup', 'mark_client', 'share_external', 'audit_read', 'ai_use'
]);

const OWNER_DEFAULT_EXTRA_ACTIONS: readonly WorkLogActionV2[] = ['client_export', 'log_backup', 'mark_client', 'audit_read'];

function deny(reasonCode: string, policyVersion = 0): AuthorizeResult {
  return { allow: false, reasonCode, policyVersion, validUntil: null, fieldMask: [] };
}

interface IdentityState {
  tokenOk: boolean;
  sessionOk: boolean;
  memberOk: boolean;
  bindingOk: boolean;
  accountOk: boolean;
  workspaceOk: boolean;
  reason: string;
}

async function checkIdentityState(
  client: DbPool | DbClient,
  auth: AuthContext,
  now: Date
): Promise<IdentityState> {
  if (!auth.accountUserId || !auth.deviceId || !auth.sessionId || !auth.tokenId) {
    return { tokenOk: false, sessionOk: false, memberOk: false, bindingOk: false, accountOk: false, workspaceOk: false, reason: 'NO_IDENTITY' };
  }
  const result = await client.query<{
    token_revoked_at: Date | null; token_expires_at: Date | null;
    session_revoked_at: Date | null; session_expires_at: Date; device_id: string;
    member_status: string; account_status: string; binding_revision: string;
    policy_mode: string; min_protocol: number; kind: string; owner_user_id: string | null;
  }>(`
    SELECT t.revoked_at AS token_revoked_at, t.expires_at AS token_expires_at,
      ds.revoked_at AS session_revoked_at, ds.expires_at AS session_expires_at, ds.device_id,
      m.status AS member_status, a.status AS account_status, mb.binding_revision,
      wp.policy_mode, wp.min_protocol, wp.kind, wp.owner_user_id
    FROM member_tokens t
    JOIN members m ON m.workspace_id = t.workspace_id AND m.member_uuid = t.member_uuid
    JOIN device_sessions ds ON ds.workspace_id = t.workspace_id AND ds.member_uuid = t.member_uuid
    JOIN member_bindings mb ON mb.workspace_id = t.workspace_id AND mb.member_uuid = t.member_uuid
    JOIN accounts a ON a.user_id = mb.user_id
    JOIN workspace_profiles wp ON wp.workspace_id = t.workspace_id
    WHERE t.workspace_id = $1 AND t.token_id = $2 AND t.member_uuid = $3
      AND ds.workspace_id = t.workspace_id AND ds.session_id = $4 AND ds.token_id = t.token_id
      AND ds.member_uuid = t.member_uuid AND ds.device_id = $5
      AND mb.user_id = $6
  `, [auth.workspaceId, auth.tokenId, auth.memberUuid, auth.sessionId, auth.deviceId, auth.accountUserId]);
  const row = result.rows[0];
  if (!row) return { tokenOk: false, sessionOk: false, memberOk: false, bindingOk: false, accountOk: false, workspaceOk: false, reason: 'IDENTITY_NOT_FOUND' };
  const tokenOk = !row.token_revoked_at && (!row.token_expires_at || row.token_expires_at.getTime() > now.getTime());
  const sessionOk = !row.session_revoked_at && row.session_expires_at.getTime() > now.getTime();
  const memberOk = row.member_status === 'active';
  const accountOk = row.account_status === 'active';
  const workspaceOk = row.policy_mode === 'strict_v2' && Number(row.min_protocol) === 2
    && row.kind === auth.workspaceKind
    && (row.kind !== 'personal' || row.owner_user_id !== null);
  return {
    tokenOk, sessionOk, memberOk, bindingOk: Number(row.binding_revision) > 0, accountOk, workspaceOk,
    reason: !tokenOk ? 'SESSION_INVALID' : !sessionOk ? 'SESSION_INVALID' : !memberOk ? 'MEMBER_DISABLED'
      : !accountOk ? 'ACCOUNT_DISABLED' : !workspaceOk ? 'WORKSPACE_POLICY_MISMATCH' : 'OK'
  };
}

interface DenyRow {
  deny_id: string;
  subject_member_uuid: string | null;
  scope_type: string;
  scope_id: string;
  actions: string[];
  reason: string;
}

async function findDeny(
  client: DbPool | DbClient,
  auth: AuthContext,
  action: WorkLogActionV2,
  resource: AuthorizeResource
): Promise<DenyRow | null> {
  const result = await client.query<DenyRow>(`
    SELECT deny_id, subject_member_uuid, scope_type, scope_id, actions, reason
    FROM log_denies
    WHERE workspace_id = $1 AND revoked_at IS NULL
      AND (subject_member_uuid IS NULL OR subject_member_uuid = $2)
      AND (
        scope_type = 'workspace'
        OR (scope_type = 'case' AND scope_id = $3)
        OR (scope_type = 'log' AND scope_id = $4)
        OR (scope_type = 'channel' AND scope_id = $5)
      )
      AND (cardinality(actions) = 0 OR $6 = ANY(actions))
    ORDER BY created_at
    LIMIT 1
  `, [
    auth.workspaceId, auth.memberUuid, resource.portableCaseId ?? '',
    resource.logId ?? '', resource.channelId ?? '', action
  ]);
  return result.rows[0] ?? null;
}

interface PrivilegeState {
  allowed: boolean;
  validUntil: string | null;
}

async function effectivePrivilege(
  client: DbPool | DbClient,
  auth: AuthContext,
  action: WorkLogActionV2,
  resource: AuthorizeResource,
  now: Date
): Promise<PrivilegeState> {
  const result = await client.query<{ valid_until: Date | null }>(`
    SELECT valid_until
    FROM log_privileges
    WHERE workspace_id = $1 AND member_uuid = $2 AND action = $3
      AND revoked_at IS NULL AND valid_from <= $4
      AND (valid_until IS NULL OR valid_until > $4)
      AND (
        (scope_type = 'workspace' AND scope_id = $1)
        OR (scope_type = 'case' AND scope_id = $5)
        OR (scope_type = 'log' AND scope_id = $6)
      )
  `, [
    auth.workspaceId, auth.memberUuid, action, now,
    resource.portableCaseId ?? '', resource.logId ?? ''
  ]);
  if (result.rows.length === 0) return { allowed: false, validUntil: null };
  let earliest: number | null = null;
  for (const row of result.rows) {
    if (!row.valid_until) return { allowed: true, validUntil: null };
    const time = row.valid_until.getTime();
    if (earliest === null || time < earliest) earliest = time;
  }
  return { allowed: true, validUntil: earliest === null ? null : new Date(earliest).toISOString() };
}

/**
 * 工作日志统一授权入口（设计 §4.3）。
 * 任何缺失默认拒绝；先核身份，再查禁止项，再选择完整允许路径，最后核动作与版本。
 * 本阶段仅开放个人空间；团队、协作组与 Agent 正文取得一律拒绝。
 */
export interface WatermarkPinnedLogPolicy {
  log: PolicyLogRow;
  policy: LogPolicyRow;
}

export async function authorizeLog(input: {
  client: DbPool | DbClient;
  auth: AuthContext;
  action: WorkLogActionV2;
  resource?: AuthorizeResource;
  purpose?: string;
  serverTime?: Date;
  /**
   * P0-A：快照/verify 必须按水位 H 固定对象与策略版本做动作判定，
   * 但身份、功能开关、显式拒绝、案件绑定/状态与特权仍读取实时表。
   */
  watermarkPinned?: WatermarkPinnedLogPolicy;
}): Promise<AuthorizeResult> {
  const { client, auth, action } = input;
  const resource: AuthorizeResource = input.resource ?? {};
  const now = input.serverTime ?? new Date();

  // 1. 身份与协议
  const identity = await checkIdentityState(client, auth, now);
  if (!identity.tokenOk || !identity.sessionOk) return deny(identity.reason);
  if (!identity.memberOk) return deny('MEMBER_DISABLED');
  if (!identity.accountOk) return deny('ACCOUNT_DISABLED');
  if (!identity.workspaceOk) return deny('WORKSPACE_POLICY_MISMATCH');

  const workspace = await client.query<{ kind: 'personal' | 'team'; owner_user_id: string | null; authz_version: string }>(
    'SELECT kind, owner_user_id, w.authz_version FROM workspace_profiles wp JOIN workspaces w ON w.workspace_id = wp.workspace_id WHERE wp.workspace_id = $1',
    [auth.workspaceId]
  );
  const ws = workspace.rows[0];
  if (!ws) return deny('WORKSPACE_NOT_FOUND');
  const policyVersionBase = Number(ws.authz_version);

  // 2. 功能开关与实现阶段门禁（服务端控制、默认关闭）
  const flags = await getWorkspaceFeatureFlags(client, auth.workspaceId);
  if (!flags.personalSync) return deny('FEATURE_DISABLED', policyVersionBase);
  if (ws.kind !== 'personal') return deny('TEAM_NOT_IMPLEMENTED', policyVersionBase);

  // 3. 显式拒绝优先于任何角色、作者或负责人资格
  const denyRow = await findDeny(client, auth, action, resource);
  if (denyRow) return deny('DENY_RULE', policyVersionBase);

  // 4. 资源与案件状态（真实对象从数据库取，拒绝跨案）
  let log: PolicyLogRow | undefined;
  let policy: LogPolicyRow | undefined;
  let portableCaseId: string | null = resource.portableCaseId ?? null;
  if (resource.logId) {
    if (input.watermarkPinned) {
      log = input.watermarkPinned.log;
      policy = input.watermarkPinned.policy;
      if (!log || log.log_id !== resource.logId || !policy
        || policy.log_id !== resource.logId
        || policy.workspace_id !== auth.workspaceId
        || String(policy.revision) !== String(log.current_revision)) {
        return deny('SNAPSHOT_INTEGRITY_ERROR', policyVersionBase);
      }
    } else {
      const logResult = await client.query<PolicyLogRow>(
        `SELECT ${WORK_LOG_COLUMNS_SQL} FROM work_logs WHERE workspace_id = $1 AND log_id = $2`,
        [auth.workspaceId, resource.logId]
      );
      log = logResult.rows[0];
      if (!log) return deny('LOG_NOT_FOUND', policyVersionBase);
      if (portableCaseId !== null && log.portable_case_id !== portableCaseId) return deny('CASE_SCOPE_VIOLATION', policyVersionBase);
      portableCaseId = log.portable_case_id;
      const policyResult = await client.query<LogPolicyRow>(
        'SELECT * FROM log_policy_versions WHERE workspace_id = $1 AND log_id = $2 ORDER BY revision DESC LIMIT 1',
        [auth.workspaceId, resource.logId]
      );
      policy = policyResult.rows[0];
      if (!policy) return deny('POLICY_MISSING', policyVersionBase);
      if (policy.audience !== 'personal') return deny('AUDIENCE_NOT_IMPLEMENTED', Number(policy.policy_revision));
    }
    if (portableCaseId !== null && log!.portable_case_id !== portableCaseId) return deny('CASE_SCOPE_VIOLATION', policyVersionBase);
    const resolvedPortableCaseId = log!.portable_case_id;
    const resolvedChannelId = resource.channelId ?? policy?.channel_id ?? undefined;
    const caseIdChanged = resolvedPortableCaseId !== (resource.portableCaseId ?? null);
    const channelNeedsCheck = resource.channelId === undefined && Boolean(policy?.channel_id);
    portableCaseId = resolvedPortableCaseId;
    // P1-1：仅传 logId 的接口在解析真实 portable_case_id / channel_id 后必须复检显式拒绝，
    // 使案件级 log_denies 与列表、快照、单条读写、历史、确认、回查及增量 /events 共用同一口径。
    if (caseIdChanged || channelNeedsCheck) {
      const resolvedDeny = await findDeny(client, auth, action, {
        ...resource,
        portableCaseId: resolvedPortableCaseId,
        ...(resolvedChannelId ? { channelId: resolvedChannelId } : {})
      });
      if (resolvedDeny) return deny('DENY_RULE', policyVersionBase);
    }
    if (policy!.audience !== 'personal') return deny('AUDIENCE_NOT_IMPLEMENTED', Number(policy!.policy_revision));
  }

  let policyVersion = policy ? Number(policy.policy_revision) : policyVersionBase;
  const workspaceSyncProbe = action === 'read' && !resource.logId
    && (resource.portableCaseId === undefined || resource.portableCaseId === null)
    && input.purpose === 'sync';
  if (action === 'append' && !log) {
    if (typeof resource.portableCaseId !== 'string' || !resource.portableCaseId) {
      return deny('SCOPE_REQUIRED', policyVersion);
    }
    portableCaseId = resource.portableCaseId;
  }
  if (!portableCaseId && action !== 'audit_read' && !workspaceSyncProbe) return deny('SCOPE_REQUIRED', policyVersion);

  if (portableCaseId) {
    const binding = await client.query<{ status: string }>(
      'SELECT status FROM case_bindings WHERE workspace_id = $1 AND portable_case_id = $2',
      [auth.workspaceId, portableCaseId]
    );
    if (!binding.rows[0] || binding.rows[0].status !== 'active') return deny('CASE_NOT_FOUND', policyVersion);
    const casePolicy = await client.query<{ status: string; revision: string }>(
      'SELECT status, revision FROM case_policies WHERE workspace_id = $1 AND portable_case_id = $2',
      [auth.workspaceId, portableCaseId]
    );
    if (casePolicy.rows[0]) {
      const writeActions: ReadonlySet<WorkLogActionV2> = new Set([
        'append', 'edit', 'delete', 'restore', 'mark_client', 'share_external'
      ]);
      if (writeActions.has(action)) {
        if (casePolicy.rows[0].status === 'frozen') return deny('CASE_FROZEN', policyVersion);
        if (casePolicy.rows[0].status === 'archived') return deny('CASE_ARCHIVED', policyVersion);
      }
      policyVersion = Math.max(policyVersion, Number(casePolicy.rows[0].revision));
    }
  }

  // 5. 只认完整允许路径：P 空间仅所有者（成员管理不能把自己加进 P）
  if (auth.bindingKind !== 'owner' || ws.owner_user_id !== auth.accountUserId) {
    return deny('NOT_OWNER', policyVersion);
  }
  const logContext = { logId: resource.logId, portableCaseId, revision: resource.revision, channelId: resource.channelId };
  // P1-7：同步/工作区级 read 探针，仅验证所有者身份、开关与工作区级拒绝；不要求具体案件范围。
  if (workspaceSyncProbe) {
    return {
      allow: true, reasonCode: 'OK', policyVersion, validUntil: null,
      fieldMask: ['sync']
    };
  }

  if (action === 'ai_use') return deny('AI_USE_DISABLED', policyVersion);
  if (action === 'share_external') return deny('ACTION_NOT_GRANTED', policyVersion);

  if (EXTRA_ACTIONS.has(action)) {
    const privilege = await effectivePrivilege(client, auth, action, logContext, now);
    if (!privilege.allowed) {
      // 兼容在创建时未落模板特权的旧测试空间：仅对本人新建的个人空间所有者，默认额外动作仍需显式模板。
      return deny('ACTION_NOT_GRANTED', policyVersion);
    }
    if (action === 'client_export') {
      if (log && (!policy || !policy.client_visible || log.client_visible === false)) {
        return deny('CLIENT_VISIBLE_REQUIRED', policyVersion);
      }
      if (input.watermarkPinned) {
        if (!log || log.deleted) return deny('DELETED', policyVersion);
        if (!policy || policy.audience !== 'personal' || policy.client_visible !== true) {
          return deny('CLIENT_VISIBLE_REQUIRED', policyVersion);
        }
        // 即使水位版本当时可对客，当前最新策略撤回 client_visible 后也不得继续外泄。
        const latest = await client.query<LogPolicyRow>(
          'SELECT * FROM log_policy_versions WHERE workspace_id = $1 AND log_id = $2 ORDER BY revision DESC LIMIT 1',
          [auth.workspaceId, resource.logId]
        );
        const current = latest.rows[0];
        if (!current || current.audience !== 'personal' || current.client_visible !== true) {
          return deny('CLIENT_VISIBLE_REQUIRED', policyVersion);
        }
      }
    }
    if (action === 'mark_client') {
      if (log) {
        if (log.author_member_uuid !== auth.memberUuid) return deny('NOT_AUTHOR', policyVersion);
        if (log.deleted) return deny('DELETED', policyVersion);
      }
    }
    if (action === 'log_backup' && !log) {
      // backup 可按 case 范围预览；清单具体条目再逐条判断。
    }
    return {
      allow: true, reasonCode: 'OK', policyVersion, validUntil: privilege.validUntil,
      fieldMask: action === 'audit_read' ? [] : ['logId', 'logDate', 'content', 'revision', 'clientVisible'],
      ...(log ? { log } : {}), ...(policy ? { policy } : {}), ...(log ? { logDate: log.log_date } : {})
    };
  }

  // 6. 基础动作：个人空间仅本人记录；普通删除/恢复只限本人创建
  if (log && log.author_member_uuid !== auth.memberUuid) return deny('NOT_AUTHOR', policyVersion);
  const deleted = log?.deleted === true;

  if (action === 'view_deleted') {
    if (!log) {
      // 已删除列表：个人所有者可按案件查看已删元数据（不含正文）。
      return {
        allow: true, reasonCode: 'OK', policyVersion, validUntil: null,
        fieldMask: ['logId', 'deletedAt']
      };
    }
    return {
      allow: true, reasonCode: 'OK', policyVersion, validUntil: null,
      fieldMask: ['logId', 'deletedAt'], log, policy, logDate: log.log_date
    };
  }

  if (action === 'read') {
    if (deleted) return deny('DELETED', policyVersion);
    return {
      allow: true, reasonCode: 'OK', policyVersion, validUntil: null,
      fieldMask: ['logId', 'portableCaseId', 'logDate', 'content', 'revision', 'clientVisible', 'audience', 'authorMemberUuid', 'deleted'],
      ...(log ? { log, logDate: log.log_date } : {}), ...(policy ? { policy } : {})
    };
  }

  if (action === 'append') {
    if (log) return deny('ALREADY_EXISTS', policyVersion);
    return { allow: true, reasonCode: 'OK', policyVersion, validUntil: null, fieldMask: ['logId', 'logDate', 'content', 'revision', 'clientVisible', 'audience'] };
  }

  if (!log) return deny('LOG_NOT_FOUND', policyVersion);

  if (action === 'edit') {
    if (deleted) return deny('DELETED', policyVersion);
    return {
      allow: true, reasonCode: 'OK', policyVersion, validUntil: null, fieldMask: ['logDate', 'content', 'clientVisible'],
      log, policy, logDate: log.log_date
    };
  }

  if (action === 'delete') {
    if (deleted) return deny('DELETED', policyVersion);
    return { allow: true, reasonCode: 'OK', policyVersion, validUntil: null, fieldMask: ['logId', 'deleted'], log, policy, logDate: log.log_date };
  }

  if (action === 'history') {
    if (deleted && !(await hasOwnerBase(auth))) return deny('ACTION_NOT_GRANTED', policyVersion);
    // 个人所有者可看本人历史；已删历史仍需按当前策略确认
    return {
      allow: true, reasonCode: 'OK', policyVersion, validUntil: null, fieldMask: deleted ? ['metadata'] : ['revision', 'logDate', 'content', 'deleted'],
      log, policy, logDate: log.log_date
    };
  }

  if (action === 'restore') {
    return {
      allow: true, reasonCode: 'OK', policyVersion, validUntil: null, fieldMask: ['logDate', 'content', 'revision', 'clientVisible'],
      log, policy, logDate: log.log_date
    };
  }

  return deny('ACTION_NOT_GRANTED', policyVersion);
}

async function hasOwnerBase(auth: AuthContext): Promise<boolean> {
  return auth.bindingKind === 'owner';
}

export function defaultOwnerExtraActions(): readonly WorkLogActionV2[] {
  return OWNER_DEFAULT_EXTRA_ACTIONS;
}
