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
