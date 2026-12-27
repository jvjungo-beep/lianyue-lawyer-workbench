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
