import type { CaseLogEntry, TeamLogAction, TeamLogStatus } from '@litigation/shared';

export interface TeamLogRecords {
  caseId: string;
  logs: CaseLogEntry[];
  shared: string[];
}

export interface CaseLogView {
  timeline: CaseLogEntry[];
  customerExport: CaseLogEntry[];
  shared: string[];
  localCount: number;
  teamCount: number;
  totalCount: number;
}

/** 团队副本只进入工作台时间线；客户 Word/JPG 导出始终只使用本机日志。 */
export function buildCaseLogView(
  caseId: string,
  localLogs: CaseLogEntry[],
  team?: TeamLogRecords
): CaseLogView {
  const customerExport = localLogs.filter((entry) => !entry.teamReadOnly);
  const currentTeam = team?.caseId === caseId ? team : undefined;
  const teamLogs = currentTeam?.logs.filter((entry) => entry.teamReadOnly) ?? [];
  const timeline = [...customerExport, ...teamLogs].sort((a, b) =>
    b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)
  );
  return {
    timeline,
    customerExport,
    shared: currentTeam?.shared ?? [],
    localCount: customerExport.length,
    teamCount: teamLogs.length,
    totalCount: timeline.length
  };
}

export interface TeamLogQueryResult {
  logs: CaseLogEntry[];
  shared: string[];
  status: TeamLogStatus;
}

function isScopeConflict(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { status?: unknown }).status === 409);
}

/** scope 失效只补一次无 action/scope 的权威读取；原写操作绝不按旧 scope 自动重放。 */
export async function runTeamLogActionWithScopeRecovery(
  caseId: string,
  scope: string | undefined,
  action: Omit<TeamLogAction, 'scope'> | undefined,
  request: (caseId: string, action?: TeamLogAction) => Promise<TeamLogQueryResult>
): Promise<TeamLogQueryResult> {
  try {
    return await request(caseId, action ? { ...action, scope: scope || '' } : undefined);
  } catch (error) {
    if (!action || !isScopeConflict(error)) throw error;
    return request(caseId, undefined);
  }
}

/** 页签角标与可见时间线读取同一合并视图，禁止只按本机数组长度计数。 */
export async function readCaseLogCount(
  caseId: string,
  readLocal: () => Promise<CaseLogEntry[]>,
  readTeam: () => Promise<TeamLogRecords>
): Promise<number> {
  const [localLogs, team] = await Promise.all([readLocal(), readTeam()]);
  return buildCaseLogView(caseId, localLogs, team).totalCount;
}

export function caseLogDeleteNotice(shared: boolean): string {
  return shared
    ? '确认删除这条工作日志？已共享的日志会追加撤回通知，原文仍保留。'
    : '确认删除这条工作日志？删除后不可自动恢复。';
}
