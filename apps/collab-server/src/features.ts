import type { WorkLogFeatureFlag, WorkLogFeatureFlags } from '@litigation/shared';
import { WORK_LOG_FEATURE_FLAGS, defaultWorkLogFeatureFlags } from '@litigation/shared';
import type { DbClient, DbPool } from './db.js';
import { AppError } from './errors.js';

/** 服务端控制、按工作区灰度的功能开关。缺失行一律视为关闭。 */
export async function getWorkspaceFeatureFlags(
  client: DbPool | DbClient,
  workspaceId: string
): Promise<WorkLogFeatureFlags> {
  const flags = defaultWorkLogFeatureFlags();
  const result = await client.query<{ flag: WorkLogFeatureFlag; enabled: boolean }>(
    'SELECT flag, enabled FROM workspace_feature_flags WHERE workspace_id = $1',
    [workspaceId]
  );
  for (const row of result.rows) {
    if ((WORK_LOG_FEATURE_FLAGS as readonly string[]).includes(row.flag)) flags[row.flag] = row.enabled === true;
  }
  return flags;
}

export async function requireFeatureFlag(
  client: DbPool | DbClient,
  workspaceId: string,
  flag: WorkLogFeatureFlag
): Promise<void> {
  const flags = await getWorkspaceFeatureFlags(client, workspaceId);
  if (!flags[flag]) {
    throw new AppError(403, 'FEATURE_DISABLED', `工作区尚未开启功能开关 ${flag}。`, { flag });
  }
}

export async function setWorkspaceFeatureFlag(
  client: DbPool | DbClient,
  input: { workspaceId: string; flag: WorkLogFeatureFlag; enabled: boolean; updatedBy?: string }
): Promise<void> {
  if (!(WORK_LOG_FEATURE_FLAGS as readonly string[]).includes(input.flag)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Unknown feature flag.');
  }
  await client.query(`
    INSERT INTO workspace_feature_flags(workspace_id, flag, enabled, updated_by, updated_at)
    VALUES ($1, $2, $3, $4, now())
    ON CONFLICT (workspace_id, flag) DO UPDATE SET
      enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()
  `, [input.workspaceId, input.flag, input.enabled, input.updatedBy ?? null]);
}
