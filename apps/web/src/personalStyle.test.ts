import { test } from 'node:test';
import assert from 'node:assert/strict';
import { features, buildStyle, clean, category } from './personalStyle';
test('no identifying digits in proposed phrases, disabled profile stays empty', () => {
  const t = '根据委托人提供的证据材料及陈述，事实如下。示例公司应当支付938432元。';
  assert.ok(features(t).some((s) => s.includes('根据委托人')));
  assert.ok(!clean(t).includes('938432'));
  assert.equal(buildStyle({ enabled: false, phrases: ['事实如下'], samples: [] }, '').length, 0);
  assert.equal(category('撤回反诉申请书.docx') === category('撤诉申请书.docx'), false);
});
test('自动候选采用通用措辞和结构策略，不直接收进完整案件事实句', () => {
  const result = features('根据现有材料，张小明提交借条。张小明应当偿还借款。首先说明张小明，其次说明李四。');
  assert.ok(result.some((value) => value.includes('根据现有材料')));
  assert.ok(result.some((value) => value.includes('首先、其次')));
  assert.doesNotMatch(result.join('\n'), /张小明|李四|借条|偿还借款/);
  assert.equal(result.includes('根据现有材料，张小明提交借条'), false);
  assert.equal(result.includes('首先说明张小明，其次说明李四'), false);
});
