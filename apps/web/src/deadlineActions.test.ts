import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ApiError } from './api';
import { buildConfirmedDeadlineDelete, deadlineActionFailureMessage, deadlineDisplayStatus, shouldRefreshAfterDeadlineFailure } from './deadlineActions';

test('待办动作失败提示统一口径：409/404 刷新，其余带动作名', () => {
  assert.equal(
    deadlineActionFailureMessage('删除', new ApiError('冲突', 409)),
    '该待办已在其他页面变更，已刷新清单，请重新核对后再操作。'
  );
  assert.equal(
    deadlineActionFailureMessage('改期', new ApiError('不存在', 404, 'DEADLINE_NOT_FOUND')),
    '该待办已不存在，已刷新清单。'
  );
  assert.match(
    deadlineActionFailureMessage('编辑', new ApiError('旧后端', 404)),
    /当前工作台后端版本不支持编辑待办/
  );
  assert.equal(deadlineActionFailureMessage('办结', new Error('网络中断')), '办结失败，网络中断');
  assert.equal(shouldRefreshAfterDeadlineFailure(new ApiError('冲突', 409)), true);
  assert.equal(shouldRefreshAfterDeadlineFailure(new ApiError('不存在', 404)), true);
  assert.equal(shouldRefreshAfterDeadlineFailure(new ApiError('参数错误', 400)), false);
  assert.equal(shouldRefreshAfterDeadlineFailure(new Error('网络中断')), false);
});

test('首页待办与案件内待办共用同一组图标动作与删除二次确认', () => {
  const actionBar = fs.readFileSync(new URL('./components/DeadlineItemActions.tsx', import.meta.url), 'utf8');
  const today = fs.readFileSync(new URL('./components/TodayDashboard.tsx', import.meta.url), 'utf8');
  const panel = fs.readFileSync(new URL('./components/DeadlinesPanel.tsx', import.meta.url), 'utf8');
  const modal = fs.readFileSync(new URL('./components/DeadlineEditorModal.tsx', import.meta.url), 'utf8');

  assert.match(today, /useDeadlineItemActions/);
  assert.match(panel, /useDeadlineItemActions/);
  assert.match(today, /ToLogConfirmDialog/);

  // 统一图标按钮：记为日志、办结、改期、更多、编辑、删除直接外露。
  for (const action of ['log', 'complete', 'reschedule', 'more', 'edit', 'delete']) {
    assert.match(actionBar, new RegExp(`data-deadline-action="${action}"`), `缺少图标动作 ${action}`);
  }
  assert.match(actionBar, /<ArrowRight className="h-3\.5 w-3\.5"/);
  assert.match(actionBar, /<Check className="h-3\.5 w-3\.5"/);
  assert.match(actionBar, /<CalendarClock className="h-3\.5 w-3\.5"/);
  assert.match(actionBar, /<ChevronDown/);
  assert.match(actionBar, /<Pencil className="h-3\.5 w-3\.5"/);
  assert.match(actionBar, /<Trash2 className="h-3\.5 w-3\.5"/);
  // 删除入口外露：第一次只打开确认条，必须再点「确认删除」才调用接口。
  assert.match(actionBar, /onClick=\{\(\) => void openDeletePanel\(\)\}/);
  assert.match(actionBar, /const openDeletePanel = async \(\) => \{[\s\S]*?api\.previewDeadlineDelete\(deadline\.id, deadline\.updatedAt\)/);
  assert.match(actionBar, /role="alertdialog"/);
  assert.match(actionBar, /确认删除待办/);
  assert.match(actionBar, /确定删除“\$\{deadline\.title\}”这条案件待办吗？案卷文件不会被删除。/);
  assert.match(actionBar, /确认删除/);
  assert.match(actionBar, /保留待办/);
  assert.match(actionBar, /const remove = async \(\) => \{[\s\S]*?api\.deleteDeadline\(deadline\.id/);

  // 编辑弹窗不再承载删除入口，删除只走待办外侧图标 + 二次确认。
  assert.doesNotMatch(modal, /删除待办/);
  assert.doesNotMatch(modal, /Trash2/);
  assert.doesNotMatch(modal, /api\.deleteDeadline/);
  // 首页旧文案按钮已移除，统一走图标组件。
  assert.doesNotMatch(today, /完成案件待办：|延期案件待办：|删除案件待办：/);
});

test('删除确认变化、过期、复用均有明确错误，恢复后过期日期立即标逾期', () => {
  assert.match(deadlineActionFailureMessage('删除', new ApiError('对象变化', 409, 'TARGET_CHANGED')), /重新核对影响清单/);
  assert.match(deadlineActionFailureMessage('删除', new ApiError('过期', 409, 'APPROVAL_EXPIRED')), /确认已过期/);
  assert.match(deadlineActionFailureMessage('删除', new ApiError('缺确认', 409, 'CONFIRMATION_REQUIRED')), /重新核对/);
  assert.equal(deadlineDisplayStatus({ status: 'pending', eventDate: '2026-12-28' } as any, '2026-12-29'), '逾期');
  assert.equal(deadlineDisplayStatus({ status: 'done', eventDate: '2026-12-28' } as any, '2026-12-29'), '已办结');
  assert.equal(deadlineDisplayStatus({ status: 'cancelled', eventDate: '2026-12-28' } as any, '2026-12-29'), '已取消');
  const preview = { targetDigest: 'digest', confirmationToken: 'token', expiresAt: '2026-12-29T01:00:00Z' };
  assert.deepEqual(buildConfirmedDeadlineDelete(preview, 'v1', Date.parse('2026-12-29T00:59:00Z')), {
    expectedUpdatedAt: 'v1', confirmed: true, targetDigest: 'digest', confirmationToken: 'token'
  });
  assert.throws(() => buildConfirmedDeadlineDelete(preview, 'v1', Date.parse('2026-12-29T01:00:00Z')), /确认已过期/);
});
