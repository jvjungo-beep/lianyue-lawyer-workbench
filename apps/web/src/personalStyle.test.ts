import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as personalStyleModel from './personalStyle';
import {
  features, buildStyle, clean, category, isSafePersonalStyleText, safePersonalStyleCandidates,
  loadStylePreview, type StylePreview,
} from './personalStyle';

test('历史风格切换时立即撤下旧预览，读取失败后可重选同版，恢复来源与画像绑定', async () => {
  let preview: StylePreview | undefined;
  const view = (next?: StylePreview) => { preview = next; };
  const read = async (version: number) => ({
    latest: 3,
    profile: { enabled: true, phrases: [version === 1 ? '特此函告' : '综上所述'], samples: [] },
  });
  await loadStylePreview(1, read, view);
  assert.deepEqual(preview, { version: 1, profile: (await read(1)).profile });
  const failed = loadStylePreview(2, async () => { throw Error('读取失败'); }, view);
  assert.equal(preview, undefined);
  await assert.rejects(failed, /读取失败/);
  assert.equal(preview, undefined);
  await loadStylePreview(2, read, view);
  assert.deepEqual(preview, { version: 2, profile: (await read(2)).profile });
  await loadStylePreview(0, read, view);
  assert.equal(preview, undefined);
});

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
test('候选饱和时为行文结构标签保留名额', () => {
  const wording = [
    '恳请贵院依法予以准许',
    '恳请贵院依法准许',
    '恳请贵院依法支持',
    '请求贵院依法支持',
    '请贵院依法予以准许',
    '望贵院予以批准',
    '特向贵院提出申请',
    '请求依法驳回',
    '特此申请',
    '特此函告',
    '郑重函告',
    '本律师经审查认为',
    '本律师认为',
    '本所律师认为',
    '根据委托人陈述',
    '根据现有证据',
    '结合合同约定',
    '从交易过程来看',
    '根据现有材料',
    '结合在案证据',
    '基于前述事实',
    '基于上述事实',
    '鉴于上述情况',
    '综上所述',
    '有鉴于此',
    '应当指出',
    '需要说明的是',
    '值得注意的是',
    '退一步而言',
    '据此',
  ];
  const result = features(`首先说明。其次说明。${wording.join('。')}`);
  assert.ok(result.includes('用“首先、其次”递进论证'));
  assert.ok(result.filter((value) => value.startsWith('在语境合适时使用')).length <= 15);
});
test('个人风格未保存文本、样本、候选和启用状态分别构成 dirty', () => {
  const dirty = (personalStyleModel as unknown as {
    isPersonalStyleDirty?: (input: {
      text?: string;
      savedText?: string;
      sampleCount?: number;
      candidateCount?: number;
      enabled?: boolean;
      savedEnabled?: boolean;
      learningDirty?: boolean;
    }) => boolean;
  }).isPersonalStyleDirty;
  assert.equal(typeof dirty, 'function');
  assert.equal(dirty!({ text: '相同', savedText: '相同', enabled: true, savedEnabled: true }), false);
  assert.equal(dirty!({ text: '新手写', savedText: '' }), true);
  assert.equal(dirty!({ sampleCount: 1 }), true);
  assert.equal(dirty!({ candidateCount: 1 }), true);
  assert.equal(dirty!({ enabled: false, savedEnabled: true }), true);
  assert.equal(dirty!({ learningDirty: true }), true);
});

test('候选和保存前共用 shared 安全校验，拒绝未脱敏的事实主张', () => {
  const fact = '张小明应当偿还借款';
  const generic = '在语境合适时使用“综上所述”';
  assert.equal(isSafePersonalStyleText(fact), false);
  assert.equal(isSafePersonalStyleText(generic), true);
  assert.deepEqual(safePersonalStyleCandidates([generic, fact, generic]), [generic]);
});
