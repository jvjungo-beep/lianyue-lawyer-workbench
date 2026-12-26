/**
 * 微信助理的本机私有状态。刻意不复用 .litigation-harness-settings.json：
 * 后者会被写进新旧两个 caseStorageRoot（含案卷同步目录），而扫码换来的
 * bot_token 是可刷新的运行态凭据，不应随案卷同步、解绑也不该删两处。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DocumentAnalysis, WechatDeliverySourceStatus, WechatCourtDeliverySummary, WechatDeliveryKind, WechatDeliverySummary } from '@litigation/shared';
import { assertSafeLocalSqliteRoot } from '../nutstoreGuard.js';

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
  /** 绑定代次：每次重新扫码绑定递增，回发前必须与文件接收时的代次一致。读盘时缺省按 1 处理。 */
  bindingEpoch?: number;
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
  fileName: string;
  filePath: string;
  url: string;
  size?: number;
  /** 下载时提取好的文件摘要，确认时复用，避免重复解析与重复调用模型。 */
  summary?: string;
  /** 后台识别出的法院文书结果（待确认归档也要带上）。 */
  documentAnalysis?: DocumentAnalysis;
  /** 接收该文件时的不可变来源证据：延迟确认不得使用确认消息的上下文。 */
  sourceMessageId?: string;
  sourceContextToken?: string;
  sourceBindingEpoch?: number;
  sourceFromUserId?: string;
}

/** 法院短信整批归档决策中的单份文书。 */
export interface PendingCourtIntakeItem {
  id: string;
  fileName: string;
  filePath: string;
  sourceUrl?: string;
  /** analyzing：仍在识别；ready：可执行归档/暂存；failed：识别失败但文件仍在暂存区；done：已处理。 */
  status: 'analyzing' | 'ready' | 'failed' | 'done';
  docType?: string;
  summary?: string;
  caseNumber?: string;
  /** 提取到的当事人与法院/案由特征，用于整批联合检索候选案件。 */
  parties?: string[];
  court?: string;
  causeOfAction?: string;
  /** 按案号精确命中的案件；仅当事人命中时表示疑似案件。 */
  matchedCaseId?: string;
  matchedCaseName?: string;
  /** 案号是否由正文精确核验命中。 */
  caseNumberExact?: boolean;
  /** AI/规则建议的标准目录（如 04_法院程序文件/01_立案与传票通知）。 */
  suggestedStandardFolder?: string;
  /** 按目标案件真实目录解析后的归档目录。 */
  suggestedFolderPath?: string;
  todoIds: string[];
  todoTitles: string[];
  /** 未立项待办的来源标识；正式归档后按此完成。 */
  standaloneSourceId?: string;
  archivedCaseId?: string;
  hearing?: {
    date: string;
    time?: string;
    place?: string;
    quote?: string;
  } | null;
  preservationExpiries?: Array<{
    eventDate: string;
    propertySummary?: string;
    quote?: string;
  }>;
  appealDeadline?: {
    eventDate: string;
    baseDate: string;
    days: number;
    receiptDateConfirmed?: boolean;
    isCriminal?: boolean;
    title?: string;
    notes?: string;
  } | null;
  error?: string;
}

/** 整批联合召回的候选案件，用于微信编号点选确认。 */
export interface PendingCourtCandidateCase {
  caseId: string;
  caseName: string;
  caseNumber?: string;
  reasons: string[];
  score: number;
}

/** 同一条法院短信的整批 PDF；只对整批询问一次归档方式。 */
export interface PendingCourtIntakeBatch {
  id: string;
  createdAt: string;
  status: 'analyzing' | 'awaiting_decision' | 'done';
  sourceUrl?: string;
  items: PendingCourtIntakeItem[];
  question?: string;
  /** 整批共享的目标案件：仅案号精确匹配且同案时设置。 */
  targetCaseId?: string;
  targetCaseName?: string;
  /** 未精确命中案号时，整批联合检索得到的推荐候选案件（编号 1..N）。 */
  candidateCases?: PendingCourtCandidateCase[];
  /** 是否已通过微信向联系人发出归档询问；未发出的工作台待预览批次不得拦截普通聊天。 */
  promptDelivered?: boolean;
}

/** 微信会话最近一次明确锁定的案件（用于「放到这个项目」指代消解）。 */
export interface LastFocusedWechatCase {
  caseId: string;
  caseName: string;
  updatedAt: string;
}

/** 微信下载并确认保留的文件，供工作台卡片打开或另存到案卷。 */
export interface WechatDownloadedFile {
  id: string;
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
  /** 来源是否可核实；缺省按未核实处理，历史记录只允许本机查看。 */
  sourceStatus?: WechatDeliverySourceStatus;
  sourceMessageId?: string;
  sourceContextToken?: string;
  sourceBindingEpoch?: number;
  sha256?: string;
  pendingDelivery?: {
    state: 'recognizing' | 'awaiting_preview' | 'failed';
    text?: string;
    reason?: string;
    updatedAt: string;
  };
  courtDelivery?: WechatCourtDeliverySummary;
  latestDeliveries?: Partial<Record<WechatDeliveryKind, WechatDeliverySummary>>;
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
  /** 法院短信整批归档决策：每个发送人可有多批，同一短信只问一次。 */
  pendingCourtIntakes: Record<string, PendingCourtIntakeBatch[]>;
  /** 每个发送人最近一次对话锁定的案件（15 分钟内有效，用于指代消解）。 */
  lastFocusedCases?: Record<string, LastFocusedWechatCase>;
  /** 最近确认保留的下载文件，最多 20 条。 */
  downloadedFiles: WechatDownloadedFile[];
  verifyCode: string | null;
  lastFromUserId: string | null;
  /** 已用过的最大绑定代次；重新绑定时在此基础上递增。 */
  lastBindingEpoch: number;
}

export const DEFAULT_WECHAT_CONFIG: WechatChannelConfig = {
  enabled: false,
  resultDetail: 'summary',
  confirmArchive: true
};

export function wechatDataRoot(): string {
  const override = process.env.WECHAT_CHANNEL_DATA_ROOT?.trim();
  if (!override) return path.join(os.homedir(), '.litigation-harness');
  if (override === '~') return path.resolve(os.homedir());
  if (override.startsWith('~/')) return path.resolve(path.join(os.homedir(), override.slice(2)));
  // 形如 ~otheruser 的路径不擅自展开，交给绝对路径校验拒绝。
  if (override.startsWith('~')) throw new Error('微信私有数据目录不支持 ~user 写法，请使用绝对路径或 ~/');
  return path.resolve(override);
}

/** 微信私有目录写入前统一校验：真实路径与软链均不得落入坚果云同步目录。 */
export function assertSafeWechatDataRoot(targetRoot = wechatDataRoot()): void {
  assertSafeLocalSqliteRoot(targetRoot);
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
      pendingCourtIntakes: {},
      lastFocusedCases: {},
      downloadedFiles: [],
      verifyCode: null,
    lastFromUserId: null,
    lastBindingEpoch: 0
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
    const pendingCourtIntakes = raw.pendingCourtIntakes && typeof raw.pendingCourtIntakes === 'object' && !Array.isArray(raw.pendingCourtIntakes)
      ? Object.fromEntries(
          Object.entries(raw.pendingCourtIntakes)
            .filter((entry): entry is [string, PendingCourtIntakeBatch[]] => Array.isArray(entry[1]))
            .map(([owner, batches]) => [
              owner,
              batches
                .filter((batch): batch is PendingCourtIntakeBatch =>
                  Boolean(batch) && typeof batch === 'object' && Array.isArray((batch as PendingCourtIntakeBatch).items))
                .slice(-10)
            ])
        ) as Record<string, PendingCourtIntakeBatch[]>
      : {};
    const lastFocusedCases = raw.lastFocusedCases && typeof raw.lastFocusedCases === 'object' && !Array.isArray(raw.lastFocusedCases)
      ? Object.fromEntries(
          Object.entries(raw.lastFocusedCases).filter(
            (entry): entry is [string, LastFocusedWechatCase] =>
              Boolean(entry[1]) &&
              typeof entry[1] === 'object' &&
              typeof (entry[1] as LastFocusedWechatCase).caseId === 'string' &&
              typeof (entry[1] as LastFocusedWechatCase).caseName === 'string' &&
              typeof (entry[1] as LastFocusedWechatCase).updatedAt === 'string'
          )
        )
      : {};
    const rawEpoch = raw.credentials?.bindingEpoch;
    const lastBindingEpoch = Number.isInteger(raw.lastBindingEpoch)
      ? Number(raw.lastBindingEpoch)
      : Number.isInteger(rawEpoch)
        ? Number(rawEpoch)
        : raw.credentials
          ? 1
          : 0;
    return {
      config: { ...DEFAULT_WECHAT_CONFIG, ...(raw.config || {}) },
      credentials: raw.credentials
        ? {
            ...raw.credentials,
            // 历史状态没有代次：按第 1 代处理，其间登记的文件一律视为未核实。
            bindingEpoch: Number.isInteger(rawEpoch) ? Number(rawEpoch) : 1
          }
        : null,
      syncBuf: typeof raw.syncBuf === 'string' ? raw.syncBuf : '',
      recentResults: Array.isArray(raw.recentResults) ? raw.recentResults.slice(-20) : [],
      pendingQrcode: raw.pendingQrcode || null,
      pendingArchives: migratedPending,
      pendingArchiveBatches,
      pendingCourtIntakes,
      lastFocusedCases,
      downloadedFiles: Array.isArray(raw.downloadedFiles) ? raw.downloadedFiles.slice(-20) : [],
      verifyCode: typeof raw.verifyCode === 'string' ? raw.verifyCode : null,
      lastFromUserId: raw.lastFromUserId || null,
      lastBindingEpoch
    };
  } catch {
    return fallback;
  }
}

export function writeState(state: WechatChannelState): void {
  const root = wechatDataRoot();
  // 先做真实路径校验再创建目录，避免校验前已在坚果云中建出目录。
  assertSafeWechatDataRoot(root);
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
