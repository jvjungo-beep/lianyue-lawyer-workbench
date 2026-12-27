import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { requireFeatureFlag } from '../features.js';

/**
 * M5.2 分阶段开关服务端门禁：未开启的功能入口由服务端直接拒绝；
 * 即使在当前版本提前开启开关，未实施的团队/协作组/导入功能仍保持拒绝。
 */
export function registerLogFeatureGateRoutes(app: FastifyInstance, pool: DbPool): void {
  app.get('/v2/workspaces/:workspaceId/team/members', async (request) => {
    const auth = requireAuth(request);
    await requireFeatureFlag(pool, auth.workspaceId, 'teamLogs');
    throw new AppError(403, 'FORBIDDEN', 'Team work logs are not enabled in this release.', { reason: 'TEAM_NOT_IMPLEMENTED' });
  });
  app.get('/v2/workspaces/:workspaceId/channels', async (request) => {
    const auth = requireAuth(request);
    await requireFeatureFlag(pool, auth.workspaceId, 'caseChannels');
    throw new AppError(403, 'FORBIDDEN', 'Case channels are not enabled in this release.', { reason: 'CHANNEL_NOT_IMPLEMENTED' });
  });
  app.post('/v2/workspaces/:workspaceId/imports', async (request) => {
    const auth = requireAuth(request);
    await requireFeatureFlag(pool, auth.workspaceId, 'importEnabled');
    throw new AppError(403, 'FORBIDDEN', 'Selective migration is not enabled in this release.', { reason: 'IMPORT_NOT_IMPLEMENTED' });
  });
}
