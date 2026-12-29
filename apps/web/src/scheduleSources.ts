import type { DashboardData, TeamTodoOverview } from '@litigation/shared';

export interface ScheduleSourceReadStatus {
  state: 'idle' | 'loading' | 'ready' | 'error' | 'forbidden' | 'not_configured';
  asOf?: string;
  code?: string;
}

export type ScheduleSources = Record<'local' | 'shared' | 'standalone' | 'team', ScheduleSourceReadStatus>;

export function canAssertScheduleEmpty(sources: ScheduleSources, entries: unknown[]): boolean {
  return entries.length === 0 && Object.values(sources).every((source) => source.state === 'ready' || source.state === 'not_configured');
}

export function scheduleEmptyMessage(sources: ScheduleSources, entries: unknown[], filtered = false): string {
  if (canAssertScheduleEmpty(sources, entries)) return filtered ? '当前筛选下没有事项' : '当天没有安排';
  if (Object.values(sources).some((source) => source.state === 'idle')) return '尚未读取日程';
  if (Object.values(sources).some((source) => source.state === 'loading')) return '正在读取日程';
  return '来源不全，暂不能确认当天安排';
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
    notices.push(`${label}未载入，以下仅为已读取的安排`);
  }
  return Array.from(new Set(notices)).join('；');
}

function serverState(raw: unknown): ScheduleSourceReadStatus['state'] | undefined {
  if (raw === 'ready' || raw === 'not_configured' || raw === 'forbidden' || raw === 'error') return raw;
  return undefined;
}

export function deriveScheduleSources(input: {
  dashboard?: DashboardData | null;
  dashboardError?: string;
  dashboardLoading?: boolean;
  dashboardUpdatedAt?: string;
  team?: TeamTodoOverview | null;
  teamError?: string;
  teamLoading?: boolean;
  teamUpdatedAt?: string;
}): ScheduleSources {
  const dashboard = input.dashboard;
  const localState: ScheduleSourceReadStatus['state'] = dashboard
    ? serverState(dashboard.sourceStatus?.local?.state) || 'ready'
    : input.dashboardLoading ? 'loading' : input.dashboardError ? 'error' : 'idle';
  const standaloneState: ScheduleSourceReadStatus['state'] = dashboard
    ? serverState(dashboard.sourceStatus?.standalone?.state) || (Array.isArray(dashboard.standaloneTodos) ? 'ready' : 'error')
    : input.dashboardLoading ? 'loading' : input.dashboardError ? 'error' : 'idle';
  let sharedState: ScheduleSourceReadStatus['state'];
  if (!dashboard) {
    sharedState = input.dashboardLoading ? 'loading' : input.dashboardError ? 'error' : 'idle';
  } else {
    const declared = serverState(dashboard.sourceStatus?.shared?.state);
    if (declared) {
      // 旧版服务端可能回 200 + sharedWarning，这里始终视为来源缺口，不冒充 ready。
      sharedState = declared === 'ready' && dashboard.sharedWarning ? 'error' : declared;
    } else {
      sharedState = dashboard.sharedWarning ? 'error' : (Array.isArray(dashboard.upcomingDeadlines) && Array.isArray(dashboard.overdueItems) ? 'ready' : 'error');
    }
  }
  let teamState: ScheduleSourceReadStatus['state'];
  if (input.team) {
    teamState = input.team.configured === false ? 'not_configured' : input.teamError ? 'error' : 'ready';
  } else {
    teamState = input.teamLoading ? 'loading' : input.teamError ? 'error' : 'idle';
  }
  return {
    local: { state: localState, ...(input.dashboardUpdatedAt ? { asOf: input.dashboardUpdatedAt } : {}), ...(dashboard?.sourceStatus?.local?.code ? { code: dashboard.sourceStatus.local.code } : {}) },
    shared: {
      state: sharedState,
      ...(input.dashboardUpdatedAt ? { asOf: input.dashboardUpdatedAt } : {}),
      ...(dashboard?.sourceStatus?.shared?.code ? { code: dashboard.sourceStatus.shared.code } : {})
    },
    standalone: { state: standaloneState, ...(input.dashboardUpdatedAt ? { asOf: input.dashboardUpdatedAt } : {}), ...(dashboard?.sourceStatus?.standalone?.code ? { code: dashboard.sourceStatus.standalone.code } : {}) },
    team: { state: teamState, ...(input.teamUpdatedAt ? { asOf: input.teamUpdatedAt } : {}), ...(input.teamError ? { code: 'TEAM_SOURCE_UNAVAILABLE' } : {}) }
  };
}
