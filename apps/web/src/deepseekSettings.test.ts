import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function readSource(relPath: string): string {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8');
}

test('设置页支持 DeepSeek 官方模型选择、专属 API Key 与四档思考等级', () => {
  const settings = readSource('./components/SettingsModal.tsx');
  assert.match(settings, /DeepSeek（官方 API）/);
  assert.match(settings, /DEEPSEEK_MODEL_PRESETS\.map/);
  assert.match(settings, /DeepSeek API Key/);
  assert.match(settings, /DEEPSEEK_OFFICIAL_BASE_URL/);
  assert.match(settings, /aria-label="DeepSeek 思考档位"/);
  assert.match(settings, /value=\{deepseekReasoningEffort\}/);
  assert.match(settings, /setDeepseekReasoningEffort/);
  assert.match(settings, /<option value="off">关闭思考/);
  assert.match(settings, /<option value="low">低/);
  assert.match(settings, /<option value="high">高/);
  assert.match(settings, /<option value="max">最高/);
  assert.match(settings, /deepseekReasoningEffort,/);
});

test('设置页律所 Qwen4 默认高压思考，支持 off/low/high/xhigh 且不提供 medium', () => {
  const settings = readSource('./components/SettingsModal.tsx');
  assert.match(settings, /DEFAULT_QWEN_REASONING_EFFORT/);
  assert.match(settings, /DEFAULT_LAW_FIRM_MODEL/);
  assert.match(settings, /aria-label="模型思考档位"/);
  assert.match(settings, /<option value="off">关闭思考/);
  assert.match(settings, /<option value="low">低/);
  assert.match(settings, /<option value="high">高/);
  assert.match(settings, /<option value="xhigh">最高/);
  assert.doesNotMatch(settings, /value="medium"/);
  assert.match(settings, /reasoning_effort=none/);
});

test('设置页文本与视觉模型合并为一个模型选择，Key 随模型来源切换', () => {
  const settings = readSource('./components/SettingsModal.tsx');
  assert.match(settings, /模型与 API Key/);
  assert.match(settings, /模型来源/);
  assert.match(settings, /律所 API Key/);
  assert.match(settings, /visionProvider: chatProvider/);
  assert.match(settings, /visionModel: chatModel/);
  assert.match(settings, /visionBaseUrl: chatBaseUrl/);
  // 不再单独展示视觉模型区块，也不再把两套 Key 同时铺在页面上。
  assert.doesNotMatch(settings, /视觉识别模型/);
  assert.doesNotMatch(settings, /selectVisionProvider/);
  assert.doesNotMatch(settings, /showLawFirmSettings/);
});
