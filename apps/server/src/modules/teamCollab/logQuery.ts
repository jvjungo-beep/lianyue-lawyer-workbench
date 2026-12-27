import type { DatabaseSync } from 'node:sqlite';
import type { WorkLogActionV2, WorkLogV2ClientLog } from '@litigation/shared';
import { listCaseLogs } from '../../caseLogService.js';
import {
  WorkLogV2Error, decryptProjectionRowV2, ensureLogLocalSchemaV2, getProfilePublicV2,
  isLogTakenOverByV2, listProjectionRowsV2, recordAuthorityV2
} from './logLocalStoreV2.js';
import { getProfileKey, requireWorkLogProfileRow } from './logProfiles.js';
import { assertWorkLogProfileReadableV2 } from './logSyncV2.js';

const OWNER_ACTIONS: WorkLogActionV2[] = [
  'read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
  'client_export', 'log_backup', 'mark_client', 'audit_read'
];

export function projectedActions(profileFeatureFlags: { personalSync: boolean }): WorkLogActionV2[] {
  return profileFeatureFlags.personalSync ? [...OWNER_ACTIONS] : [];
}

export function resolveCaseMappingForProfile(
  db: DatabaseSync,
  profileId: string,
  input: { localCaseId?: string | null; portableCaseId?: string | null }
): { localCaseId: string | null; portableCaseId: string | null; ambiguous: boolean } {
  ensureLogLocalSchemaV2(db);
  if (input.portableCaseId) {
    const rows = db.prepare(
      'SELECT local_case_id FROM log_case_links_v2 WHERE profile_id=? AND portable_case_id=? AND confirmed=1'
    ).all(profileId, input.portableCaseId) as Array<{ local_case_id: string }>;
    if (rows.length > 1) return { localCaseId: null, portableCaseId: input.portableCaseId, ambiguous: true };
    return { localCaseId: rows[0]?.local_case_id ?? null, portableCaseId: input.portableCaseId, ambiguous: false };
  }
  if (input.localCaseId) {
    const row = db.prepare(
      'SELECT portable_case_id FROM log_case_links_v2 WHERE profile_id=? AND local_case_id=? AND confirmed=1'
    ).get(profileId, input.localCaseId) as { portable_case_id: string } | undefined;
    return {
      localCaseId: input.localCaseId,
      portableCaseId: row?.portable_case_id ?? null,
      ambiguous: false
    };
  }
  return { localCaseId: null, portableCaseId: null, ambiguous: false };
}

/** 统一读视图：本机来源与个人同步投影并列，不混用同一 ID，映射歧义不猜测、不回落未委托。 */
export function listUnifiedWorkLogsV2(
  db: DatabaseSync,
  input: {
    profileId: string;
    localCaseId?: string | null;
    portableCaseId?: string | null;
    date?: string;
    now?: Date;
  }
): {
  items: WorkLogV2ClientLog[];
  sources: { local_only: number; personal_sync: number };
  mapping: { localCaseId: string | null; portableCaseId: string | null; ambiguous: boolean };
} {
  ensureLogLocalSchemaV2(db);
  const profile = getProfilePublicV2(db, input.profileId);
  if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  const mapping = resolveCaseMappingForProfile(db, input.profileId, input);
  if (mapping.ambiguous) {
    throw new WorkLogV2Error('该跨机案件对应多个本机案件，映射待匹配，不能自动选择', 409, 'CASE_MAPPING_PENDING');
  }
  if (!input.localCaseId && !input.portableCaseId) {
    throw new WorkLogV2Error('必须明确案件范围', 400, 'SCOPE_REQUIRED');
  }
  if (input.localCaseId && !mapping.portableCaseId) {
    throw new WorkLogV2Error('本机案件尚未绑定跨机标识，请先确认映射', 409, 'CASE_MAPPING_REQUIRED');
  }
  const readable = (() => {
    try {
      assertWorkLogProfileReadableV2(db, input.profileId, input.now ?? new Date());
      return true;
    } catch (error) {
      if (error instanceof WorkLogV2Error && ['PROFILE_NOT_SYNCED'].includes(error.code)) return false;
      throw error;
    }
  })();
  const key = getProfileKey(input.profileId);
  const items: WorkLogV2ClientLog[] = [];
  const seen = new Set<string>();
  let personalCount = 0;
  let localCount = 0;
  if (readable) {
    for (const row of listProjectionRowsV2(db, input.profileId)) {
      if (row.portable_case_id !== mapping.portableCaseId) continue;
      if (input.date && row.log_date !== input.date) continue;
      if (row.deleted === 1) continue;
      const payload = decryptProjectionRowV2(key, row);
      if (payload.audience !== 'personal') continue;
      const logId = String(payload.logId ?? row.log_id);
      if (seen.has(logId)) continue;
      seen.add(logId);
      personalCount += 1;
      items.push({
        id: logId,
        logId,
        caseId: mapping.localCaseId,
        portableCaseId: row.portable_case_id,
        caseName: String(payload.caseName ?? ''),
        date: String(payload.logDate ?? row.log_date ?? ''),
        content: String(payload.content ?? ''),
        authorId: null,
        authorName: null,
        authorMemberUuid: typeof payload.authorMemberUuid === 'string' ? payload.authorMemberUuid : undefined,
        revision: Number(payload.revision ?? row.revision),
        deleted: false,
        audience: 'personal',
        clientVisible: payload.clientVisible === true,
        source: 'personal_sync',
        lastSeq: Number(payload.lastSeq ?? row.last_seq),
        allowedActions: projectedActions(profile.featureFlags)
      });
    }
  }
  if (mapping.localCaseId) {
    const localLogs = listCaseLogs(mapping.localCaseId, input.date);
    for (const log of localLogs) {
      if (seen.has(log.id)) {
        throw new WorkLogV2Error('同一日志 ID 同时存在于本机与个人空间，权威位置冲突', 409, 'AUTHORITY_CONFLICT');
      }
      localCount += 1;
      items.push({
        id: log.id,
        logId: log.id,
        caseId: log.caseId,
        portableCaseId: mapping.portableCaseId,
        caseName: log.caseName,
        date: log.date,
        content: log.content,
        authorId: log.authorId ?? null,
        authorName: log.authorName ?? null,
        revision: log.revision ?? 1,
        deleted: false,
        audience: 'personal',
        clientVisible: log.clientVisible !== false,
        source: 'local_only',
        allowedActions: ['read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted']
      });
    }
  }
  items.sort((left, right) => right.date.localeCompare(left.date)
    || (right.lastSeq ?? 0) - (left.lastSeq ?? 0) || right.logId.localeCompare(left.logId));
  return {
    items,
    sources: { local_only: localCount, personal_sync: personalCount },
    mapping
  };
}

export function findProjectedLogV2(
  db: DatabaseSync,
  profileId: string,
  logId: string,
  options: { includeDeleted?: boolean; now?: Date } = {}
): { payload: Record<string, unknown>; row: ReturnType<typeof listProjectionRowsV2>[number] } | null {
  ensureLogLocalSchemaV2(db);
  assertWorkLogProfileReadableV2(db, profileId, options.now ?? new Date());
  const key = getProfileKey(profileId);
  const row = listProjectionRowsV2(db, profileId).find((item) => item.log_id === logId);
  if (!row) return null;
  if (row.deleted === 1 && options.includeDeleted !== true) return null;
  const payload = decryptProjectionRowV2(key, row);
  if (payload.audience !== 'personal') return null;
  return { payload, row };
}

export function listProjectedDeletedLogsV2(
  db: DatabaseSync,
  profileId: string,
  portableCaseId: string,
  now = new Date()
): Array<{ logId: string; portableCaseId: string; logDate: string; deletionRevision: number }> {
  ensureLogLocalSchemaV2(db);
  assertWorkLogProfileReadableV2(db, profileId, now);
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  return listProjectionRowsV2(db, profileId)
    .filter((row) => row.portable_case_id === portableCaseId && row.deleted === 1)
    .map((row) => ({
      logId: row.log_id, portableCaseId, logDate: row.log_date ?? '', deletionRevision: Number(row.revision)
    }));
}

/** 旧本机日志写入口的接管检查：已切到个人空间同步的案件禁止再经旧路径写入。 */
export function assertLocalCaseLogWritableV2(db: DatabaseSync, localCaseId: string): void {
  ensureLogLocalSchemaV2(db);
  const binding = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
    .get(localCaseId) as { portable_id: string } | undefined;
  const portableId = binding?.portable_id;
  if (!portableId) return;
  const authority = db.prepare(
    "SELECT 1 FROM case_log_authority_v2 WHERE portable_case_id=? AND authority IN ('personal_sync','team_sync') LIMIT 1"
  ).get(portableId);
  if (authority) {
    throw new WorkLogV2Error('该案件已启用个人空间同步，旧本机日志写入口已冻结，请使用新版协议', 426, 'CLIENT_UPGRADE_REQUIRED');
  }
}

export function assertLocalLogNotTakenOverV2(db: DatabaseSync, logId: string): void {
  if (isLogTakenOverByV2(db, logId)) {
    throw new WorkLogV2Error('该日志已由个人空间同步接管，旧本机入口禁止写入', 426, 'CLIENT_UPGRADE_REQUIRED');
  }
}

export function recordProjectedAuthorityV2(db: DatabaseSync, profileId: string, logId: string, portableCaseId: string | null): void {
  recordAuthorityV2(db, { profileId, logId, portableCaseId, authority: 'personal_sync' });
}

export function v2TakeoverPortableCaseId(db: DatabaseSync, localCaseId: string): string | null {
  ensureLogLocalSchemaV2(db);
  const binding = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
    .get(localCaseId) as { portable_id: string } | undefined;
  if (binding?.portable_id) {
    const authority = db.prepare(
      "SELECT 1 FROM case_log_authority_v2 WHERE portable_case_id=? AND authority IN ('personal_sync','team_sync') LIMIT 1"
    ).get(binding.portable_id);
    if (authority) return binding.portable_id;
  }
  // 也认本机用户确认过的 V2 案件映射，避免未写 _案件标识.md 的隔离夹具漏判接管。
  const linked = db.prepare(`
    SELECT l.portable_case_id AS portable_id FROM log_case_links_v2 l
    JOIN case_log_authority_v2 a ON a.portable_case_id = l.portable_case_id
    WHERE l.local_case_id=? AND l.confirmed=1 AND a.authority IN ('personal_sync','team_sync')
    ORDER BY l.updated_at DESC LIMIT 1
  `).get(localCaseId) as { portable_id: string } | undefined;
  return linked?.portable_id ?? null;
}

/** 旧导出 / 备份 / Agent / MCP 入口：个人空间同步接管的案件默认不给 V2 正文。 */
export function assertCaseNotV2LegacyExport(db: DatabaseSync, localCaseId: string): void {
  if (v2TakeoverPortableCaseId(db, localCaseId)) {
    throw new WorkLogV2Error(
      '个人空间同步案件暂不开放旧导出、备份或 Agent/MCP 入口，请在桌面端由本人核对 V2 清单后操作',
      403, 'V2_AGENT_DISABLED'
    );
  }
}

/**
 * Agent 对话上下文日志：默认不提供任何 V2 个人空间正文；只保留原 local_only 明文日志。
 * 未满足 ai_use 授权与最小片段条件时，V2 投影绝不进入提示词、检索或工具响应。
 */
export function listWorkLogsForAgentContext(db: DatabaseSync, caseId: string): ReturnType<typeof listCaseLogs> {
  // 显式不读取 log_projection_v2 / log_authority_v2 授权正文。
  return listCaseLogs(caseId);
}

export function requireProjectionProfile(db: DatabaseSync, profileId: string) {
  requireWorkLogProfileRow(db, profileId);
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  return profile;
}
