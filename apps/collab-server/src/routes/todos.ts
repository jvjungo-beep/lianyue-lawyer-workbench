import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import type { CollabConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { appendTodoEvent, createTodo, lockTodos } from '../todoDomain.js';
import { parseWith, preservedText, stableIdSchema, writeRequestFields } from '../validation.js';
import { executeWrite } from './helpers.js';

const createSchema = z.object({
  ...writeRequestFields,
  todoId: stableIdSchema,
  portableCaseId: stableIdSchema.nullable(),
  title: preservedText(200),
  content: preservedText(4_000),
  assigneeMemberUuid: z.string().uuid().nullable(),
  aliases: z.array(z.string().min(1).max(200)).max(50).optional(),
  sourceDailyItemId: stableIdSchema.nullable().optional(),
  dueAt: z.string().datetime().optional(),
  source: z.enum(['workbench','wechat']).optional(),
  caseNameSnapshot: z.string().max(500).optional(),
  memberUuid: z.string().uuid().nullable().optional(),
  operatorPersonKey: z.string().max(500).nullable().optional()
}).strict();

const eventSchema = z.object({
  ...writeRequestFields,
  eventId: z.string().uuid(),
  type: z.enum(['accepted', 'completed', 'reopened', 'comment', 'cancelled', 'reassigned']),
  baseStatusEventId: z.string().uuid().nullable().optional(),
  expectedStatusVersion: z.number().int().nonnegative().optional(),
  comment: preservedText(4_000).nullable().optional(),
  assigneeMemberUuid: z.string().uuid().nullable().optional()
}).strict().superRefine((body, context) => {
  if (body.type === 'comment' && (typeof body.comment !== 'string' || body.comment.trim().length === 0)) {
    context.addIssue({ code: 'custom', message: 'A comment event requires non-blank comment text.' });
  }
  if (body.type === 'comment' && body.baseStatusEventId !== undefined) {
    context.addIssue({ code: 'custom', message: 'Comment events must not carry a status base.' });
  }
  if (body.type !== 'comment' && body.baseStatusEventId === undefined) {
    context.addIssue({ code: 'custom', message: 'Status events require an explicit baseStatusEventId, including null.' });
  }
  if (body.type !== 'comment' && body.expectedStatusVersion === undefined) {
    context.addIssue({ code: 'custom', message: 'Status events require expectedStatusVersion.' });
  }
  if (body.type !== 'comment' && body.comment !== undefined && body.comment !== null && body.comment.length > 4_000) {
    context.addIssue({ code: 'custom', message: 'Comment is too long.' });
  }
});

export function registerTodoRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.post('/v1/workspaces/:workspaceId/todos', async (request) => {
    const body = parseWith(createSchema, request.body);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'create_todo', operationType: 'team_todo', targetType: 'team_todo', targetId: body.todoId,
      eventCount: 1,
      lock: (client) => lockTodos(client, requireAuth(request).workspaceId, [body.todoId]),
      handler: (context) => createTodo(context, body)
    });
  });

  app.post('/v1/workspaces/:workspaceId/todos/:todoId/events', async (request) => {
    const body = parseWith(eventSchema, request.body);
    const params = parseWith(z.object({ workspaceId: z.string(), todoId: stableIdSchema }).strict(), request.params);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: `todo_${body.type}`, operationType: 'team_todo_event', targetType: 'team_todo', targetId: params.todoId,
      eventCount: 1,
      lock: (client) => lockTodos(client, requireAuth(request).workspaceId, [params.todoId]),
      handler: (context) => appendTodoEvent(context, params.todoId, body)
    });
  });
}
