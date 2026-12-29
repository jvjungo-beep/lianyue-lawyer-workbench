import test from 'node:test';
import assert from 'node:assert/strict';
import type { DashboardData } from '@litigation/shared';
import {
  canAssertScheduleEmpty,
  deriveScheduleSources,
  filterDashboardDeadlinesForSources,
  scheduleEmptyMessage,
  scheduleSourceNotice
} from './scheduleSources';

test('只有全部适用来源成功且集合为空才能报空，200 含警告仍算缺口', () => {
  assert.equal(canAssertScheduleEmpty({ local: { state: 'ready' }, shared: { state: 'ready' }, standalone: { state: 'ready' }, team: { state: 'ready' } }, []), true);
  assert.equal(canAssertScheduleEmpty({ local: { state: 'ready' }, shared: { state: 'error' }, standalone: { state: 'ready' }, team: { state: 'ready' } }, []), false);
  assert.equal(canAssertScheduleEmpty({ local: { state: 'ready' }, shared: { state: 'not_configured' }, standalone: { state: 'ready' }, team: { state: 'not_configured' } }, []), true);
  assert.match(scheduleEmptyMessage({ local: { state: 'ready' }, shared: { state: 'error' }, standalone: { state: 'ready' }, team: { state: 'ready' } }, []), /来源不全/);
  assert.match(scheduleEmptyMessage({ local: { state: 'ready' }, shared: { state: 'not_configured' }, standalone: { state: 'ready' }, team: { state: 'not_configured' } }, [], true), /当前筛选/);
});

test('初读、旧缓存、失权和未配置分别表达，失权共享节点不会继续展示', () => {
  const loading = deriveScheduleSources({ dashboardLoading: true, teamLoading: true });
  assert.equal(loading.local.state, 'loading');
  assert.equal(loading.team.state, 'loading');
  assert.match(scheduleEmptyMessage(loading, []), /正在读取/);

  const dashboard = {
    today: '2026-12-29', totalCases: 1, pendingDocuments: 0, overdueDeadlines: 0, conflictDays: 0,
    upcomingDeadlines: [], overdueItems: [], unscheduledItems: [], standaloneTodos: [], recentTasks: [],
    sourceStatus: {
      local: { state: 'ready' }, standalone: { state: 'ready' },
      shared: { state: 'forbidden', code: 'SHARED_AUTH_REQUIRED' }
    }
  } as DashboardData;
  const forbidden = deriveScheduleSources({ dashboard, dashboardUpdatedAt: '2026-12-29T01:02:03Z', teamLoading: false });
  assert.equal(forbidden.shared.state, 'forbidden');
  const sharedDeadline: any = { id: 'shared-1', sourceKind: 'shared' };
  const localDeadline: any = { id: 'local-1', sourceKind: 'local' };
  assert.deepEqual(filterDashboardDeadlinesForSources([sharedDeadline, localDeadline], forbidden).map((item) => item.id), ['local-1']);

  const stale = deriveScheduleSources({ dashboard, dashboardError: '503', dashboardUpdatedAt: '2026-12-29T01:02:03Z', teamLoading: false });
  assert.equal(stale.local.state, 'stale');
  assert.equal(stale.shared.state, 'forbidden');
  assert.match(scheduleSourceNotice(stale), /上次读取 .*，当前未更新/);

  const requestForbidden = deriveScheduleSources({ dashboardError: '401', dashboardErrorStatus: 401, dashboardLoading: false, teamLoading: false });
  assert.equal(requestForbidden.local.state, 'forbidden');
  assert.equal(requestForbidden.standalone.state, 'forbidden');
  const notConfigured = deriveScheduleSources({ dashboard, team: { configured: false } as any, teamLoading: false });
  assert.equal(notConfigured.team.state, 'not_configured');
  assert.match(scheduleSourceNotice(notConfigured), /未配置团队任务/);
});

test('筛选空态只要求该筛选实际适用的来源完整', () => {
  const sources = deriveScheduleSources({ dashboardError: '503', dashboardLoading: false, team: { configured: true } as any, teamLoading: false });
  assert.equal(canAssertScheduleEmpty(sources, [], true, ['team']), true);
  assert.match(scheduleEmptyMessage(sources, [], true, ['team']), /当前筛选/);
  assert.equal(canAssertScheduleEmpty(sources, [], true, ['local', 'shared']), false);
});
