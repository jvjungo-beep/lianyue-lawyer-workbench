import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extractDraftingSourceMeta, sourceExcerptSummary, sourceExcerptWarning } from './sourceExcerpt';
import { createTaskStore } from './taskStore';
import { exactTask } from './caseConversationLoad';

test('R14 材料范围元数据提示独立显示，缺文字页与旧版无范围均提示，不把提示混入正文', () => {
  const meta = extractDraftingSourceMeta({
    text: '正文', range: 'tail', sourceSha256: 'a'.repeat(64), totalPages: 3, totalChars: 29030,
    includedPages: [2, 3], pageRange: { from: 2, to: 3 }, missingTextPages: [1],
    truncated: true, omittedChars: 4130, omittedNote: '已截取尾段 24900 字，遗漏前段 4130 字；请核对原件或改选前段。'
  });
  assert.ok(meta);
  const summary = sourceExcerptSummary(meta);
  assert.match(summary, /原共 3 页 \/ 29030 字/);
  assert.match(summary, /实际页段：第 2–3 页/);
  assert.match(summary, /缺文字页：第 1 页/);
  assert.match(summary, /遗漏前段/);
  assert.match(sourceExcerptSummary(undefined), /旧版材料缺少范围元数据/);
  assert.match(sourceExcerptWarning(undefined), /旧版材料缺少范围信息/);
  assert.match(sourceExcerptWarning(meta), /缺文字页/);
  const evidence = fs.readFileSync(new URL('./components/drafting/EvidencePanel.tsx', import.meta.url), 'utf8');
  assert.match(evidence, /校验原件摘要并改选尾段/);
  assert.match(evidence, /实际片段合计/);
  assert.match(evidence, /sourceExcerptSummary\(s\.meta\)/);
  assert.match(evidence, /材料: sources\.map\(\(s\) => \(\{ source: s\.name, text: s\.text \}\)\)/);
  assert.match(evidence, /不混入范围提示/);
  const letter = fs.readFileSync(new URL('./components/drafting/LetterWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(letter, /校验原件摘要并改选前段/);
  assert.match(letter, /expectedSourceSha256/);
  assert.match(letter, /lw-material-budget/);
});

test('R16/N16 事实尝试持久展示且刷新不清失败；重试恢复保留旧失败；刑事阅卷显示页面覆盖', () => {
  const fact = fs.readFileSync(new URL('./components/FactChronologyPanel.tsx', import.meta.url), 'utf8');
  assert.match(fact, /fact-attempt-history/);
  assert.match(fact, /按尝试 ID 持久保留，刷新列表不清除失败/);
  assert.match(fact, /按原材料续办重试/);
  assert.match(fact, /本次重试已恢复；原失败尝试/);
  assert.match(fact, /setLoadError/);
  assert.doesNotMatch(fact, /const load = useCallback\(async \(requestCaseId: string\) => \{\s*setLoading\(true\);\s*setError\(''\)/);
  const criminal = fs.readFileSync(new URL('./components/CriminalReviewPanel.tsx', import.meta.url), 'utf8');
  assert.match(criminal, /criminal-review-coverage/);
  assert.match(criminal, /选中已知总页/);
  assert.match(criminal, /未知页数.*不报比例/);
  assert.match(criminal, /旧版无原文锚点待核实/);
});

test('R17 首次记录可就地选署名/新增且关闭不丢原稿；测试连接不先落盘；模型保存不自动绑定协作', () => {
  const daily = fs.readFileSync(new URL('./components/DailyCaseLog.tsx', import.meta.url), 'utf8');
  assert.match(daily, /daily-inline-author-panel/);
  assert.match(daily, /就地选择或新增署名/);
  assert.match(daily, /关闭（保留原稿）/);
  assert.match(daily, /api\.listLawyers\(\)/);
  assert.match(daily, /api\.createLawyer/);
  assert.match(daily, /lawyer\.id\.slice\(-6\)/);
  assert.match(daily, /当前原文保持不变，可继续记录/);
  const settings = fs.readFileSync(new URL('./components/SettingsModal.tsx', import.meta.url), 'utf8');
  assert.match(settings, /api\.testMineru\(mineruKey\.trim\(\) \|\| undefined\)/);
  assert.doesNotMatch(settings, /await api\.saveCollabConfig/);
  assert.match(settings, /模型与隐私设置：已保存|模型与隐私设置：保存失败/);
  assert.match(settings, /OCR 密钥：已保存|OCR 密钥：保存失败/);
  assert.match(settings, /云端协作不会因保存模型设置而自动改绑/);
  const system = fs.readFileSync(new URL('./api/system.ts', import.meta.url), 'utf8');
  assert.match(system, /testMineru: \(mineruApiKey\?: string\)/);
});

test('R19 模板搜索去空白、第21次留版先另存或取消，律师函保存读回与版本冲突保留两份', () => {
  const tc = fs.readFileSync(new URL('./components/drafting/TemplateCenter.tsx', import.meta.url), 'utf8');
  assert.match(tc, /query\.replace\(\/\\s\+\/g, ''\)/);
  assert.match(tc, /batch-import-disabled-reason/);
  assert.match(tc, /批量导入当前禁用/);
  assert.match(tc, /第 21 次/);
  assert.match(tc, /saveVersionsToLocal/);
  assert.match(tc, /取消＝保留原 20 份不变/);
  assert.match(tc, /if \(!snapshot\('恢复前'\)\) return;/);
  assert.doesNotMatch(tc, /\.slice\(0, 20\),?\s*\)/);
  const letter = fs.readFileSync(new URL('./components/drafting/LetterWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(letter, /本机已保存（已读回核对）/);
  assert.match(letter, /保存后按 ID 与版本读回内容不一致/);
  assert.match(letter, /版本冲突：当前稿已另存为新草稿/);
  assert.match(letter, /丢包后已按版本读回核实/);
  assert.match(letter, /保存回包丢失，结果待核实/);
});

test('R20 根级任务订阅按桶保留页面快照，旧任务只读且精确定位可打开', async () => {
  const snapshot = (bucket: string, items: any[]) => ({
    asOf: `2026-12-29T00:00:0${bucket === 'all' ? '1' : '2'}Z`,
    counts: { active: 1, pendingApprovals: 0, unseenDone: 0, failed: 0 }, items
  });
  const running = { id: 'task-running', caseId: 'case-a', status: 'running', threadId: 'default', channel: 'todos_logs', originTab: 'todos', userMessageId: 'user-1' };
  const done = { id: 'task-done', caseId: 'case-a', status: 'done', threadId: 'default', channel: 'todos_logs', originTab: 'todos', userMessageId: 'user-2', revision: 2 };
  const store = createTaskStore({ loadOverview: async bucket => snapshot(bucket || 'active', bucket === 'all' ? [running, done] : [running]) as any });
  const storeInstance = store;
  storeInstance.setBucket('all');
  await storeInstance.refresh('all');
  await storeInstance.refresh('active');
  assert.deepEqual(storeInstance.getBucketItems('all').map(task => task.id), ['task-running', 'task-done'], '顶部 active 刷新不得清空任务中心 all');
  assert.equal(exactTask(running as any), true);
  assert.equal(exactTask({ ...done, threadId: undefined } as any), false, '缺线程的旧任务只能只读');
  storeInstance.stopPolling();
  storeInstance.startPolling(() => false);
  storeInstance.stopPolling();
});

test('R21 正式归档 UI 只读清单/预览/二次确认/按号重开，不搬移目录；R18 搜索与偏好按用户隔离', () => {
  const info = fs.readFileSync(new URL('./components/CaseInfoPanel.tsx', import.meta.url), 'utf8');
  assert.match(info, /正式归档核对/);
  assert.match(info, /只读清单与重开/);
  assert.match(info, /预览正式归档（固定清单版本）/);
  assert.match(info, /二次确认并正式归档/);
  assert.match(info, /旧快照只读/);
  assert.match(info, /重开理由（必填）/);
  assert.match(info, /材料与状态保持不变/);
  assert.match(info, /api\.confirmCaseArchive/);
  assert.match(info, /api\.reopenCaseArchive/);
  const folder = fs.readFileSync(new URL('./components/FolderTree.tsx', import.meta.url), 'utf8');
  assert.match(folder, /placeholder="搜文件名或目录"/);
  assert.match(folder, /不会检索正文/);
  const app = fs.readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
  assert.match(app, /litigation\.v5\.panel-layout\.v1:/);
  assert.match(app, /panelPrefsKey\(\)/);
  assert.match(app, /unattributed/);
});
