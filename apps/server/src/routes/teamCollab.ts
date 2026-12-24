import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  localDateString,
  type TeamLogAction,
  type CaseLogUpdateInput,
  type CaseTodosLogsBatchOperation,
  type CaseTodosLogsDeleteInput,
  type ConvertDeadlineToLogInput,
  type CreateTeamTodoInput,
  type AddTeamTodoEventInput,
  type TeamTodoConfigPatch
} from '@litigation/shared';
import { monitorTeamLogs } from '../modules/teamCollab/watch.js';
import { teamLogs } from '../modules/teamCollab/logSync.js';
import { getCaseRow } from '../db.js';
import { caseEvents } from '../caseManager.js';
import { bindings, sharedNodes, changeSharedNode } from '../sharedLedger.js';
import {
  addCaseLog,
  assignDailyCaseLog,
  CaseLogError,
  convertDeadlineToLog,
  getCaseLog,
  listCaseLogs,
  listPendingDailyCaseLogs,
  recordDailyCaseLog,
  updateCaseLog
} from '../caseLogService.js';
import { applyCaseTodosLogsBatch, getCaseTodosAndLogsSnapshot, validateAndBuildDeleteSummary } from '../caseTodosLogsBatchService.js';
import { exportCaseWorkLogs } from '../caseLogExporter.js';
import { AgentApprovalError, withAgentApproval } from '../agentApprovals.js';
import {
  addTeamTodoEvent,
  bindWechatUser,
  createTeamTodo,
  getTeamTodoConfig,
  getTeamTodoOverview,
  syncTeamTodos,
  updateTeamTodoConfig
} from '../teamTodoService.js';

/** 模块 3：团队办案日志与多用户任务管理（单案日志、待办转日志、双栏批量事务、客户日志导出、每日日志与团队待办）。 */
export function registerTeamCollabRoutes(app: FastifyInstance): void {
  async function writeCaseLogs<T>(reply: FastifyReply, action: () => T | Promise<T>) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof CaseLogError) {
        return reply.code(error.statusCode).send({
          error: error.message,
          ...(error.code ? { code: error.code } : {})
        });
      }
      throw error;
    }
  }
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/logs', async (req) => ({
    logs: listCaseLogs(req.params.caseId)
  }));
  app.post<{ Params: { caseId: string }; Body: Parameters<typeof addCaseLog>[1] }>('/api/cases/:caseId/logs', async (req, reply) =>
    writeCaseLogs(reply, () => {
      const log = addCaseLog(req.params.caseId, req.body);
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
      return log;
    }));
  app.patch<{ Params: { caseId: string; logId: string }; Body: CaseLogUpdateInput }>('/api/cases/:caseId/logs/:logId', async (req, reply) =>
    writeCaseLogs(reply, () => {
      const log = updateCaseLog(req.params.caseId, req.params.logId, req.body);
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
      return { log };
    }));
  app.delete<{ Params: { caseId: string; logId: string } }>('/api/cases/:caseId/logs/:logId', async (req, reply) => {
    const existing = getCaseLog(req.params.logId);
    if (!existing) return reply.code(404).send({ error: '未找到该工作日志' });
    if (existing.caseId !== req.params.caseId) {
      return reply.code(403).send({ code: 'CASE_SCOPE_VIOLATION', error: '禁止跨案删除其他案件的日志' });
    }
    const result = await withAgentApproval({
      tool: 'delete_case_log',
      sessionKind: 'mcp',
      sessionKey: req.params.caseId,
      args: { caseId: req.params.caseId, logId: req.params.logId },
      userDirect: req.headers['x-litigation-direct-user'] === '1'
    });
    caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'log_updated' });
    return result;
  });
  app.post<{ Params: { caseId: string; deadlineId: string }; Body: ConvertDeadlineToLogInput }>(
    '/api/cases/:caseId/deadlines/:deadlineId/to-log',
    async (req, reply) =>
      writeCaseLogs(reply, async () => {
        const { caseId, deadlineId } = req.params;
        const body = (req.body || {}) as ConvertDeadlineToLogInput;
        let sharedDeadline;
        if (deadlineId.startsWith('shared-')) {
          const match = bindings().filter((b) => b.case_id === caseId);
          const nodes = match.length ? await sharedNodes(req, match) : [];
          sharedDeadline = nodes.find((item) => item.id === deadlineId);
          if (!sharedDeadline) throw new CaseLogError('未找到该总控待办事项', 404);
        }
        const result = convertDeadlineToLog(caseId, deadlineId, body, sharedDeadline);
        if (sharedDeadline && body.completeDeadline !== false && sharedDeadline.status === 'pending') {
          try {
            const updatedShared = await changeSharedNode(
              req,
              deadlineId,
              'result',
              { result: result.log.content },
              body.expectedUpdatedAt || sharedDeadline.updatedAt
            );
            result.deadline = updatedShared;
            result.completed = updatedShared.status === 'done';
          } catch {
            // 共享总控若受权限或版本限制未能同步办结，保留已落库的本地工作日志。
          }
        }
        caseEvents.emit('case_update', { caseId, type: 'todos_logs_updated' });
        return result;
      })
  );
  app.get<{ Params: { caseId: string } }>('/api/cases/:caseId/todos-logs/snapshot', async (req, reply) =>
    writeCaseLogs(reply, async () => {
      const match = bindings().filter((b) => b.case_id === req.params.caseId);
      const shared = match.length ? await sharedNodes(req, match) : undefined;
      return getCaseTodosAndLogsSnapshot(req.params.caseId, shared);
    }));
  app.post<{
    Params: { caseId: string };
    Body: { operations?: CaseTodosLogsBatchOperation[]; defaultAuthorId?: string | null };
  }>('/api/cases/:caseId/todos-logs/batch', async (req, reply) =>
    writeCaseLogs(reply, () => {
      const result = applyCaseTodosLogsBatch(req.params.caseId, req.body?.operations || [], {
        defaultAuthorId: req.body?.defaultAuthorId ?? null
      });
      caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'todos_logs_updated' });
      return result;
    }));
  app.post<{ Params: { caseId: string }; Body: CaseTodosLogsDeleteInput }>(
    '/api/cases/:caseId/todos-logs/delete',
    async (req, reply) => {
      let summary: ReturnType<typeof validateAndBuildDeleteSummary>;
      try {
        summary = validateAndBuildDeleteSummary(req.params.caseId, req.body || {});
      } catch (error) {
        if (error instanceof CaseLogError) {
          return reply.code(error.statusCode).send({
            error: error.message,
            ...(error.code ? { code: error.code } : {})
          });
        }
        throw error;
      }
      try {
        const result = await withAgentApproval({
          tool: 'delete_case_todos_logs',
          sessionKind: 'mcp',
          sessionKey: req.params.caseId,
          args: {
            caseId: req.params.caseId,
            deadlineIds: summary.deadlineIds,
            logIds: summary.logIds,
            items: summary.items,
            reason: req.body?.reason
          },
          userDirect: req.headers['x-litigation-direct-user'] === '1'
        });
        caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'todos_logs_updated' });
        return result;
      } catch (error) {
        if (error instanceof AgentApprovalError && error.code === 'APPROVAL_REQUIRED') {
          return reply.code(409).send({
            code: error.code,
            approvalId: error.approvalId,
            risk: error.risk,
            error: error.message,
            items: summary.items
          });
        }
        throw error;
      }
    }
  );
  app.post<{ Params: { caseId: string } }>('/api/cases/:caseId/logs/export', async (req, reply) => {
    const caseRow = getCaseRow(req.params.caseId);
    if (!caseRow) return reply.code(404).send({ error: '案件不存在' });
    return writeCaseLogs(reply, async () => {
      const result = await exportCaseWorkLogs({
        caseId: req.params.caseId,
        caseName: caseRow.profile.caseName,
        rootPath: caseRow.rootPath
      });
      for (const document of [result.wordDocument, result.timelineDocument]) {
        if (document) caseEvents.emit('case_update', { caseId: req.params.caseId, type: 'doc_created', docId: document.id });
      }
      return result;
    });
  });
  app.get<{ Querystring: { date?: string } }>('/api/case-logs/daily', async (req, reply) => {
    try {
      return {
        logs: listCaseLogs(undefined, req.query?.date || localDateString()), pending: listPendingDailyCaseLogs()
      };
    } catch (error) {
      if (error instanceof CaseLogError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });
  app.post<{ Body: Parameters<typeof recordDailyCaseLog>[0] }>('/api/case-logs/daily', async (req, reply) =>
    writeCaseLogs(reply, () => recordDailyCaseLog(req.body)));
  app.post<{ Body: Parameters<typeof assignDailyCaseLog>[0] }>('/api/case-logs/daily/assign', async (req, reply) =>
    writeCaseLogs(reply, () => assignDailyCaseLog(req.body)));
  app.delete<{ Params: { batchId: string; itemId: string } }>('/api/case-logs/daily/:batchId/items/:itemId', async (req, reply) =>
    writeCaseLogs(reply, () => withAgentApproval({
      tool: 'delete_daily_case_log_item',
      sessionKind: 'workbench',
      sessionKey: 'daily-case-log',
      args: { batchId: req.params.batchId, itemId: req.params.itemId },
      userDirect: req.headers['x-litigation-direct-user'] === '1'
    })));

  // Team todos: local/private configuration + append-only shared item/event records
  async function teamTodoRoute(reply: FastifyReply, action: () => unknown | Promise<unknown>) {
    try {
      return await action();
    } catch (error) {
      const typed = error as Error & { statusCode?: number; code?: string; cause?: { code?: string } };
      const systemCode = typed.code || typed.cause?.code;
      const offline = new Set(['ENOENT', 'EACCES', 'EPERM', 'EIO', 'ENOTDIR', 'ENXIO', 'ENODEV', 'ESTALE', 'EBUSY', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'])
        .has(systemCode || '');
      const bindingConflict = /绑定.*冲突|冲突.*绑定/.test(typed.message || '');
      const statusCode = typed.statusCode || (offline ? 503 : bindingConflict ? 409 : 500);
      return reply.code(statusCode).send({
        error: typed.message || String(error),
        ...(statusCode === 409 ? { code: 'TEAM_TODO_CONFLICT' } : {})
      });
    }
  }
  monitorTeamLogs(app);
  app.post<{ Params: { caseId: string }; Body: TeamLogAction }>('/api/cases/:caseId/team-logs', async (req, reply) => {
    if (req.headers['x-litigation-direct-user'] !== '1') return reply.code(403).send({ error: '团队日志共享须由本机用户操作' });
    return teamTodoRoute(reply, async () => {
      const { logs, status, shared } = await teamLogs(req.params.caseId, req.body);
      return { logs, status, shared: [...shared] };
    });
  });
  app.get('/api/team-todos', async (_req, reply) => teamTodoRoute(reply, getTeamTodoOverview));
  app.post('/api/team-todos/sync', async (_req, reply) => teamTodoRoute(reply, syncTeamTodos));
  app.get('/api/team-todos/config', async (_req, reply) => teamTodoRoute(reply, getTeamTodoConfig));
  app.patch<{ Body: TeamTodoConfigPatch }>('/api/team-todos/config', async (req, reply) => teamTodoRoute(reply, () => updateTeamTodoConfig(req.body || {})));
  app.post('/api/team-todos/bindings', async (req, reply) => teamTodoRoute(reply, async () => {
    const body = (req.body || {}) as { fromUserId?: string; personKey?: string };
    return bindWechatUser(String(body.fromUserId || ''), String(body.personKey || ''));
  }));
  app.post<{ Body: CreateTeamTodoInput }>('/api/team-todos', async (req, reply) => teamTodoRoute(reply, () => createTeamTodo(req.body || {})));
  app.post<{ Params: { todoId: string }; Body: AddTeamTodoEventInput }>('/api/team-todos/:todoId/events', async (req, reply) =>
    teamTodoRoute(reply, () => addTeamTodoEvent(req.params.todoId, req.body || {})));

}
