import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CaseSummary, StandaloneTodoRecord, TaskOverview, TaskRunRecord } from '@litigation/shared';
import { createTaskStore } from './taskStore';
import { TaskCenter } from './components/TaskCenter';
import { TaskStatusMenu } from './components/TaskStatusMenu';
import { AgentApprovalCenter } from './components/AgentApprovalCenter';
import { StandaloneTodoActions } from './components/StandaloneTodoActions';
import { WorkbenchSessionCard } from './components/WorkbenchSessionCard';
import { SESSION_EXPIRED_GUIDE, SESSION_EXPIRED_TITLE } from './workbenchSessionNotice';

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

/** 跳过引号内文本扫描 JSX 开标签，找出没有写 className 的裸 <button>。 */
function buttonsMissingClass(source: string): string[] {
  const misses: string[] = [];
  let cursor = 0;
  while ((cursor = source.indexOf('<button', cursor)) !== -1) {
    let index = cursor + '<button'.length;
    let quote = '';
    let braceDepth = 0;
    let tagEnd = -1;
    for (; index < source.length; index += 1) {
      const ch = source[index];
      if (quote) {
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
      if (ch === '{') { braceDepth += 1; continue; }
      if (ch === '}') { braceDepth = Math.max(0, braceDepth - 1); continue; }
      if (ch === '>' && braceDepth === 0) { tagEnd = index; break; }
    }
    const opening = source.slice(cursor, tagEnd === -1 ? cursor + 400 : tagEnd + 1);
    if (!/\bclassName=/.test(opening)) misses.push(opening.slice(0, 160));
    cursor = (tagEnd === -1 ? cursor + 7 : tagEnd + 1);
  }
  return misses;
}

function makeTask(patch: Partial<TaskRunRecord>): TaskRunRecord {
  return {
    id: patch.id || 'task-1',
    caseId: patch.caseId || 'case-1',
    title: patch.title || '合成任务',
    status: patch.status || 'running',
    createdAt: patch.createdAt || '2026-12-30T01:00:00.000Z',
    updatedAt: patch.updatedAt || '2026-12-30T01:00:10.000Z',
    ...patch
  };
}

function makeOverview(items: TaskRunRecord[], counts: TaskOverview['counts']): TaskOverview {
  return { asOf: '2026-12-30T01:05:00.000Z', counts, items };
}

const noopAsync = async () => {};

test('P0-1：.brand-primary 白字底座与柔和绿行级办结按钮、统一 h-7 w-7 工具栏', () => {
  const css = read('./styles.css');
  const brandBlock = css.match(/\.brand-primary\s*\{([\s\S]*?)\}/)?.[1] || '';
  assert.match(brandBlock, /color:\s*#ffffff;/);
  const disabledBlock = css.match(/\.brand-primary:disabled\s*\{([\s\S]*?)\}/)?.[1] || '';
  assert.match(disabledBlock, /color:\s*#8f6471;/);

  const actions = read('./components/DeadlineItemActions.tsx');
  assert.match(actions, /toolbarAlign\?: 'start' \| 'end';/);
  assert.match(actions, /toolbarAlign = 'end'/);
  assert.match(actions, /toolbarAlign === 'start' \? 'justify-start' : 'justify-end'/);
  assert.match(actions, /const completeButton = `\$\{iconButton\} border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800`;/);
  assert.match(actions, /const completeDraftButton = `\$\{iconButton\} border-amber-300 bg-amber-50 text-amber-700 hover:border-amber-400 hover:bg-amber-100 hover:text-amber-800`;/);
  assert.match(actions, /data-deadline-action="complete"\s*className=\{hasCompletionDraft \? completeDraftButton : completeButton\}/);
  assert.doesNotMatch(actions.match(/data-deadline-action="complete"[\s\S]{0,200}/)?.[0] || '', /brand-primary/);
  // 弹窗/展开面板内主确认 CTA 仍保留品牌红实心样式。
  assert.match(actions, /brand-primary[^"`]*text-white/);

  const standaloneSource = read('./components/StandaloneTodoActions.tsx');
  const standaloneHtml = renderToStaticMarkup(React.createElement(StandaloneTodoActions, {
    todo: {
      id: 'st-1', title: '未立项合成提醒', eventDate: '2026-12-30', source: 'intake', sourceIntakeId: 'in-1',
      createdAt: '2026-12-29T00:00:00Z', updatedAt: '2026-12-29T00:00:00Z'
    } as unknown as StandaloneTodoRecord,
    onChanged: noopAsync,
    onOpenDocument: () => {},
    onNotify: () => {},
    onError: () => {}
  }));
  const buttonTags = standaloneHtml.match(/<button\b[^>]*>/g) || [];
  assert.equal(buttonTags.length, 4);
  for (const tag of buttonTags) {
    assert.match(tag, /h-7 w-7/);
    assert.match(tag, /rounded-md border/);
  }
  assert.match(buttonTags[0], /border-emerald-200 bg-emerald-50 text-emerald-700/);
  assert.match(buttonTags[1], /hover:bg-slate-50 hover:text-\[#17243a\]/);
  assert.match(buttonTags[3], /border-slate-200 bg-white text-slate-500 hover:border-rose-200/);
  assert.match(standaloneSource, /role="alertdialog"/);
  assert.match(standaloneSource, /run\('delete', true\)/, '删除仍必须二次确认');

  const today = read('./components/TodayDashboard.tsx');
  assert.match(today, /toolbarAlign: 'start'/);
});

test('P0-2：TaskStatusMenu 四态互斥、无旧混杂文案、无裸按钮、左对齐弹层与关闭支持', async () => {
  const source = read('./components/TaskStatusMenu.tsx');
  assert.deepEqual(buttonsMissingClass(source), [], 'TaskStatusMenu 不得有无 className 裸按钮');
  assert.doesNotMatch(source, /尚未读到任务|状态未更新 · 立即刷新|right-0/);
  assert.match(source, /left-0 top-9/);
  assert.match(source, /mousedown/);
  assert.match(source, /Escape/);
  assert.match(source, /会话已失效 · 查看恢复方法/);
  assert.doesNotMatch(source, /Cookie|CSRF/);

  const cases: CaseSummary[] = [];
  const renderWith = async (loader: () => Promise<TaskOverview>, bucket = 'active') => {
    const store = createTaskStore({ loadOverview: loader });
    store.setBucket(bucket);
    await store.refresh(bucket);
    return renderToStaticMarkup(React.createElement(TaskStatusMenu, {
      store, onOpenTasks: () => {}, cases
    }));
  };
  const emptyCounts = { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 };

  const forbiddenHtml = await renderWith(async () => {
    throw Object.assign(new Error('含 Cookie 与 CSRF 的后端原始报错不应外露'), { status: 403, code: 'WORKBENCH_SESSION_REQUIRED' });
  });
  assert.match(forbiddenHtml, /会话已失效 · 查看恢复方法/);
  assert.doesNotMatch(forbiddenHtml, /尚未读到任务|状态未更新|Cookie|CSRF/);

  const errorHtml = await renderWith(async () => {
    throw Object.assign(new Error('模拟 503'), { status: 503, code: 'UPSTREAM' });
  });
  assert.match(errorHtml, /状态未更新/);
  assert.match(errorHtml, /data-testid="task-status-refresh-button"/);
  assert.match(errorHtml, />刷新</);
  assert.doesNotMatch(errorHtml, /尚未读到任务|会话已失效/);

  const loadingStore = createTaskStore({ loadOverview: () => new Promise<TaskOverview>(() => {}) });
  void loadingStore.refresh();
  const loadingHtml = renderToStaticMarkup(React.createElement(TaskStatusMenu, { store: loadingStore, onOpenTasks: () => {}, cases }));
  loadingStore.dispose();
  assert.match(loadingHtml, /同步状态…/);
  assert.doesNotMatch(loadingHtml, /尚未读到任务|状态未更新/);

  const idleHtml = await renderWith(async () => makeOverview([], emptyCounts));
  assert.match(idleHtml, /data-testid="task-status-idle"/);
  assert.match(idleHtml, /AI 空闲/);
  assert.doesNotMatch(idleHtml, /amber|待确认|AI 工作中/);

  const activeHtml = await renderWith(async () => makeOverview([], { active: 2, pendingApprovals: 1, unseenDone: 3, failed: 0 }));
  assert.match(activeHtml, /AI 工作中/);
  assert.match(activeHtml, /已完成未查看/);
  assert.doesNotMatch(activeHtml, /AI 空闲/);
  assert.doesNotMatch(activeHtml, /待确认/, '顶栏不重复渲染待确认胶囊，避免与右侧审批撞车');

  // 慢更新态也有独立刷新按钮。
  const slowStore = createTaskStore({ loadOverview: async () => makeOverview([], { active: 1, pendingApprovals: 0, unseenDone: 0, failed: 0 }) });
  await slowStore.refresh('active');
  const slowStoreState = slowStore.getState();
  // 直接通过订阅状态不可外部写，改用首次慢请求 5s 定时不可控，静态断言 slow 分支即可。
  assert.equal(slowStoreState.counts?.active, 1);
  assert.match(source, /state\.slow && slowRefreshGroup/);
});

test('P0-3：审批中心 0 条顶栏纯“审批”+tooltip，弹窗空态/错误态规范且无技术词外泄', () => {
  const html = renderToStaticMarkup(React.createElement(AgentApprovalCenter, { activeCaseId: 'case-1' }));
  assert.match(html, /title="AI 高危操作审批中心：当前 0 条待审批"/);
  assert.match(html, /h-8/);
  assert.doesNotMatch(html, /h-9|h-10/);
  assert.match(html, />审批</);
  assert.doesNotMatch(html, /rounded-full bg-\[#b42343\]/, '0 条待审批不显示红徽标');

  const source = read('./components/AgentApprovalCenter.tsx');
  assert.deepEqual(buttonsMissingClass(source), [], 'AgentApprovalCenter 不得有裸按钮');
  assert.doesNotMatch(source, /Cookie|CSRF/);
  assert.match(source, /countState === 'session_required'/);
  assert.match(source, /if \(countStateRef\.current === 'session_required'\) return;/);
  assert.match(source, /当前没有待审批的 AI 高危操作/);
  assert.match(source, /查看已处理记录/);
  assert.match(source, /暂无已处理的审批记录/);
  assert.match(source, /setTab\('pending'\)/);
  assert.match(source, /approvalFocusFromEvent\(e\)/);
  assert.match(source, /event\.target === event\.currentTarget/);
  assert.match(source, /AlertDialog|核对审批对象/);

  const cardHtml = renderToStaticMarkup(React.createElement(WorkbenchSessionCard, { onRetry: () => {}, busy: false }));
  assert.match(cardHtml, new RegExp(SESSION_EXPIRED_TITLE));
  assert.match(cardHtml, /启动工作台\.command/);
  assert.match(cardHtml, /重新检测/);
  assert.doesNotMatch(cardHtml, /Cookie|CSRF/);
  assert.ok(SESSION_EXPIRED_GUIDE.includes('pnpm start'));
});

test('P0-4：TaskCenter 403/5xx/标旧/全空/筛选空/只读旧任务与动作小按钮完整渲染', async () => {
  const cases: CaseSummary[] = [{ id: 'case-1', name: '合成甲案' } as unknown as CaseSummary];
  const renderCenter = (store: ReturnType<typeof createTaskStore>, onBackToWorkbench?: () => void) =>
    renderToStaticMarkup(React.createElement(TaskCenter, {
      cases, store, onEnterCase: () => {}, onBackToWorkbench
    }));

  assert.deepEqual(buttonsMissingClass(read('./components/TaskCenter.tsx')), []);

  const forbiddenStore = createTaskStore({ loadOverview: async () => {
    throw Object.assign(new Error('后端含 Cookie CSRF 字样的原文'), { status: 403, code: 'WORKBENCH_SESSION_REQUIRED' });
  } });
  forbiddenStore.setBucket('all');
  await forbiddenStore.refresh('all');
  const forbiddenHtml = renderCenter(forbiddenStore);
  assert.match(forbiddenHtml, /data-testid="workbench-session-card"/);
  assert.match(forbiddenHtml, new RegExp(SESSION_EXPIRED_TITLE));
  assert.doesNotMatch(forbiddenHtml, /Cookie|CSRF/, '403 页不直接回显后端技术原文');
  assert.doesNotMatch(forbiddenHtml, /task-center-error-card/);

  const failStore = createTaskStore({ loadOverview: async () => {
    throw Object.assign(new Error('模拟网关 503'), { status: 503, code: 'BAD_GATEWAY' });
  } });
  failStore.setBucket('all');
  await failStore.refresh('all');
  const failHtml = renderCenter(failStore);
  assert.match(failHtml, /data-testid="task-center-error-card"/);
  assert.match(failHtml, /模拟网关 503/);
  assert.match(failHtml, /重新读取/);

  let succeed = true;
  const taskExact = makeTask({
    id: 'task-exact', title: '精确定位网页任务', status: 'done', locationState: 'exact',
    threadId: 'default', channel: 'assistant', originTab: 'assistant', userMessageId: 'u1', assistantMessageId: 'a1', revision: 2,
    approvalId: 'ap-1', allowedActions: ['view_origin']
  });
  const taskLegacy = makeTask({
    id: 'task-legacy', title: 'v0.193 历史任务', status: 'done', locationState: 'legacy_readonly',
    allowedActions: ['view_only']
  });
  const staleStore = createTaskStore({ loadOverview: async () => {
    if (!succeed) throw Object.assign(new Error('刷新超时'), { status: 503 });
    return makeOverview([taskExact, taskLegacy], { active: 0, pendingApprovals: 0, unseenDone: 1, failed: 0 });
  } });
  staleStore.setBucket('all');
  await staleStore.refresh('all');
  succeed = false;
  await staleStore.refresh('all');
  const staleHtml = renderCenter(staleStore);
  assert.match(staleHtml, /data-testid="task-center-stale-banner"/);
  assert.match(staleHtml, /立即刷新/);
  assert.match(staleHtml, /精确定位网页任务/);
  assert.match(staleHtml, /v0\.193 历史任务/);
  assert.match(staleHtml, /旧任务缺定位，仅只读/);
  assert.match(staleHtml, /回到原任务/);
  assert.match(staleHtml, /查看审批<\/button>/);
  assert.doesNotMatch(staleHtml, /基于原任务续办|旧任务只读<\/span>|进入审批<\/span>/, '不再渲染 ACTION_LABELS 灰色伪按钮');
  assert.doesNotMatch(staleHtml, /取消任务（保留检查点）/, '旧任务与已完成任务不渲染取消按钮');

  const emptyStore = createTaskStore({ loadOverview: async () => makeOverview([], { active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 }) });
  emptyStore.setBucket('all');
  await emptyStore.refresh('all');
  const emptyHtml = renderCenter(emptyStore, () => {});
  assert.match(emptyHtml, /data-testid="task-center-empty"/);
  assert.match(emptyHtml, /暂无 AI 任务记录/);
  assert.match(emptyHtml, /返回工作台/);
  assert.match(emptyHtml, /select-control h-8 text-xs/);
  assert.match(emptyHtml, /汇总案件内 AI 对话与后台处理的运行记录，支持定位回原会话。/);
});

test('P1-1 / P1-2 / P2-1 顶栏高度、日程摘要计数、初始失败重试与深色底清理', () => {
  const topBar = read('./components/TopBar.tsx');
  assert.match(topBar, /<nav className="flex shrink-0 items-center gap-1" aria-label="主导航">/);
  assert.doesNotMatch(topBar, /hidden lg:flex/);
  const rightGroup = topBar.slice(topBar.indexOf('<div className="flex shrink-0 items-center gap-1.5">'), topBar.indexOf('{letterOpen &&'));
  assert.ok(rightGroup.length > 100);
  assert.doesNotMatch(rightGroup, /h-9|h-10/);
  assert.match(rightGroup, /brand-primary flex h-8 shrink-0 items-center gap-1\.5 rounded-md px-3\.5 text-xs font-medium text-white/);
  assert.match(topBar, /<AgentApprovalCenter activeCaseId=\{currentCase\?\.caseId\} \/>/);

  const today = read('./components/TodayDashboard.tsx');
  assert.match(today, /const currentTabTotal = scheduleTab === 'future' \? futureItems\.length : recentScheduleTotal;/);
  assert.match(today, /scheduleTab !== 'standalone' && currentTabTotal > 5/);
  assert.match(today, /Math\.max\(0, currentTabTotal - 5\)/);
  assert.match(today, /data-testid="schedule-initial-error"/);
  assert.match(today, /onClick=\{\(\) => void load\(\)\}[^>]*>\s*<RefreshCw className="h-3\.5 w-3\.5" \/>重新读取/);
  assert.doesNotMatch(today, /请在「更多工具」中刷新重试/);

  const app = read('./App.tsx');
  const readyBlock = app.slice(app.indexOf('{readyFile && <button'), app.indexOf('{localScanOpen && ('));
  assert.doesNotMatch(readyBlock, /bg-slate-800|text-white/);
  assert.match(readyBlock, /border-\[#e7c9d2\] bg-white/);
  assert.match(readyBlock, /text-\[#b42343\]/);
  assert.match(app, /onBackToWorkbench=\{async \(\) => \{/);

  const collab = read('./components/TeamCollabSettings.tsx');
  assert.doesNotMatch(collab, /bg-slate-800/);
  assert.match(collab, /bg-\[#fdf6f8\] text-\[#a61e3c\]/);

  // P1-4 本轮不碰底座鉴权/分区文件：UI 组件与服务端 taskOverview 均未引入绕过守卫逻辑。
  const overview = fs.readFileSync(new URL('../../server/src/modules/system/taskOverview.ts', import.meta.url), 'utf8');
  assert.match(overview, /chatOnly: true, overview: true/);
  assert.match(overview, /bucket === 'all' \? visibleTaskRows\(input\.scopeId, \{ overview: true \}\) : rows/);
});
