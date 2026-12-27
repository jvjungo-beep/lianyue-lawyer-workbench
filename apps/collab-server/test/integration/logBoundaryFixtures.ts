import { randomUUID } from 'node:crypto';
import type { DbPool } from '../../src/db.js';
import { hashToken } from '../../src/auth.js';
import type { WorkLogFeatureFlag } from '@litigation/shared';

/**
 * M0.2 合成样本工具：只使用隔离 PostgreSQL 与临时 schema，禁止真实案卷和生产数据。
 * 提供：两服务实例身份、同名异人、同一人两设备、A–F 六名人员、甲乙丙三案、
 * 51 条/200+ 事件、同事务隐藏对象、删除记录与冲突副本场景拼装能力。
 */

export interface SyntheticAccount {
  issuer: string;
  subject: string;
  displayName: string;
}

export const SYNTHETIC_ACCOUNTS: Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', SyntheticAccount> = {
  A: { issuer: 'synthetic-idp', subject: 'lawyer-a', displayName: '合成律师甲' },
  B: { issuer: 'synthetic-idp', subject: 'lawyer-b', displayName: '合成律师乙' },
  C: { issuer: 'synthetic-idp', subject: 'lawyer-c', displayName: '合成律师丙' },
  D: { issuer: 'synthetic-idp', subject: 'lawyer-d', displayName: '合成外部协作者丁' },
  E: { issuer: 'synthetic-idp', subject: 'lawyer-e', displayName: '合成助理戊' },
  F: { issuer: 'synthetic-idp', subject: 'lawyer-f', displayName: '合成助理己' }
};

export const SYNTHETIC_SAME_NAME_ACCOUNTS: readonly SyntheticAccount[] = [
  { issuer: 'synthetic-idp', subject: 'same-name-account-1', displayName: '同名律师' },
  { issuer: 'synthetic-idp', subject: 'same-name-account-2', displayName: '同名律师' }
];

export const SYNTHETIC_CASES = {
  jia: { portableCaseId: 'synthetic-case-jia', caseName: '合成甲案', caseNumber: 'SYN-JIA-001' },
  yi: { portableCaseId: 'synthetic-case-yi', caseName: '合成乙案', caseNumber: 'SYN-YI-001' },
  bing: { portableCaseId: 'synthetic-case-bing', caseName: '合成丙案', caseNumber: 'SYN-BING-001' }
} as const;

export async function seedSyntheticCases(pool: DbPool, workspaceId: string): Promise<void> {
  for (const item of Object.values(SYNTHETIC_CASES)) {
    await pool.query(`
      INSERT INTO case_bindings(workspace_id, portable_case_id, case_name, case_number)
      VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id, portable_case_id) DO NOTHING
    `, [workspaceId, item.portableCaseId, item.caseName, item.caseNumber]);
  }
}

export async function enableSyntheticFlags(
  pool: DbPool,
  workspaceId: string,
  flags: Partial<Record<WorkLogFeatureFlag, boolean>> = { personalSync: true }
): Promise<void> {
  for (const [flag, enabled] of Object.entries(flags)) {
    await pool.query(`
      INSERT INTO workspace_feature_flags(workspace_id, flag, enabled, updated_by)
      VALUES ($1,$2,$3,'synthetic-test')
      ON CONFLICT (workspace_id, flag) DO UPDATE SET enabled = excluded.enabled, updated_at = now()
    `, [workspaceId, flag, enabled === true]);
  }
}

export interface SeedLogInput {
  workspaceId: string;
  memberUuid: string;
  portableCaseId: string;
  logId: string;
  logDate: string;
  content: string;
  audience?: 'personal' | 'team' | 'channel';
  clientVisible?: boolean;
  deleted?: boolean;
  revision?: number;
  startSeq: number;
  transactionId?: string;
  transactionIndex?: number;
  transactionCount?: number;
  operationId?: string;
  action?: 'created' | 'updated' | 'deleted' | 'restored';
}

/** 直接向中央表写合成日志与事件，用于构造 51 条、200+ 事件与同事务隐藏对象。 */
export async function seedSyntheticLog(pool: DbPool, input: SeedLogInput): Promise<number> {
  const revision = input.revision ?? 1;
  const transactionId = input.transactionId ?? randomUUID();
  const transactionIndex = input.transactionIndex ?? 1;
  const transactionCount = input.transactionCount ?? 1;
  const operationId = input.operationId ?? `synthetic-op-${randomUUID()}`;
  const eventId = randomUUID();
  const action = input.action ?? (input.deleted ? 'deleted' : revision === 1 ? 'created' : 'updated');
  const audience = input.audience ?? 'personal';
  const clientVisible = input.clientVisible === true;
  const seq = input.startSeq + transactionIndex;
  const caseName = Object.values(SYNTHETIC_CASES).find((item) => item.portableCaseId === input.portableCaseId)?.caseName ?? '合成案';
  const caseNumber = Object.values(SYNTHETIC_CASES).find((item) => item.portableCaseId === input.portableCaseId)?.caseNumber ?? null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      INSERT INTO collab_operations(
        workspace_id, operation_id, actor_member_uuid, operation_type, target_type, target_id,
        original_epoch, request_authz_version, request_fingerprint, execution_id, status,
        receipt, last_seq, completed_at
      ) VALUES ($1,$2,$3,'work_log','work_log',$4,1,1,$5,$6,'committed','{}'::jsonb,$7,now())
      ON CONFLICT (workspace_id, operation_id) DO NOTHING
    `, [input.workspaceId, operationId, input.memberUuid, input.logId, '0'.repeat(64), randomUUID(), seq]);
    const payload = {
      logId: input.logId, portableCaseId: input.portableCaseId, caseName, caseNumber,
      logDate: input.logDate, content: input.deleted ? null : input.content,
      authorMemberUuid: input.memberUuid, revision, deleted: input.deleted === true,
      audience, clientVisible, sourceTodoId: null, sourceReference: null, sourceDailyItemId: null,
      lastSeq: seq
    };
    await client.query(`
      INSERT INTO collab_events(
        workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
        operation_id, object_type, object_id, previous_revision, new_revision, action,
        actor_member_uuid, payload
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,'work_log',$8,$9,$10,$11,$12,$13::jsonb)
    `, [
      input.workspaceId, seq, eventId, transactionId, transactionIndex, transactionCount,
      operationId, input.logId, revision > 1 ? revision - 1 : null, revision, action,
      input.memberUuid, JSON.stringify(payload)
    ]);
    const existing = await client.query<{ current_revision: string }>(
      'SELECT current_revision FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
      [input.workspaceId, input.logId]
    );
    if (!existing.rows[0]) {
      await client.query(`
        INSERT INTO work_logs(
          workspace_id, log_id, portable_case_id, case_name, case_number, log_date, content,
          author_member_uuid, current_revision, deleted, last_seq, client_visible, audience
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      `, [
        input.workspaceId, input.logId, input.portableCaseId, caseName, caseNumber, input.logDate,
        input.deleted ? null : input.content, input.memberUuid, revision, input.deleted === true,
        seq, clientVisible, audience
      ]);
    } else {
      await client.query(`
        UPDATE work_logs SET log_date=$3, content=$4, current_revision=$5, deleted=$6, last_seq=$7,
          client_visible=$8, audience=$9, updated_at=now(), deleted_at=CASE WHEN $6 THEN now() ELSE NULL END
        WHERE workspace_id=$1 AND log_id=$2
      `, [input.workspaceId, input.logId, input.logDate, input.deleted ? null : input.content,
        revision, input.deleted === true, seq, clientVisible, audience]);
    }
    await client.query(`
      INSERT INTO work_log_versions(
        workspace_id, log_id, revision, event_id, portable_case_id, case_name, case_number,
        log_date, content, author_member_uuid, operator_member_uuid, deleted
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11)
    `, [
      input.workspaceId, input.logId, revision, eventId, input.portableCaseId, caseName,
      caseNumber, input.logDate, input.deleted ? null : input.content, input.memberUuid,
      input.deleted === true
    ]);
    await client.query(`
      INSERT INTO log_policy_versions(
        workspace_id, log_id, revision, event_id, audience, channel_id, client_visible,
        classification, policy_revision, writer_member_uuid, actor_member_uuid
      ) VALUES ($1,$2,$3,$4,$5,NULL,$6,'internal',$7,$8,$8)
    `, [
      input.workspaceId, input.logId, revision, eventId, audience, clientVisible, revision, input.memberUuid
    ]);
    await client.query(`
      UPDATE workspace_heads SET head_seq = GREATEST(head_seq, $2), durable_seq = GREATEST(durable_seq, $2), updated_at = now()
      WHERE workspace_id = $1
    `, [input.workspaceId, seq]);
    await client.query('COMMIT');
    return seq;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** 批量 51 条当前记录（按需带多次修订以制造 200+ 事件）。 */
export async function seedBulkSyntheticLogs(pool: DbPool, input: {
  workspaceId: string;
  memberUuid: string;
  portableCaseId: string;
  count: number;
  revisionsPerLog?: number;
  datePrefix?: string;
}): Promise<{ lastSeq: number; logIds: string[]; events: number }> {
  const current = await pool.query<{ durable_seq: string }>(
    'SELECT durable_seq FROM workspace_heads WHERE workspace_id = $1', [input.workspaceId]
  );
  let seq = Number(current.rows[0]?.durable_seq ?? 0);
  const logIds: string[] = [];
  const revisions = Math.max(1, input.revisionsPerLog ?? 1);
  for (let index = 0; index < input.count; index += 1) {
    const logId = `synthetic-log-${String(index + 1).padStart(3, '0')}`;
    logIds.push(logId);
    const day = (index % 28) + 1;
    const logDate = `${input.datePrefix ?? '2026-11'}-${String(day).padStart(2, '0')}`;
    for (let revision = 1; revision <= revisions; revision += 1) {
      seq += 1;
      await seedSyntheticLog(pool, {
        workspaceId: input.workspaceId, memberUuid: input.memberUuid,
        portableCaseId: input.portableCaseId, logId, logDate,
        content: `合成正文-${index + 1}-v${revision}`, revision, startSeq: seq - 1
      });
    }
  }
  return { lastSeq: seq, logIds, events: input.count * revisions };
}

export function syntheticTokenHash(token: string): string {
  return hashToken(token);
}
