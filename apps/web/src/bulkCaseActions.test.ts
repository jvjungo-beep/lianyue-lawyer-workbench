import test from 'node:test';
import assert from 'node:assert/strict';
import { pruneSelectedIds, selectFilteredIds, toggleSelectedId } from './bulkCaseActions';

test('批量选择支持重复切换、全选/取消当前筛选和失效登记清理', () => {
  let selected = new Set<string>();
  selected = toggleSelectedId(selected, 'a');
  selected = toggleSelectedId(selected, 'b');
  selected = toggleSelectedId(selected, 'a');
  assert.deepEqual([...selected], ['b']);
  selected = selectFilteredIds(selected, ['a', 'c'], true);
  assert.deepEqual([...selected].sort(), ['a', 'b', 'c']);
  selected = selectFilteredIds(selected, ['a', 'c'], false);
  assert.deepEqual([...selected], ['b'], '取消全选只影响当前筛选');
  selected = pruneSelectedIds(selected, new Set(['x']));
  assert.equal(selected.size, 0);
});
