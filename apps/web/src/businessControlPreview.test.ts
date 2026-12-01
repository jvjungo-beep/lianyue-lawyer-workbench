import test from 'node:test';
import assert from 'node:assert/strict';
import {
  businessControlRequestKey,
  normalizeBusinessControlOverrides,
  shouldAcceptBusinessControlPreview
} from './businessControlPreview';

test('总控预览请求键规范化映射顺序与空白，路径、映射和选项变化都会作废', () => {
  assert.deepEqual(normalizeBusinessControlOverrides({ b: ' case-b ', a: 'case-a', empty: ' ' }), { a: 'case-a', b: 'case-b' });
  const base = { sourcePath: '/虚构/总控.xlsx', caseOverrides: { b: ' case-b ', a: 'case-a' }, includePast: true };
  const key = businessControlRequestKey(base);
  assert.equal(key, businessControlRequestKey({ ...base, caseOverrides: { a: 'case-a', b: 'case-b' } }));
  assert.notEqual(key, businessControlRequestKey({ ...base, sourcePath: '/虚构/另一总控.xlsx' }));
  assert.notEqual(key, businessControlRequestKey({ ...base, caseOverrides: { a: 'another', b: 'case-b' } }));
  assert.notEqual(key, businessControlRequestKey({ ...base, includePast: false }));
});

test('慢响应序号或请求键不一致时不得覆盖当前预览', () => {
  assert.equal(shouldAcceptBusinessControlPreview({ responseSequence: 4, activeSequence: 4, responseKey: 'new', activeKey: 'new' }), true);
  assert.equal(shouldAcceptBusinessControlPreview({ responseSequence: 3, activeSequence: 4, responseKey: 'old', activeKey: 'new' }), false);
  assert.equal(shouldAcceptBusinessControlPreview({ responseSequence: 4, activeSequence: 4, responseKey: 'old', activeKey: 'new' }), false);
});
