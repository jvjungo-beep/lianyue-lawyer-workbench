import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_LAW_FIRM_MODEL,
  DEFAULT_QWEN_REASONING_EFFORT,
  LAW_FIRM_MODEL_PRESETS,
  getLawFirmModelPreset
} from '@litigation/shared';
import {
  getEffectiveChatApiKey,
  getEffectiveMineruApiKey,
  isUnmountedMacVolume,
  resolveDefaultStorageRoot,
  resolveInitialModelConnection,
  runtimeConfig
} from '../config.js';
import {
  canUseDshRuntime,
  DSH_LOCAL_KEY_ENV,
  DSH_LOCAL_PROVIDER_ROUTE,
  getModelRequestDefaults,
  isLocalEndpoint,
  MODEL_TASK_TIMEOUT_MS,
  resolveChatModel,
  resolveDshRoutePlan,
  type ResolvedModelConfig
} from '../modelProvider.js';
import { DEFAULT_AGENT_IDLE_TIMEOUT_MS, DEFAULT_AGENT_TURN_TIMEOUT_MS } from '../dshBridge.js';

function modelConfig(provider: ResolvedModelConfig['provider'], model?: string): ResolvedModelConfig {
  return {
    channel: 'chat',
    provider,
    model: model ?? (provider.startsWith('law-firm') ? DEFAULT_LAW_FIRM_MODEL : 'deepseek-flash'),
    baseUrl: provider === 'law-firm-intranet' ? 'http://192.168.8.77:8000/v1' : 'https://api.deepseek.com',
    apiKey: 'test-only',
    isLocal: provider === 'law-firm-intranet',
    label: '测试模型'
  };
}

test('律所内外网预设保留指定 OpenAI 与 Anthropic 地址，默认模型为 Qwen4 且默认高档思考', () => {
  assert.equal(LAW_FIRM_MODEL_PRESETS.length, 2);
  assert.equal(DEFAULT_LAW_FIRM_MODEL, 'Qwen4-35B-A3B-uncensored-NVFP4');
  assert.equal(DEFAULT_QWEN_REASONING_EFFORT, 'high');
  assert.deepEqual(getLawFirmModelPreset('law-firm-intranet'), {
    provider: 'law-firm-intranet',
    label: '律所模型－内网',
    model: 'Qwen4-35B-A3B-uncensored-NVFP4',
    openAIBaseUrl: 'http://192.168.8.77:8000/v1',
    anthropicBaseUrl: 'http://192.168.8.77:8000',
    contextWindowTokens: 262144,
    maxOutputTokens: 65536,
    defaultReasoningEffort: 'high'
  });
  assert.deepEqual(getLawFirmModelPreset('law-firm-extranet'), {
    provider: 'law-firm-extranet',
    label: '律所模型－外网',
    model: 'Qwen4-35B-A3B-uncensored-NVFP4',
    openAIBaseUrl: 'https://47.107.140.75:9443/v1',
    anthropicBaseUrl: 'https://47.107.140.75:9443',
    contextWindowTokens: 262144,
    maxOutputTokens: 65536,
    defaultReasoningEffort: 'high'
  });
});

test('律所 Qwen4 默认 high，off 映射 none，支持 low/high/xhigh 且不再发送 no_think/medium', () => {
  for (const provider of ['law-firm-intranet', 'law-firm-extranet'] as const) {
    assert.deepEqual(getModelRequestDefaults(modelConfig(provider)), {
      model: 'Qwen4-35B-A3B-uncensored-NVFP4',
      max_tokens: 65536,
      reasoning_effort: 'high'
    });
    for (const [reasoningEffort, wire] of [
      ['off', 'none'],
      ['low', 'low'],
      ['high', 'high'],
      ['xhigh', 'xhigh']
    ] as const) {
      assert.deepEqual(getModelRequestDefaults({ ...modelConfig(provider), reasoningEffort }), {
        model: 'Qwen4-35B-A3B-uncensored-NVFP4',
        max_tokens: 65536,
        reasoning_effort: wire
      });
    }
    // 网关旧别名也指向 Qwen4：不得再发送已返回 400 的 no_think。
    for (const legacyModel of ['hy4.1-flash', 'Hy4.1-flash-NVFP4', 'qwen38-27b']) {
      assert.deepEqual(getModelRequestDefaults({ ...modelConfig(provider, legacyModel), reasoningEffort: 'off' }), {
        model: legacyModel,
        max_tokens: 65536,
        reasoning_effort: 'none'
      });
      assert.deepEqual(getModelRequestDefaults({ ...modelConfig(provider, legacyModel), reasoningEffort: 'high' }), {
        model: legacyModel,
        max_tokens: 65536,
        reasoning_effort: 'high'
      });
    }
  }
});

test('DeepSeek 请求按思考档位发送 reasoning_effort，其他兼容模型不追加律所专用参数', () => {
  assert.deepEqual(getModelRequestDefaults(modelConfig('deepseek')), {
    model: 'deepseek-flash',
    reasoning_effort: 'none'
  });
  for (const [deepseekReasoningEffort, wire] of [
    ['off', 'none'],
    ['low', 'low'],
    ['high', 'high'],
    ['max', 'max']
  ] as const) {
    assert.deepEqual(
      getModelRequestDefaults({ ...modelConfig('deepseek'), deepseekReasoningEffort }),
      { model: 'deepseek-flash', reasoning_effort: wire }
    );
  }
  assert.deepEqual(getModelRequestDefaults(modelConfig('openai-compatible')), { model: 'deepseek-flash' });
});

test('DeepSeek 思考档位来自工作台设置，单次请求覆盖映射为关闭/低/高', () => {
  const snapshot = { ...runtimeConfig };
  try {
    Object.assign(runtimeConfig, {
      allowCloudModels: true,
      chatProvider: 'deepseek',
      chatBaseUrl: 'https://api.deepseek.com',
      chatModel: 'deepseek-v4-pro',
      chatApiKey: 'chat-only',
      deepseekReasoningEffort: 'max'
    });
    assert.equal(resolveChatModel().deepseekReasoningEffort, 'max');
    assert.deepEqual(getModelRequestDefaults(resolveChatModel()), {
      model: 'deepseek-v4-pro',
      reasoning_effort: 'max'
    });
    assert.equal(resolveChatModel('off').deepseekReasoningEffort, 'off');
    assert.equal(resolveChatModel('low').deepseekReasoningEffort, 'low');
    assert.equal(resolveChatModel('xhigh').deepseekReasoningEffort, 'high');
    assert.equal(resolveChatModel('high').deepseekReasoningEffort, 'high');
    assert.equal(resolveDshRoutePlan().deepseekReasoningEffort, 'max');
    assert.equal(resolveDshRoutePlan('off').deepseekReasoningEffort, 'off');

    runtimeConfig.chatBaseUrl = 'https://deepseek-proxy.example/v1';
    const proxyPlan = resolveDshRoutePlan();
    assert.equal(proxyPlan.provider, DSH_LOCAL_PROVIDER_ROUTE);
    assert.equal(proxyPlan.localRoute?.deepseekReasoning, 'max');
    assert.equal(proxyPlan.localRoute?.api, 'openai-completions');
  } finally {
    Object.assign(runtimeConfig, snapshot);
  }
});

test('本地与 RFC1918 内网地址识别正确', () => {
  for (const url of [
    'http://127.0.0.1:8000/v1',
    'http://localhost:8000/v1',
    'http://[::1]:8000/v1',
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

test('关闭云端模型许可后拦截云端接口，本地与内网地址放行', () => {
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
    // 引擎开关只决定用不用 dsh 内核；隐私红线由 resolveChatModel 在启动内核前拦截
    assert.equal(canUseDshRuntime(), true);
    assert.throws(() => resolveChatModel(), /隐私模式/);
    assert.throws(() => resolveDshRoutePlan(), /隐私模式/);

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

    runtimeConfig.agentEngine = 'direct';
    assert.equal(canUseDshRuntime(), false);
  } finally {
    runtimeConfig.allowCloudModels = snapshot.allowCloudModels;
    runtimeConfig.agentEngine = snapshot.agentEngine;
    runtimeConfig.chatProvider = snapshot.chatProvider;
    runtimeConfig.chatBaseUrl = snapshot.chatBaseUrl;
    runtimeConfig.chatModel = snapshot.chatModel;
  }
});

test('本地与内网模型映射为 dsh 的 litigation-local 路由并声明真实上下文窗口', () => {
  const snapshot = {
    allowCloudModels: runtimeConfig.allowCloudModels,
    agentEngine: runtimeConfig.agentEngine,
    chatProvider: runtimeConfig.chatProvider,
    chatBaseUrl: runtimeConfig.chatBaseUrl,
    chatModel: runtimeConfig.chatModel,
    chatContextWindow: runtimeConfig.chatContextWindow,
    qwenReasoningEffort: runtimeConfig.qwenReasoningEffort,
    deepseekReasoningEffort: runtimeConfig.deepseekReasoningEffort
  };
  try {
    runtimeConfig.allowCloudModels = true;
    runtimeConfig.agentEngine = 'dsh';

    runtimeConfig.chatProvider = 'deepseek';
    runtimeConfig.chatBaseUrl = 'https://api.deepseek.com';
    runtimeConfig.chatModel = 'deepseek-flash';
    runtimeConfig.deepseekReasoningEffort = 'off';
    assert.deepEqual(resolveDshRoutePlan(), {
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      maxTokens: 65536,
      deepseekReasoningEffort: 'off'
    });

    runtimeConfig.chatProvider = 'law-firm-intranet';
    runtimeConfig.chatBaseUrl = 'http://192.168.8.77:8000/v1';
    runtimeConfig.chatModel = DEFAULT_LAW_FIRM_MODEL;
    runtimeConfig.chatContextWindow = 262144;
    runtimeConfig.qwenReasoningEffort = 'xhigh';
    assert.deepEqual(resolveDshRoutePlan(), {
      provider: DSH_LOCAL_PROVIDER_ROUTE,
      model: DEFAULT_LAW_FIRM_MODEL,
      maxTokens: 65536,
      localRoute: {
        baseURL: 'http://192.168.8.77:8000/v1',
        api: 'openai-completions',
        input: ['text'],
        apiKeyEnv: DSH_LOCAL_KEY_ENV,
        contextWindow: 262144,
        maxTokens: 65536,
        reasoningEffort: 'xhigh',
        qwenReasoning: true
      }
    });

    runtimeConfig.chatProvider = 'openai-compatible';
    runtimeConfig.chatBaseUrl = 'http://127.0.0.1:11434/v1';
    runtimeConfig.chatModel = 'qwen3:32b';
    runtimeConfig.chatContextWindow = 131072;
    const plan = resolveDshRoutePlan();
    assert.equal(plan.provider, DSH_LOCAL_PROVIDER_ROUTE);
    assert.equal(plan.maxTokens, 8192);
    assert.equal(plan.localRoute?.contextWindow, 131072);

    const external = getLawFirmModelPreset('law-firm-extranet')!;
    runtimeConfig.chatProvider = external.provider;
    runtimeConfig.chatModel = external.model;
    runtimeConfig.chatBaseUrl = external.openAIBaseUrl;
    runtimeConfig.qwenReasoningEffort = 'off';
    assert.deepEqual(resolveDshRoutePlan(), {
      provider: DSH_LOCAL_PROVIDER_ROUTE,
      model: DEFAULT_LAW_FIRM_MODEL,
      maxTokens: 65536,
      localRoute: {
        baseURL: external.openAIBaseUrl,
        api: 'openai-completions',
        input: ['text'],
        apiKeyEnv: DSH_LOCAL_KEY_ENV,
        contextWindow: 131072,
        maxTokens: 65536,
        reasoningEffort: 'off',
        qwenReasoning: true
      }
    });

    runtimeConfig.chatModel = 'qwen3.8-flash';
    runtimeConfig.qwenReasoningEffort = 'low';
    assert.equal(resolveDshRoutePlan().localRoute?.api, 'openai-responses');
    assert.deepEqual(resolveDshRoutePlan().localRoute?.input, ['text', 'image']);

    runtimeConfig.chatModel = 'other-model';
    assert.deepEqual(resolveDshRoutePlan().localRoute?.input, ['text']);
    runtimeConfig.chatModel = 'qwen3.8-flash';
    runtimeConfig.chatBaseUrl = 'http://127.0.0.1:11434/v1';
    assert.equal(resolveDshRoutePlan().localRoute?.api, 'openai-completions');
    assert.deepEqual(resolveDshRoutePlan().localRoute?.input, ['text']);
  } finally {
    runtimeConfig.allowCloudModels = snapshot.allowCloudModels;
    runtimeConfig.agentEngine = snapshot.agentEngine;
    runtimeConfig.chatProvider = snapshot.chatProvider;
    runtimeConfig.chatBaseUrl = snapshot.chatBaseUrl;
    runtimeConfig.chatModel = snapshot.chatModel;
    runtimeConfig.chatContextWindow = snapshot.chatContextWindow;
    runtimeConfig.qwenReasoningEffort = snapshot.qwenReasoningEffort;
    runtimeConfig.deepseekReasoningEffort = snapshot.deepseekReasoningEffort;
  }
});

test('存储目录解析不强依赖外置硬盘，且能识别未挂载卷路径', () => {
  assert.equal(resolveDefaultStorageRoot('', false), path.join(os.homedir(), 'LitigationHarnessData'));
  assert.equal(resolveDefaultStorageRoot('', true), '/Volumes/external 4t/自研harness');
  assert.equal(resolveDefaultStorageRoot('~/CustomCases', false), path.join(os.homedir(), 'CustomCases'));
  assert.equal(isUnmountedMacVolume('/Volumes/nonexistent-drive-xyz/自研harness'), true);
  assert.equal(isUnmountedMacVolume(path.join(os.homedir(), 'LitigationHarnessData')), false);
});

test('未单独配置 MinerU Key 时自动沿用大模型 Key，单独配置后可覆盖并支持恢复沿用', () => {
  assert.equal(
    getEffectiveMineruApiKey({ mineruApiKey: '', lawFirmApiKey: 'qwen-key-1', chatApiKey: '', chatProvider: 'law-firm-extranet' }),
    'qwen-key-1'
  );
  assert.equal(
    getEffectiveMineruApiKey({ mineruApiKey: '', lawFirmApiKey: '', chatApiKey: 'llm-key-2', chatProvider: 'deepseek' }),
    'llm-key-2'
  );
  assert.equal(
    getEffectiveMineruApiKey({ mineruApiKey: 'mineru-override', lawFirmApiKey: 'qwen-key-1', chatApiKey: 'llm-key-2', chatProvider: 'deepseek' }),
    'mineru-override'
  );
  assert.equal(
    getEffectiveMineruApiKey({ mineruApiKey: '', lawFirmApiKey: '', chatApiKey: '', chatProvider: 'deepseek' }),
    ''
  );
});

test('所有长任务超时统一放宽为 30 分钟，且单次思考档位覆盖不污染全局配置', () => {
  assert.equal(MODEL_TASK_TIMEOUT_MS, 30 * 60 * 1000);
  assert.equal(DEFAULT_AGENT_TURN_TIMEOUT_MS, 30 * 60 * 1000);
  assert.equal(DEFAULT_AGENT_IDLE_TIMEOUT_MS, 30 * 60 * 1000);

  const snapshot = {
    allowCloudModels: runtimeConfig.allowCloudModels,
    chatProvider: runtimeConfig.chatProvider,
    chatBaseUrl: runtimeConfig.chatBaseUrl,
    chatModel: runtimeConfig.chatModel,
    qwenReasoningEffort: runtimeConfig.qwenReasoningEffort
  };
  try {
    runtimeConfig.allowCloudModels = true;
    runtimeConfig.chatProvider = 'law-firm-extranet';
    runtimeConfig.chatBaseUrl = 'https://47.107.140.75:9443/v1';
    runtimeConfig.chatModel = DEFAULT_LAW_FIRM_MODEL;
    runtimeConfig.qwenReasoningEffort = 'off';

    assert.equal(resolveChatModel().reasoningEffort, 'off');
    assert.equal(resolveChatModel('high').reasoningEffort, 'high');
    assert.deepEqual(getModelRequestDefaults(resolveChatModel('high')), {
      model: DEFAULT_LAW_FIRM_MODEL,
      max_tokens: 65536,
      reasoning_effort: 'high'
    });
    assert.deepEqual(getModelRequestDefaults(resolveChatModel('off')), {
      model: DEFAULT_LAW_FIRM_MODEL,
      max_tokens: 65536,
      reasoning_effort: 'none'
    });
    assert.equal(resolveDshRoutePlan('high').localRoute?.reasoningEffort, 'high');
    assert.equal(runtimeConfig.qwenReasoningEffort, 'off');
  } finally {
    Object.assign(runtimeConfig, snapshot);
  }
});

test('律所预设不会被 DeepSeek 环境变量拼接成错误通道，显式覆盖仍然有效', () => {
  assert.deepEqual(resolveInitialModelConnection({
    provider: 'law-firm-extranet',
    envModel: 'deepseek-flash',
    envBaseUrl: 'https://api.deepseek.com',
    fallbackModel: 'deepseek-flash',
    fallbackBaseUrl: 'https://api.deepseek.com'
  }), {
    model: DEFAULT_LAW_FIRM_MODEL,
    baseUrl: 'https://47.107.140.75:9443/v1'
  });
  assert.deepEqual(resolveInitialModelConnection({
    provider: 'law-firm-extranet',
    overrideModel: 'custom-model',
    overrideBaseUrl: 'http://127.0.0.1:8000/v1',
    fallbackModel: 'deepseek-flash',
    fallbackBaseUrl: 'https://api.deepseek.com'
  }), {
    model: 'custom-model',
    baseUrl: 'http://127.0.0.1:8000/v1'
  });
  assert.deepEqual(resolveInitialModelConnection({
    provider: 'deepseek',
    envModel: 'deepseek-flash',
    envBaseUrl: 'https://api.deepseek.com',
    fallbackModel: 'fallback',
    fallbackBaseUrl: 'http://fallback'
  }), {
    model: 'deepseek-flash',
    baseUrl: 'https://api.deepseek.com'
  });
});

test('聊天 Key 严格属于所选 provider，MinerU 只沿用该有效 Key', () => {
  assert.equal(getEffectiveChatApiKey({ chatProvider: 'deepseek', chatApiKey: '', lawFirmApiKey: 'law-only' }), '');
  assert.equal(getEffectiveChatApiKey({ chatProvider: 'law-firm-extranet', chatApiKey: 'chat-only', lawFirmApiKey: '' }), '');
  assert.equal(getEffectiveChatApiKey({ chatProvider: 'deepseek', chatApiKey: 'chat-key', lawFirmApiKey: 'law-key' }), 'chat-key');
  assert.equal(getEffectiveChatApiKey({ chatProvider: 'law-firm-intranet', chatApiKey: 'chat-key', lawFirmApiKey: 'law-key' }), 'law-key');
  assert.equal(getEffectiveMineruApiKey({
    mineruApiKey: '', chatProvider: 'deepseek', chatApiKey: '', lawFirmApiKey: 'law-must-not-leak'
  }), '');
  assert.equal(getEffectiveMineruApiKey({
    mineruApiKey: 'mineru-independent', chatProvider: 'law-firm-extranet', chatApiKey: 'chat', lawFirmApiKey: 'law'
  }), 'mineru-independent');
});

test('DeepSeek 仅精确官方白名单走内置适配器，自定义地址保留精确 localRoute', () => {
  const snapshot = { ...runtimeConfig };
  try {
    Object.assign(runtimeConfig, {
      allowCloudModels: true,
      agentEngine: 'dsh',
      chatProvider: 'deepseek',
      chatModel: 'deepseek-flash',
      chatApiKey: 'chat-only',
      lawFirmApiKey: 'law-only',
      chatContextWindow: 131072,
      deepseekReasoningEffort: 'off'
    });
    for (const official of ['https://api.deepseek.com', 'https://api.deepseek.com/', 'https://api.deepseek.com/v1/']) {
      runtimeConfig.chatBaseUrl = official;
      assert.equal(resolveDshRoutePlan().provider, 'deepseek-official');
    }

    for (const custom of ['http://[::1]:11434/v1', 'https://api.deepseek.com.evil.invalid/v1', 'https://api.deepseek.com/beta']) {
      runtimeConfig.chatBaseUrl = custom;
      const plan = resolveDshRoutePlan();
      assert.equal(plan.provider, DSH_LOCAL_PROVIDER_ROUTE);
      assert.equal(plan.localRoute?.baseURL, custom);
      assert.equal(plan.localRoute?.contextWindow, 131072);
      assert.equal(plan.localRoute?.deepseekReasoning, 'off');
    }

    runtimeConfig.allowCloudModels = false;
    runtimeConfig.chatBaseUrl = 'https://custom-cloud.invalid/v1';
    assert.throws(() => resolveDshRoutePlan(), /隐私模式/);
    runtimeConfig.chatBaseUrl = 'http://[::1]:11434/v1';
    assert.equal(resolveDshRoutePlan().localRoute?.baseURL, 'http://[::1]:11434/v1');
  } finally {
    Object.assign(runtimeConfig, snapshot);
  }
});
