import type { StandaloneTodoRecord } from '@litigation/shared';
import { ApiError } from './api/client';

interface StandaloneTodoActionDeps {
  complete: (id: string, expectedUpdatedAt: string) => Promise<unknown>;
  reschedule: (id: string, eventDate: string, expectedUpdatedAt: string) => Promise<unknown>;
  remove: (id: string, expectedUpdatedAt: string) => Promise<unknown>;
}

export type StandaloneTodoAction = 'complete' | 'reschedule' | 'delete';

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function receiptTodo(response: unknown): StandaloneTodoRecord {
  const todo = (response as { todo?: StandaloneTodoRecord } | null)?.todo;
  if (!todo) throw new Error('结果待核实：服务端未返回可核对的未立项事项，请重读原事项');
  return todo;
}

export async function runStandaloneTodoAction(input: {
  action: StandaloneTodoAction;
  todo: StandaloneTodoRecord;
  eventDate?: string;
  confirmed?: boolean;
}, deps: StandaloneTodoActionDeps): Promise<StandaloneTodoRecord> {
  let todo: StandaloneTodoRecord;
  if (input.action === 'complete') todo = receiptTodo(await deps.complete(input.todo.id, input.todo.updatedAt));
  else if (input.action === 'reschedule') {
    if (!input.eventDate || !validDate(input.eventDate)) throw new Error('请选择有效日期');
    todo = receiptTodo(await deps.reschedule(input.todo.id, input.eventDate, input.todo.updatedAt));
  } else {
    if (input.confirmed !== true) throw new Error('删除未立项提醒需要二次确认');
    todo = receiptTodo(await deps.remove(input.todo.id, input.todo.updatedAt));
  }
  const expectedStatus = input.action === 'complete' ? 'done' : input.action === 'delete' ? 'cancelled' : 'pending';
  const dateMatches = input.action !== 'reschedule' || todo.eventDate === input.eventDate;
  if (todo.id !== input.todo.id || todo.status !== expectedStatus || !dateMatches) {
    throw new Error('结果待核实：服务端回执与原事项不一致，请重读原事项，不会自动重发');
  }
  return todo;
}

export async function runStandaloneTodoActionAndRefresh(input: {
  action: StandaloneTodoAction;
  todo: StandaloneTodoRecord;
  eventDate?: string;
  confirmed?: boolean;
}, deps: StandaloneTodoActionDeps, refresh: () => unknown | Promise<unknown>): Promise<{
  todo: StandaloneTodoRecord;
  refreshError?: unknown;
}> {
  const todo = await runStandaloneTodoAction(input, deps);
  try {
    const refreshed = await refresh();
    if (refreshed === false) return { todo, refreshError: new Error('列表刷新失败') };
    return { todo };
  } catch (refreshError) {
    return { todo, refreshError };
  }
}

export function shouldRefreshStandaloneTodoAfterFailure(error: unknown): boolean {
  return !(error instanceof ApiError) || ![400, 401, 403].includes(error.status);
}

export function standaloneTodoActionFailureMessage(action: StandaloneTodoAction, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return '该事项已在其他页面变更，已请求重读清单，请按最新版本重新操作；旧版本不会自动重发。';
    if (error.status === 404) return '该事项已不存在，已请求重读清单；不能仅凭列表缺失判断本次操作已执行。';
    if (error.status === 400) return error.message;
    if (error.status === 401 || error.status === 403) return `无权操作该未立项事项：${error.message}`;
  }
  const actionLabel = action === 'complete' ? '办结' : action === 'reschedule' ? '改期' : '删除';
  return `${actionLabel}结果待核实：${error instanceof Error ? error.message : String(error)}；请重读原事项，不会自动重发`;
}
