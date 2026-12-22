import type {
  CaseLogEntry, TeamLogAction, TeamLogStatus,
  CaseLogUpdateInput,
  CaseTodosLogsBatchOperation,
  CaseTodosLogsBatchResult,
  CaseTodosLogsDeleteInput,
  DailyCaseLogBatch,
  CaseProfile,
  CaseWorkLogExportResult,
  ConvertDeadlineToLogInput,
  ConvertDeadlineToLogResult,
  DeadlineRecord,
  TeamTodoOverview,
  TeamTodoConfig,
  TeamTodoConfigPatch,
  TeamTodoItem,
  CreateTeamTodoInput,
  AddTeamTodoEventInput
} from '@litigation/shared';
import { req } from './client';

/** 模块 3：团队办案日志与多用户任务管理（单案日志、待办转日志、双栏批量事务、每日日志与团队待办）。 */
export const teamCollabApi = {
  teamLogs: (caseId: string, action?: TeamLogAction) =>
    req<{ logs: CaseLogEntry[]; status: TeamLogStatus; shared: string[] }>(`/api/cases/${encodeURIComponent(caseId)}/team-logs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action ?? null)
    }),
  listCaseLogs: (caseId: string) =>
    req<{ logs: CaseLogEntry[] }>(`/api/cases/${encodeURIComponent(caseId)}/logs`),
  addCaseLog: (caseId: string, entry: { date: string; content: string; operationId: string; authorId: string }) =>
    req<CaseLogEntry>(`/api/cases/${encodeURIComponent(caseId)}/logs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry)
    }),
  updateCaseLog: (caseId: string, logId: string, patch: CaseLogUpdateInput) =>
    req<{ log: CaseLogEntry }>(`/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch)
    }),
  deleteCaseLog: (caseId: string, logId: string) =>
    req<{ id: string; caseId: string; deleted: true }>(`/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}`, {
      method: 'DELETE'
    }),
  convertDeadlineToLog: (caseId: string, deadlineId: string, payload: ConvertDeadlineToLogInput = {}) =>
    req<ConvertDeadlineToLogResult>(`/api/cases/${encodeURIComponent(caseId)}/deadlines/${encodeURIComponent(deadlineId)}/to-log`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }),
  getTodosLogsSnapshot: (caseId: string) =>
    req<{ caseId: string; profile: CaseProfile; deadlines: DeadlineRecord[]; logs: CaseLogEntry[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/todos-logs/snapshot`
    ),
  batchTodosLogs: (caseId: string, operations: CaseTodosLogsBatchOperation[], defaultAuthorId?: string | null) =>
    req<CaseTodosLogsBatchResult>(`/api/cases/${encodeURIComponent(caseId)}/todos-logs/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operations, defaultAuthorId })
    }),
  deleteTodosLogs: (caseId: string, payload: CaseTodosLogsDeleteInput) =>
    req<{ ok: boolean; deletedDeadlineIds: string[]; deletedLogIds: string[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/todos-logs/delete`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
    ),
  exportCaseWorkLogs: (caseId: string) =>
    req<CaseWorkLogExportResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/export`, { method: 'POST' }),
  getDailyCaseLogs: (date?: string) => req<{ logs: CaseLogEntry[]; pending: DailyCaseLogBatch[] }>(
    date ? `/api/case-logs/daily?date=${encodeURIComponent(date)}` : '/api/case-logs/daily'
  ),
  recordDailyCaseLog: (entry: { date: string; text: string; operationId: string; authorId: string }) =>
    req<DailyCaseLogBatch>('/api/case-logs/daily', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry)
    }),
  assignDailyCaseLog: (entry: { batchId: string; itemId: string; caseId?: string; unengaged?: boolean }) =>
    req<DailyCaseLogBatch>('/api/case-logs/daily/assign', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry)
    }),
  cancelDailyCaseLog: (entry: { batchId: string; itemId: string }) =>
    req<{ ok: true; removedBatch: boolean }>(
      `/api/case-logs/daily/${encodeURIComponent(entry.batchId)}/items/${encodeURIComponent(entry.itemId)}`,
      { method: 'DELETE' }
    ),

  // Team todos: local/private configuration and append-only shared records
  getTeamTodoOverview: () => req<TeamTodoOverview>('/api/team-todos'),
  syncTeamTodos: () => req<TeamTodoOverview>('/api/team-todos/sync', { method: 'POST', headers: { 'X-Litigation-Workbench': '1' } }),

  getTeamTodoConfig: () => req<TeamTodoConfig>('/api/team-todos/config'),
  updateTeamTodoConfig: (patch: TeamTodoConfigPatch) =>
    req<TeamTodoConfig>('/api/team-todos/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(patch)
    }),
  createTeamTodo: (input: CreateTeamTodoInput) =>
    req<TeamTodoItem>('/api/team-todos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(input)
    }),
  addTeamTodoEvent: (todoId: string, input: AddTeamTodoEventInput) =>
    req<TeamTodoItem>(`/api/team-todos/${encodeURIComponent(todoId)}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(input)
    }),
  bindWechatUser: (input: { fromUserId: string; personKey: string }) =>
    req<TeamTodoConfig>('/api/team-todos/bindings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(input)
    })
};
