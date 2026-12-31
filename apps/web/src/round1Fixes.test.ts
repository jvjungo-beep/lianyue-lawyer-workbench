import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTaskStore } from './taskStore';
import { scheduleEntrySourceText } from './scheduleProjection';
import { formatTaskDateTime, taskStatusLabel } from './taskDisplay';
import {
  WORK_AUTHOR_STORAGE_KEY,
  readWorkAuthor,
  resetWorkAuthorCacheForTests,
  writeWorkAuthor
} from './workAuthor';
import { commandDraftOwnerKey } from './commandDraft';
import { runStandaloneTodoActionAndRefresh } from './standaloneTodoActions';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear() { data.clear(); },
    getItem(key: string) { return data.has(key) ? data.get(key)! : null; },
    key(index: number) { return Array.from(data.keys())[index] ?? null; },
    removeItem(key: string) { data.delete(key); },
    setItem(key: string, value: string) { data.set(key, String(value)); }
  } as Storage;
}

test('R1-08 加载更多后轮询保持已读深度与游标，不缩回首屏且不重复', async () => {
  const items = Array.from({ length: 101 }, (_, index) => ({
    id: `t${String(index).padStart(3, '0')}`,
    status: 'done',
    revision: 1
  }));
  const calls: Array<{ cursor?: string; limit?: number }> = [];
  const loader = async (_bucket = 'active', cursor?: string, limit?: number) => {
    calls.push({ cursor, limit });
    const start = cursor ? Number(cursor.replace('cur-', '')) : 0;
    const pageSize = limit && limit > 0 ? limit : 50;
    const slice = items.slice(start, start + pageSize);
    const nextCursor = start + pageSize < items.length ? `cur-${start + pageSize}` : undefined;
    return {
      asOf: 't1',
      counts: { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 },
      items: slice,
      nextCursor
    } as any;
  };
  const store = createTaskStore({ loadOverview: loader });
  store.setBucket('all');
  await store.refresh();
  assert.equal(store.getBucketItems('all').length, 50);
  await store.refresh('all', store.getState().overview?.nextCursor);
  assert.equal(store.getBucketItems('all').length, 100);
  await store.refresh('all', store.getState().overview?.nextCursor);
  assert.equal(store.getBucketItems('all').length, 101);

  // 之后两次自动轮询：仍取足 3 页已读范围，不退回 50/100，也不出现重复。
  await store.refresh();
  await store.refresh();
  const polled = store.getBucketItems('all');
  assert.equal(polled.length, 101);
  assert.equal(new Set(polled.map((item) => item.id)).size, 101);
  assert.equal(store.getState().overview?.items.length, 101);

  // 403 会话失效清空展开状态与快照，不允许旧任务残留。
  const forbiddenStore = createTaskStore({
    loadOverview: async () => { throw Object.assign(new Error('会话失效'), { status: 403 }); }
  });
  await forbiddenStore.refresh();
  assert.equal(forbiddenStore.getState().readState.phase, 'forbidden');
  assert.deepEqual(forbiddenStore.getBucketItems('active'), []);
  store.dispose();
  forbiddenStore.dispose();
});

test('R1-03 跨标签直接改存储时当前标签仍按旧署名识别，受控写入后才切换', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const storage = memoryStorage();
  const events: unknown[] = [];
  (globalThis as { window?: unknown }).window = {
    localStorage: storage,
    dispatchEvent: (event: unknown) => { events.push(event); return true; },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  try {
    resetWorkAuthorCacheForTests();
    writeWorkAuthor({ id: 'lawyer-a', name: '甲律师' });
    assert.equal(readWorkAuthor()?.id, 'lawyer-a');
    assert.equal(commandDraftOwnerKey(), 'lawyer-a');

    // 模拟另一标签页绕过受控入口直接写 localStorage：本页旧编辑器不得改用新署名。
    storage.setItem(WORK_AUTHOR_STORAGE_KEY, JSON.stringify({ id: 'lawyer-b', name: '乙律师' }));
    assert.equal(readWorkAuthor()?.id, 'lawyer-a');
    assert.equal(commandDraftOwnerKey(), 'lawyer-a');

    writeWorkAuthor({ id: 'lawyer-b', name: '乙律师' });
    assert.equal(readWorkAuthor()?.id, 'lawyer-b');
    assert.equal(commandDraftOwnerKey(), 'lawyer-b');
    assert.ok(events.length >= 2);
  } finally {
    resetWorkAuthorCacheForTests();
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
});

test('R1-23 / R1-24 任务状态与时间展示一致，未立项摘要不重复来源标签', () => {
  assert.equal(taskStatusLabel('failed'), '失败');
  assert.equal(taskStatusLabel('running', { staleRunning: true }), '上次为运行中');
  assert.equal(taskStatusLabel('done', { staleRunning: true }), '已完成');
  assert.equal(taskStatusLabel('custom'), '未知状态（custom）');
  assert.match(formatTaskDateTime('2027-01-01T03:04:05.000Z'), /2027/);
  assert.equal(formatTaskDateTime(undefined), '时间未知');

  const base = {
    id: 'x', source: 'standalone', rawId: 't1', kind: 'standalone_todo', kindLabel: '未立项',
    title: '核对材料', date: '2027-01-01', time: '09:00', caseName: '未立项'
  } as any;
  assert.equal(scheduleEntrySourceText(base), '未立项');
  assert.equal(scheduleEntrySourceText({ ...base, kind: 'hearing', kindLabel: '开庭', caseName: '甲案' }), '甲案 开庭');
});

test('R1-06 刷新回调返回 false 也视为刷新失败，写入成功与刷新失败分开回执', async () => {
  const todo: any = { id: 's1', title: '核对', eventDate: '2027-01-02', updatedAt: 'v1', status: 'pending', source: 'manual', createdAt: 't' };
  const outcome = await runStandaloneTodoActionAndRefresh({ action: 'complete', todo }, {
    complete: async () => ({ todo: { ...todo, status: 'done' } }),
    reschedule: async () => ({}),
    remove: async () => ({})
  }, async () => false);
  assert.equal(outcome.todo.status, 'done');
  assert.ok(outcome.refreshError);
});

test('Round 1 关键接线：暂存确认范围、DOCX 重启宿主、模态 Escape/焦点与日志披露', () => {
  const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
  const intake = read('./components/GlobalIntakeModal.tsx');
  assert.match(intake, /snapshotToken: res\.snapshot\?\.token/);
  assert.match(intake, /api\.discardIntake\(intakeId, version\)/);
  assert.match(intake, /resetAllDeleteConfirmations/);
  assert.match(intake, /requestClose/);
  assert.match(intake, /renderStagedDiscardControls/);

  const preview = read('./components/PreviewPane.tsx');
  assert.match(preview, /docx-render-target/);
  assert.match(preview, /section\.docx-preview-document/);
  assert.match(preview, /key="doc-word-editor"/);
  assert.match(preview, /页码未核实（解析失败）/);

  const settings = read('./components/SettingsModal.tsx');
  assert.match(settings, /useModalDialog\(open, requestClose/);
  assert.match(settings, /aria-modal="true"/);
  const picker = read('./components/FolderPickerDialog.tsx');
  assert.match(picker, /useModalDialog\(open, onClose/);
  const sync = read('./components/SyncManagerModal.tsx');
  assert.match(sync, /useModalDialog\(open, requestClose/);
  const suspect = read('./components/SuspectDismissModal.tsx');
  assert.match(suspect, /useModalDialog\(open, requestClose/);
  assert.match(suspect, /已写入跨机排除标记/);

  const controls = read('./components/CaseLogExportControls.tsx');
  assert.match(controls, /未勾选「不可对客」的日志会默认进入客户版候选/);
  assert.match(controls, /加密日志备份包（\.lhb）/);
  assert.match(controls, /计划未提供日期范围/);

  const daily = read('./components/DailyCaseLog.tsx');
  assert.match(daily, /formatArchivedTime/);
  assert.doesNotMatch(daily, /entry\.createdAt\.slice\(11, 16\)/);
  const authorSwitch = read('./components/WorkAuthorSettings.tsx');
  assert.match(authorSwitch, /requestWorkAuthorChange/);
  const taskCenter = read('./components/TaskCenter.tsx');
  assert.match(taskCenter, /taskStatusLabel/);
  const team = read('./components/TeamSchedulePage.tsx');
  assert.match(team, /onTeamOverviewChange/);
  assert.match(team, /keyMilestoneEmptyMessage/);
  assert.match(team, /canToggleEmpty/);
  const dashboard = read('./components/TodayDashboard.tsx');
  assert.match(dashboard, /miniStandaloneId/);
  assert.match(dashboard, /scheduleEntrySourceText/);
});
