import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { reconcileDurableWatermark } from '../durabilityFence.js';

const [workspaceId] = process.argv.slice(2);
if (!workspaceId) {
  console.error('用法: tsx src/cli/durability.ts <workspaceId>');
  console.error('仅在受保护的 postgres-sync 主备环境、已确认旧主隔离且备机回放完成后手动执行。');
  process.exit(1);
}
const config = loadConfig();
if (config.durabilityMode !== 'postgres-sync') {
  console.error('当前 COLLAB_DURABILITY_MODE 不是 postgres-sync，拒绝执行水位恢复。');
  process.exit(1);
}
const pool = createPool(config);
try {
  const result = await reconcileDurableWatermark(pool, config, workspaceId);
  console.log(JSON.stringify({ workspaceId, ...result }));
} finally {
  await pool.end();
}
