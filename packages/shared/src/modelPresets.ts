import type { ModelProviderKind, QwenReasoningEffort } from './types.js';

export const QWEN_REASONING_EFFORTS = ['off', 'low', 'medium', 'high'] as const satisfies readonly QwenReasoningEffort[];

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
    model: 'hy4.1-flash',
    openAIBaseUrl: 'http://192.168.8.77:8000/v1',
    anthropicBaseUrl: 'http://192.168.8.77:8000',
    contextWindowTokens: 262144,
    maxOutputTokens: 16384,
    defaultReasoningEffort: 'off'
  },
  {
    provider: 'law-firm-extranet',
    label: '律所模型－外网',
    model: 'hy4.1-flash',
    openAIBaseUrl: 'https://47.107.140.75:9443/v1',
    anthropicBaseUrl: 'https://47.107.140.75:9443',
    contextWindowTokens: 262144,
    maxOutputTokens: 16384,
    defaultReasoningEffort: 'off'
  }
] as const;

export function isLawFirmModelProvider(provider: ModelProviderKind): boolean {
  return provider === 'law-firm-intranet' || provider === 'law-firm-extranet';
}

export function getLawFirmModelPreset(provider: ModelProviderKind): LawFirmModelPreset | undefined {
  return LAW_FIRM_MODEL_PRESETS.find((preset) => preset.provider === provider);
}

/** 识别混元 4.1 Flash 系列模型（如 hy4.1-flash / Hy4.1-flash-NVFP4），其思考开关通过 chat_template_kwargs.reasoning_effort 控制（no_think / high）。 */
export function isHy41FlashModel(model: string): boolean {
  return /^hy4\.1-flash(?:$|-)/i.test(model.trim());
}
