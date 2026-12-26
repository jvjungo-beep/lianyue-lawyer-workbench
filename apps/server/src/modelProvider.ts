import OpenAI from 'openai';
import {
  getLawFirmModelPreset,
  isHy41FlashModel,
  isLawFirmModelProvider,
  type DeepSeekReasoningEffort,
  type ModelProviderKind,
  type QwenReasoningEffort
} from '@litigation/shared';
import { getEffectiveChatApiKey, runtimeConfig } from './config.js';
import { isLoopbackHostname } from './localApiGuard.js';

export type ModelChannel = 'chat' | 'vision';

/** 所有长耗时模型与智能体任务的统一超时上限（30 分钟）。 */
export const MODEL_TASK_TIMEOUT_MS = 30 * 60 * 1000;

export interface ResolvedModelConfig {
  channel: ModelChannel;
  provider: ModelProviderKind;
  model: string;
  baseUrl: string;
  apiKey: string;
  isLocal: boolean;
  label: string;
  /** 律所 Qwen 预设携带工作台选定的思考档位。 */
  reasoningEffort?: QwenReasoningEffort;
  /** DeepSeek 官方模型携带工作台选定的思考档位（off/low/high/max）。 */
  deepseekReasoningEffort?: DeepSeekReasoningEffort;
}

/** 把界面的两档/四档覆盖映射到 DeepSeek 官方档位（medium 兼容映射为 high）。 */
export function mapReasoningEffortToDeepSeek(effort: QwenReasoningEffort | undefined): DeepSeekReasoningEffort {
  if (!effort) return runtimeConfig.deepseekReasoningEffort;
  if (effort === 'off') return 'off';
  if (effort === 'low') return 'low';
  return 'high';
}

export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname;
    if (isLoopbackHostname(hostname) || hostname === '0.0.0.0') return true;
    if (/^10\./.test(hostname) || /^192\.168\./.test(hostname)) return true;
    const private172 = hostname.match(/^172\.(\d{1,3})\./);
    return Boolean(private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31);
  } catch {
    return false;
  }
}

function providerLabel(provider: ModelProviderKind, channel: ModelChannel): string {
  const lawFirmPreset = getLawFirmModelPreset(provider);
  if (lawFirmPreset) return lawFirmPreset.label;
  if (provider === 'deepseek') return channel === 'chat' ? 'DeepSeek 云端' : 'DeepSeek 视觉模型';
  return channel === 'chat' ? 'OpenAI 兼容文本模型' : 'OpenAI 兼容视觉模型';
}

function assertPrivacyAllowed(config: ResolvedModelConfig): void {
  if (!runtimeConfig.allowCloudModels && !config.isLocal) {
    throw new Error(`隐私模式已禁止云端模型，不能调用 ${config.label}（${config.baseUrl}）`);
  }
}

export function resolveChatModel(effortOverride?: QwenReasoningEffort): ResolvedModelConfig {
  const provider = runtimeConfig.chatProvider;
  const config: ResolvedModelConfig = {
    channel: 'chat',
    provider,
    model: runtimeConfig.chatModel,
    baseUrl: runtimeConfig.chatBaseUrl,
    apiKey: getEffectiveChatApiKey({ ...runtimeConfig, chatProvider: provider }),
    isLocal: isLocalEndpoint(runtimeConfig.chatBaseUrl),
    label: providerLabel(provider, 'chat'),
    ...(getLawFirmModelPreset(provider)
      ? { reasoningEffort: effortOverride ?? runtimeConfig.qwenReasoningEffort }
      : provider === 'deepseek'
        ? { deepseekReasoningEffort: mapReasoningEffortToDeepSeek(effortOverride) }
        : {})
  };
  assertPrivacyAllowed(config);
  return config;
}

export function resolveVisionModel(): ResolvedModelConfig {
  const provider = runtimeConfig.visionProvider;
  const config: ResolvedModelConfig = {
    channel: 'vision',
    provider,
    model: runtimeConfig.visionModel,
    baseUrl: runtimeConfig.visionBaseUrl,
    apiKey: isLawFirmModelProvider(provider)
      ? runtimeConfig.lawFirmApiKey
      : (runtimeConfig.visionApiKey.trim() || runtimeConfig.chatApiKey.trim()),
    isLocal: isLocalEndpoint(runtimeConfig.visionBaseUrl),
    label: providerLabel(provider, 'vision'),
    ...(getLawFirmModelPreset(provider)
      ? { reasoningEffort: runtimeConfig.qwenReasoningEffort }
      : provider === 'deepseek'
        ? { deepseekReasoningEffort: runtimeConfig.deepseekReasoningEffort }
        : {})
  };
  assertPrivacyAllowed(config);
  return config;
}

export function createModelClient(config: ResolvedModelConfig): OpenAI {
  if (!config.model.trim()) throw new Error(`${config.label}尚未填写模型名称`);
  if (!config.baseUrl.trim()) throw new Error(`${config.label}尚未填写接口地址`);
  return new OpenAI({
    apiKey: config.apiKey || 'local-no-key',
    baseURL: config.baseUrl,
    timeout: MODEL_TASK_TIMEOUT_MS
  });
}

export function getModelRequestDefaults(config: ResolvedModelConfig): {
  model: string;
  max_tokens?: number;
  reasoning_effort?: Exclude<QwenReasoningEffort, 'off'>;
  chat_template_kwargs?: { reasoning_effort?: 'no_think' | 'high'; enable_thinking?: boolean };
} {
  const preset = getLawFirmModelPreset(config.provider);
  if (!preset) {
    if (config.provider === 'deepseek') {
      const effort = config.deepseekReasoningEffort ?? 'off';
      // DeepSeek 官方 API 接受 none/low/high/max；OpenAI SDK 4.x 类型定义尚未包含 none/max，
      // 这里按 SDK 兼容类型声明，运行时按原字符串序列化发送。
      return {
        model: config.model,
        reasoning_effort: (effort === 'off' ? 'none' : effort) as unknown as Exclude<QwenReasoningEffort, 'off'>
      };
    }
    return { model: config.model };
  }
  const effort = config.reasoningEffort ?? preset.defaultReasoningEffort;
  if (isHy41FlashModel(config.model)) {
    return {
      model: config.model,
      max_tokens: preset.maxOutputTokens,
      chat_template_kwargs: {
        reasoning_effort: effort === 'high' ? 'high' : 'no_think'
      }
    };
  }
  if (effort === 'off') {
    return {
      model: config.model,
      max_tokens: preset.maxOutputTokens,
      chat_template_kwargs: { enable_thinking: false }
    };
  }
  return {
    model: config.model,
    max_tokens: preset.maxOutputTokens,
    reasoning_effort: effort
  };
}

/**
 * dsh 是唯一的办案内核：只要引擎开关为 dsh 就走 dsh。
 * 云端/本地只决定路由到哪条 provider（见 resolveDshRoutePlan），不再决定用不用内核。
 * 隐私红线由 resolveChatModel() 的 assertPrivacyAllowed 在启动内核前强制把关。
 */
export function canUseDshRuntime(): boolean {
  return runtimeConfig.agentEngine === 'dsh';
}

/** 本地/内网模型在 dsh 内的 provider 路由名（通过 dsh-llm-pi-ai 注册）。 */
export const DSH_LOCAL_PROVIDER_ROUTE = 'litigation-local';
/** 本地路由的 API Key 通过该环境变量注入 dsh 子进程，由 pi-ai 的 apiKeyEnv 按请求解析。 */
export const DSH_LOCAL_KEY_ENV = 'LITIGATION_LOCAL_MODEL_API_KEY';

export interface DshRoutePlan {
  /** 传给 dsh SDK 的 provider 路由：deepseek-official 或 litigation-local。 */
  provider: string;
  model: string;
  /** 每次请求的输出上限（律所预设 16384，DeepSeek 官方 65536，其余 8192）。 */
  maxTokens: number;
  /** DeepSeek 官方路由的思考档位（写入 dsh llm-deepseek.reasoningEffort）。 */
  deepseekReasoningEffort?: DeepSeekReasoningEffort;
  /** 非 DeepSeek 官方时需要在 cordis patch 中声明的 pi-ai 路由。 */
  localRoute?: {
    baseURL: string;
    api: 'openai-completions' | 'openai-responses';
    input: readonly ('text' | 'image')[];
    apiKeyEnv: string;
    contextWindow: number;
    maxTokens: number;
    /** pi-ai provider 默认档位；模型同时声明映射。 */
    reasoningEffort?: QwenReasoningEffort;
    /** DeepSeek 兼容端点思考档位（pi-ai compat.thinkingFormat=deepseek + reasoningEfforts）。 */
    deepseekReasoning?: DeepSeekReasoningEffort;
    /** HY4.1 flash 等模板控制思考的模型，通过 chat_template_kwargs.reasoning_effort 下发。 */
    chatTemplateReasoning?: { off: string; high: string };
  };
}

/**
 * 把当前对话模型配置映射为 dsh 的 provider 路由。
 * DeepSeek 官方走内置 deepseek-official；律所内网/外网与 OpenAI 兼容端点
 * 统一注册为 litigation-local 路由，并向内核声明真实 contextWindow，
 * 使自动压缩（compaction）按真实窗口计算阈值。
 */
export function isOfficialDeepSeekBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    const normalizedPath = url.pathname.replace(/\/+$/, '');
    return url.protocol === 'https:' &&
      url.hostname === 'api.deepseek.com' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (normalizedPath === '' || normalizedPath === '/v1');
  } catch {
    return false;
  }
}

export function resolveDshRoutePlan(effortOverride?: QwenReasoningEffort): DshRoutePlan {
  const chat = resolveChatModel(effortOverride);
  // The built-in adapter is exclusively for the exact official DeepSeek origin.
  // A custom address (including a DeepSeek-labelled local proxy) must retain its
  // exact URL through pi-ai instead of silently sending data to the cloud.
  if (chat.provider === 'deepseek' && isOfficialDeepSeekBaseUrl(chat.baseUrl)) {
    return {
      provider: 'deepseek-official',
      model: chat.model,
      // DeepSeek 思考模式默认输出上限 64K；避免沿用旧 8K 上限导致高/最高档思考被截断。
      maxTokens: 65536,
      deepseekReasoningEffort: chat.deepseekReasoningEffort ?? 'off'
    };
  }
  const preset = getLawFirmModelPreset(chat.provider);
  const maxTokens = preset?.maxOutputTokens ?? 8192;
  if (chat.provider === 'deepseek') {
    return {
      provider: DSH_LOCAL_PROVIDER_ROUTE,
      model: chat.model,
      maxTokens,
      localRoute: {
        baseURL: chat.baseUrl,
        api: 'openai-completions',
        input: ['text'],
        apiKeyEnv: DSH_LOCAL_KEY_ENV,
        contextWindow: runtimeConfig.chatContextWindow,
        maxTokens,
        deepseekReasoning: chat.deepseekReasoningEffort ?? 'off'
      }
    };
  }
  const hy41 = isHy41FlashModel(chat.model);
  if (hy41) {
    const hyEffort: QwenReasoningEffort = chat.reasoningEffort === 'high' ? 'high' : 'off';
    return {
      provider: DSH_LOCAL_PROVIDER_ROUTE,
      model: chat.model,
      maxTokens,
      localRoute: {
        baseURL: chat.baseUrl,
        api: 'openai-completions',
        input: ['text'],
        apiKeyEnv: DSH_LOCAL_KEY_ENV,
        contextWindow: runtimeConfig.chatContextWindow,
        maxTokens,
        reasoningEffort: hyEffort,
        chatTemplateReasoning: { off: 'no_think', high: 'high' }
      }
    };
  }
  // 兼容旧千问外网网关：Responses 支持原图输入；但当显式关闭思考时需走 completions 的模板开关。
  const supportsResponsesImages = preset?.provider === 'law-firm-extranet'
    && chat.baseUrl === preset.openAIBaseUrl
    && chat.model === 'qwen3.8-flash'
    && chat.reasoningEffort !== 'off';
  return {
    provider: DSH_LOCAL_PROVIDER_ROUTE,
    model: chat.model,
    maxTokens,
    localRoute: {
      baseURL: chat.baseUrl,
      api: supportsResponsesImages ? 'openai-responses' : 'openai-completions',
      input: supportsResponsesImages ? ['text', 'image'] : ['text'],
      apiKeyEnv: DSH_LOCAL_KEY_ENV,
      contextWindow: runtimeConfig.chatContextWindow,
      maxTokens,
      ...(chat.reasoningEffort ? { reasoningEffort: chat.reasoningEffort } : {})
    }
  };
}

export function describeActualModel(config: ResolvedModelConfig): string {
  return `${config.label} / ${config.model} / ${config.isLocal ? '本地或内网' : '云端'}`;
}
