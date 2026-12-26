import test from 'node:test';
import assert from 'node:assert/strict';
import type { CaseFileNode } from '@litigation/shared';
import {
  collectCriminalReviewPdfPaths,
  normalizeCriminalReviewSelection,
  requestCriminalReviewWhenSelected,
  retainValidCriminalReviewSelection,
  toggleCriminalReviewFile
} from './criminalReviewSelection';

const tree: CaseFileNode[] = [{
  name: '卷宗', relPath: '卷宗', kind: 'directory', children: [
    { name: '侦查卷', relPath: '卷宗/侦查卷', kind: 'directory', children: [
      { name: '一.pdf', relPath: '卷宗/侦查卷/一.pdf', kind: 'file', ext: '.pdf' },
      { name: '二.pdf', relPath: '卷宗/侦查卷/二.pdf', kind: 'file', ext: '.pdf' }
    ] },
    { name: '起诉书.pdf', relPath: '卷宗/起诉书.pdf', kind: 'file', ext: '.pdf' },
    { name: '说明.txt', relPath: '卷宗/说明.txt', kind: 'file', ext: '.txt' }
  ]
}, { name: '法院卷.pdf', relPath: '法院卷.pdf', kind: 'file', ext: '.pdf' }];

test('三份 PDF 跨目录只保留明确勾选的两份，不递归授权目录', () => {
  let selected = toggleCriminalReviewFile('卷宗/侦查卷/一.pdf', []);
  selected = toggleCriminalReviewFile('法院卷.pdf', selected);
  assert.deepEqual(selected, ['卷宗/侦查卷/一.pdf', '法院卷.pdf'].sort((a, b) => a.localeCompare(b, 'zh-CN')));
  assert.equal(selected.includes('卷宗/侦查卷/二.pdf'), false);
  assert.deepEqual(toggleCriminalReviewFile('卷宗/侦查卷', selected), selected);
  assert.deepEqual(toggleCriminalReviewFile('法院卷.pdf', selected), ['卷宗/侦查卷/一.pdf']);
});

test('规范化去重排序并拒绝越界、非 PDF、成果和 OCR 输出', () => {
  const selected = normalizeCriminalReviewSelection([
    '法院卷.pdf', '卷宗/侦查卷/一.pdf', '法院卷.pdf',
    '../其他案.pdf', '/etc/x.pdf', '卷宗', '卷宗/说明.txt',
    'OCR_Markdown/卷宗/一.pdf', '05_办案工作底稿/刑事阅卷/旧成果.pdf'
  ]);
  assert.deepEqual(selected, ['卷宗/侦查卷/一.pdf', '法院卷.pdf'].sort((a, b) => a.localeCompare(b, 'zh-CN')));
  assert.deepEqual([...collectCriminalReviewPdfPaths(tree)].sort(), [
    '卷宗/侦查卷/一.pdf', '卷宗/侦查卷/二.pdf', '卷宗/起诉书.pdf', '法院卷.pdf'
  ].sort());
});

test('同目录的前导空格属于文件名，勾选、保留及请求均不静默换卷', async () => {
  const names = [' 甲.pdf', '甲.pdf'];
  const nodes = names.map(name => ({ name, relPath: name, kind: 'file' as const }));
  const selected = toggleCriminalReviewFile(names[0], []);
  assert.deepEqual(selected, [' 甲.pdf']);
  assert.equal(normalizeCriminalReviewSelection(names).length, 2);
  assert.deepEqual(retainValidCriminalReviewSelection(selected, nodes.slice(1)), []);
  assert.deepEqual(normalizeCriminalReviewSelection(['甲.pdf/', '甲.pdf ']), []);
  await requestCriminalReviewWhenSelected(retainValidCriminalReviewSelection(selected, nodes), async paths => {
    assert.deepEqual(paths, [' 甲.pdf']);
  });
});

test('刷新按完整树保留有效选择，搜索不可见和删除有不同结果', () => {
  const selected = ['卷宗/侦查卷/一.pdf', '法院卷.pdf'];
  const searchVisibleOnly: CaseFileNode[] = [{ name: '法院卷.pdf', relPath: '法院卷.pdf', kind: 'file', ext: '.pdf' }];
  // FolderTree always reconciles against completeTree, not these filtered rows.
  assert.deepEqual(retainValidCriminalReviewSelection(selected, tree), normalizeCriminalReviewSelection(selected));
  assert.equal(retainValidCriminalReviewSelection(selected, searchVisibleOnly).includes('卷宗/侦查卷/一.pdf'), false);
  const refreshed = structuredClone(tree);
  refreshed.pop();
  assert.deepEqual(retainValidCriminalReviewSelection(selected, refreshed), ['卷宗/侦查卷/一.pdf']);
});

test('无选择点击仅本地提示，零网络/模型回调；有选择才提交精确路径', async () => {
  let calls = 0;
  const empty = await requestCriminalReviewWhenSelected([], async () => { calls += 1; });
  assert.equal(empty.kind, 'selection_required');
  assert.equal(calls, 0);
  const requested = await requestCriminalReviewWhenSelected(['法院卷.pdf'], async (paths) => {
    calls += 1;
    assert.deepEqual(paths, ['法院卷.pdf']);
  });
  assert.equal(requested.kind, 'requested');
  assert.equal(calls, 1);
});
