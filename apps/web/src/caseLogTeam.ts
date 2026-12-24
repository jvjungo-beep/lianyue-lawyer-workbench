import type { CaseLogEntry, CollabScope, TeamLogAction, TeamLogStatus } from '@litigation/shared';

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

/** 私有模式保持旧坚果云只读合并；中央模式的 team 快照本身就是可授权编辑的正式来源。 */
export function buildCaseLogView(
  caseId: string,
  localLogs: CaseLogEntry[],
  team?: TeamLogRecords,
  scope: CollabScope = 'private'
): CaseLogView {
  const currentTeam = team?.caseId === caseId ? team : undefined;
  if (scope === 'team') {
    const records = new Map<string, CaseLogEntry>();
    for (const entry of [...localLogs, ...(currentTeam?.logs || [])]) {
      if (entry.caseId !== caseId || entry.deleted) continue;
      const previous = records.get(entry.id);
      if (!previous || (entry.revision ?? 0) >= (previous.revision ?? 0)) records.set(entry.id, entry);
    }
    const timeline = [...records.values()].sort((a, b) =>
      b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
    );
    return {
      timeline,
      customerExport: timeline,
      shared: timeline.map((entry) => entry.id),
      localCount: 0,
      teamCount: timeline.length,
      totalCount: timeline.length
    };
  }
  const customerExport = localLogs.filter((entry) => !entry.teamReadOnly && !entry.deleted);
  const teamLogs = currentTeam?.logs.filter((entry) => entry.teamReadOnly && !entry.deleted) ?? [];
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

export function shouldRunTeamLogBackgroundRead(input: {
  hidden: boolean;
  busy: boolean;
  preview: boolean;
}): boolean {
  return !input.hidden && !input.busy && !input.preview;
}

export interface TeamLogRunResult extends TeamLogQueryResult {
  /** true 表示原 action 未执行，仅完成了无 action 的权威读取。 */
  scopeRecovered: boolean;
}

const TEAM_LOG_SCOPE_CONFLICT_MESSAGES = new Set([
  '记录人、共享目录或案件已变化，请刷新',
  '记录人已变化，请刷新',
  '共享目录已变化，请刷新',
  '案件已变化，请刷新',
  '台账已切换',
  '台账已切换，请刷新'
]);

function isScopeConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { status?: unknown; message?: unknown };
  return candidate.status === 409
    && typeof candidate.message === 'string'
    && TEAM_LOG_SCOPE_CONFLICT_MESSAGES.has(candidate.message.trim());
}

/** 只有明确的身份/目录/案件/台账 scope 失效才补读；其他 409 原样抛出。 */
export async function runTeamLogActionWithScopeRecovery(
  caseId: string,
  scope: string | undefined,
  action: Omit<TeamLogAction, 'scope'> | undefined,
  request: (caseId: string, action?: TeamLogAction) => Promise<TeamLogQueryResult>
): Promise<TeamLogRunResult> {
  try {
    const result = await request(caseId, action ? { ...action, scope: scope || '' } : undefined);
    return { ...result, scopeRecovered: false };
  } catch (error) {
    if (!action || !isScopeConflict(error)) throw error;
    const refreshed = await request(caseId, undefined);
    return { ...refreshed, scopeRecovered: true };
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
    : '确认删除这条工作日志？删除后将保留历史版本，可从「已删除」中核对并恢复。';
}
