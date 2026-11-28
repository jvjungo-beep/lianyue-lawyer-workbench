import OpenAI from 'openai';
import { getLawFirmModelPreset, isLawFirmModelProvider, type ModelProviderKind } from '@litigation/shared';
import { runtimeConfig } from './config.js';

export type ModelChannel = 'chat' | 'vision';

export interface ResolvedModelConfig {
  channel: ModelChannel;
  provider: ModelProviderKind;
  model: string;
  baseUrl: string;
  apiKey: string;
  isLocal: boolean;
  label: string;
}

export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname;
    if (['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(hostname)) return true;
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

export function resolveChatModel(): ResolvedModelConfig {
  const provider = runtimeConfig.chatProvider;
  const config: ResolvedModelConfig = {
    channel: 'chat',
    provider,
    model: runtimeConfig.chatModel,
    baseUrl: runtimeConfig.chatBaseUrl,
    apiKey: isLawFirmModelProvider(provider) ? runtimeConfig.lawFirmApiKey : runtimeConfig.chatApiKey,
    isLocal: isLocalEndpoint(runtimeConfig.chatBaseUrl),
    label: providerLabel(provider, 'chat')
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
    label: providerLabel(provider, 'vision')
  };
  assertPrivacyAllowed(config);
  return config;
}

export function createModelClient(config: ResolvedModelConfig): OpenAI {
  if (!config.model.trim()) throw new Error(`${config.label}尚未填写模型名称`);
  if (!config.baseUrl.trim()) throw new Error(`${config.label}尚未填写接口地址`);
  return new OpenAI({
    apiKey: config.apiKey || 'local-no-key',
    baseURL: config.baseUrl
  });
}

export function getModelRequestDefaults(config: ResolvedModelConfig): {
  model: string;
  max_tokens?: number;
  reasoning_effort?: 'medium';
} {
  const preset = getLawFirmModelPreset(config.provider);
  return {
    model: config.model,
    ...(preset
      ? { max_tokens: preset.maxOutputTokens, reasoning_effort: preset.defaultReasoningEffort }
      : {})
  };
}

export function canUseDshRuntime(): boolean {
  return (
    runtimeConfig.agentEngine === 'dsh' &&
    runtimeConfig.chatProvider === 'deepseek' &&
    runtimeConfig.allowCloudModels
  );
}

export function describeActualModel(config: ResolvedModelConfig): string {
  return `${config.label} / ${config.model} / ${config.isLocal ? '本地或内网' : '云端'}`;
}
