import type { DashboardData, DeadlineRecord, TeamTodoOverview } from '@litigation/shared';

export interface ScheduleSourceReadStatus {
  state: 'idle' | 'loading' | 'ready' | 'stale' | 'error' | 'forbidden' | 'not_configured';
  asOf?: string;
  code?: string;
}

export type ScheduleSourceKey = 'local' | 'shared' | 'standalone' | 'team';
export type ScheduleSources = Record<ScheduleSourceKey, ScheduleSourceReadStatus>;

function applicableSources(sources: ScheduleSources, keys?: ScheduleSourceKey[]): ScheduleSourceReadStatus[] {
  return (keys || Object.keys(sources) as ScheduleSourceKey[]).map((key) => sources[key]);
}

export function canAssertScheduleEmpty(
  sources: ScheduleSources,
  entries: unknown[],
  _filtered = false,
  keys?: ScheduleSourceKey[]
): boolean {
  return entries.length === 0 && applicableSources(sources, keys).every((source) => source.state === 'ready' || source.state === 'not_configured');
}

export function scheduleEmptyMessage(
  sources: ScheduleSources,
  entries: unknown[],
  filtered = false,
  keys?: ScheduleSourceKey[]
): string {
  const selected = applicableSources(sources, keys);
  if (canAssertScheduleEmpty(sources, entries, filtered, keys)) return filtered ? '当前筛选下没有事项' : '当天没有安排';
  if (selected.some((source) => source.state === 'idle')) return '尚未读取日程';
  if (selected.some((source) => source.state === 'loading')) return '正在读取日程';
  return '来源不全，暂不能确认当天安排';
}

function lastSuccessLabel(asOf: string | undefined): string {
  if (!asOf) return '时间待核实';
  const date = new Date(asOf);
  if (!Number.isFinite(date.getTime())) return asOf;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(date);
}

export function scheduleSourceNotice(sources: ScheduleSources): string {
  const notices: string[] = [];
  for (const [key, label] of [['local', '本地案件待办'], ['shared', '共享台账'], ['standalone', '未立项'], ['team', '团队任务']] as const) {
    const status = sources[key];
    if (status.state === 'ready') continue;
    if (status.state === 'not_configured') {
      if (key === 'team') notices.push('未配置团队任务，当前仅统计已接入来源');
      continue;
    }
    if (status.state === 'idle' || status.state === 'loading') {
      notices.push(key === 'shared' && status.state === 'idle' ? '尚未读取日程' : '正在读取日程');
      continue;
    }
    if (status.state === 'forbidden') {
      notices.push(`${label}未授权或登录已过期，请在本机案件总控核对`);
      continue;
    }
    if (status.state === 'stale') {
      notices.push(`${label}上次读取 ${lastSuccessLabel(status.asOf)}，当前未更新`);
      continue;
    }
    notices.push(`${label}未载入，以下仅为已读取的安排`);
  }
  return Array.from(new Set(notices)).join('；');
}

function serverState(raw: unknown): ScheduleSourceReadStatus['state'] | undefined {
  if (raw === 'ready' || raw === 'not_configured' || raw === 'forbidden' || raw === 'error') return raw;
  return undefined;
}

function isAuthFailure(status: number | undefined): boolean {
  return status === 401 || status === 403;
}

export function deriveScheduleSources(input: {
  dashboard?: DashboardData | null;
  dashboardError?: string;
  dashboardErrorStatus?: number;
  dashboardLoading?: boolean;
  dashboardUpdatedAt?: string;
  team?: TeamTodoOverview | null;
  teamError?: string;
  teamErrorStatus?: number;
  teamLoading?: boolean;
  teamUpdatedAt?: string;
}): ScheduleSources {
  const dashboard = input.dashboard;
  const dashboardForbidden = isAuthFailure(input.dashboardErrorStatus);
  const teamForbidden = isAuthFailure(input.teamErrorStatus);
  const dashboardFallback = (declared: ScheduleSourceReadStatus['state'] | undefined, complete: boolean): ScheduleSourceReadStatus['state'] => {
    if (dashboardForbidden) return 'forbidden';
    if (declared === 'forbidden') return 'forbidden';
    if (dashboard && input.dashboardError) return 'stale';
    if (dashboard) return declared || (complete ? 'ready' : 'error');
    return input.dashboardLoading ? 'loading' : input.dashboardError ? 'error' : 'idle';
  };
  const sharedDeclared = serverState(dashboard?.sourceStatus?.shared?.state);
  const sharedState = dashboardFallback(
    sharedDeclared === 'ready' && dashboard?.sharedWarning ? 'error' : sharedDeclared,
    Boolean(dashboard && !dashboard.sharedWarning && Array.isArray(dashboard.upcomingDeadlines) && Array.isArray(dashboard.overdueItems))
  );
  let teamState: ScheduleSourceReadStatus['state'];
  if (teamForbidden) teamState = 'forbidden';
  else if (input.team?.configured === false) teamState = 'not_configured';
  else if (input.team && input.teamError) teamState = 'stale';
  else if (input.team) teamState = 'ready';
  else teamState = input.teamLoading ? 'loading' : input.teamError ? 'error' : 'idle';
  const sourceAsOf = (key: 'local' | 'shared' | 'standalone') => dashboard?.sourceStatus?.[key]?.asOf || input.dashboardUpdatedAt;
  return {
    local: {
      state: dashboardFallback(serverState(dashboard?.sourceStatus?.local?.state), Boolean(dashboard && Array.isArray(dashboard.upcomingDeadlines) && Array.isArray(dashboard.overdueItems))),
      ...(sourceAsOf('local') ? { asOf: sourceAsOf('local') } : {}),
      ...(dashboard?.sourceStatus?.local?.code ? { code: dashboard.sourceStatus.local.code } : {})
    },
    shared: {
      state: sharedState,
      ...(sourceAsOf('shared') ? { asOf: sourceAsOf('shared') } : {}),
      ...(dashboard?.sourceStatus?.shared?.code ? { code: dashboard.sourceStatus.shared.code } : {})
    },
    standalone: {
      state: dashboardFallback(serverState(dashboard?.sourceStatus?.standalone?.state), Boolean(dashboard && Array.isArray(dashboard.standaloneTodos))),
      ...(sourceAsOf('standalone') ? { asOf: sourceAsOf('standalone') } : {}),
      ...(dashboard?.sourceStatus?.standalone?.code ? { code: dashboard.sourceStatus.standalone.code } : {})
    },
    team: {
      state: teamState,
      ...(input.teamUpdatedAt ? { asOf: input.teamUpdatedAt } : {}),
      ...(input.teamError ? { code: 'TEAM_SOURCE_UNAVAILABLE' } : {})
    }
  };
}

export function filterDashboardDeadlinesForSources(items: DeadlineRecord[], sources: ScheduleSources): DeadlineRecord[] {
  if (sources.shared.state !== 'forbidden') return items;
  return items.filter((item) => item.sourceKind !== 'shared');
}
