import type { DeepSeekReasoningEffort, ModelProviderKind, QwenReasoningEffort } from './types.js';

export const QWEN_REASONING_EFFORTS = ['off', 'low', 'high', 'xhigh'] as const satisfies readonly QwenReasoningEffort[];
/** Qwen4 默认开启思考（等价 high）；日常高频事务可显式改 low，关闭写 off（请求层映射 none）。 */
export const DEFAULT_QWEN_REASONING_EFFORT: QwenReasoningEffort = 'high';
/** 律所网关当前推荐模型名，旧别名 hy4.1-flash / qwen38-27b 均指向同一 Qwen4 后端。 */
export const DEFAULT_LAW_FIRM_MODEL = 'Qwen4-35B-A3B-uncensored-NVFP4';

/** DeepSeek 官方 API 接受 none/low/high/max；off 在请求层映射为 reasoning_effort=none。 */
export const DEEPSEEK_REASONING_EFFORTS = ['off', 'low', 'high', 'max'] as const satisfies readonly DeepSeekReasoningEffort[];
export const DEEPSEEK_OFFICIAL_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';
export const DEFAULT_DEEPSEEK_CONTEXT_WINDOW = 1000000;
export const DEFAULT_DEEPSEEK_REASONING_EFFORT: DeepSeekReasoningEffort = 'off';

export interface DeepSeekModelPreset {
  id: string;
  label: string;
  description: string;
  contextWindowTokens: number;
}

export const DEEPSEEK_MODEL_PRESETS: readonly DeepSeekModelPreset[] = [
  {
    id: DEFAULT_DEEPSEEK_MODEL,
    label: 'DeepSeek Flash（默认）',
    description: '响应快，适合日常对话、归档与分类',
    contextWindowTokens: DEFAULT_DEEPSEEK_CONTEXT_WINDOW
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    description: '旗舰模型，适合复杂案卷推理与文书撰写',
    contextWindowTokens: DEFAULT_DEEPSEEK_CONTEXT_WINDOW
  }
] as const;

export function getDeepSeekModelPreset(model: string): DeepSeekModelPreset | undefined {
  return DEEPSEEK_MODEL_PRESETS.find((preset) => preset.id === model.trim());
}

export interface LawFirmModelPreset {
  provider: Extract<ModelProviderKind, 'law-firm-intranet' | 'law-firm-extranet'>;
  label: string;
  model: string;
  openAIBaseUrl: string;
  anthropicBaseUrl: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  defaultReasoningEffort: QwenReasoningEffort;
}

export const LAW_FIRM_MODEL_PRESETS: readonly LawFirmModelPreset[] = [
  {
    provider: 'law-firm-intranet',
    label: '律所模型－内网',
    model: DEFAULT_LAW_FIRM_MODEL,
    openAIBaseUrl: 'http://192.168.8.77:8000/v1',
    anthropicBaseUrl: 'http://192.168.8.77:8000',
    contextWindowTokens: 262144,
    maxOutputTokens: 65536,
    defaultReasoningEffort: DEFAULT_QWEN_REASONING_EFFORT
  },
  {
    provider: 'law-firm-extranet',
    label: '律所模型－外网',
    model: DEFAULT_LAW_FIRM_MODEL,
    openAIBaseUrl: 'https://47.107.140.75:9443/v1',
    anthropicBaseUrl: 'https://47.107.140.75:9443',
    contextWindowTokens: 262144,
    maxOutputTokens: 65536,
    defaultReasoningEffort: DEFAULT_QWEN_REASONING_EFFORT
  }
] as const;

export function isLawFirmModelProvider(provider: ModelProviderKind): boolean {
  return provider === 'law-firm-intranet' || provider === 'law-firm-extranet';
}

export function getLawFirmModelPreset(provider: ModelProviderKind): LawFirmModelPreset | undefined {
  return LAW_FIRM_MODEL_PRESETS.find((preset) => preset.provider === provider);
}

/**
 * 识别旧混元 4.1 Flash 模型名（hy4.1-flash / Hy4.1-flash-NVFP4）。
 * 律所网关已将该别名指向 Qwen4 后端，思考参数统一按 Qwen4 reasoning_effort 协议下发，不再发送 no_think。
 */
export function isHy41FlashModel(model: string): boolean {
  return /^hy4\.1-flash(?:$|-)/i.test(model.trim());
}
