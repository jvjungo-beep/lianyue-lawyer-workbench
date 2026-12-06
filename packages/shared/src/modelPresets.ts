import type { ModelProviderKind, QwenReasoningEffort } from './types.js';

export const QWEN_REASONING_EFFORTS = ['low', 'medium', 'high'] as const satisfies readonly QwenReasoningEffort[];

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
    model: 'qwen3.8-flash',
    openAIBaseUrl: 'http://192.168.8.77:8000/v1',
    anthropicBaseUrl: 'http://192.168.8.77:8000',
    contextWindowTokens: 262144,
    maxOutputTokens: 16384,
    defaultReasoningEffort: 'low'
  },
  {
    provider: 'law-firm-extranet',
    label: '律所模型－外网',
    model: 'qwen3.8-flash',
    openAIBaseUrl: 'https://47.107.140.75:9443/v1',
    anthropicBaseUrl: 'https://47.107.140.75:9443',
    contextWindowTokens: 262144,
    maxOutputTokens: 16384,
    defaultReasoningEffort: 'low'
  }
] as const;

export function isLawFirmModelProvider(provider: ModelProviderKind): boolean {
  return provider === 'law-firm-intranet' || provider === 'law-firm-extranet';
}

export function getLawFirmModelPreset(provider: ModelProviderKind): LawFirmModelPreset | undefined {
  return LAW_FIRM_MODEL_PRESETS.find((preset) => preset.provider === provider);
}
