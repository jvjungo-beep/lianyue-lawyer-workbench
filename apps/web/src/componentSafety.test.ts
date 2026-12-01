import test from 'node:test';
import assert from 'node:assert/strict';
import { reduceCaseFileTreeRefresh } from './components/FolderTree';
import { scanRegistrationBlockReason } from './components/LocalScanModal';
import type { CaseFileNode } from '@litigation/shared';

const previousTree: CaseFileNode[] = [{ name: '保留.pdf', relPath: '卷宗/保留.pdf', kind: 'file', ext: '.pdf' }];

test('文件树读取失败保留旧树和阅卷选择，不清空选择', () => {
  const previous = { files: previousTree, selectedPaths: ['卷宗/保留.pdf'] };
  const next = reduceCaseFileTreeRefresh(previous, { ok: false, error: 'mock read failure' });
  assert.equal(next.files, previousTree);
  assert.deepEqual(next.selectedPaths, previous.selectedPaths);
  assert.match(next.error, /mock read failure/);
});

test('文件树只有明确成功且完整才裁剪选择；合法空树仍可清空失效选择', () => {
  const previous = { files: previousTree, selectedPaths: ['卷宗/保留.pdf'] };
  const empty = reduceCaseFileTreeRefresh(previous, { ok: true, files: [] });
  assert.deepEqual(empty.files, []);
  assert.deepEqual(empty.selectedPaths, []);
  const retained = reduceCaseFileTreeRefresh(previous, { ok: true, files: previousTree });
  assert.deepEqual(retained.selectedPaths, ['卷宗/保留.pdf']);
});

test('扫描流不完整或用户停止时禁止登记；完整或既有增量候选才允许', () => {
  assert.match(scanRegistrationBlockReason({ registrationBlocked: true, selectedCount: 1 }), /不完整|停止|完成/);
  assert.equal(scanRegistrationBlockReason({ registrationBlocked: false, selectedCount: 1 }), '');
  assert.match(scanRegistrationBlockReason({ registrationBlocked: false, selectedCount: 0 }), /勾选/);
});
