import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from './api';
import { formatDeadlineAsLogContent, interpretToLogLookup, isUnknownToLogError, isPendingLockingError, readToLogPending, saveToLogPending, clearToLogPending } from './toLogFlow';

test('转日志首次确认文案与后台一致，分步回执区分日志与办结', () => {
  assert.equal(
    formatDeadlineAsLogContent({ title: '一审庭审', eventType: '开庭', place: '第三法庭', notes: '携带原件' }),
    '一审庭审（开庭）；地点：第三法庭；携带原件'
  );
  const partial = interpretToLogLookup({
    state: 'unknown',
    partial: true,
    steps: {
      log: { state: 'committed', referenceId: 'log-1' },
      deadline: { state: 'conflict', message: '待办版本已变更，请刷新后重试' }
    }
  });
  assert.equal(partial.logSaved, true);
  assert.equal(partial.deadlineDone, false);
  assert.equal(partial.partial, true);
  assert.equal(partial.logId, 'log-1');
  assert.match(partial.message, /日志已保存/);
  assert.match(partial.message, /办结结果待核实|版本已变更/);

  const missing = interpretToLogLookup({ operationId: 'op-x', state: 'not_found' });
  assert.equal(missing.logSaved, false);
  assert.equal(missing.canRetry, true);
  assert.match(missing.message, /重新提交/);

  assert.equal(isUnknownToLogError(new Error('network')), true);
  assert.equal(isUnknownToLogError({ status: 0 }), true);
  assert.equal(isUnknownToLogError({ status: 503 }), true);
  assert.equal(isUnknownToLogError({ status: 409 }), false);
  assert.equal(isUnknownToLogError({ status: 400 }), false);
  assert.equal(isPendingLockingError({ status: 401 }), true);
  assert.equal(isPendingLockingError({ status: 403 }), true);
  assert.equal(isPendingLockingError({ status: 503 }), true);
  assert.equal(isPendingLockingError(new Error('network')), true);
  assert.equal(isPendingLockingError({ status: 409 }), false);
});

test('R04 网页缓存按主体隔离、旧键不自动归属，存储失败可感知', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() { return data.size; }
  };
  (globalThis as { window?: unknown }).window = { localStorage: storage };
  try {
    // 旧版无主体键的缓存不自动归属给当前身份
    data.set('litigation.toLog.pending.v2', JSON.stringify({
      'case-1:dl-1': { operationId: 'legacy-op', request: { date: '2026-12-24', content: '旧缓存', completeDeadline: true, authorId: null, expectedUpdatedAt: '', intent: 'default' }, state: 'unknown', createdAt: '' }
    }));
    assert.equal(readToLogPending('lawyer-a', 'case-1', 'dl-1'), null);
    const record = {
      operationId: 'op-a', ownerKey: 'lawyer-a',
      request: { date: '2026-12-24', content: '甲稿', completeDeadline: true, authorId: 'lawyer-a', expectedUpdatedAt: 'v1', intent: 'default' as const },
      state: 'unknown' as const, createdAt: '2026-12-24T00:00:00.000Z'
    };
    assert.equal(saveToLogPending('lawyer-a', 'case-1', 'dl-1', record), true);
    assert.equal(readToLogPending('lawyer-a', 'case-1', 'dl-1')?.operationId, 'op-a');
    assert.equal(readToLogPending('lawyer-b', 'case-1', 'dl-1'), null, '另一主体不能读甲缓存');
    assert.equal(clearToLogPending('lawyer-b', 'case-1', 'dl-1'), true);
    assert.equal(readToLogPending('lawyer-a', 'case-1', 'dl-1')?.operationId, 'op-a', '另一主体不能清甲缓存');
    storage.setItem = () => { throw new Error('QuotaExceeded'); };
    assert.equal(saveToLogPending('lawyer-a', 'case-2', 'dl-2', { ...record, operationId: 'op-full' }), false);
  } finally {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
});

test('转日志请求原样提交操作号、所见版本、日期、正文、署名与是否办结', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    });
    return Response.json({ log: { id: 'log-1' }, deadline: { id: 'dl-1' }, completed: true });
  };
  try {
    await api.convertDeadlineToLog('case-1', 'dl-1', {
      operationId: 'to-log-op-1',
      expectedUpdatedAt: '2026-12-26T00:00:00.000Z',
      date: '2026-12-26',
      content: '合成庭审记录',
      authorId: 'lawyer-1',
      completeDeadline: true,
      intent: 'default'
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [{
    url: '/api/cases/case-1/deadlines/dl-1/to-log',
    method: 'POST',
    body: {
      operationId: 'to-log-op-1',
      expectedUpdatedAt: '2026-12-26T00:00:00.000Z',
      date: '2026-12-26',
      content: '合成庭审记录',
      authorId: 'lawyer-1',
      completeDeadline: true,
      intent: 'default'
    }
  }]);
});

test('界面提供首次确认、结果未知只核对与另记一条入口', () => {
  const dialog = fs.readFileSync(new URL('./components/ToLogConfirmDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /记为日志确认/);
  assert.match(dialog, /同时办结原待办/);
  assert.match(dialog, /核对结果/);
  assert.match(dialog, /另记一条/);
  assert.match(dialog, /查看日志/);
  assert.match(dialog, /来源/);
  assert.match(dialog, /署名/);
  assert.match(dialog, /发送结果待核实/);
  assert.match(dialog, /存在未决请求：请先点「核对结果」/);
  assert.match(dialog, /Boolean\(pending\)/);
  assert.match(dialog, /api\.listPendingIntents\b/);
  assert.match(dialog, /api\.savePendingIntent\b/);
  assert.match(dialog, /api\.clearPendingIntent\b/);
  assert.match(dialog, /未决状态无法保存到本机私有层/);
  assert.match(dialog, /复制当前输入/);
  assert.match(dialog, /权限不足或已撤权/);
  assert.match(dialog, /pending\.ownerKey/);
  assert.doesNotMatch(dialog, /重试原请求/);

  const view = fs.readFileSync(new URL('./components/CaseTodosView.tsx', import.meta.url), 'utf8');
  const workspace = fs.readFileSync(new URL('./components/CaseTodosLogsWorkspace.tsx', import.meta.url), 'utf8');
  const panel = fs.readFileSync(new URL('./components/DeadlinesPanel.tsx', import.meta.url), 'utf8');
  const actionBar = fs.readFileSync(new URL('./components/DeadlineItemActions.tsx', import.meta.url), 'utf8');
  assert.match(view, /ToLogConfirmDialog/);
  assert.match(workspace, /ToLogConfirmDialog/);
  assert.match(panel, /记为日志/);
  assert.match(panel, /useDeadlineItemActions/);
  assert.match(actionBar, /记为日志/);
  assert.match(actionBar, /另记一条/);
  // 不再在点击时裸调转日志接口。
  assert.doesNotMatch(view, /api\.convertDeadlineToLog\(caseId, deadline\.id/);
  assert.doesNotMatch(workspace, /api\.convertDeadlineToLog\(caseId, deadlineId/);
});
