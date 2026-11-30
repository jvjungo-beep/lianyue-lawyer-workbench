import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  getLawFirmModelPreset,
  isLawFirmModelProvider,
  type ModelProviderKind,
  type RuntimeSettingsPublic
} from '@litigation/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');

dotenv.config({ path: path.join(WORKSPACE_ROOT, '.env') });

export interface RuntimeConfig {
  port: number;
  chatProvider: ModelProviderKind;
  chatApiKey: string;
  chatBaseUrl: string;
  chatModel: string;
  /** 对话模型的上下文窗口（tokens），用于 dsh 内核按真实窗口计算自动压缩阈值。 */
  chatContextWindow: number;
  visionProvider: ModelProviderKind;
  visionApiKey: string;
  visionBaseUrl: string;
  visionModel: string;
  lawFirmApiKey: string;
  allowCloudModels: boolean;
  // DeepSeek aliases retained for the official dsh adapter.
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  deepseekModel: string;
  mineruBaseUrl: string;
  mineruMcpUrl: string;
  mineruApiKey: string;
  mineruTier: 'flash' | 'basic' | 'standard' | 'advanced';
  mineruOcrMode: 'auto' | 'txt' | 'ocr';
  caseStorageRoot: string;
  localSkillDirs: string[];
  agentEngine: 'dsh' | 'direct';
  libreOfficeBin: string | null;
  hasWpsOffice: boolean;
}

export function expandHome(p: string): string {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function detectLibreOffice(): string | null {
  const candidates = [
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/opt/homebrew/bin/soffice',
    '/usr/local/bin/soffice',
    '/usr/bin/soffice',
    '/usr/bin/libreoffice'
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function detectWpsOffice(): boolean {
  return fs.existsSync('/Applications/wpsoffice.app') || fs.existsSync('/Applications/WPS Office.app');
}

export function resolveInitialModelConnection(params: {
  provider: ModelProviderKind;
  overrideModel?: string;
  overrideBaseUrl?: string;
  envModel?: string;
  envBaseUrl?: string;
  fallbackModel: string;
  fallbackBaseUrl: string;
}): { model: string; baseUrl: string } {
  const preset = getLawFirmModelPreset(params.provider);
  return {
    model: params.overrideModel ?? (preset ? preset.model : params.envModel) ?? params.fallbackModel,
    baseUrl: params.overrideBaseUrl ?? (preset ? preset.openAIBaseUrl : params.envBaseUrl) ?? params.fallbackBaseUrl
  };
}

const EXTERNAL_DRIVE_ROOT = '/Volumes/external 4t';
const EXTERNAL_DRIVE_STORAGE = '/Volumes/external 4t/自研harness';
const SETTINGS_FILE_NAME = '.litigation-harness-settings.json';

export function isUnmountedMacVolume(targetPath: string): boolean {
  const normalized = path.posix.normalize(targetPath);
  if (!normalized.startsWith('/Volumes/')) return false;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length < 2) return false;
  return !fs.existsSync(path.posix.join('/Volumes', parts[1]));
}

export function resolveDefaultStorageRoot(
  envStorageRoot = process.env.CASE_STORAGE_ROOT,
  hasExternalDrive = fs.existsSync(EXTERNAL_DRIVE_ROOT)
): string {
  if (envStorageRoot?.trim()) {
    return expandHome(envStorageRoot.trim());
  }
  if (hasExternalDrive) {
    return EXTERNAL_DRIVE_STORAGE;
  }
  return path.join(os.homedir(), 'LitigationHarnessData');
}

function loadOverrideSettings(storageRoot: string): Partial<RuntimeConfig> {
  const filePath = path.join(storageRoot, SETTINGS_FILE_NAME);
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return {};
  }
}

const defaultStorageRoot = resolveDefaultStorageRoot();
const overrides = loadOverrideSettings(defaultStorageRoot);
const overrideStorageRoot =
  overrides.caseStorageRoot && !isUnmountedMacVolume(overrides.caseStorageRoot)
    ? overrides.caseStorageRoot
    : undefined;
const hasDeepseekEnv = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
const initialChatProvider: ModelProviderKind =
  overrides.chatProvider ?? (hasDeepseekEnv && !process.env.LAW_FIRM_QWEN_API_KEY?.trim() ? 'deepseek' : 'law-firm-extranet');
const initialVisionProvider: ModelProviderKind = overrides.visionProvider ?? initialChatProvider;

const initialChatKey = overrides.chatApiKey ?? overrides.deepseekApiKey ?? process.env.DEEPSEEK_API_KEY ?? '';
const initialChatConnection = resolveInitialModelConnection({
  provider: initialChatProvider,
  overrideModel: overrides.chatModel ?? overrides.deepseekModel,
  overrideBaseUrl: overrides.chatBaseUrl ?? overrides.deepseekBaseUrl,
  envModel: process.env.DEEPSEEK_MODEL,
  envBaseUrl: process.env.DEEPSEEK_BASE_URL,
  fallbackModel: 'deepseek-flash',
  fallbackBaseUrl: 'https://api.deepseek.com'
});
const initialVisionConnection = resolveInitialModelConnection({
  provider: initialVisionProvider,
  overrideModel: overrides.visionModel,
  overrideBaseUrl: overrides.visionBaseUrl,
  envModel: process.env.VISION_MODEL,
  envBaseUrl: process.env.VISION_BASE_URL,
  fallbackModel: initialChatConnection.model,
  fallbackBaseUrl: initialChatConnection.baseUrl
});
const initialLawFirmKey = overrides.lawFirmApiKey ?? process.env.LAW_FIRM_QWEN_API_KEY ?? '';

function normalizeContextWindow(value: unknown): number | undefined {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 8192 ? n : undefined;
}
const initialChatContextWindow =
  normalizeContextWindow(overrides.chatContextWindow) ??
  normalizeContextWindow(process.env.CHAT_CONTEXT_WINDOW) ??
  262144;

export const runtimeConfig: RuntimeConfig = {
  port: Number(process.env.PORT || 3090),
  chatProvider: initialChatProvider,
  chatApiKey: initialChatKey,
  chatBaseUrl: initialChatConnection.baseUrl.replace(/\/+$/, ''),
  chatModel: initialChatConnection.model,
  chatContextWindow: initialChatContextWindow,
  visionProvider: initialVisionProvider,
  visionApiKey: overrides.visionApiKey ?? initialChatKey,
  visionBaseUrl: initialVisionConnection.baseUrl.replace(/\/+$/, ''),
  visionModel: initialVisionConnection.model,
  lawFirmApiKey: initialLawFirmKey,
  allowCloudModels: overrides.allowCloudModels ?? true,
  deepseekApiKey: initialChatKey,
  deepseekBaseUrl: initialChatConnection.baseUrl.replace(/\/+$/, ''),
  deepseekModel: initialChatConnection.model,
  mineruBaseUrl: (overrides.mineruBaseUrl ?? process.env.MINERU_BASE_URL ?? 'https://47.107.140.75:9443').replace(/\/+$/, ''),
  mineruMcpUrl: overrides.mineruMcpUrl ?? process.env.MINERU_MCP_URL ?? 'https://47.107.140.75:9443/mineru/mcp',
  mineruApiKey: overrides.mineruApiKey ?? process.env.MINERU_API_KEY ?? '',
  mineruTier: overrides.mineruTier ?? (process.env.MINERU_TIER as RuntimeConfig['mineruTier']) ?? 'standard',
  mineruOcrMode: overrides.mineruOcrMode ?? (process.env.MINERU_OCR_MODE as RuntimeConfig['mineruOcrMode']) ?? 'auto',
  caseStorageRoot: expandHome(overrideStorageRoot ?? defaultStorageRoot),
  localSkillDirs: (
    overrides.localSkillDirs ??
    (process.env.LOCAL_SKILL_DIRS || '~/.claude/skills:~/.agents/skills').split(':').map((s) => s.trim()).filter(Boolean)
  ).map(expandHome),
  agentEngine: overrides.agentEngine ?? (process.env.AGENT_ENGINE as 'dsh' | 'direct') ?? 'dsh',
  libreOfficeBin: detectLibreOffice(),
  hasWpsOffice: detectWpsOffice()
};

export function getEffectiveChatApiKey(
  cfg: Pick<RuntimeConfig, 'chatProvider' | 'chatApiKey' | 'lawFirmApiKey'> = runtimeConfig
): string {
  if (isLawFirmModelProvider(cfg.chatProvider)) {
    return cfg.lawFirmApiKey.trim() || cfg.chatApiKey.trim();
  }
  return cfg.chatApiKey.trim() || cfg.lawFirmApiKey.trim();
}

export function getEffectiveMineruApiKey(
  cfg: Pick<RuntimeConfig, 'mineruApiKey' | 'lawFirmApiKey' | 'chatApiKey' | 'chatProvider'> = runtimeConfig
): string {
  return cfg.mineruApiKey.trim() || getEffectiveChatApiKey(cfg);
}

export function ensureStorageRoot(): void {
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
}

export function getPublicSettings(): RuntimeSettingsPublic {
  return {
    deepseekModel: runtimeConfig.chatModel,
    deepseekBaseUrl: runtimeConfig.chatBaseUrl,
    hasDeepseekKey: Boolean(runtimeConfig.chatApiKey),
    chatProvider: runtimeConfig.chatProvider,
    chatModel: runtimeConfig.chatModel,
    chatBaseUrl: runtimeConfig.chatBaseUrl,
    chatContextWindow: runtimeConfig.chatContextWindow,
    hasChatKey: isLawFirmModelProvider(runtimeConfig.chatProvider)
      ? Boolean(runtimeConfig.lawFirmApiKey)
      : Boolean(runtimeConfig.chatApiKey),
    visionProvider: runtimeConfig.visionProvider,
    visionModel: runtimeConfig.visionModel,
    visionBaseUrl: runtimeConfig.visionBaseUrl,
    hasVisionKey: isLawFirmModelProvider(runtimeConfig.visionProvider)
      ? Boolean(runtimeConfig.lawFirmApiKey)
      : Boolean(runtimeConfig.visionApiKey || runtimeConfig.chatApiKey),
    hasLawFirmKey: Boolean(runtimeConfig.lawFirmApiKey),
    allowCloudModels: runtimeConfig.allowCloudModels,
    mineruBaseUrl: runtimeConfig.mineruBaseUrl,
    mineruMcpUrl: runtimeConfig.mineruMcpUrl,
    mineruTier: runtimeConfig.mineruTier,
    mineruOcrMode: runtimeConfig.mineruOcrMode,
    hasMineruKey: Boolean(getEffectiveMineruApiKey()),
    hasSeparateMineruKey: Boolean(runtimeConfig.mineruApiKey.trim()),
    caseStorageRoot: runtimeConfig.caseStorageRoot,
    localSkillDirs: runtimeConfig.localSkillDirs,
    agentEngine: runtimeConfig.agentEngine,
    hasLibreOffice: Boolean(runtimeConfig.libreOfficeBin),
    hasWpsOffice: runtimeConfig.hasWpsOffice
  };
}

export function updateRuntimeSettings(patch: Partial<{
  chatProvider: ModelProviderKind;
  chatApiKey: string;
  chatBaseUrl: string;
  chatModel: string;
  chatContextWindow: number;
  visionProvider: ModelProviderKind;
  visionApiKey: string;
  visionBaseUrl: string;
  visionModel: string;
  lawFirmApiKey: string;
  allowCloudModels: boolean;
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  deepseekModel: string;
  mineruBaseUrl: string;
  mineruMcpUrl: string;
  mineruApiKey: string;
  mineruTier: RuntimeConfig['mineruTier'];
  mineruOcrMode: RuntimeConfig['mineruOcrMode'];
  agentEngine: 'dsh' | 'direct';
  caseStorageRoot: string;
}>): RuntimeSettingsPublic {
  const previousStorageRoot = runtimeConfig.caseStorageRoot;
  const prevChatKey = runtimeConfig.chatApiKey;
  const prevLawFirmKey = runtimeConfig.lawFirmApiKey;
  const legacyChatKey = patch.chatApiKey ?? patch.deepseekApiKey;
  const legacyChatBase = patch.chatBaseUrl ?? patch.deepseekBaseUrl;
  const legacyChatModel = patch.chatModel ?? patch.deepseekModel;
  if (patch.chatProvider !== undefined) runtimeConfig.chatProvider = patch.chatProvider;
  if (legacyChatKey !== undefined && legacyChatKey.trim()) {
    runtimeConfig.chatApiKey = legacyChatKey.trim();
    runtimeConfig.deepseekApiKey = runtimeConfig.chatApiKey;
    if (patch.visionApiKey === undefined && runtimeConfig.visionApiKey === prevChatKey) {
      runtimeConfig.visionApiKey = runtimeConfig.chatApiKey;
    }
    if (
      patch.mineruApiKey === undefined &&
      (runtimeConfig.mineruApiKey === prevChatKey || runtimeConfig.mineruApiKey === prevLawFirmKey)
    ) {
      runtimeConfig.mineruApiKey = '';
    }
  }
  if (legacyChatBase !== undefined && legacyChatBase.trim()) {
    runtimeConfig.chatBaseUrl = legacyChatBase.trim().replace(/\/+$/, '');
    runtimeConfig.deepseekBaseUrl = runtimeConfig.chatBaseUrl;
  }
  if (legacyChatModel !== undefined && legacyChatModel.trim()) {
    runtimeConfig.chatModel = legacyChatModel.trim();
    runtimeConfig.deepseekModel = runtimeConfig.chatModel;
  }
  if (patch.chatContextWindow !== undefined) {
    const normalized = normalizeContextWindow(patch.chatContextWindow);
    if (!normalized) throw new Error('上下文窗口必须是不小于 8192 的整数（tokens）');
    runtimeConfig.chatContextWindow = normalized;
  }
  if (patch.visionProvider !== undefined) runtimeConfig.visionProvider = patch.visionProvider;
  if (patch.visionApiKey !== undefined && patch.visionApiKey.trim()) runtimeConfig.visionApiKey = patch.visionApiKey.trim();
  if (patch.visionBaseUrl !== undefined && patch.visionBaseUrl.trim()) {
    runtimeConfig.visionBaseUrl = patch.visionBaseUrl.trim().replace(/\/+$/, '');
  }
  if (patch.visionModel !== undefined && patch.visionModel.trim()) runtimeConfig.visionModel = patch.visionModel.trim();
  if (patch.lawFirmApiKey !== undefined && patch.lawFirmApiKey.trim()) {
    runtimeConfig.lawFirmApiKey = patch.lawFirmApiKey.trim();
    if (
      patch.mineruApiKey === undefined &&
      (runtimeConfig.mineruApiKey === prevLawFirmKey || runtimeConfig.mineruApiKey === prevChatKey)
    ) {
      runtimeConfig.mineruApiKey = '';
    }
  }
  if (patch.allowCloudModels !== undefined) runtimeConfig.allowCloudModels = patch.allowCloudModels;
  if (patch.mineruBaseUrl !== undefined && patch.mineruBaseUrl.trim()) {
    runtimeConfig.mineruBaseUrl = patch.mineruBaseUrl.trim().replace(/\/+$/, '');
  }
  if (patch.mineruMcpUrl !== undefined && patch.mineruMcpUrl.trim()) runtimeConfig.mineruMcpUrl = patch.mineruMcpUrl.trim();
  if (patch.mineruApiKey !== undefined) runtimeConfig.mineruApiKey = patch.mineruApiKey.trim();
  if (patch.mineruTier !== undefined) runtimeConfig.mineruTier = patch.mineruTier;
  if (patch.mineruOcrMode !== undefined) runtimeConfig.mineruOcrMode = patch.mineruOcrMode;
  if (patch.agentEngine !== undefined) runtimeConfig.agentEngine = patch.agentEngine;
  if (patch.caseStorageRoot !== undefined) runtimeConfig.caseStorageRoot = patch.caseStorageRoot;

  ensureStorageRoot();
  const persisted = {
    chatProvider: runtimeConfig.chatProvider,
    chatApiKey: runtimeConfig.chatApiKey,
    chatBaseUrl: runtimeConfig.chatBaseUrl,
    chatModel: runtimeConfig.chatModel,
    chatContextWindow: runtimeConfig.chatContextWindow,
    visionProvider: runtimeConfig.visionProvider,
    visionApiKey: runtimeConfig.visionApiKey,
    visionBaseUrl: runtimeConfig.visionBaseUrl,
    visionModel: runtimeConfig.visionModel,
    lawFirmApiKey: runtimeConfig.lawFirmApiKey,
    allowCloudModels: runtimeConfig.allowCloudModels,
    mineruBaseUrl: runtimeConfig.mineruBaseUrl,
    mineruMcpUrl: runtimeConfig.mineruMcpUrl,
    mineruApiKey: runtimeConfig.mineruApiKey,
    mineruTier: runtimeConfig.mineruTier,
    mineruOcrMode: runtimeConfig.mineruOcrMode,
    agentEngine: runtimeConfig.agentEngine,
    caseStorageRoot: runtimeConfig.caseStorageRoot
  };
  for (const root of new Set([runtimeConfig.caseStorageRoot, previousStorageRoot])) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, SETTINGS_FILE_NAME),
      JSON.stringify(persisted, null, 2),
      { mode: 0o600 }
    );
  }
  return getPublicSettings();
}
