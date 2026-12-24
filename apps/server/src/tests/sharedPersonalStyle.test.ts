import test from 'node:test';
import assert from 'node:assert/strict';
import * as shared from '@litigation/shared';

function helpers() {
  const api = shared as unknown as {
    cleanPersonalStyleText?: (text: string) => string;
    isSafePersonalStyleText?: (text: string) => boolean;
    personalStyleWordingCandidates?: (text: string) => string[];
  };
  assert.equal(typeof api.cleanPersonalStyleText, 'function');
  assert.equal(typeof api.isSafePersonalStyleText, 'function');
  assert.equal(typeof api.personalStyleWordingCandidates, 'function');
  return api as {
    cleanPersonalStyleText: (text: string) => string;
    isSafePersonalStyleText: (text: string) => boolean;
    personalStyleWordingCandidates: (text: string) => string[];
  };
}

test('共享个人风格脱敏纯函数遮盖机构、数字与标注身份并允许通用措辞', () => {
  const { cleanPersonalStyleText: clean, isSafePersonalStyleText: safe } = helpers();
  const cleaned = clean('示例公司应支付123元，联系人：张小明');
  assert.doesNotMatch(cleaned, /示例公司|123|张小明/);
  assert.match(cleaned, /□/);
  assert.equal(safe('示例公司应支付123元'), false);
  assert.equal(safe('联系人：张小明'), false);
  assert.equal(safe('当事人：张小明'), false);
  assert.equal(safe('北京市朝阳区人民检察院'), false);
  assert.equal(safe('张小明应当偿还借款'), false);
  assert.equal(safe('恳请人民法院依法审查'), true);
  assert.equal(safe('根据公司章程约定'), true);
  assert.equal(safe('用“首先、其次”递进论证'), true);
});

test('共享自动候选仅返回保守通用措辞，不接收完整案件事实句', () => {
  const { personalStyleWordingCandidates: candidates } = helpers();
  const result = candidates('根据现有材料，张小明提交借条。张小明应当偿还借款。');
  assert.ok(result.some((value) => value.includes('根据现有材料')));
  assert.doesNotMatch(result.join('\n'), /张小明|借条|偿还借款/);
  assert.equal(result.includes('根据现有材料，张小明提交借条'), false);
});
