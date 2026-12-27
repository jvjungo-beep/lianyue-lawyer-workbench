/**
 * 微信助理服务端：绑定状态机 + iLink 出站长轮询 + 指令适配。
 * 内嵌在 Fastify 进程内，由 createApp() 启动、onClose 停止；不监听任何端口。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DocumentAnalysis,
  WechatDeliverySourceStatus,
  WechatChannelConfig,
  WechatChannelStateKind,
  WechatChannelStatus,
  WechatConversationEntry,
  WechatRecentResult
} from '@litigation/shared';
import {
  DEFAULT_ILINK_BASE_URL,
  extractMessageText,
  getUpdates,
  pollQrcodeStatus,
  requestQrCode,
  sendFile as sendIlinkFile,
  sendText,
  type IlinkMessage,
  type UpdatesResult
} from './ilinkClient.js';
import {
  assertSafeWechatDataRoot,
  readState,
  writeState,
  wechatDataRoot,
  type WechatChannelState,
  type WechatCredentials,
  type WechatDownloadedFile
} from './store.js';
import {
  importLegacyWechatConversations, persistWechatConversation, recoverInterruptedWechatConversations,
  saveWechatConversation, setWechatConversationStatus, trackedWechatFileSend, trackedWechatSend
} from './conversation.js';
import {
  confirmArchive, confirmArchiveBatch, discardArchive, handleWechatCommand,
  type ConfirmedFile
} from './commandAdapter.js';
import {
  appendCourtIntakeBatch,
  finalizeCourtIntakeBatch,
  handlePendingCourtIntakeReply,
  listPendingCourtIntakes,
  reconcileStaleCourtIntakes,
  rememberWechatFocusedCase,
  updateCourtIntakeBatchItem
} from './courtArchive.js';
import { computeSha256 } from '../caseManager.js';
import { listCases } from '../db.js';
import type { AgentPresentedFile } from '../dshBridge.js';
import { runDocumentIntake } from './documentIntake.js';
import { classifyDeliveryError, looksLikeGroupConversation, reconcileWechatFiles, toWechatDeliverySummary } from './fileDelivery.js';
import {
  getWechatCourtDelivery,
  listWechatCourtDeliveries,
  listWechatDeliveryPlans,
  saveWechatCourtDelivery,
  type WechatCourtDeliveryRecord
} from './deliveryStore.js';
import { resolvePrivateWechatOriginal } from './courtSources.js';
import {
  wechatTodoOperationId,
  type TeamPersonLike,
  type WechatMessageContext
} from './teamTodoIntent.js';

let loopAbort: AbortController | null = null;
let bindAbort: AbortController | null = null;
let activeLoopId = 0;
let nextLoopId = 0;
let stateKind: WechatChannelStateKind = 'disabled';
let detail = '未启用';
let lastHeartbeatAt: string | undefined;
let lastError: string | undefined;
let needsVerifyCode = false;

const PREREQUISITES = [
  '手机微信 ≥ 8.0.70',
  '微信「我 → 设置 → 插件」中可见 ClawBot（灰度资格）',
  '工作台保持运行（关闭工作台即离线）'
];

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

const MAX_PROCESSED_MESSAGE_KEYS = 500;

type AuditedRecentResult = WechatRecentResult & {
  fromUserId?: string;
  todoId?: string;
};

interface CourtDeliveryTask {
  file: ConfirmedFile;
  fileName: string;
  fileId: string;
  sha256: string;
  intentId: string;
  existedBefore: boolean;
  record: WechatCourtDeliveryRecord;
}

interface ProcessedMessageRecord {
  key: string;
  fromUserId: string;
  resultText: string;
  processedAt: string;
  delivered: boolean;
  /** 仅在有附件时记录；与文字回执 delivered 分开。 */
  fileDelivered?: boolean;
  fileDeliveryError?: string;
  taskId?: string;
  caseId?: string;
  todoId?: string;
  deliveryError?: string;
}

interface ProcessedMessageState {
  processedMessageKeys: string[];
  results: Record<string, ProcessedMessageRecord>;
  /** 未提交 syncBuf 的批次独立留痕；其中 key 不受 500 条普通缓存淘汰。 */
  batchJournals: Record<string, string[]>;
}

export interface WechatIncomingDependencies {
  sendText?: typeof sendText;
  sendFile?: typeof sendIlinkFile;
  handleCommand?: typeof handleWechatCommand;
  /** 测试注入；生产走真实文书识别。 */
  runIntake?: typeof runDocumentIntake;
  /** 兼容既有调用方；消息入口不再把该字段用于访问控制。 */
  resolveWechatUser?: (fromUserId: string) => TeamPersonLike | null | Promise<TeamPersonLike | null>;
  /** 批次处理器内部传入的稳定 key；单独处理消息时不传。 */
  operationKey?: string;
}

export interface WechatBatchOptions extends WechatIncomingDependencies {
  signal?: AbortSignal;
}

export interface WechatIncomingOutcome {
  key: string;
  fromUserId: string;
  resultText: string;
  delivered: boolean;
  /** 仅在有附件时记录；与文字回执 delivered 分开。 */
  fileDelivered?: boolean;
  fileDeliveryError?: string;
  taskId?: string;
  caseId?: string;
  todoId?: string;
  deliveryError?: string;
}

function processedMessageFile(): string {
  return path.join(wechatDataRoot(), 'wechat-processed-messages.json');
}

function readProcessedMessages(): ProcessedMessageState {
  try {
    const raw = JSON.parse(fs.readFileSync(processedMessageFile(), 'utf8')) as {
      processedMessageKeys?: unknown;
      results?: unknown;
      batchJournals?: unknown;
    };
    const keys = Array.isArray(raw.processedMessageKeys)
      ? [...new Set(raw.processedMessageKeys.filter((key): key is string => typeof key === 'string'))].slice(
          -MAX_PROCESSED_MESSAGE_KEYS
        )
      : [];
    const journalSource = raw.batchJournals && typeof raw.batchJournals === 'object' && !Array.isArray(raw.batchJournals)
      ? raw.batchJournals as Record<string, unknown>
      : {};
    const batchJournals = Object.fromEntries(Object.entries(journalSource).map(([id, value]) => [
      id,
      Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === 'string'))] : []
    ]));
    const journalKeys = new Set(Object.values(batchJournals).flat());
    const source =
      raw.results && typeof raw.results === 'object' && !Array.isArray(raw.results)
        ? (raw.results as Record<string, unknown>)
        : {};
    const results: Record<string, ProcessedMessageRecord> = {};
    for (const key of new Set([...keys, ...journalKeys])) {
      const value = source[key];
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const record = value as Partial<ProcessedMessageRecord>;
      if (typeof record.resultText !== 'string' || typeof record.fromUserId !== 'string') continue;
      results[key] = {
        key,
        fromUserId: record.fromUserId,
        resultText: record.resultText,
        processedAt:
          typeof record.processedAt === 'string' ? record.processedAt : new Date().toISOString(),
        delivered: record.delivered === true,
        fileDelivered: typeof record.fileDelivered === 'boolean' ? record.fileDelivered : undefined,
        fileDeliveryError: typeof record.fileDeliveryError === 'string' ? record.fileDeliveryError : undefined,
        taskId: typeof record.taskId === 'string' ? record.taskId : undefined,
        caseId: typeof record.caseId === 'string' ? record.caseId : undefined,
        todoId: typeof record.todoId === 'string' ? record.todoId : undefined,
        deliveryError: typeof record.deliveryError === 'string' ? record.deliveryError : undefined
      };
    }
    return { processedMessageKeys: keys.filter((key) => results[key]), results, batchJournals };
  } catch {
    return { processedMessageKeys: [], results: {}, batchJournals: {} };
  }
}

function writeProcessedMessages(state: ProcessedMessageState): void {
  const root = wechatDataRoot();
  assertSafeWechatDataRoot(root);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const target = processedMessageFile();
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // 与主状态文件一致：不支持 chmod 的文件系统不阻断处理。
  }
}

function pruneProcessedMessages(state: ProcessedMessageState): void {
  const protectedKeys = new Set(Object.values(state.batchJournals).flat());
  state.processedMessageKeys = [...new Set(state.processedMessageKeys)];
  while (state.processedMessageKeys.length > MAX_PROCESSED_MESSAGE_KEYS) {
    const expired = state.processedMessageKeys.find((key) => !protectedKeys.has(key));
    if (!expired) break;
    state.processedMessageKeys = state.processedMessageKeys.filter((key) => key !== expired);
    delete state.results[expired];
  }
  const retained = new Set([...state.processedMessageKeys, ...protectedKeys]);
  for (const key of Object.keys(state.results)) if (!retained.has(key)) delete state.results[key];
}

function saveProcessedMessage(record: ProcessedMessageRecord): void {
  const state = readProcessedMessages();
  state.processedMessageKeys = state.processedMessageKeys.filter((key) => key !== record.key);
  state.processedMessageKeys.push(record.key);
  state.results[record.key] = record;
  pruneProcessedMessages(state);
  writeProcessedMessages(state);
}

function beginProcessedBatch(journalId: string, keys: string[]): void {
  const state = readProcessedMessages();
  state.batchJournals = Object.fromEntries([
    ...Object.entries(state.batchJournals).filter(([id]) => id !== journalId),
    [journalId, [...new Set([...(state.batchJournals[journalId] || []), ...keys])]]
  ]);
  writeProcessedMessages(state);
}

function completeProcessedBatch(journalId: string): void {
  const state = readProcessedMessages();
  state.batchJournals = Object.fromEntries(Object.entries(state.batchJournals).filter(([id]) => id !== journalId));
  pruneProcessedMessages(state);
  writeProcessedMessages(state);
}

/**
 * 下载确认后登记到私有状态，前端只拿到不含绝对路径的投影。
 * 接收时一并记下原消息、会话、绑定代次与文件指纹，作为日后回发的唯一来源证据；
 * 缺任何一项都不能回发（只允许本机查看）。
 */
function appendDownloadedFile(
  state: WechatChannelState,
  file: {
    fileName: string;
    filePath: string;
    size: number;
    url: string;
    summary?: string;
    documentAnalysis?: DocumentAnalysis;
    sourceMessageId?: string;
    sourceContextToken?: string;
    sourceBindingEpoch?: number;
    sourceFromUserId?: string;
  },
  from: string,
  context: { messageId?: string; contextToken?: string; bindingEpoch?: number } = {}
): WechatDownloadedFile {
  let sha256: string | undefined;
  try {
    sha256 = computeSha256(fs.readFileSync(file.filePath));
  } catch {
    sha256 = undefined;
  }
  const bindingEpoch = context.bindingEpoch ?? file.sourceBindingEpoch ?? state.credentials?.bindingEpoch;
  const sourceMessageId = (context.messageId || file.sourceMessageId || '').trim() || undefined;
  const sourceContextToken = (context.contextToken || file.sourceContextToken || '').trim() || undefined;
  const sourceFrom = (from || file.sourceFromUserId || '').trim();
  // 来源核实必须同时具备：原消息 ID、原会话凭据、绑定代次、文件指纹，且不疑似群聊。
  const currentEpoch = state.credentials?.bindingEpoch;
  const sourceStatus: WechatDeliverySourceStatus = !sourceFrom
    ? 'unverified'
    : !sha256 || !Number.isInteger(bindingEpoch) || !sourceMessageId || !sourceContextToken
      ? 'unverified'
      : bindingEpoch !== currentEpoch
        ? 'rebinding'
        : looksLikeGroupConversation(sourceFrom)
          ? 'ambiguous'
          : 'verified';
  const record: WechatDownloadedFile = {
    id: crypto.randomUUID().slice(0, 8),
    fileName: file.fileName,
    filePath: file.filePath,
    size: file.size,
    downloadedAt: new Date().toISOString(),
    sourceUrl: file.url,
    fromUserId: sourceFrom || undefined,
    summary: file.summary || undefined,
    documentAnalysis: file.documentAnalysis,
    sourceStatus,
    sourceMessageId,
    sourceContextToken,
    sourceBindingEpoch: bindingEpoch,
    sha256
  };
  state.downloadedFiles = [...state.downloadedFiles, record].slice(-20);
  return record;
}

export function courtDeliveryIntentId(input: {
  sourceMessageId: string;
  fromUserId: string;
  bindingEpoch: number;
  fileName: string;
  fileSha256: string;
  index: number;
}): string {
  return crypto.createHash('sha256').update([
    input.sourceMessageId,
    input.fromUserId,
    String(input.bindingEpoch),
    input.fileName,
    input.fileSha256,
    String(input.index)
  ].join('|')).digest('hex');
}

export function getWechatStatus(): WechatChannelStatus {
  const state = readState();
  const pending = state.pendingQrcode;
  let deliveryPlans: ReturnType<typeof listWechatDeliveryPlans> = [];
  let courtDeliveries: ReturnType<typeof listWechatCourtDeliveries> = [];
  try {
    deliveryPlans = listWechatDeliveryPlans();
  } catch {
    deliveryPlans = [];
  }
  try {
    courtDeliveries = listWechatCourtDeliveries();
  } catch {
    courtDeliveries = [];
  }
  const currentEpoch = state.credentials?.bindingEpoch;
  const status: WechatChannelStatus & { lastFromUserId?: string } = {
    enabled: state.config.enabled,
    state: stateKind,
    detail,
    bound: Boolean(state.credentials),
    boundAt: state.credentials?.boundAt,
    lastHeartbeatAt,
    lastError,
    lastFromUserId: state.lastFromUserId || undefined,
    qrcode: pending?.qrcode,
    qrcodeImgContent: pending?.qrcodeImgContent,
    qrcodeExpiresAt: pending?.expiresAt,
    needsVerifyCode,
    prerequisites: PREREQUISITES,
    recentResults: state.recentResults.slice().reverse(),
    downloadedFiles: state.downloadedFiles
      .slice()
      .reverse()
      .map(({ filePath: _filePath, sourceContextToken: _sourceContextToken, ...rest }) => {
        const out: Omit<WechatDownloadedFile, 'filePath'> = { ...rest };
        const sourceReady = rest.sourceStatus === 'verified' &&
          Boolean(state.credentials) &&
          rest.sourceBindingEpoch === currentEpoch &&
          Boolean(rest.fromUserId) &&
          Boolean(rest.sourceMessageId);
        if (sourceReady) {
          const latestDeliveries: WechatDownloadedFile['latestDeliveries'] = {};
          for (const kind of ['original', 'summary'] as const) {
            const matchingPlans = deliveryPlans
              .filter((item) =>
                item.fileId === rest.id &&
                item.kind === kind &&
                item.to === rest.fromUserId &&
                item.sourceConversation.fromUserId === rest.fromUserId &&
                item.sourceConversation.messageId === rest.sourceMessageId &&
                item.sourceConversation.bindingEpoch === rest.sourceBindingEpoch)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            const plan = matchingPlans.find((item) => item.state !== 'previewed') || matchingPlans[0];
            if (plan) latestDeliveries[kind] = toWechatDeliverySummary(plan);
          }
          if (Object.keys(latestDeliveries).length) out.latestDeliveries = latestDeliveries;
        }
        const court = courtDeliveries
          .filter((item) =>
            item.fileId === rest.id &&
            item.fromUserId === rest.fromUserId &&
            item.sourceMessageId === rest.sourceMessageId &&
            item.bindingEpoch === rest.sourceBindingEpoch)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (court) {
          out.courtDelivery = {
            intentId: court.intentId,
            ...(court.fileId ? { fileId: court.fileId } : {}),
            fileName: court.fileName,
            state: court.state,
            ...(court.operationKey ? { operationKey: court.operationKey } : {}),
            ...(court.sourceMessageId ? { sourceMessageId: court.sourceMessageId } : {}),
            ...(court.bindingEpoch !== undefined ? { bindingEpoch: court.bindingEpoch } : {}),
            ...(court.messageId ? { messageId: court.messageId } : {}),
            ...(court.registeredAt ? { registeredAt: court.registeredAt } : {}),
            ...(court.acceptedAt ? { acceptedAt: court.acceptedAt } : {}),
            updatedAt: court.updatedAt,
            ...(court.reason ? { reason: court.reason } : {})
          };
        }
        return out;
      }),
    pendingCourtIntakes: Object.entries(state.pendingCourtIntakes || {}).flatMap(([fromUserId, batches]) =>
      batches
        .filter((batch) => batch.status !== 'done')
        .map((batch) => ({
          id: batch.id,
          fromUserId,
          createdAt: batch.createdAt,
          status: batch.status,
          ...(batch.promptDelivered !== undefined ? { promptDelivered: batch.promptDelivered } : {}),
          ...(batch.targetCaseId ? { targetCaseId: batch.targetCaseId } : {}),
          ...(batch.targetCaseName ? { targetCaseName: batch.targetCaseName } : {}),
          ...(batch.candidateCases?.length ? {
            candidateCases: batch.candidateCases.map((candidate) => ({
              caseId: candidate.caseId,
              caseName: candidate.caseName,
              ...(candidate.caseNumber ? { caseNumber: candidate.caseNumber } : {}),
              ...(candidate.reasons?.length ? { reasons: candidate.reasons } : {})
            }))
          } : {}),
          ...(batch.question ? { question: batch.question } : {}),
          items: batch.items.map((item) => ({
            id: item.id,
            fileName: item.fileName,
            status: item.status,
            ...(item.docType ? { docType: item.docType } : {}),
            ...(item.caseNumber ? { caseNumber: item.caseNumber } : {}),
            ...(item.summary ? { summary: item.summary } : {}),
            ...(item.matchedCaseId ? { matchedCaseId: item.matchedCaseId } : {}),
            ...(item.matchedCaseName ? { matchedCaseName: item.matchedCaseName } : {}),
            ...(item.caseNumberExact !== undefined ? { caseNumberExact: item.caseNumberExact } : {}),
            ...(item.suggestedFolderPath ? { suggestedFolderPath: item.suggestedFolderPath } : {}),
            ...(item.todoTitles?.length ? { todoTitles: item.todoTitles } : {}),
            ...(item.hearing ? { hearing: item.hearing } : {}),
            ...(item.preservationExpiries?.length ? { preservationExpiries: item.preservationExpiries } : {}),
            ...(item.appealDeadline ? { appealDeadline: item.appealDeadline } : {}),
            ...(item.error ? { error: item.error } : {})
          }))
        }))
    ),
    config: state.config
  };
  return status;
}

function startLoop(): void {
  if (activeLoopId !== 0) return;
  const state = readState();
  if (!state.config.enabled || !state.credentials) return;
  const controller = new AbortController();
  loopAbort = controller;
  const loopId = ++nextLoopId;
  activeLoopId = loopId;
  void messageLoop(controller.signal, loopId);
}

export function startWechatChannel(): void {
  // 历史下载文件补扩展名并补登记，只在启动时跑一次。
  reconcileWechatFiles();
  reconcileStaleCourtIntakes();
  const state = readState();
  persistWechatConversation(() => {
    recoverInterruptedWechatConversations();
    const results = Object.values(readProcessedMessages().results);
    const legacy: Array<Omit<WechatConversationEntry, 'id'> & { key: string }> = results.map(result => ({
      key: `legacy:out:${result.key}`, at: result.processedAt, direction: 'outgoing',
      sender: result.fromUserId, text: result.resultText, status: result.delivered ? 'sent' : 'failed', error: result.deliveryError
    }));
    for (const entry of state.recentResults as AuditedRecentResult[]) {
      const sender = entry.fromUserId || '历史发送人未记录';
      legacy.push({ key: `legacy:in:${entry.id}`, at: entry.at, direction: 'incoming',
        sender, text: entry.command, status: 'historical' });
      const hasReply = results.some(result => result.fromUserId === sender && result.resultText.startsWith(entry.summary)
        && Math.abs(Date.parse(entry.at) - Date.parse(result.processedAt)) < 30_000);
      if (!hasReply) legacy.push({ key: `legacy:summary:${entry.id}`, at: entry.at, direction: 'outgoing',
        sender, text: entry.summary, status: 'historical' });
    }
    importLegacyWechatConversations(legacy);
  });
  if (!state.config.enabled) {
    stateKind = 'disabled';
    detail = '未启用';
    return;
  }
  if (!state.credentials) {
    stateKind = 'unbound';
    detail = '尚未绑定微信';
    // 进程重启后二维码仍在，但扫码轮询是内存态：恢复轮询，否则用户扫了也不会完成绑定。
    const pending = state.pendingQrcode;
    if (pending && pending.expiresAt > Date.now()) {
      stateKind = 'qr_pending';
      detail = '等待微信扫码（已恢复扫码轮询）';
      bindAbort?.abort();
      const controller = new AbortController();
      bindAbort = controller;
      void bindLoop(controller.signal);
    } else if (pending) {
      const next = readState();
      next.pendingQrcode = null;
      writeState(next);
    }
    return;
  }
  stateKind = 'bound';
  detail = '已绑定，正在连接消息服务';
  startLoop();
}

export function stopWechatChannel(): void {
  loopAbort?.abort();
  bindAbort?.abort();
  loopAbort = null;
  bindAbort = null;
  activeLoopId = 0;
}

async function messageLoop(signal: AbortSignal, loopId: number): Promise<void> {
  let failures = 0;
  while (!signal.aborted && activeLoopId === loopId) {
    try {
      const state = readState();
      if (!state.config.enabled || !state.credentials) {
        stateKind = 'unbound';
        detail = '尚未绑定微信';
        break;
      }
      const creds = state.credentials;
      const result = await getUpdates({
        baseUrl: creds.baseUrl,
        botToken: creds.botToken,
        buf: state.syncBuf,
        timeoutMs: 40_000,
        signal
      });
      if (signal.aborted) break;
      lastHeartbeatAt = new Date().toISOString();

      if (result.errcode === -14 || result.ret === -14) {
        stateKind = 'cooling';
        detail = '微信端会话冷却中（约 1 小时），稍后自动恢复';
        await sleep(60_000, signal);
        continue;
      }
      if (result.ret !== 0) {
        failures += 1;
        stateKind = 'offline';
        detail = `iLink 返回 ret=${result.ret} ${result.errmsg || ''}`;
        await sleep(Math.min(60_000, 5_000 * 2 ** Math.min(failures - 1, 3)), signal);
        continue;
      }

      stateKind = 'online';
      detail = '长轮询在线';
      await processWechatUpdateBatch(result, creds, { signal });
      lastError = undefined;
      failures = 0;
    } catch (err) {
      if (signal.aborted) break;
      failures += 1;
      lastError = err instanceof Error ? err.message : String(err);
      stateKind = 'offline';
      detail = `连接中断，正在第 ${failures} 次退避重连`;
      await sleep(Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)), signal);
    }
  }
  if (activeLoopId === loopId) activeLoopId = 0;
}

export async function handleWechatIncomingMessage(
  message: IlinkMessage,
  creds: WechatCredentials,
  dependencies: WechatIncomingDependencies = {}
): Promise<WechatIncomingOutcome | null> {
  if (message.message_type === 2) return null;
  const text = extractMessageText(message);
  const from = message.from_user_id || '';
  if (!text || !from) return null;

  const messageContext: WechatMessageContext = {
    text,
    fromUserId: from,
    messageId: message.message_id,
    seq: message.seq,
    clientId: message.client_id,
    createTimeMs: message.create_time_ms
  };
  const state = readState();
  // 在收到消息的瞬间冻结绑定代次，后续下载耗时期间即使换绑也按接收时的代次判定来源。
  const epochAtReceive = creds.bindingEpoch ?? state.credentials?.bindingEpoch;
  const sourceContext = {
    messageId: message.message_id !== undefined ? String(message.message_id) : message.client_id,
    contextToken: message.context_token,
    bindingEpoch: epochAtReceive
  };
  const key = dependencies.operationKey || wechatTodoOperationId(text, { fromUserId: from }, messageContext);
  recordReceivedMessage(message, key, text);
  persistWechatConversation(() => setWechatConversationStatus(`in:${key}`, 'processing'));
  state.lastFromUserId = from;
  writeState(state);

  const trimmed = text.trim();
  const pendingArchive = Object.prototype.hasOwnProperty.call(state.pendingArchives, from)
    ? state.pendingArchives[from]
    : undefined;
  const pendingArchiveBatch = Object.prototype.hasOwnProperty.call(state.pendingArchiveBatches, from)
    ? state.pendingArchiveBatches[from]
    : undefined;
  const send = trackedWechatSend(dependencies.sendText || sendText);
  const handleCommand = dependencies.handleCommand || handleWechatCommand;
  let resultText: string;
  let taskId: string | undefined;
  let caseId: string | undefined;
  let todoId: string | undefined;
  let processingError: string | undefined;
  let presentedFiles: AgentPresentedFile[] = [];
  /** 法院短信本次下载成功的 PDF：登记来源后直接以文件消息发回当前微信聊天。 */
  let courtFilesToSend: ConfirmedFile[] = [];
  let courtDeliveryTasks: CourtDeliveryTask[] = [];
  let courtLedgerError = '';

  // 法院短信整批归档决策优先于普通指令：同一条短信只问一次，回复
  // 「归档 / 暂未归档 / 归档到某案 / 取消」在这里统一执行。斜杠指令不拦截。
  const courtReply = trimmed.startsWith('/')
    ? { handled: false as const, text: undefined }
    : await handlePendingCourtIntakeReply({ text: trimmed, from });

  if (courtReply.handled) {
    resultText = courtReply.text || '本次归档决策未产生结果，请稍后重试。';
  } else if (pendingArchiveBatch?.length && /^(确认|确认归档|好|是|ok)$/i.test(trimmed)) {
    try {
      const confirmed = confirmArchiveBatch(pendingArchiveBatch);
      resultText = [
        `已保留 ${confirmed.length} 份法院 PDF：`,
        ...confirmed.map((item) => `• ${item.file.fileName}（${(item.file.size / 1024).toFixed(0)} KB）`)
      ].join('\n');
      const next = readState();
      next.pendingArchiveBatches = Object.fromEntries(Object.entries(next.pendingArchiveBatches).filter(([owner]) => owner !== from));
      for (const item of confirmed) appendDownloadedFile(next, item.file, from, {
        messageId: item.file.sourceMessageId,
        contextToken: item.file.sourceContextToken,
        bindingEpoch: item.file.sourceBindingEpoch
      });
      writeState(next);
    } catch (err) {
      resultText = `确认保留失败：${err instanceof Error ? err.message : String(err)}`;
    }
  } else if (pendingArchiveBatch?.length && /^(取消|不要|算了|否)$/.test(trimmed)) {
    for (const pending of pendingArchiveBatch) discardArchive(pending);
    const next = readState();
    next.pendingArchiveBatches = Object.fromEntries(Object.entries(next.pendingArchiveBatches).filter(([owner]) => owner !== from));
    writeState(next);
    resultText = `已取消本次 ${pendingArchiveBatch.length} 份法院文书的归档。`;
  } else if (pendingArchive && /^(确认|确认归档|好|是|ok)$/i.test(trimmed)) {
    try {
      const confirmed = confirmArchive(pendingArchive);
      resultText = confirmed.text;
      const next = readState();
      next.pendingArchives = Object.fromEntries(Object.entries(next.pendingArchives).filter(([owner]) => owner !== from));
      appendDownloadedFile(next, confirmed.file, from, {
        messageId: confirmed.file.sourceMessageId,
        contextToken: confirmed.file.sourceContextToken,
        bindingEpoch: confirmed.file.sourceBindingEpoch
      });
      writeState(next);
    } catch (err) {
      resultText = `确认保留失败：${err instanceof Error ? err.message : String(err)}`;
    }
  } else if (pendingArchive && /^(取消|不要|算了|否)$/.test(trimmed)) {
    discardArchive(pendingArchive);
    const next = readState();
    next.pendingArchives = Object.fromEntries(Object.entries(next.pendingArchives).filter(([owner]) => owner !== from));
    writeState(next);
    resultText = '已取消本次归档。';
  } else {
    // 自然语言会走模型查证，可能耗时较久：先回一条受理提示，避免微信端以为没反应。
    if (!trimmed.startsWith('/')) {
      try {
        await send({
          baseUrl: creds.baseUrl,
          botToken: creds.botToken,
          to: from,
          text: '已收到，正在处理，稍后回你结果…',
          contextToken: message.context_token,
          maxLength: 200
        });
      } catch {
        // 受理提示失败不影响主流程；最终回执失败会保留游标等待重放。
      }
    }
    try {
      const result = await handleCommand(text, {
        confirmArchive: state.config.confirmArchive,
        sender: { fromUserId: from },
        message: messageContext
      });
      resultText = result.text;
      presentedFiles = result.presentedFiles || [];
      taskId = result.taskId;
      caseId = result.caseId;
      todoId = result.todoId;
      // 记录主 Agent 或指令最近明确锁定的案件，便于下一轮「放到这个项目文件夹里」指代消解。
      try {
        const activeCases = listCases().filter((item) => !item.excluded);
        if (result.caseId) {
          const found = activeCases.find((item) => item.id === result.caseId);
          if (found) rememberWechatFocusedCase(from, found.id, found.name);
        } else if (listPendingCourtIntakes(from).some((batch) => batch.status === 'awaiting_decision' && batch.promptDelivered !== false) && result.text) {
          const byId = activeCases.filter((item) => result.text.includes(item.id));
          if (byId.length === 1) {
            rememberWechatFocusedCase(from, byId[0].id, byId[0].name);
          } else {
            const byName = activeCases.filter((item) => item.name.length >= 4 && result.text.includes(item.name));
            if (byName.length === 1) rememberWechatFocusedCase(from, byName[0].id, byName[0].name);
          }
        }
      } catch {
        // 台账读取失败不影响主消息回执
      }
      if (result.pendingArchive || result.pendingArchiveBatch?.length || result.downloadedFile || result.downloadedFiles?.length) {
        const next = readState();
        const stampPending = <T extends { sourceMessageId?: string; sourceContextToken?: string; sourceBindingEpoch?: number; sourceFromUserId?: string }>(pending: T): T => ({
          ...pending,
          sourceMessageId: pending.sourceMessageId ?? sourceContext.messageId,
          sourceContextToken: pending.sourceContextToken ?? sourceContext.contextToken,
          sourceBindingEpoch: pending.sourceBindingEpoch ?? epochAtReceive,
          sourceFromUserId: pending.sourceFromUserId ?? (from || undefined)
        });
        if (result.pendingArchive) {
          next.pendingArchiveBatches = Object.fromEntries(Object.entries(next.pendingArchiveBatches).filter(([owner]) => owner !== from));
          next.pendingArchives = Object.fromEntries([...Object.entries(next.pendingArchives).filter(([owner]) => owner !== from), [from, stampPending(result.pendingArchive)]]);
        }
        if (result.pendingArchiveBatch?.length) {
          next.pendingArchives = Object.fromEntries(Object.entries(next.pendingArchives).filter(([owner]) => owner !== from));
          next.pendingArchiveBatches = Object.fromEntries([
            ...Object.entries(next.pendingArchiveBatches).filter(([owner]) => owner !== from),
            [from, result.pendingArchiveBatch.map(stampPending)]
          ]);
        }
        if (result.downloadedFile) appendDownloadedFile(next, result.downloadedFile, from, sourceContext);
        const appendedCourtRecords = (result.downloadedFiles || []).map((file) =>
          appendDownloadedFile(next, file, from, sourceContext));
        writeState(next);
        if (result.downloadedFiles?.length) {
          courtFilesToSend = result.downloadedFiles;
          const sourceMessageId = (sourceContext.messageId || '').trim();
          const bindingEpoch = typeof epochAtReceive === 'number'
            ? epochAtReceive
            : (readState().credentials?.bindingEpoch ?? 0);
          try {
            courtDeliveryTasks = result.downloadedFiles.map((file, index) => {
              const record = appendedCourtRecords[index];
              const sha = record?.sha256 || '';
              const fileName = path.basename(file.fileName || file.filePath);
              const intentId = courtDeliveryIntentId({
                sourceMessageId: sourceMessageId || key,
                fromUserId: from,
                bindingEpoch,
                fileName,
                fileSha256: sha,
                index
              });
              const existing = getWechatCourtDelivery(intentId);
              if (existing) {
                return {
                  file, fileName, fileId: record?.id || existing.fileId || '', sha256: existing.fileSha256 || sha,
                  intentId, existedBefore: true, record: existing
                };
              }
              const now = new Date().toISOString();
              const saved = saveWechatCourtDelivery({
                intentId,
                fileId: record?.id,
                fileName,
                fileSha256: sha,
                fromUserId: from,
                sourceMessageId: sourceMessageId || key,
                bindingEpoch,
                ...(key ? { operationKey: key } : {}),
                state: 'registered',
                registeredAt: now,
                updatedAt: now
              });
              return {
                file, fileName, fileId: record?.id || '', sha256: sha,
                intentId, existedBefore: false, record: saved
              };
            });
          } catch (error) {
            courtLedgerError = error instanceof Error ? error.message : String(error);
            courtDeliveryTasks = [];
          }
        }
      }
      const deferredIntakes = result.deferredIntakes?.length
        ? result.deferredIntakes
        : result.deferredIntake
          ? [result.deferredIntake]
          : [];
      if (deferredIntakes.length) {
        // 多份法院文书按顺序识别，避免并发回写覆盖状态；扫描件仍复用 MinerU 串行队列。
        // 带 trackDecision 的同一批 PDF 先建立一个待决策批次，全部识别完成后只发一条汇总问题。
        const groups = new Map<string, typeof deferredIntakes>();
        for (const deferred of deferredIntakes) {
          const key = deferred.trackDecision && deferred.batchId ? deferred.batchId : '';
          const list = groups.get(key) || [];
          list.push(deferred);
          groups.set(key, list);
        }
        void (async () => {
          for (const [batchId, group] of groups) {
            if (batchId) {
              const batch = {
                id: batchId,
                createdAt: new Date().toISOString(),
                status: 'analyzing' as const,
                // 后台识别不会向联系人发送询问；识别期间不得拦截普通聊天。
                promptDelivered: false,
                sourceUrl: group[0]?.url,
                items: group.map((deferred) => ({
                  id: `court_${crypto.randomUUID().slice(0, 8)}`,
                  fileName: deferred.fileName,
                  filePath: deferred.filePath,
                  sourceUrl: deferred.url,
                  status: 'analyzing' as const,
                  todoIds: [],
                  todoTitles: []
                }))
              };
              appendCourtIntakeBatch(from, batch);
            }
            const runIntake = dependencies.runIntake || runDocumentIntake;
            for (const deferred of group) {
              try {
                const result = await runIntake({
                  filePath: deferred.filePath,
                  fileName: deferred.fileName,
                  sourceUrl: deferred.url,
                  from,
                  creds,
                  send,
                  batchId: deferred.batchId,
                  trackDecision: deferred.trackDecision,
                  // 后台识别阶段默认禁止外发与业务写入；结果等待律师在工作台预览确认。
                  deferDelivery: true,
                  ensureProcessingTodo: false
                });
                if (deferred.trackDecision && deferred.batchId) {
                  if (result.tracked) {
                    updateCourtIntakeBatchItem(from, deferred.batchId, deferred.filePath, {
                      ...result.tracked,
                      status: result.tracked.status === 'failed' ? 'failed' : 'ready'
                    });
                  } else {
                    updateCourtIntakeBatchItem(from, deferred.batchId, deferred.filePath, {
                      status: 'failed',
                      error: result.text || '自动识别未完成'
                    });
                  }
                }
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                lastError = `后台文书识别失败：${message}`;
                if (deferred.trackDecision && deferred.batchId) {
                  updateCourtIntakeBatchItem(from, deferred.batchId, deferred.filePath, {
                    status: 'failed',
                    error: message
                  });
                }
              }
            }
            if (batchId) {
              try {
                await finalizeCourtIntakeBatch({ from, batchId, creds, send, deliverPrompt: false });
              } catch (err) {
                lastError = `法院文书归档询问失败：${err instanceof Error ? err.message : String(err)}`;
              }
            }
          }
        })();
      }
    } catch (err) {
      processingError = err instanceof Error ? err.message : String(err);
      resultText = `指令处理失败：${processingError}`;
    }
  }

  let courtFileDelivered: boolean | undefined;
  let courtFileDeliveryError: string | undefined;
  const courtTotal = courtDeliveryTasks.length || courtFilesToSend.length;
  if (courtTotal > 0 || courtLedgerError) {
    const lines: string[] = [];
    const errors: string[] = [];
    let acceptedCount = 0;
    const markRemainingBlocked = (fromIndex: number, reason: string) => {
      for (const later of courtDeliveryTasks.slice(fromIndex)) {
        try {
          const current = getWechatCourtDelivery(later.intentId);
          if (current && current.state === 'registered') {
            saveWechatCourtDelivery({
              ...current,
              state: 'blocked',
              reason,
              updatedAt: new Date().toISOString()
            });
          }
        } catch {
          // 台账不可读时保持原状态，不继续发送
        }
      }
    };
    if (courtLedgerError) {
      const reason = `回发台账不可读或不可写，未自动发送 PDF：${courtLedgerError}`;
      for (const file of courtFilesToSend.length
        ? courtFilesToSend
        : courtDeliveryTasks.map((task) => task.file)) {
        lines.push(`• ${path.basename(file.fileName || file.filePath)}：未发送（${reason}）`);
      }
      courtFileDelivered = false;
      courtFileDeliveryError = reason;
      lastError = `微信法院 PDF 自动发送失败：${reason}`;
    } else {
      const deliverFile = trackedWechatFileSend(dependencies.sendFile || sendIlinkFile);
      for (let index = 0; index < courtDeliveryTasks.length; index += 1) {
        const task = courtDeliveryTasks[index];
        const fileName = task.fileName;
        let currentRecord: WechatCourtDeliveryRecord | undefined;
        try {
          currentRecord = getWechatCourtDelivery(task.intentId);
        } catch (error) {
          const reason = `回发台账不可读，未自动发送 PDF：${error instanceof Error ? error.message : String(error)}`;
          markRemainingBlocked(index, reason);
          for (const later of courtDeliveryTasks.slice(index)) {
            lines.push(`• ${later.fileName}：未发送（${reason}）`);
          }
          errors.push(reason);
          courtFileDeliveryError = reason;
          break;
        }
        if (!currentRecord) {
          const reason = '逐件发送意图台账缺失，未自动发送 PDF';
          markRemainingBlocked(index, reason);
          for (const later of courtDeliveryTasks.slice(index)) {
            lines.push(`• ${later.fileName}：未发送（${reason}）`);
          }
          errors.push(reason);
          courtFileDeliveryError = reason;
          break;
        }
        if (currentRecord.state === 'accepted') {
          acceptedCount += 1;
          lines.push(`• ${fileName}：通道已受理（此前消息 ${currentRecord.messageId || '已记录'}，不重复发送）`);
          continue;
        }
        if (currentRecord.state === 'rejected' || currentRecord.state === 'blocked') {
          const reason = currentRecord.reason || (currentRecord.state === 'rejected' ? '通道此前明确拒绝' : '此前已停止发送');
          lines.push(`• ${fileName}：未发送（${reason}）`);
          errors.push(`${fileName}：${reason}`);
          courtFileDeliveryError = `${fileName}：${reason}`;
          markRemainingBlocked(index + 1, '前一份未发送，未继续后续文件');
          break;
        }
        if (task.existedBefore || currentRecord.state === 'unknown') {
          const reason = '上次发送中断或结果未知，已停止重放，请人工核对微信记录';
          lines.push(`• ${fileName}：待核实（${reason}）`);
          errors.push(`${fileName}：待核实（${reason}）`);
          courtFileDeliveryError = `${fileName}：待核实（${reason}）`;
          markRemainingBlocked(index + 1, '前一份结果待核实，未越过未知项');
          for (const later of courtDeliveryTasks.slice(index + 1)) {
            lines.push(`• ${later.fileName}：未发送（前一份结果待核实，未越过未知项）`);
          }
          break;
        }

        // 每件发送前重新核实：当前绑定非空、同代同私聊、来源证据仍完整、文件摘要一致。
        const currentState = readState();
        const currentCreds = currentState.credentials;
        const currentFile = currentState.downloadedFiles.find((item) => item.id === task.fileId);
        let blockedReason = '';
        let safePath = '';
        if (looksLikeGroupConversation(from)) {
          blockedReason = '无法确认当前会话是个人聊天，未自动发送 PDF';
        } else if (!currentCreds) {
          blockedReason = '微信已解绑，未自动发送 PDF';
        } else if (
          currentCreds.botToken !== creds.botToken ||
          (currentCreds.bindingEpoch ?? 1) !== (creds.bindingEpoch ?? 1) ||
          currentCreds.baseUrl !== creds.baseUrl
        ) {
          blockedReason = '微信绑定已更换，未自动发送 PDF';
        } else if (
          !currentFile ||
          currentFile.sourceStatus !== 'verified' ||
          !currentFile.fromUserId ||
          currentFile.fromUserId !== from ||
          !currentFile.sourceMessageId ||
          !currentFile.sourceContextToken ||
          currentFile.sourceBindingEpoch !== (currentCreds.bindingEpoch ?? 1)
        ) {
          blockedReason = '来源会话凭据不完整或已变化，未自动发送 PDF';
        } else if (
          !task.sha256 ||
          !currentFile.sha256 ||
          currentFile.sha256.toLowerCase() !== task.sha256.toLowerCase()
        ) {
          blockedReason = '文件摘要缺失或已变化，未自动发送 PDF';
        } else {
          try {
            safePath = resolvePrivateWechatOriginal(task.file.filePath);
            const currentDigest = computeSha256(fs.readFileSync(safePath)).toLowerCase();
            if (currentDigest !== task.sha256.toLowerCase()) {
              blockedReason = '文件内容与接收时不一致，未自动发送 PDF';
            }
          } catch (error) {
            blockedReason = `文件不可读或不在微信私有暂存区，未自动发送 PDF：${error instanceof Error ? error.message : String(error)}`;
          }
        }
        if (blockedReason) {
          markRemainingBlocked(index, blockedReason);
          for (const later of courtDeliveryTasks.slice(index)) {
            lines.push(`• ${later.fileName}：未发送（${blockedReason}）`);
          }
          errors.push(blockedReason);
          courtFileDeliveryError = blockedReason;
          break;
        }

        const attemptAt = new Date().toISOString();
        try {
          saveWechatCourtDelivery({
            ...currentRecord,
            state: 'registered',
            attemptCount: (currentRecord.attemptCount || 0) + 1,
            lastAttemptAt: attemptAt,
            updatedAt: attemptAt
          });
        } catch (error) {
          const reason = `回发台账不可写，未自动发送 PDF：${error instanceof Error ? error.message : String(error)}`;
          lines.push(`• ${fileName}：未发送（${reason}）`);
          markRemainingBlocked(index, reason);
          errors.push(reason);
          courtFileDeliveryError = reason;
          break;
        }
        // 同一条消息重放沿用同一 client_id，避免重复发出同一份 PDF。
        const clientId = `lh_court_file_${crypto.createHash('sha256').update(`${key}:${path.resolve(task.file.filePath)}`).digest('hex').slice(0, 24)}`;
        try {
          const sent = await deliverFile({
            baseUrl: creds.baseUrl,
            botToken: creds.botToken,
            to: from,
            filePath: safePath,
            fileName,
            contextToken: message.context_token,
            clientId
          });
          acceptedCount += 1;
          try {
            saveWechatCourtDelivery({
              ...currentRecord,
              state: 'accepted',
              messageId: sent.messageId,
              acceptedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              attemptCount: (currentRecord.attemptCount || 0) + 1,
              lastAttemptAt: attemptAt
            });
          } catch (error) {
            errors.push(`${fileName}：通道已受理但回执落盘失败（结果待核实）：${error instanceof Error ? error.message : String(error)}`);
          }
          lines.push(`• ${fileName}：已发送（消息 ${sent.messageId}）· 通道已受理，不代表对方已读`);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          const outcome = classifyDeliveryError(error);
          try {
            saveWechatCourtDelivery({
              ...currentRecord,
              state: outcome === 'rejected' ? 'rejected' : 'unknown',
              reason,
              updatedAt: new Date().toISOString(),
              attemptCount: (currentRecord.attemptCount || 0) + 1,
              lastAttemptAt: attemptAt
            });
          } catch {
            // 保持原 registered 状态，重放时按待核实处理
          }
          errors.push(`${fileName}：${reason}`);
          lines.push(`• ${fileName}：${outcome === 'rejected' ? `未发送（通道明确拒绝：${reason}）` : `待核实（发送结果未知：${reason}）`}`);
          courtFileDeliveryError = `${fileName}：${reason}`;
          markRemainingBlocked(index + 1, '前一份结果待核实，未越过未知项');
          for (const later of courtDeliveryTasks.slice(index + 1)) {
            lines.push(`• ${later.fileName}：未发送（前一份结果待核实，未越过未知项）`);
          }
          break;
        }
      }
      courtFileDelivered = errors.length === 0 && acceptedCount === courtDeliveryTasks.length && !courtLedgerError;
      courtFileDeliveryError = errors.length ? errors.join('；') : undefined;
      resultText = [
        resultText,
        '',
        `【PDF 原件发送到微信窗口】${acceptedCount}/${courtTotal} 份成功`,
        ...lines
      ].join('\n');
      if (courtFileDeliveryError) lastError = `微信法院 PDF 自动发送失败：${courtFileDeliveryError}`;
    }
    if (courtLedgerError) {
      resultText = [
        resultText,
        '',
        `【PDF 原件发送到微信窗口】0/${courtTotal} 份成功`,
        ...lines
      ].join('\n');
    }
  }

  let fileDelivered: boolean | undefined = courtFileDelivered;
  let fileDeliveryError: string | undefined = courtFileDeliveryError;
  if (presentedFiles.length) {
    const deliverFile = trackedWechatFileSend(dependencies.sendFile || sendIlinkFile);
    const lines: string[] = [];
    const errors: string[] = [];
    let sentCount = 0;
    for (const file of presentedFiles) {
      const fileName = path.basename(file.path);
      const clientId = `lh_file_${crypto.createHash('sha256').update(`${key}:${file.path}`).digest('hex').slice(0, 24)}`;
      try {
        const sent = await deliverFile({
          baseUrl: creds.baseUrl,
          botToken: creds.botToken,
          to: from,
          filePath: file.path,
          fileName,
          contextToken: message.context_token,
          clientId
        });
        sentCount += 1;
        lines.push(`• ${fileName}：附件已发送（消息 ${sent.messageId}）`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${fileName}：${message}`);
        lines.push(`• ${fileName}：附件发送失败：${message}`);
      }
    }
    const presentedDelivered = sentCount === presentedFiles.length;
    const presentedError = errors.length ? errors.join('；') : undefined;
    if (courtFileDelivered !== undefined) {
      fileDelivered = courtFileDelivered && presentedDelivered;
      fileDeliveryError = [courtFileDeliveryError, presentedError].filter(Boolean).join('；') || undefined;
    } else {
      fileDelivered = presentedDelivered;
      fileDeliveryError = presentedError;
    }
    const modelText = resultText.trim();
    const presentedLines = [
      `【微信附件实际发送结果】${sentCount}/${presentedFiles.length} 份成功`,
      ...lines
    ].join('\n');
    // 失败时丢弃模型自行宣称的“已发送”，只保留宿主真实结果。
    resultText = courtFilesToSend.length ? `${resultText}\n\n${presentedLines}` : presentedLines;
    if (fileDelivered && modelText) resultText += `\n\n【文件处理说明】\n${modelText}`;
    if (fileDeliveryError) lastError = `微信附件发送失败：${fileDeliveryError}`;
  }

  const next = readState();
  const entry: AuditedRecentResult = {
    id: crypto.randomUUID().slice(0, 8),
    at: new Date().toISOString(),
    command: text.slice(0, 120),
    summary: resultText.slice(0, 600),
    fromUserId: from,
    taskId,
    caseId,
    todoId
  };
  next.recentResults = [...next.recentResults, entry].slice(-20);
  writeState(next);

  let delivered = false;
  let deliveryError: string | undefined;
  try {
    await send({
      baseUrl: creds.baseUrl,
      botToken: creds.botToken,
      to: from,
      text: resultText,
      contextToken: message.context_token,
      maxLength: next.config.resultDetail === 'full' ? 3000 : 1200
    });
    delivered = true;
  } catch (err) {
    deliveryError = err instanceof Error ? err.message : String(err);
    lastError = deliveryError;
  }
  persistWechatConversation(() => setWechatConversationStatus(
    `in:${key}`, processingError ? 'failed' : 'processed', processingError
  ));
  return { key, fromUserId: from, resultText, taskId, caseId, todoId, delivered, deliveryError, fileDelivered, fileDeliveryError };
}

function recordReceivedMessage(message: IlinkMessage, key: string, text: string): void {
  const date = new Date(message.create_time_ms ?? Date.now());
  const at = Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
  persistWechatConversation(() => saveWechatConversation({
    key: `in:${key}`, at, direction: 'incoming', sender: message.from_user_id!,
    text: text || '收到非文本消息，当前通道未取得可处理的正文',
    status: text ? 'received' : 'unsupported'
  }));
}

/**
 * 同一批次的最终 syncBuf 只有在所有消息都逐条持久化后才推进。
 * 若进程中途崩溃，旧游标会重拉整批，processedMessageKeys 跳过已完成项。
 */
function batchMessageKey(message: IlinkMessage, batchCursor: string, index: number): string {
  const text = extractMessageText(message);
  const from = message.from_user_id || '';
  if (!from || message.message_type === 2) return '';
  const context: WechatMessageContext = {
    text,
    fromUserId: from,
    messageId: message.message_id,
    seq: message.seq,
    clientId: message.client_id,
    createTimeMs: message.create_time_ms
  };
  if (context.messageId !== undefined || context.seq !== undefined || context.clientId?.trim() || context.createTimeMs !== undefined) {
    return wechatTodoOperationId(text, { fromUserId: from }, context);
  }
  const cursorHash = crypto.createHash('sha256').update(batchCursor, 'utf8').digest('hex');
  return `wechat:${from}:batch:${cursorHash}:${index}`;
}

export async function processWechatUpdateBatch(
  result: Pick<UpdatesResult, 'msgs' | 'getUpdatesBuf'>,
  creds: WechatCredentials,
  options: WechatBatchOptions = {}
): Promise<void> {
  const currentBuf = readState().syncBuf;
  if (result.msgs.length === 0) {
    if (result.getUpdatesBuf && result.getUpdatesBuf !== currentBuf) {
      const latest = readState();
      latest.syncBuf = result.getUpdatesBuf;
      writeState(latest);
    }
    return;
  }
  const send = options.sendText || sendText;
  const batchCursor = result.getUpdatesBuf || currentBuf || 'unpositioned';
  const journalId = `batch-${crypto.createHash('sha256').update(batchCursor, 'utf8').digest('hex')}`;
  const plannedKeys = result.msgs.map((message, index) => batchMessageKey(message, batchCursor, index));
  result.msgs.forEach((message, index) => {
    if (plannedKeys[index]) recordReceivedMessage(message, plannedKeys[index], extractMessageText(message));
  });
  beginProcessedBatch(journalId, plannedKeys.filter(Boolean));
  for (const [index, message] of result.msgs.entries()) {
    if (options.signal?.aborted) return;
    if (message.message_type === 2) continue;
    const text = extractMessageText(message);
    const from = message.from_user_id || '';
    if (!text || !from) continue;
    const context: WechatMessageContext = {
      text,
      fromUserId: from,
      messageId: message.message_id,
      seq: message.seq,
      clientId: message.client_id,
      createTimeMs: message.create_time_ms
    };
    const key = plannedKeys[index];
    const cached = readProcessedMessages().results[key];
    if (cached) {
      if (!cached.delivered) {
        const config = readState().config;
        // 只补发已保存的回执，不重新执行命令；成功后才标记 delivered。
        await trackedWechatSend(send)({
          baseUrl: creds.baseUrl,
          botToken: creds.botToken,
          to: cached.fromUserId,
          text: cached.resultText,
          contextToken: message.context_token,
          maxLength: config.resultDetail === 'full' ? 3000 : 1200
        });
        saveProcessedMessage({ ...cached, delivered: true, deliveryError: undefined });
      }
      continue;
    }

    const outcome = await handleWechatIncomingMessage(message, creds, {
      sendText: send,
      sendFile: options.sendFile,
      handleCommand: options.handleCommand,
      runIntake: options.runIntake,
      resolveWechatUser: options.resolveWechatUser,
      operationKey: key
    }).catch(error => {
      persistWechatConversation(() => setWechatConversationStatus(`in:${key}`, 'failed', (error as Error).message));
      throw error;
    });
    if (!outcome) continue;
    saveProcessedMessage({
      key: outcome.key,
      fromUserId: outcome.fromUserId,
      resultText: outcome.resultText,
      processedAt: new Date().toISOString(),
      delivered: outcome.delivered,
      fileDelivered: outcome.fileDelivered,
      fileDeliveryError: outcome.fileDeliveryError,
      taskId: outcome.taskId,
      caseId: outcome.caseId,
      todoId: outcome.todoId,
      deliveryError: outcome.deliveryError
    });
    if (!outcome.delivered) {
      throw new Error(outcome.deliveryError || '微信回执发送失败，已保留游标等待重放');
    }
  }

  if (options.signal?.aborted) return;
  if (result.getUpdatesBuf) {
    const latest = readState();
    latest.syncBuf = result.getUpdatesBuf;
    writeState(latest);
  }
  completeProcessedBatch(journalId);
}

export async function requestWechatBind(): Promise<{ ok: boolean; message: string }> {
  const state = readState();
  if (!state.config.enabled) return { ok: false, message: '请先在卡片里启用「微信助理」开关' };
  if (state.credentials) return { ok: false, message: '已绑定，如需更换请先解绑' };
  // 每次点击都取新码：旧的 pending 可能是按旧逻辑（轮询 token）画出来的，
  // 重新取码才能确保前端拿到用 qrcodeImgContent 生成的二维码。
  try {
    const qr = await requestQrCode();
    const next = readState();
    next.pendingQrcode = {
      qrcode: qr.qrcode,
      qrcodeImgContent: qr.qrcodeImgContent,
      expiresAt: Date.now() + 5 * 60_000
    };
    next.verifyCode = null;
    writeState(next);
    needsVerifyCode = false;
    stateKind = 'qr_pending';
    detail = '等待微信扫码';
    bindAbort?.abort();
    const controller = new AbortController();
    bindAbort = controller;
    void bindLoop(controller.signal);
    return { ok: true, message: '二维码已生成，请用手机微信扫一扫并确认授权' };
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    stateKind = 'error';
    detail = `取码失败：${lastError}`;
    return { ok: false, message: detail };
  }
}

async function bindLoop(signal: AbortSignal): Promise<void> {
  let refresh = 0;
  let redirectBase: string | undefined;
  while (!signal.aborted && refresh <= 3) {
    const state = readState();
    const pending = state.pendingQrcode;
    if (!pending) return;
    try {
      const verifyCode = state.verifyCode || undefined;
      const result = await pollQrcodeStatus(pending.qrcode, {
        baseUrl: redirectBase,
        verifyCode,
        timeoutMs: 40_000
      });
      if (signal.aborted) return;
      if (verifyCode) {
        const next = readState();
        next.verifyCode = null;
        writeState(next);
        needsVerifyCode = false;
      }

      if (result.status === 'confirmed' && result.botToken) {
        const next = readState();
        // 每次绑定都换新代次：旧代次收到的文件一律不得再回发。
        const bindingEpoch = Math.max(next.lastBindingEpoch, next.credentials?.bindingEpoch || 0) + 1;
        next.credentials = {
          botToken: result.botToken,
          ilinkBotId: result.ilinkBotId || '',
          baseUrl: result.baseUrl || DEFAULT_ILINK_BASE_URL,
          ilinkUserId: result.ilinkUserId || '',
          boundAt: new Date().toISOString(),
          bindingEpoch
        };
        next.lastBindingEpoch = bindingEpoch;
        next.pendingQrcode = null;
        next.syncBuf = '';
        next.verifyCode = null;
        writeState(next);
        needsVerifyCode = false;
        stateKind = 'bound';
        detail = '绑定成功，正在启动消息服务';
        startLoop();
        return;
      }

      if (result.status === 'expired' || result.status === 'verify_code_blocked') {
        refresh += 1;
        if (refresh > 3) {
          const next = readState();
          next.pendingQrcode = null;
          writeState(next);
          stateKind = 'qr_expired';
          detail = '二维码多次过期，请重新点击「扫码绑定」';
          return;
        }
        const qr = await requestQrCode();
        const next = readState();
        next.pendingQrcode = {
          qrcode: qr.qrcode,
          qrcodeImgContent: qr.qrcodeImgContent,
          expiresAt: Date.now() + 5 * 60_000
        };
        writeState(next);
        continue;
      }

      if (result.status.includes('need_verifycode')) {
        needsVerifyCode = true;
        stateKind = 'qr_pending';
        detail = '微信要求输入手机上显示的数字，请在卡片里填写';
        await sleep(2_000, signal);
        continue;
      }
      if (result.status === 'scaned_but_redirect' && result.redirectHost) {
        redirectBase = `https://${result.redirectHost}`;
        continue;
      }
      if (result.status === 'scaned') {
        stateKind = 'qr_pending';
        detail = '已扫码，等待微信确认';
      } else if (result.status === 'wait') {
        stateKind = 'qr_pending';
        detail = '等待微信扫码';
      } else {
        stateKind = 'qr_pending';
        detail = `扫码状态：${result.status}`;
      }
    } catch (err) {
      if (signal.aborted) return;
      lastError = err instanceof Error ? err.message : String(err);
      await sleep(2_000, signal);
    }
  }
}

export function submitWechatVerifyCode(code: string): WechatChannelStatus {
  const next = readState();
  next.verifyCode = /^\d{1,8}$/.test(code.trim()) ? code.trim() : null;
  writeState(next);
  return getWechatStatus();
}

export function unbindWechat(): WechatChannelStatus {
  stopWechatChannel();
  const next = readState();
  next.credentials = null;
  next.syncBuf = '';
  next.pendingQrcode = null;
  next.pendingArchives = {};
  next.pendingArchiveBatches = {};
  next.pendingCourtIntakes = {};
  next.lastFocusedCases = {};
  next.verifyCode = null;
  next.lastFromUserId = null;
  // 解绑后旧会话不可再核实：已核实过的文件降级为待核实，避免换绑后凭旧来源外发。
  next.downloadedFiles = next.downloadedFiles.map((file) =>
    file.sourceStatus === 'verified' ? { ...file, sourceStatus: 'rebinding' as const } : file
  );
  writeState(next);
  fs.rmSync(processedMessageFile(), { force: true });
  needsVerifyCode = false;
  lastError = undefined;
  lastHeartbeatAt = undefined;
  stateKind = next.config.enabled ? 'unbound' : 'disabled';
  detail = '已解绑';
  return getWechatStatus();
}

export function updateWechatConfig(patch: Partial<WechatChannelConfig>): WechatChannelStatus {
  const next = readState();
  if (typeof patch.enabled === 'boolean') next.config.enabled = patch.enabled;
  if (patch.resultDetail === 'summary' || patch.resultDetail === 'full') {
    next.config.resultDetail = patch.resultDetail;
  }
  if (typeof patch.confirmArchive === 'boolean') next.config.confirmArchive = patch.confirmArchive;
  writeState(next);

  if (!next.config.enabled) {
    stopWechatChannel();
    stateKind = 'disabled';
    detail = '未启用';
  } else if (next.credentials) {
    startLoop();
    stateKind = activeLoopId !== 0 ? 'online' : 'bound';
    detail = '已启用';
  } else {
    stateKind = 'unbound';
    detail = '尚未绑定微信';
  }
  return getWechatStatus();
}

export async function testWechat(): Promise<{ ok: boolean; message: string }> {
  const state = readState();
  if (!state.config.enabled || !state.credentials) {
    return { ok: false, message: '请先启用并完成扫码绑定' };
  }
  if (!state.lastFromUserId) {
    return { ok: false, message: '尚未收到过微信消息，请先在微信里给助理发一条 /help' };
  }
  if (looksLikeGroupConversation(state.lastFromUserId)) {
    return { ok: false, message: '最近会话可能是群聊，无法确认个人会话，已停止发送测试消息' };
  }
  // 只向 24 小时内真实处理过的最近发送人发测试消息，避免历史/迁移残留的 lastFromUserId 被冒用。
  const recent = state.recentResults
    .map((item) => item as AuditedRecentResult)
    .reverse()
    .find((item) => item.fromUserId === state.lastFromUserId
      && Number.isFinite(Date.parse(item.at))
      && Date.now() - Date.parse(item.at) <= 24 * 60 * 60 * 1000);
  if (!recent) {
    return { ok: false, message: '最近 24 小时没有可核实的本机对话记录，请先给微信助理发送文字消息后再测试' };
  }
  const creds = state.credentials;
  if (!creds) {
    return { ok: false, message: '微信助理尚未绑定，无法测试连通性' };
  }
  const verifiedSource = state.downloadedFiles
    .slice()
    .reverse()
    .find((file) => file.fromUserId === state.lastFromUserId
      && file.sourceStatus === 'verified'
      && file.sourceBindingEpoch === creds.bindingEpoch
      && file.sourceContextToken);
  try {
    await trackedWechatSend(sendText)({
      baseUrl: creds.baseUrl,
      botToken: creds.botToken,
      to: state.lastFromUserId,
      contextToken: verifiedSource?.sourceContextToken,
      text: '微信助理连通性测试：这条消息来自本机工作台。'
    });
    return { ok: true, message: '已向最近一次可核实会话发送测试消息' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
