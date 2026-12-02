/**
 * 微信助理的本机私有状态。刻意不复用 .litigation-harness-settings.json：
 * 后者会被写进新旧两个 caseStorageRoot（含案卷同步目录），而扫码换来的
 * bot_token 是可刷新的运行态凭据，不应随案卷同步、解绑也不该删两处。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DocumentAnalysis } from '@litigation/shared';

export interface WechatChannelConfig {
  enabled: boolean;
  resultDetail: 'summary' | 'full';
  confirmArchive: boolean;
}

export interface WechatCredentials {
  botToken: string;
  ilinkBotId: string;
  baseUrl: string;
  ilinkUserId: string;
  boundAt: string;
}

export interface WechatRecentResult {
  id: string;
  at: string;
  command: string;
  summary: string;
  taskId?: string;
  caseId?: string;
}

export interface PendingQrcode {
  qrcode: string;
  qrcodeImgContent: string;
  expiresAt: number;
}

export interface PendingArchive {
  /** dsh 工具使用的稳定句柄；真实路径只保留在服务端。 */
  fileId?: string;
  fileName: string;
  filePath: string;
  url: string;
  size?: number;
  /** 下载时提取好的文件摘要，确认时复用，避免重复解析与重复调用模型。 */
  summary?: string;
  /** 后台识别出的法院文书结果（待确认归档也要带上）。 */
  documentAnalysis?: DocumentAnalysis;
}

/** 微信下载并确认保留的文件，供工作台卡片打开或另存到案卷。 */
export interface WechatDownloadedFile {
  id: string;
  /** 与 dsh 工具共享的稳定文件句柄。 */
  fileId?: string;
  fileName: string;
  filePath: string;
  size: number;
  downloadedAt: string;
  sourceUrl: string;
  fromUserId?: string;
  /** 本地解析 + 模型提取出的摘要，已随微信回执发给用户。 */
  summary?: string;
  /** 法院文书识别与待办登记结果。 */
  documentAnalysis?: DocumentAnalysis;
  savedCaseId?: string;
  savedPath?: string;
}

export interface WechatChannelState {
  config: WechatChannelConfig;
  credentials: WechatCredentials | null;
  syncBuf: string;
  recentResults: WechatRecentResult[];
  pendingQrcode: PendingQrcode | null;
  /** 每个微信发送人独立的待确认归档，确认/取消绝不能读取其他发送人的槽位。 */
  pendingArchives: Record<string, PendingArchive>;
  /** 法院短信一次可能含多份 PDF；整批确认/取消，不能只保留第一份。 */
  pendingArchiveBatches: Record<string, PendingArchive[]>;
  /** 最近确认保留的下载文件，最多 20 条。 */
  downloadedFiles: WechatDownloadedFile[];
  /** dsh 工具文件句柄与工具级幂等结果；不包含微信凭据。 */
  agentFiles: Record<string, PendingArchive>;
  agentOperations: Record<string, { toolName: string; argsHash: string; result: unknown; createdAt: string }>;
  verifyCode: string | null;
  lastFromUserId: string | null;
}

export const DEFAULT_WECHAT_CONFIG: WechatChannelConfig = {
  enabled: false,
  resultDetail: 'summary',
  confirmArchive: true
};

export function wechatDataRoot(): string {
  const override = process.env.WECHAT_CHANNEL_DATA_ROOT?.trim();
  return override
    ? path.resolve(override.replace(/^~/, os.homedir()))
    : path.join(os.homedir(), '.litigation-harness');
}

export function wechatInboxDir(): string {
  return path.join(wechatDataRoot(), 'wechat-inbox');
}

function stateFile(): string {
  return path.join(wechatDataRoot(), 'wechat-channel.json');
}

export function readState(): WechatChannelState {
  const fallback: WechatChannelState = {
    config: { ...DEFAULT_WECHAT_CONFIG },
    credentials: null,
    syncBuf: '',
    recentResults: [],
      pendingQrcode: null,
      pendingArchives: {},
      pendingArchiveBatches: {},
      downloadedFiles: [],
      agentFiles: {},
      agentOperations: {},
      verifyCode: null,
    lastFromUserId: null
  };
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as Partial<WechatChannelConfig> &
      Partial<WechatChannelState>;
    const pendingArchives = raw.pendingArchives && typeof raw.pendingArchives === 'object' && !Array.isArray(raw.pendingArchives)
      ? Object.fromEntries(Object.entries(raw.pendingArchives)) as Record<string, PendingArchive>
      : {};
    const pendingArchiveBatches = raw.pendingArchiveBatches && typeof raw.pendingArchiveBatches === 'object' && !Array.isArray(raw.pendingArchiveBatches)
      ? Object.fromEntries(
          Object.entries(raw.pendingArchiveBatches)
            .filter((entry): entry is [string, PendingArchive[]] => Array.isArray(entry[1]))
        ) as Record<string, PendingArchive[]>
      : {};
    const legacyPending = (raw as unknown as { pendingArchive?: PendingArchive | null }).pendingArchive;
    const legacyOwner = typeof raw.lastFromUserId === 'string' ? raw.lastFromUserId : '';
    const migratedPending = legacyPending && legacyOwner
      ? Object.fromEntries([...Object.entries(pendingArchives), [legacyOwner, legacyPending]])
      : pendingArchives;
    return {
      config: { ...DEFAULT_WECHAT_CONFIG, ...(raw.config || {}) },
      credentials: raw.credentials || null,
      syncBuf: typeof raw.syncBuf === 'string' ? raw.syncBuf : '',
      recentResults: Array.isArray(raw.recentResults) ? raw.recentResults.slice(-20) : [],
      pendingQrcode: raw.pendingQrcode || null,
      pendingArchives: migratedPending,
      pendingArchiveBatches,
      downloadedFiles: Array.isArray(raw.downloadedFiles) ? raw.downloadedFiles.slice(-20) : [],
      agentFiles: raw.agentFiles && typeof raw.agentFiles === 'object' && !Array.isArray(raw.agentFiles) ? raw.agentFiles : {},
      agentOperations: raw.agentOperations && typeof raw.agentOperations === 'object' && !Array.isArray(raw.agentOperations) ? raw.agentOperations : {},
      verifyCode: typeof raw.verifyCode === 'string' ? raw.verifyCode : null,
      lastFromUserId: raw.lastFromUserId || null
    };
  } catch {
    return fallback;
  }
}

export function writeState(state: WechatChannelState): void {
  const root = wechatDataRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const target = stateFile();
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // 某些文件系统不支持 chmod，忽略
  }
}
