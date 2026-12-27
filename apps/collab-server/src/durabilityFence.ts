import type { PoolClient } from 'pg';
import type { CollabConfig } from './config.js';
import type { DbPool } from './db.js';
import { AppError } from './errors.js';

/**
 * 持久化保护检查（设计 §6.2/§11 M1.3）。
 * - isolated 只允许隔离/测试环境，回执永远不构成生产确认；
 * - postgres-sync 必须要求 remote_apply，并在指定同步备机（pg_stat_replication）
 *   上确认 streaming、同步候选且已回放 WAL。
 */
export async function assertDurability(client: PoolClient | DbPool, config: CollabConfig): Promise<void> {
  if (config.productionProtectionError) {
    throw new AppError(503, 'DURABILITY_NOT_READY', config.productionProtectionError);
  }
  if (config.durabilityMode === 'isolated') {
    if (config.env === 'production') throw new AppError(503, 'DURABILITY_NOT_READY', 'Isolated durability is forbidden in production.');
    return;
  }
  if (config.durabilityMode !== 'postgres-sync' || !config.durabilityStandbyName) {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'No protected durability mode is configured.');
  }
  const settings = await client.query<{ synchronous_commit: string }>('SHOW synchronous_commit');
  if (settings.rows[0]?.synchronous_commit !== 'remote_apply') {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'synchronous_commit must be remote_apply for protected durability.');
  }
  const fsyncSettings = await client.query<{ fsync: string }>('SHOW fsync');
  if (fsyncSettings.rows[0]?.fsync !== 'on') {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'fsync must be on for protected durability.');
  }
  const replica = await client.query<{
    replay_lsn: string | null; sync_state: string; state: string;
  }>(`
    SELECT replay_lsn, sync_state, state
    FROM pg_stat_replication
    WHERE application_name = $1
      AND state = 'streaming'
      AND sync_state IN ('sync', 'quorum')
      AND sync_priority > 0
    LIMIT 1
  `, [config.durabilityStandbyName]);
  const row = replica.rows[0];
  if (!row || !row.replay_lsn) {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'The configured synchronous replica is not currently persistent and streaming.');
  }
}

/**
 * 连续保护水位 H 缺口检查：上一笔提交尚未获得保护确认时禁止继续推进头序号，
 * 防止并发写入越过缺口或把未保护序号宣称为 durable。
 */
export function assertContinuousDurability(
  config: CollabConfig,
  headSeq: number,
  durableSeq: number
): void {
  if (!Number.isSafeInteger(headSeq) || !Number.isSafeInteger(durableSeq) || durableSeq < 0 || headSeq < durableSeq) {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'Workspace durability watermark is inconsistent.');
  }
  if (config.durabilityMode === 'postgres-sync' && headSeq !== durableSeq) {
    throw new AppError(503, 'DURABILITY_NOT_READY',
      'A committed sequence gap is not yet protected by the synchronous standby; writes are paused.', {
        headSeq, durableSeq
      });
  }
}

export interface DurabilityEvidence {
  protectionLevel: 'isolated' | 'protected';
  nonProduction: boolean;
}

export function durabilityEvidence(config: CollabConfig): DurabilityEvidence {
  return {
    protectionLevel: config.durabilityMode === 'postgres-sync' ? 'protected' : 'isolated',
    nonProduction: config.env !== 'production'
  };
}


/**
 * P2-1 主备/故障切换后的显式水位恢复工具（不自动执行）：
 * 仅当受保护复制配置齐全、连续缺口期间无新写入、且指定备机已回放至当前 WAL 时，
 * 在持有工作区头锁的事务中把 durable_seq 推进到 head_seq；否则拒绝并保持停写。
 */
export async function reconcileDurableWatermark(
  client: PoolClient | DbPool,
  config: CollabConfig,
  workspaceId: string
): Promise<{ headSeq: number; durableSeq: number; advanced: boolean }> {
  if (config.durabilityMode !== 'postgres-sync') {
    throw new AppError(409, 'DURABILITY_NOT_READY', 'Only postgres-sync workspaces use a protected durable watermark.');
  }
  const ownsClient = 'connect' in client;
  const conn = ownsClient ? await (client as DbPool).connect() : client as PoolClient;
  try {
    await conn.query('BEGIN');
    const head = await conn.query<{ head_seq: string; durable_seq: string }>(`
      SELECT head_seq, durable_seq FROM workspace_heads WHERE workspace_id = $1 FOR UPDATE
    `, [workspaceId]);
    if (!head.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
    const headSeq = Number(head.rows[0].head_seq);
    const durableSeq = Number(head.rows[0].durable_seq);
    if (durableSeq > headSeq) throw new AppError(503, 'DURABILITY_NOT_READY', 'Durable watermark exceeds head sequence.');
    if (durableSeq === headSeq) {
      await conn.query('COMMIT');
      return { headSeq, durableSeq, advanced: false };
    }
    await assertDurability(conn, config);
    const caughtUp = await conn.query<{ ok: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_replication
        WHERE application_name = $1 AND state = 'streaming'
          AND sync_state IN ('sync', 'quorum') AND sync_priority > 0
          AND replay_lsn IS NOT NULL
          AND pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) <= 0
      ) AS ok
    `, [config.durabilityStandbyName]);
    if (caughtUp.rows[0]?.ok !== true) {
      await conn.query('ROLLBACK');
      throw new AppError(503, 'DURABILITY_NOT_READY',
        'Synchronous standby has not replayed through the current WAL; durable watermark was not advanced.');
    }
    await conn.query(`
      UPDATE workspace_heads SET durable_seq = head_seq, updated_at = now() WHERE workspace_id = $1
    `, [workspaceId]);
    await conn.query('COMMIT');
    return { headSeq, durableSeq: headSeq, advanced: true };
  } catch (error) {
    await conn.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    if (ownsClient) (conn as PoolClient).release();
  }
}
