import test from 'node:test';
import assert from 'node:assert/strict';
import { LAW_FIRM_MODEL_PRESETS, getLawFirmModelPreset } from '@litigation/shared';
import { runtimeConfig } from '../config.js';
import { canUseDshRuntime, getModelRequestDefaults, isLocalEndpoint, resolveChatModel, type ResolvedModelConfig } from '../modelProvider.js';

function modelConfig(provider: ResolvedModelConfig['provider']): ResolvedModelConfig {
  return {
    channel: 'chat',
    provider,
    model: provider.startsWith('law-firm') ? 'qwen3.8-flash' : 'deepseek-flash',
    baseUrl: provider === 'law-firm-intranet' ? 'http://192.168.8.77:8000/v1' : 'https://api.deepseek.com',
    apiKey: 'test-only',
    isLocal: provider === 'law-firm-intranet',
    label: '测试模型'
  };
}

test('律所内外网预设保留指定 OpenAI 与 Anthropic 地址', () => {
  assert.equal(LAW_FIRM_MODEL_PRESETS.length, 2);
  assert.deepEqual(getLawFirmModelPreset('law-firm-intranet'), {
    provider: 'law-firm-intranet',
    label: '律所模型－内网',
    model: 'qwen3.8-flash',
    openAIBaseUrl: 'http://192.168.8.77:8000/v1',
    anthropicBaseUrl: 'http://192.168.8.77:8000',
    contextWindowTokens: 262144,
    maxOutputTokens: 16384,
    defaultReasoningEffort: 'medium'
  });
  assert.deepEqual(getLawFirmModelPreset('law-firm-extranet'), {
    provider: 'law-firm-extranet',
    label: '律所模型－外网',
    model: 'qwen3.8-flash',
    openAIBaseUrl: 'https://47.107.140.75:9443/v1',
    anthropicBaseUrl: 'https://47.107.140.75:9443',
    contextWindowTokens: 262144,
    maxOutputTokens: 16384,
    defaultReasoningEffort: 'medium'
  });
});

test('律所 Qwen 请求显式携带 medium 思考与最大输出', () => {
  for (const provider of ['law-firm-intranet', 'law-firm-extranet'] as const) {
    assert.deepEqual(getModelRequestDefaults(modelConfig(provider)), {
      model: 'qwen3.8-flash',
      max_tokens: 16384,
      reasoning_effort: 'medium'
    });
  }
});

test('既有模型请求不追加律所专用参数', () => {
  assert.deepEqual(getModelRequestDefaults(modelConfig('deepseek')), { model: 'deepseek-flash' });
  assert.deepEqual(getModelRequestDefaults(modelConfig('openai-compatible')), { model: 'deepseek-flash' });
});

test('本地与 RFC1918 内网地址识别正确', () => {
  for (const url of [
    'http://127.0.0.1:8000/v1',
    'http://localhost:8000/v1',
    'http://10.0.0.8/v1',
    'http://172.16.1.8/v1',
    'http://172.31.255.255/v1',
    'http://192.168.8.77:8000/v1'
  ]) {
    assert.equal(isLocalEndpoint(url), true, url);
  }
  for (const url of ['https://47.107.140.75:9443/v1', 'http://172.32.0.1/v1', 'not-a-url']) {
    assert.equal(isLocalEndpoint(url), false, url);
  }
});

test('关闭云端模型许可后同时禁用 DSH 并拦截云端接口，本地与内网地址放行', () => {
  const snapshot = {
    allowCloudModels: runtimeConfig.allowCloudModels,
    agentEngine: runtimeConfig.agentEngine,
    chatProvider: runtimeConfig.chatProvider,
    chatBaseUrl: runtimeConfig.chatBaseUrl,
    chatModel: runtimeConfig.chatModel
  };
  try {
    runtimeConfig.allowCloudModels = false;
    runtimeConfig.agentEngine = 'dsh';
    runtimeConfig.chatProvider = 'deepseek';
    runtimeConfig.chatBaseUrl = 'https://api.deepseek.com';
    assert.equal(canUseDshRuntime(), false);
    assert.throws(() => resolveChatModel(), /隐私模式/);

    runtimeConfig.chatProvider = 'law-firm-extranet';
    runtimeConfig.chatBaseUrl = 'https://47.107.140.75:9443/v1';
    runtimeConfig.chatModel = 'qwen3.8-flash';
    assert.throws(() => resolveChatModel(), /隐私模式/);

    runtimeConfig.chatProvider = 'law-firm-intranet';
    runtimeConfig.chatBaseUrl = 'http://192.168.8.77:8000/v1';
    assert.equal(resolveChatModel().isLocal, true);

    runtimeConfig.chatProvider = 'openai-compatible';
    runtimeConfig.chatBaseUrl = 'http://127.0.0.1:11434/v1';
    assert.equal(resolveChatModel().isLocal, true);
  } finally {
    runtimeConfig.allowCloudModels = snapshot.allowCloudModels;
    runtimeConfig.agentEngine = snapshot.agentEngine;
    runtimeConfig.chatProvider = snapshot.chatProvider;
    runtimeConfig.chatBaseUrl = snapshot.chatBaseUrl;
    runtimeConfig.chatModel = snapshot.chatModel;
  }
});
