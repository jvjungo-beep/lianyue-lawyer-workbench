import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  DEEPSEEK_OFFICIAL_BASE_URL,
  DEEPSEEK_REASONING_EFFORTS,
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_DEEPSEEK_REASONING_EFFORT,
  DEFAULT_QWEN_REASONING_EFFORT,
  getLawFirmModelPreset,
  isLawFirmModelProvider,
  QWEN_REASONING_EFFORTS,
  type CourtIntakeSettings,
  type DeepSeekReasoningEffort,
  type ModelProviderKind,
  type QwenReasoningEffort,
  type RuntimeSettingsPublic
} from '@litigation/shared';
import { assertSafeLocalSqliteRoot, isInsideNutstoreSyncRoot } from './nutstoreGuard.js';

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
  /** 律所 Qwen 直连与 dsh 共用的思考档位。 */
  qwenReasoningEffort: QwenReasoningEffort;
  /** DeepSeek 官方模型思考档位（off/low/high/max）。 */
  deepseekReasoningEffort: DeepSeekReasoningEffort;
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
  /** 法院文书确认归档前的「暂未归档」暂存目录；空字符串表示使用默认路径。 */
  unarchivedFolderPath: string;
  localSkillDirs: string[];
  agentEngine: 'dsh' | 'direct';
  /** 金助理仅在启动环境显式开启时可用；默认冻结全部线上立案链路。 */
  kinglexEnabled: boolean;
  libreOfficeBin: string | null;
  hasWpsOffice: boolean;
}

export function expandHome(p: string): string {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * 解析 LOCAL_SKILL_DIRS：POSIX 用冒号分隔；Windows 用分号，同时识别「非盘符冒号」
 * （如默认的 ~/.claude/skills:~/.agents/skills），但保留 C:\ 这样紧跟斜杠的盘符冒号。
 */
export function parseLocalSkillDirList(raw: string, platform: NodeJS.Platform = process.platform): string[] {
  const value = String(raw || '');
  const parts = platform === 'win32'
    ? value.split(/;|:(?![\\/])/)
    : value.split(':');
  return parts.map((item) => item.trim()).filter(Boolean);
}

/**
 * 探测 LibreOffice：用于 .doc/.wps 转 .docx、Word 固定版式转 PDF、旧版 Office 正文提取。
 * 优先级：LIBREOFFICE_BIN（显式配置）> 绿色包内置 runtime/libreoffice > Windows 安装目录 > macOS/Linux 常见路径。
 * Windows 统一优先使用 soffice.com：soffice.exe 是 GUI 启动器，--version 无 stdout，版本探测/技能会失败。
 */
export function detectLibreOffice(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  appRoot: string = WORKSPACE_ROOT
): string | null {
  const configured = env.LIBREOFFICE_BIN?.trim();
  const bundled = platform === 'win32'
    ? path.join(appRoot, 'runtime', 'libreoffice', 'program', 'soffice.com')
    : path.join(appRoot, 'runtime', 'libreoffice', 'program', 'soffice');
  const installed = platform === 'win32'
    ? [
        ...(env.ProgramFiles ? [env.ProgramFiles] : ['C:\\Program Files']).flatMap((base) => [
          path.join(base, 'LibreOffice', 'program', 'soffice.com'),
          path.join(base, 'LibreOffice', 'program', 'soffice.exe')
        ]),
        ...(env['ProgramFiles(x86)'] ? [env['ProgramFiles(x86)']] : ['C:\\Program Files (x86)']).flatMap((base) => [
          path.join(base, 'LibreOffice', 'program', 'soffice.com'),
          path.join(base, 'LibreOffice', 'program', 'soffice.exe')
        ]),
        ...(env.LOCALAPPDATA
          ? [
              path.join(env.LOCALAPPDATA, 'Programs', 'LibreOffice', 'program', 'soffice.com'),
              path.join(env.LOCALAPPDATA, 'Programs', 'LibreOffice', 'program', 'soffice.exe')
            ]
          : [])
      ]
    : [];
  const candidates: Array<string | undefined> = [
    configured,
    bundled,
    ...installed,
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/opt/homebrew/bin/soffice',
    '/usr/local/bin/soffice',
    '/usr/bin/soffice',
    '/usr/bin/libreoffice'
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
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
  fallbackModel: DEFAULT_DEEPSEEK_MODEL,
  fallbackBaseUrl: DEEPSEEK_OFFICIAL_BASE_URL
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

function normalizeQwenReasoningEffort(value: unknown): QwenReasoningEffort | undefined {
  // 旧版保存的 medium 已在新 Qwen4 网关返回 HTTP 400；平滑迁移到默认高档。
  if (value === 'medium') return 'high';
  return QWEN_REASONING_EFFORTS.includes(value as QwenReasoningEffort)
    ? value as QwenReasoningEffort
    : undefined;
}
const initialQwenReasoningEffort =
  normalizeQwenReasoningEffort(overrides.qwenReasoningEffort) ??
  normalizeQwenReasoningEffort(process.env.QWEN_REASONING_EFFORT) ??
  DEFAULT_QWEN_REASONING_EFFORT;

function normalizeDeepSeekReasoningEffort(value: unknown): DeepSeekReasoningEffort | undefined {
  return DEEPSEEK_REASONING_EFFORTS.includes(value as DeepSeekReasoningEffort)
    ? value as DeepSeekReasoningEffort
    : undefined;
}
const initialDeepSeekReasoningEffort =
  normalizeDeepSeekReasoningEffort(overrides.deepseekReasoningEffort) ??
  normalizeDeepSeekReasoningEffort(process.env.DEEPSEEK_REASONING_EFFORT) ??
  DEFAULT_DEEPSEEK_REASONING_EFFORT;

export const runtimeConfig: RuntimeConfig = {
  port: Number(process.env.PORT || 3090),
  chatProvider: initialChatProvider,
  chatApiKey: initialChatKey,
  chatBaseUrl: initialChatConnection.baseUrl.replace(/\/+$/, ''),
  chatModel: initialChatConnection.model,
  chatContextWindow: initialChatContextWindow,
  qwenReasoningEffort: initialQwenReasoningEffort,
  deepseekReasoningEffort: initialDeepSeekReasoningEffort,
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
  unarchivedFolderPath: typeof overrides.unarchivedFolderPath === 'string' ? overrides.unarchivedFolderPath : '',
  localSkillDirs: (
    overrides.localSkillDirs ??
    parseLocalSkillDirList(process.env.LOCAL_SKILL_DIRS || '~/.claude/skills:~/.agents/skills')
  ).map(expandHome),
  agentEngine: 'dsh',
  kinglexEnabled: process.env.KINGLEX_ENABLED === '1',
  libreOfficeBin: detectLibreOffice(),
  hasWpsOffice: detectWpsOffice()
};

export function getEffectiveChatApiKey(
  cfg: Pick<RuntimeConfig, 'chatProvider' | 'chatApiKey' | 'lawFirmApiKey'> = runtimeConfig
): string {
  // Credentials are scoped to the selected provider. Falling back to another
  // provider's key can silently authenticate against the wrong tenant/service.
  return isLawFirmModelProvider(cfg.chatProvider)
    ? cfg.lawFirmApiKey.trim()
    : cfg.chatApiKey.trim();
}

export function getEffectiveMineruApiKey(
  cfg: Pick<RuntimeConfig, 'mineruApiKey' | 'lawFirmApiKey' | 'chatApiKey' | 'chatProvider'> = runtimeConfig
): string {
  return cfg.mineruApiKey.trim() || getEffectiveChatApiKey(cfg);
}

export function ensureStorageRoot(): void {
  const resolved = path.resolve(expandHome(runtimeConfig.caseStorageRoot));
  // 先按真实路径（含最近存在祖先的 realpath.native）校验，再创建目录。
  assertSafeLocalSqliteRoot(resolved);
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  let real = resolved;
  try { real = fs.realpathSync.native(resolved); } catch { /* fall back to resolved path */ }
  assertSafeLocalSqliteRoot(real);
}

export const DEFAULT_UNARCHIVED_FOLDER_NAME = '暂未归档';

/**
 * 法院文书「暂未归档」目录：用户未显式选择时落在案卷根目录的隐藏暂存区，
 * 避免被案件扫描器误识别为一个案件。
 */
export function getUnarchivedFolderPath(
  configured = runtimeConfig.unarchivedFolderPath,
  storageRoot = runtimeConfig.caseStorageRoot
): string {
  const value = String(configured || '').trim();
  if (value) return path.resolve(expandHome(value));
  return path.join(path.resolve(expandHome(storageRoot)), '.intake_staging', DEFAULT_UNARCHIVED_FOLDER_NAME);
}

/** 扫描器据此跳过用户选定的暂未归档目录，避免把暂存 PDF 误识别成案件。 */
export function isUnarchivedFolderPath(input: string): boolean {
  const candidate = path.resolve(expandHome(input));
  const folder = path.resolve(getUnarchivedFolderPath());
  const prefix = folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`;
  return candidate === folder || candidate.startsWith(prefix);
}

const STORAGE_LOCK_FILE_NAME = '.litigation-harness-server.lock';
const heldStorageRootLocks = new Map<string, { lockPath: string; token: string }>();

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but is owned by another user. Only ESRCH
    // proves that a lock is stale; every other failure must fail closed.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Take an existence-and-PID lock for a storage root. The lock is deliberately
 * fail-closed: malformed/symlink locks and live PIDs are never removed.
 */
export function acquireStorageRootLock(rootPath = runtimeConfig.caseStorageRoot): () => void {
  const root = path.resolve(expandHome(rootPath));
  assertSafeLocalSqliteRoot(root);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (heldStorageRootLocks.has(root)) {
    throw new Error(`当前进程已锁定存储目录：${root}`);
  }
  const lockPath = path.join(root, STORAGE_LOCK_FILE_NAME);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    let fd: number | undefined;
    let createdByUs = false;
    const token = randomUUID();
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      createdByUs = true;
      fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() })}\n`, 'utf-8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      heldStorageRootLocks.set(root, { lockPath, token });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        heldStorageRootLocks.delete(root);
        try {
          const current = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as { token?: unknown };
          if (current.token === token) fs.rmSync(lockPath, { force: true });
        } catch {
          // Never remove a replaced or unreadable lock during release.
        }
      };
    } catch (error) {
      if (fd !== undefined) {
        fs.closeSync(fd);
        fd = undefined;
      }
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        if (createdByUs) fs.rmSync(lockPath, { force: true });
        throw error;
      }
      const stat = fs.lstatSync(lockPath);
      if (stat.isSymbolicLink()) throw new Error(`存储目录锁不能是软链接：${lockPath}`);
      const raw = fs.readFileSync(lockPath, 'utf-8');
      let lockedPid = 0;
      try {
        const parsed = JSON.parse(raw) as { pid?: unknown };
        lockedPid = typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : 0;
      } catch {
        throw new Error(`存储目录锁内容无法核验，已拒绝启动：${lockPath}`);
      }
      if (!lockedPid) throw new Error(`存储目录锁缺少有效 PID，已拒绝启动：${lockPath}`);
      if (isProcessAlive(lockedPid)) {
        throw new Error(`存储目录正由另一个工作台进程（PID ${lockedPid}）使用：${root}`);
      }
      // Re-read immediately before unlinking a dead owner's lock. If another
      // process replaced it, retry the exclusive creation instead of deleting it.
      if (fs.readFileSync(lockPath, 'utf-8') !== raw) continue;
      fs.rmSync(lockPath);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  throw new Error(`存储目录锁竞争未决，已拒绝启动：${root}`);
}

/** Retain old and new roots until shutdown; a runtime migration must not unlock either root early. */
export function prepareStorageRootMigrationLock(targetRoot: string): () => void {
  if (heldStorageRootLocks.size === 0) return () => {};
  const target = path.resolve(expandHome(targetRoot));
  const current = path.resolve(runtimeConfig.caseStorageRoot);
  if (target === current || heldStorageRootLocks.has(target)) return () => {};
  return acquireStorageRootLock(target);
}

export function releaseAllStorageRootLocks(): void {
  for (const [root, held] of Array.from(heldStorageRootLocks.entries())) {
    heldStorageRootLocks.delete(root);
    try {
      const current = JSON.parse(fs.readFileSync(held.lockPath, 'utf-8')) as { token?: unknown };
      if (current.token === held.token) fs.rmSync(held.lockPath, { force: true });
    } catch {
      // The same fail-closed release policy as the individual release closure.
    }
  }
}

const providerSchema = z.enum(['deepseek', 'openai-compatible', 'law-firm-intranet', 'law-firm-extranet']);
const httpUrlSchema = z.string().trim().min(1).url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === 'http:' || protocol === 'https:';
}, '接口地址必须使用 http 或 https');

/** Runtime boundary for /api/settings: unknown fields and wrong types are rejected. */
export const runtimeSettingsPatchSchema = z.object({
  chatProvider: providerSchema.optional(),
  chatApiKey: z.string().optional(),
  chatBaseUrl: z.string().optional(),
  chatModel: z.string().optional(),
  chatContextWindow: z.number().finite().int().min(8192).optional(),
  qwenReasoningEffort: z.enum(QWEN_REASONING_EFFORTS).optional(),
  deepseekReasoningEffort: z.enum(DEEPSEEK_REASONING_EFFORTS).optional(),
  visionProvider: providerSchema.optional(),
  visionApiKey: z.string().optional(),
  visionBaseUrl: z.string().optional(),
  visionModel: z.string().optional(),
  lawFirmApiKey: z.string().optional(),
  allowCloudModels: z.boolean().optional(),
  deepseekApiKey: z.string().optional(),
  deepseekBaseUrl: z.string().optional(),
  deepseekModel: z.string().optional(),
  mineruBaseUrl: z.string().optional(),
  mineruMcpUrl: z.string().optional(),
  mineruApiKey: z.string().optional(),
  mineruTier: z.enum(['flash', 'basic', 'standard', 'advanced']).optional(),
  mineruOcrMode: z.enum(['auto', 'txt', 'ocr']).optional(),
  agentEngine: z.enum(['dsh', 'direct']).optional(),
  caseStorageRoot: z.string().trim().min(1).optional(),
  unarchivedFolderPath: z.string().trim().max(4096).optional()
}).strict();

const persistedRuntimeSettingsSchema = z.object({
  chatProvider: providerSchema,
  chatApiKey: z.string(),
  chatBaseUrl: httpUrlSchema,
  chatModel: z.string().trim().min(1),
  chatContextWindow: z.number().finite().int().min(8192),
  qwenReasoningEffort: z.enum(QWEN_REASONING_EFFORTS),
  deepseekReasoningEffort: z.enum(DEEPSEEK_REASONING_EFFORTS),
  visionProvider: providerSchema,
  visionApiKey: z.string(),
  visionBaseUrl: httpUrlSchema,
  visionModel: z.string().trim().min(1),
  lawFirmApiKey: z.string(),
  allowCloudModels: z.boolean(),
  mineruBaseUrl: httpUrlSchema,
  mineruMcpUrl: httpUrlSchema,
  mineruApiKey: z.string(),
  mineruTier: z.enum(['flash', 'basic', 'standard', 'advanced']),
  mineruOcrMode: z.enum(['auto', 'txt', 'ocr']),
  agentEngine: z.enum(['dsh', 'direct']),
  caseStorageRoot: z.string().trim().min(1),
  unarchivedFolderPath: z.string().max(4096)
}).strict();

type RuntimeSettingsPatch = z.infer<typeof runtimeSettingsPatchSchema>;
type PersistedRuntimeSettings = z.infer<typeof persistedRuntimeSettingsSchema>;

function parseSettings<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    Object.assign(result.error, { statusCode: 400 });
    throw result.error;
  }
  return result.data;
}

function stageAtomicSettingsWrite(filePath: string, content: string): string {
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return temporary;
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function persistSettingsAtomically(roots: string[], settings: PersistedRuntimeSettings): void {
  const content = `${JSON.stringify(settings, null, 2)}\n`;
  const records = Array.from(new Set(roots.map((root) => path.resolve(root)))).map((root) => {
    // 设置文件可能含 API Key：写入前逐目标核验，绝不在坚果云同步目录创建或写入。
    assertSafeLocalSqliteRoot(root);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const filePath = path.join(root, SETTINGS_FILE_NAME);
    return {
      filePath,
      previous: fs.existsSync(filePath) ? fs.readFileSync(filePath) : null,
      temporary: undefined as string | undefined,
      committed: false
    };
  });
  try {
    for (const record of records) record.temporary = stageAtomicSettingsWrite(record.filePath, content);
    for (const record of records) {
      fs.renameSync(record.temporary!, record.filePath);
      record.temporary = undefined;
      record.committed = true;
      fs.chmodSync(record.filePath, 0o600);
    }
  } catch (error) {
    // Best-effort rollback keeps two-root migrations from leaving contradictory
    // settings on disk. Runtime memory is still untouched in every failure path.
    for (const record of records.slice().reverse()) {
      try {
        if (record.temporary) fs.rmSync(record.temporary, { force: true });
        if (!record.committed) continue;
        if (record.previous === null) fs.rmSync(record.filePath, { force: true });
        else {
          const rollback = stageAtomicSettingsWrite(record.filePath, record.previous.toString('utf-8'));
          fs.renameSync(rollback, record.filePath);
        }
      } catch {
        // Preserve the original error; the next startup still validates settings.
      }
    }
    throw error;
  }
}


export function getPublicSettings(): RuntimeSettingsPublic & CourtIntakeSettings {
  return {
    deepseekModel: runtimeConfig.chatModel,
    deepseekBaseUrl: runtimeConfig.chatBaseUrl,
    hasDeepseekKey: Boolean(runtimeConfig.chatApiKey),
    chatProvider: runtimeConfig.chatProvider,
    chatModel: runtimeConfig.chatModel,
    chatBaseUrl: runtimeConfig.chatBaseUrl,
    chatContextWindow: runtimeConfig.chatContextWindow,
    qwenReasoningEffort: runtimeConfig.qwenReasoningEffort,
    deepseekReasoningEffort: runtimeConfig.deepseekReasoningEffort,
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
    unarchivedFolderPath: getUnarchivedFolderPath(),
    unarchivedFolderConfigured: Boolean(runtimeConfig.unarchivedFolderPath.trim()),
    localSkillDirs: runtimeConfig.localSkillDirs,
    agentEngine: runtimeConfig.agentEngine,
    kinglexEnabled: runtimeConfig.kinglexEnabled,
    hasLibreOffice: Boolean(runtimeConfig.libreOfficeBin),
    hasWpsOffice: runtimeConfig.hasWpsOffice
  };
}

export function updateRuntimeSettings(input: unknown): RuntimeSettingsPublic {
  const patch: RuntimeSettingsPatch = parseSettings(runtimeSettingsPatchSchema, input);
  const previousStorageRoot = runtimeConfig.caseStorageRoot;
  const prevChatKey = runtimeConfig.chatApiKey;
  const prevLawFirmKey = runtimeConfig.lawFirmApiKey;
  const candidate: RuntimeConfig = { ...runtimeConfig, localSkillDirs: [...runtimeConfig.localSkillDirs] };
  const legacyChatKey = patch.chatApiKey ?? patch.deepseekApiKey;
  const legacyChatBase = patch.chatBaseUrl ?? patch.deepseekBaseUrl;
  const legacyChatModel = patch.chatModel ?? patch.deepseekModel;

  // Apply every field to an isolated candidate. No runtime field changes before
  // the complete merged configuration validates and every settings file commits.
  if (patch.chatProvider !== undefined) candidate.chatProvider = patch.chatProvider;
  if (legacyChatKey !== undefined && legacyChatKey.trim()) {
    candidate.chatApiKey = legacyChatKey.trim();
    candidate.deepseekApiKey = candidate.chatApiKey;
    if (patch.visionApiKey === undefined && candidate.visionApiKey === prevChatKey) {
      candidate.visionApiKey = candidate.chatApiKey;
    }
    if (
      patch.mineruApiKey === undefined &&
      (candidate.mineruApiKey === prevChatKey || candidate.mineruApiKey === prevLawFirmKey)
    ) {
      candidate.mineruApiKey = '';
    }
  }
  if (legacyChatBase !== undefined && legacyChatBase.trim()) {
    candidate.chatBaseUrl = legacyChatBase.trim().replace(/\/+$/, '');
    candidate.deepseekBaseUrl = candidate.chatBaseUrl;
  }
  if (legacyChatModel !== undefined && legacyChatModel.trim()) {
    candidate.chatModel = legacyChatModel.trim();
    candidate.deepseekModel = candidate.chatModel;
  }
  if (patch.chatContextWindow !== undefined) candidate.chatContextWindow = patch.chatContextWindow;
  if (patch.qwenReasoningEffort !== undefined) candidate.qwenReasoningEffort = patch.qwenReasoningEffort;
  if (patch.deepseekReasoningEffort !== undefined) candidate.deepseekReasoningEffort = patch.deepseekReasoningEffort;
  if (patch.visionProvider !== undefined) candidate.visionProvider = patch.visionProvider;
  if (patch.visionApiKey !== undefined && patch.visionApiKey.trim()) candidate.visionApiKey = patch.visionApiKey.trim();
  if (patch.visionBaseUrl !== undefined && patch.visionBaseUrl.trim()) {
    candidate.visionBaseUrl = patch.visionBaseUrl.trim().replace(/\/+$/, '');
  }
  if (patch.visionModel !== undefined && patch.visionModel.trim()) candidate.visionModel = patch.visionModel.trim();
  if (patch.lawFirmApiKey !== undefined && patch.lawFirmApiKey.trim()) {
    candidate.lawFirmApiKey = patch.lawFirmApiKey.trim();
    if (
      patch.mineruApiKey === undefined &&
      (candidate.mineruApiKey === prevLawFirmKey || candidate.mineruApiKey === prevChatKey)
    ) {
      candidate.mineruApiKey = '';
    }
  }
  if (patch.allowCloudModels !== undefined) candidate.allowCloudModels = patch.allowCloudModels;
  if (patch.mineruBaseUrl !== undefined && patch.mineruBaseUrl.trim()) {
    candidate.mineruBaseUrl = patch.mineruBaseUrl.trim().replace(/\/+$/, '');
  }
  if (patch.mineruMcpUrl !== undefined && patch.mineruMcpUrl.trim()) candidate.mineruMcpUrl = patch.mineruMcpUrl.trim();
  if (patch.mineruApiKey !== undefined) candidate.mineruApiKey = patch.mineruApiKey.trim();
  if (patch.mineruTier !== undefined) candidate.mineruTier = patch.mineruTier;
  if (patch.mineruOcrMode !== undefined) candidate.mineruOcrMode = patch.mineruOcrMode;
  // Older clients can still send this field. Interactive conversations use dsh.
  candidate.agentEngine = 'dsh';
  if (patch.caseStorageRoot !== undefined) candidate.caseStorageRoot = path.resolve(expandHome(patch.caseStorageRoot));
  if (patch.unarchivedFolderPath !== undefined) {
    const next = patch.unarchivedFolderPath.trim()
      ? path.resolve(expandHome(patch.unarchivedFolderPath.trim()))
      : '';
    const storageRoot = path.resolve(candidate.caseStorageRoot);
    const nextPrefix = next.endsWith(path.sep) ? next : `${next}${path.sep}`;
    if (next && (storageRoot === next || storageRoot.startsWith(nextPrefix))) {
      throw Object.assign(new Error('暂未归档目录不能是案卷根目录或其上级目录'), { statusCode: 400 });
    }
    candidate.unarchivedFolderPath = next;
  }

  const persisted = parseSettings(persistedRuntimeSettingsSchema, {
    chatProvider: candidate.chatProvider,
    chatApiKey: candidate.chatApiKey,
    chatBaseUrl: candidate.chatBaseUrl,
    chatModel: candidate.chatModel,
    chatContextWindow: candidate.chatContextWindow,
    qwenReasoningEffort: candidate.qwenReasoningEffort,
    deepseekReasoningEffort: candidate.deepseekReasoningEffort,
    visionProvider: candidate.visionProvider,
    visionApiKey: candidate.visionApiKey,
    visionBaseUrl: candidate.visionBaseUrl,
    visionModel: candidate.visionModel,
    lawFirmApiKey: candidate.lawFirmApiKey,
    allowCloudModels: candidate.allowCloudModels,
    mineruBaseUrl: candidate.mineruBaseUrl,
    mineruMcpUrl: candidate.mineruMcpUrl,
    mineruApiKey: candidate.mineruApiKey,
    mineruTier: candidate.mineruTier,
    mineruOcrMode: candidate.mineruOcrMode,
    agentEngine: candidate.agentEngine,
    caseStorageRoot: candidate.caseStorageRoot,
    unarchivedFolderPath: candidate.unarchivedFolderPath
  });

  const targetChanged = candidate.caseStorageRoot !== previousStorageRoot;
  const releaseTargetLock = targetChanged ? prepareStorageRootMigrationLock(candidate.caseStorageRoot) : () => {};
  let targetLockRetained = false;
  try {
    const settingsTargets = [candidate.caseStorageRoot];
    if (!targetChanged || !isInsideNutstoreSyncRoot(previousStorageRoot).inside) {
      settingsTargets.push(previousStorageRoot);
    }
    if (targetChanged && !isInsideNutstoreSyncRoot(defaultStorageRoot).inside) {
      settingsTargets.push(defaultStorageRoot);
    }
    persistSettingsAtomically(settingsTargets, persisted);
    Object.assign(runtimeConfig, candidate);
    targetLockRetained = true;
    return getPublicSettings();
  } finally {
    if (!targetLockRetained) releaseTargetLock();
  }
}
