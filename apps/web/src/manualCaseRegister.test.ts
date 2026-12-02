import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildManualRegistrationItems, manualCaseNameFromPath } from './manualCaseRegister';

test('手动勾选文件夹：案件名取文件夹名，自动去重并带分类', () => {
  assert.equal(manualCaseNameFromPath('/Volumes/external 4t/Nuts/居君&蔡晓瑜/张三案/'), '张三案');
  assert.equal(manualCaseNameFromPath('C:\\Cases\\李四案'), '李四案');
  assert.equal(manualCaseNameFromPath('/'), '未命名案件');

  const items = buildManualRegistrationItems([
    '/Nuts/张三案',
    '/Nuts/张三案/',
    '/Nuts/李四案'
  ], 'criminal');
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.caseName), ['张三案', '李四案']);
  assert.ok(items.every((item) => item.category === 'criminal'));
  assert.ok(items.every((item) => item.reason.includes('跳过 AI 扫描')));
  assert.ok(items.every((item) => item.manualOverride === true));
});
