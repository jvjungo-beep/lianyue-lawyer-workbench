import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { getWorkspaceFeatureFlags, setWorkspaceFeatureFlag } from '../features.js';
import { WORK_LOG_FEATURE_FLAGS, type WorkLogFeatureFlag } from '@litigation/shared';

function usage(): never {
  console.error('用法: tsx src/cli/feature-flag.ts <workspaceId> [flag=on|off ...]');
  console.error(`可用开关: ${WORK_LOG_FEATURE_FLAGS.join(', ')}（默认全部关闭，按工作区灰度）`);
  process.exit(1);
}

const [workspaceId, ...assignments] = process.argv.slice(2);
if (!workspaceId) usage();
const config = loadConfig();
const pool = createPool(config);
try {
  const exists = await pool.query('SELECT 1 FROM workspaces WHERE workspace_id = $1', [workspaceId]);
  if (exists.rowCount !== 1) {
    console.error(`工作区不存在：${workspaceId}`);
    process.exit(1);
  }
  for (const assignment of assignments) {
    const [flag, value] = assignment.split('=');
    if (!flag || !(WORK_LOG_FEATURE_FLAGS as readonly string[]).includes(flag) || !['on', 'off'].includes(value ?? '')) {
      usage();
    }
    await setWorkspaceFeatureFlag(pool, {
      workspaceId, flag: flag as WorkLogFeatureFlag, enabled: value === 'on', updatedBy: 'operator-cli'
    });
    console.log(`${workspaceId} ${flag}=${value === 'on' ? 'on' : 'off'}`);
  }
  const flags = await getWorkspaceFeatureFlags(pool, workspaceId);
  console.log(JSON.stringify({ workspaceId, flags }, null, 2));
} finally {
  await pool.end();
}
