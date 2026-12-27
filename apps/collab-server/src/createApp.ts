import Fastify, { type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { loadConfig, type CollabConfig } from './config.js';
import { createPool, type DbPool } from './db.js';
import { AppError, normalizeUnknownError, sendError } from './errors.js';
import { registerAuthentication } from './auth.js';
import { registerRateLimit } from './rateLimit.js';
import { assertDurability } from './writer.js';
import { registerOperationRoutes } from './routes/operations.js';
import { registerConfirmationRoutes } from './routes/confirmations.js';
import { registerLogRoutes } from './routes/logs.js';
import { registerTodoRoutes } from './routes/todos.js';
import { registerDailyRoutes } from './routes/daily.js';
import { registerSyncRoutes } from './routes/sync.js';
import { registerFolderCapabilityRoutes } from './routes/folderCapability.js';
import { registerV2ConfirmationRoutes } from './routes/confirmations.js';
import { registerLogSessionRoutes } from './routes/logSessions.js';
import { registerWorkLogRoutesV2 } from './routes/workLogsV2.js';
import { registerLogSyncRoutesV2 } from './routes/logSyncV2.js';
import { registerLogAuditRoutes } from './routes/logAudit.js';
import { registerLogFeatureGateRoutes } from './routes/logFeatureGates.js';

export interface CreateAppOptions {
  config?: CollabConfig;
  pool?: DbPool;
  logger?: boolean;
}

export interface CollabApp extends FastifyInstance {
  collabPool: DbPool;
  collabConfig: CollabConfig;
}

export async function createApp(options: CreateAppOptions = {}): Promise<CollabApp> {
  const config = options.config ?? loadConfig();
  const ownsPool = !options.pool;
  const pool = options.pool ?? createPool(config);
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: config.bodyLimit,
    genReqId: () => randomUUID()
  }) as unknown as CollabApp;
  app.collabPool = pool;
  app.collabConfig = config;

  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(body as Buffer);
      done(null, JSON.parse(text));
    } catch {
      done(new SyntaxError('Invalid UTF-8 or JSON.'), undefined);
    }
  });
  app.setErrorHandler((error, request, reply) => {
    const normalized = normalizeUnknownError(error);
    return sendError(reply, normalized, request.id);
  });
  app.setNotFoundHandler((request, reply) => {
    return sendError(reply, new AppError(404, 'NOT_FOUND', 'Route not found.'), request.id);
  });
  app.addHook('onClose', async () => {
    if (ownsPool) await pool.end();
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'collab-server',
    environment: config.env,
    durability: config.durabilityMode === 'isolated' ? 'isolated-non-production' : 'protected'
  }));
  app.get('/ready', async (_request, reply) => {
    try {
      const tables = await pool.query(`
        SELECT to_regclass('workspaces') AS workspaces, to_regclass('collab_events') AS events
      `);
      if (!tables.rows[0]?.workspaces || !tables.rows[0]?.events) {
        throw new AppError(503, 'NOT_READY', 'Database migrations are not complete.');
      }
      await assertDurability(pool, config);
      return { status: 'ready', writes: true };
    } catch (error) {
      const normalized = normalizeUnknownError(error);
      return sendError(reply, normalized.statusCode === 500
        ? new AppError(503, 'NOT_READY', 'Database or durability protection is not ready.')
        : normalized, _request.id);
    }
  });

  registerAuthentication(app, pool, config.serverInstanceId);
  registerRateLimit(app, config);
  registerOperationRoutes(app, pool, config);
  registerConfirmationRoutes(app, pool, config);
  registerLogRoutes(app, pool, config);
  registerTodoRoutes(app, pool, config);
  registerDailyRoutes(app, pool, config);
  registerSyncRoutes(app, pool, config);
  registerFolderCapabilityRoutes(app, pool, config);
  registerLogSessionRoutes(app, pool, config);
  registerV2ConfirmationRoutes(app, pool, config);
  registerWorkLogRoutesV2(app, pool, config);
  registerLogSyncRoutesV2(app, pool, config);
  registerLogAuditRoutes(app, pool, config);
  registerLogFeatureGateRoutes(app, pool);
  await app.ready();
  return app;
}
