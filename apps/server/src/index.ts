import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import {
  acquireStorageRootLock,
  ensureStorageRoot,
  releaseAllStorageRootLocks,
  runtimeConfig,
  WORKSPACE_ROOT
} from './config.js';
import { closeDb, ensureWorkbenchUxSchema, getDb } from './db.js';
import { closeAllCaseWatchers } from './caseManager.js';
import { startIncrementalCaseScanner, stopIncrementalCaseScanner } from './incrementalCaseScanner.js';
import { startAutoCaseReconcile, stopAutoCaseReconcile } from './modules/caseManagement/autoReconcileService.js';
import { syncLedgerFiles } from './ledgerService.js';
import { flushLedgerRefresh, reconcileInterruptedTaskRuns } from './workflowService.js';
import { closeAllDshHarnesses } from './dshBridge.js';
import { MODEL_TASK_TIMEOUT_MS } from './modelProvider.js';
import { listActiveAgentRunIds } from './agentRunRegistry.js';
import { AgentApprovalError } from './agentApprovals.js';
import { registerAllAgentExecutors } from './agentApprovalExecutors.js';
import { startWechatChannel, stopWechatChannel } from './wechatChannel/service.js';
import { isWorkbenchOrigin, registerLocalApiGuard } from './localApiGuard.js';
import { getWorkbenchBootstrapTicketForLauncher, workbenchBootstrapTicketFromEnv } from './workbenchSession.js';
import { closeCriminalReviewService } from './criminalReviewService.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerIntakeRoutes } from './routes/intake.js';
import { registerCasesAndDashboardRoutes } from './routes/casesAndDashboard.js';
import { registerTeamCollabRoutes } from './routes/teamCollab.js';
import { registerContractReviewRoutes } from './routes/contractReview.js';
import { registerRetainerRoutes } from './routes/retainer.js';
import { registerCaseAnalysisRoutes } from './routes/caseAnalysis.js';
import { registerDraftingRoutes } from './routes/drafting.js';
import { registerArchiveAndKnowledgeRoutes } from './routes/archiveAndKnowledge.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { verifyRetainerTemplateRegistry } from './templateRegistry.js';

export async function createApp() {
  ensureStorageRoot();
  await flushLedgerRefresh();
  getDb();
  ensureWorkbenchUxSchema();
  reconcileInterruptedTaskRuns(listActiveAgentRunIds());
  syncLedgerFiles();
  try {
    const registry = verifyRetainerTemplateRegistry();
    if (!registry.ok) {
      console.warn('[templateRegistry] 程序性材料模板注册表与实际模板不一致，请检查 assets/templates/registry.json 与 vendor 模板文件', registry);
    }
  } catch (error) {
    console.warn('[templateRegistry] 模板注册表读取失败，不影响服务启动:', error instanceof Error ? error.message : error);
  }

  const app = Fastify({
    logger: false,
    bodyLimit: 100 * 1024 * 1024,
    requestTimeout: MODEL_TASK_TIMEOUT_MS
  });
  registerAllAgentExecutors();
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof AgentApprovalError) {
      const statusCode = error.statusCode ?? (error.code === 'APPROVAL_REQUIRED' ? 409 : 403);
      return reply.code(statusCode).send({
        code: error.code,
        approvalId: error.approvalId,
        risk: error.risk,
        error: error.message
      });
    }
    reply.send(error);
  });
  app.addContentTypeParser('application/vnd.openxmlformats-officedocument.wordprocessingml.document', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
  app.addHook('onClose', async () => {
    try {
      await closeAllDshHarnesses();
      await closeCriminalReviewService();
      await stopIncrementalCaseScanner();
      await stopAutoCaseReconcile();
      await closeAllCaseWatchers();
      stopWechatChannel();
      await flushLedgerRefresh().catch(() => undefined);
      closeDb();
    } finally {
      releaseAllStorageRootLocks();
    }
  });

  registerLocalApiGuard(app);
  app.addHook('onRequest', async (req, reply) => {
    const requestPath = req.url.split('?', 1)[0];
    if (!runtimeConfig.kinglexEnabled && (requestPath === '/api/kinglex' || requestPath.startsWith('/api/kinglex/'))) {
      return reply.code(503).send({ code: 'KINGLEX_DISABLED', error: '金助理立案功能已临时停用；本地建案与委托手续不受影响' });
    }
  });
  await app.register(cors, {
    delegator: (req, callback) => callback(null, {
      origin: Boolean(req.headers.origin && isWorkbenchOrigin(req.headers.origin, req.headers.host)),
      allowedHeaders: ['Content-Type', 'X-Litigation-Workbench', 'X-Litigation-CSRF-Token', 'X-Source-Sha'],
      exposedHeaders: ['X-Source-Sha']
    })
  });
  await app.register(multipart, {
    limits: {
      fileSize: 80 * 1024 * 1024,
      files: 40
    }
  });

  // 8 + 1 模块化路由挂载（详细边界见 docs/architecture/modules.md）
  registerSystemRoutes(app);
  registerIntakeRoutes(app);
  registerCasesAndDashboardRoutes(app);
  registerTeamCollabRoutes(app);
  registerContractReviewRoutes(app);
  registerRetainerRoutes(app);
  registerTemplateRoutes(app);
  registerCaseAnalysisRoutes(app);
  registerDraftingRoutes(app);
  registerArchiveAndKnowledgeRoutes(app);

  // Serve built web frontend if present (single-port production mode)
  const webDist = process.env.WORKBENCH_WEB_DIST
    ? path.resolve(process.env.WORKBENCH_WEB_DIST)
    : path.join(WORKSPACE_ROOT, 'apps/web/dist');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      cacheControl: false,
      setHeaders: (res, filePath) => {
        // index.html 必须每次回源校验，避免浏览器启发式缓存旧前端导致「按钮点了没反应」；
        // 带内容哈希的 JS/CSS 资源可长缓存
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      }
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'API route not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  startIncrementalCaseScanner();
  startAutoCaseReconcile();
  startWechatChannel();
  return app;
}

async function startServer() {
  const releaseStartupLock = acquireStorageRootLock();
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    app = await createApp();
    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      try {
        await app!.close();
      } catch (err) {
        console.error('[shutdown] error closing app:', err);
      }
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    await app.listen({ port: runtimeConfig.port, host: '127.0.0.1' });
    console.log(
      `[连越律师工作台 Server] listening on http://127.0.0.1:${runtimeConfig.port} | storage=${runtimeConfig.caseStorageRoot} | engine=${runtimeConfig.agentEngine} | model=${runtimeConfig.chatModel}`
    );
    if (!workbenchBootstrapTicketFromEnv()) {
      console.log(
        `[连越律师工作台 Server] 首次打开请使用一次性启动地址（敏感信息，请勿将 stdout 重定向到共享/低权限日志）：http://127.0.0.1:${runtimeConfig.port}/#wb_bootstrap=${getWorkbenchBootstrapTicketForLauncher()}`
      );
    }
  } catch (error) {
    if (app) await app.close().catch(() => undefined);
    else releaseStartupLock();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
