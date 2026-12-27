/**
 * 微信下载文件的交付：预览、另存到案卷收件箱，以及历史文件的补登记。
 * 只读微信私有暂存区；写入案卷时复用项目既有安全守卫与登记函数，
 * 绝不 rename/删除已有案卷文件（坚果云红线）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  INBOX_FOLDER_PATH,
  type WechatDeliveryExecuteResponse,
  type WechatDeliveryFindResponse,
  type WechatDeliveryKind,
  type WechatDeliveryPlan,
  type WechatDeliveryPreviewResponse,
  type WechatDeliverySummary
} from '@litigation/shared';
import {
  assertValidTargetFolder,
  computeSha256,
  getUniqueFilePath,
  resolveSafeCasePath
} from '../caseManager.js';
import { findDuplicateDocumentOnDisk, inspectSafeCasePath } from '../caseFiles.js';
import { getUnarchivedFolderPath } from '../config.js';
import { getCaseRow } from '../db.js';
import { registerCaseFile } from '../wordEditor.js';
import { applyWechatTextLimit, sendFile, sendText } from './ilinkClient.js';
import { trackedWechatFileSend, trackedWechatSend } from './conversation.js';
import { resolvePrivateWechatOriginal } from './courtSources.js';
import { runDocumentIntake } from './documentIntake.js';
import {
  findWechatDeliveryPlanByOperationId,
  getWechatDeliveryPlan,
  listWechatDeliveryPlans,
  saveWechatDeliveryPlan
} from './deliveryStore.js';
import { buildFileSummary } from './fileSummary.js';
import {
  readState,
  writeState,
  wechatInboxDir,
  type WechatChannelState,
  type WechatDownloadedFile
} from './store.js';

const KNOWN_EXTENSIONS = [
  '.pdf', '.ofd', '.doc', '.docx', '.xls', '.xlsx', '.jpg', '.jpeg', '.png', '.zip', '.xml', '.txt'
];

function extensionFor(buffer: Buffer): string {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return '.pdf';
  if (buffer[0] === 0xd0 && buffer[1] === 0xcf) return '.doc';
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) return '.ofd';
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return '.png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return '.jpg';
  return '.bin';
}

function mimeFor(fileName: string, buffer: Buffer): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.pdf' || buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.txt') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

/**
 * 历史遗留：早期下载的文件没有扩展名、也没有登记到 downloadedFiles。
 * 服务启动时补一次扩展名并补登记，之后不再重复扫描。
 * 补登记的件一律标为 legacy：没有原消息与会话证据，只能本机查看，不得回发。
 */
let reconciled = false;
export function reconcileWechatFiles(): void {
  if (reconciled) return;
  reconciled = true;
  try {
    const state = readState();
    const known = new Set(state.downloadedFiles.map((f) => path.resolve(f.filePath)));
    let changed = false;
    for (const sub of ['confirmed', 'incoming']) {
      const dir = path.join(wechatInboxDir(), sub);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const abs = path.join(dir, name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(abs);
        } catch {
          continue;
        }
        if (!stat.isFile() || known.has(path.resolve(abs))) continue;
        const buffer = fs.readFileSync(abs);
        const hasExt = KNOWN_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));
        let finalAbs = abs;
        let fileName = name;
        if (!hasExt) {
          fileName = `${name}${extensionFor(buffer)}`;
          finalAbs = path.join(dir, fileName);
          if (!fs.existsSync(finalAbs)) fs.renameSync(abs, finalAbs);
        }
        state.downloadedFiles.push({
          id: `legacy_${crypto.createHash('sha256').update(finalAbs).digest('hex').slice(0, 12)}`,
          fileName,
          filePath: finalAbs,
          size: stat.size,
          downloadedAt: stat.mtime.toISOString(),
          sourceUrl: '',
          // 绝不把最近来信人写成来源：没有原消息证据，一律待核实。
          fromUserId: undefined,
          sourceStatus: 'legacy',
          sha256: computeSha256(buffer)
        });
        changed = true;
      }
    }
    if (changed) {
      state.downloadedFiles = state.downloadedFiles.slice(-20);
      writeState(state);
    }
  } catch {
    // 暂存区不可读时不阻断服务启动
  }
}

function findFile(id: string): WechatDownloadedFile | undefined {
  return readState().downloadedFiles.find((file) => file.id === id);
}

/** 只允许访问微信暂存区内的文件，避免把任意绝对路径暴露出去。 */
export function resolveWechatFile(id: string): { file: WechatDownloadedFile; absPath: string } {
  const file = findFile(id);
  if (!file) throw new Error('文件不存在或已被清理');
  let absPath: string;
  try {
    absPath = resolvePrivateWechatOriginal(file.filePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('私有暂存区')) throw new Error('文件路径不在微信暂存区内');
    if (message.includes('已不存在')) throw new Error('文件已不存在');
    throw error;
  }
  return { file, absPath };
}

export function previewWechatFile(id: string): {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
} {
  const { file, absPath } = resolveWechatFile(id);
  const buffer = fs.readFileSync(absPath);
  return { buffer, fileName: file.fileName, mimeType: mimeFor(file.fileName, buffer) };
}

export interface SaveWechatFileResult {
  caseId: string;
  relPath: string;
  docId?: string;
  warning?: string;
}

/** 回发计划有效期：过期必须重新预览，重新核对收件人与内容。 */
const PLAN_TTL_MS = 10 * 60 * 1000;
const SUMMARY_MAX_LENGTH = 1200;

export interface WechatDeliveryDeps {
  /** 测试注入：本机记录型替身。 */
  sendText?: typeof sendText;
  sendFile?: typeof sendFile;
  buildSummary?: typeof buildFileSummary;
  runIntake?: typeof runDocumentIntake;
}

export interface WechatDeliveryExecuteInput {
  planId?: string;
  operationId?: string;
  /** 必须由本人显式确认；缺省即拒绝执行。 */
  confirmed?: boolean;
}

/** iLink 协议没有群标识；出现群会话形态时按「无法区分个人与群聊」拒发。 */
export function looksLikeGroupConversation(fromUserId: string): boolean {
  return /@chatroom$/i.test(fromUserId) || /(^|[^a-z0-9])group([^a-z0-9]|$)/i.test(fromUserId);
}

type SourceCheck =
  | { ok: true; to: string; bindingEpoch: number; contextToken: string; messageId: string }
  | { ok: false; code: string; message: string };

/** 回发前逐项核实来源：绑定状态、来源证据、绑定代次、会话形态。 */
function verifyDeliverySource(
  file: WechatDownloadedFile,
  state: WechatChannelState
): SourceCheck {
  if (!state.credentials) {
    return { ok: false, code: 'WECHAT_NOT_BOUND', message: '微信助理尚未绑定，已停止回发' };
  }
  const to = file.fromUserId?.trim();
  if (!to || file.sourceStatus !== 'verified') {
    const reason =
      file.sourceStatus === 'legacy'
        ? '这份文件是历史补登记件，没有原会话记录'
        : file.sourceStatus === 'rebinding'
          ? '绑定账号已更换，原会话无法再核实'
          : file.sourceStatus === 'ambiguous'
            ? '无法确认原会话是个人还是群聊'
            : '找不到这份文件的原会话';
    return { ok: false, code: 'SOURCE_UNVERIFIED', message: `${reason}，已停止回发；只能在本机查看` };
  }
  // 必要来源证据缺一不可：原消息 ID、原会话凭据、绑定代次、文件指纹。
  const sourceMessageId = file.sourceMessageId?.trim();
  const sourceContextToken = file.sourceContextToken?.trim();
  const fileSha256 = file.sha256?.trim().toLowerCase();
  if (!sourceMessageId || !sourceContextToken || !fileSha256 || !Number.isInteger(file.sourceBindingEpoch)) {
    return {
      ok: false,
      code: 'SOURCE_UNVERIFIED',
      message: '来源证据不完整（缺少原消息、会话凭据、绑定代次或文件指纹），已停止回发；只能在本机查看'
    };
  }
  if (file.sourceBindingEpoch !== state.credentials.bindingEpoch) {
    return {
      ok: false,
      code: 'BINDING_CHANGED',
      message: '绑定账号已更换，原会话无法再核实，已停止回发；只能在本机查看'
    };
  }
  if (looksLikeGroupConversation(to)) {
    return {
      ok: false,
      code: 'SOURCE_AMBIGUOUS',
      message: '无法确认原会话是个人还是群聊，已停止回发；只能在本机查看'
    };
  }
  return {
    ok: true,
    to,
    bindingEpoch: state.credentials.bindingEpoch ?? 1,
    contextToken: sourceContextToken,
    messageId: sourceMessageId
  };
}

function currentFileDigest(absPath: string): string {
  return computeSha256(fs.readFileSync(absPath));
}

function updateFileRecord(id: string, patch: (file: WechatDownloadedFile) => WechatDownloadedFile): void {
  const state = readState();
  state.downloadedFiles = state.downloadedFiles.map((item) => (item.id === id ? patch(item) : item));
  writeState(state);
}

/** 无本地文字层：后台识别，结果只落成「待预览」，绝不直接发给联系人。 */
function startDeferredRecognition(
  id: string,
  file: WechatDownloadedFile,
  absPath: string,
  to: string,
  creds: NonNullable<WechatChannelState['credentials']>,
  deps: WechatDeliveryDeps
): void {
  updateFileRecord(id, (item) => ({
    ...item,
    pendingDelivery: { state: 'recognizing', updatedAt: new Date().toISOString() }
  }));
  const run = deps.runIntake || runDocumentIntake;
  void run({
    filePath: absPath,
    fileName: file.fileName,
    sourceUrl: file.sourceUrl,
    from: to,
    creds,
    deferDelivery: true
  })
    .then((result) => {
      updateFileRecord(id, (item) => ({
        ...item,
        pendingDelivery: {
          state: result.ok ? 'awaiting_preview' : 'failed',
          text: result.ok ? result.text : undefined,
          reason: result.ok ? undefined : result.text,
          updatedAt: new Date().toISOString()
        }
      }));
    })
    .catch((error: unknown) => {
      updateFileRecord(id, (item) => ({
        ...item,
        pendingDelivery: {
          state: 'failed',
          reason: error instanceof Error ? error.message : String(error),
          updatedAt: new Date().toISOString()
        }
      }));
    });
}

/**
 * 生成一次性回发计划：固定收件人、来源会话、文件指纹与实际将发送的内容。
 * 预览不产生任何外发；来源不可核实、换绑、内容变化一律阻断。
 */
export async function createWechatDeliveryPreview(
  id: string,
  kind: WechatDeliveryKind,
  deps: WechatDeliveryDeps = {}
): Promise<WechatDeliveryPreviewResponse> {
  const { file, absPath } = resolveWechatFile(id);
  const state = readState();
  const source = verifyDeliverySource(file, state);
  if (!source.ok) return { ok: false, code: source.code, message: source.message };
  if (!state.credentials) return { ok: false, code: 'WECHAT_NOT_BOUND', message: '微信助理尚未绑定' };

  const digest = currentFileDigest(absPath);
  if (!file.sha256?.trim() || file.sha256.trim().toLowerCase() !== digest.toLowerCase()) {
    return {
      ok: false,
      code: 'FILE_CHANGED',
      message: '文件内容与接收时不一致，已停止回发；请重新核对来源'
    };
  }
  // 跨计划检查同一外发意图：存在正在处理或结果未知的回发时不得重新预览绕过。
  let existingUnknown: ReturnType<typeof listWechatDeliveryPlans>[number] | undefined;
  try {
    existingUnknown = listWechatDeliveryPlans().find((item) =>
      item.fileId === id &&
      item.kind === kind &&
      item.to === source.to &&
      item.sourceConversation.fromUserId === source.to &&
      item.sourceConversation.messageId === source.messageId &&
      item.sourceConversation.bindingEpoch === source.bindingEpoch &&
      (item.state === 'unknown' || item.state === 'registered'));
  } catch (error) {
    return {
      ok: false,
      code: 'DELIVERY_LEDGER_UNREADABLE',
      message: error instanceof Error ? error.message : '微信回发台账不可读，已停止回发'
    };
  }
  if (existingUnknown) {
    return {
      ok: false,
      code: 'DELIVERY_RESULT_UNKNOWN',
      existing: toWechatDeliverySummary(existingUnknown),
      message: '该文件上一次回发结果未知或正在发送，请先按原操作号核对，不能重新预览发送'
    };
  }

  let content: string;
  let sendMethod: 'text' | 'file';
  if (kind === 'original') {
    content = `[附件] ${file.fileName}`;
    sendMethod = 'file';
  } else {
    sendMethod = 'text';
    const pending = file.pendingDelivery;
    if (pending?.state === 'recognizing') {
      return {
        ok: false,
        code: 'RECOGNITION_PENDING',
        message: '该文件仍在后台识别，识别完成后需要重新预览才能回发'
      };
    }
    let summary = pending?.state === 'awaiting_preview' ? pending.text || '' : '';
    if (!summary) {
      summary = await (deps.buildSummary || buildFileSummary)(absPath, file.fileName);
    }
    if (!summary) {
      startDeferredRecognition(id, file, absPath, source.to, state.credentials, deps);
      return {
        ok: false,
        code: 'NEEDS_RECOGNITION',
        message: '该文件没有本地文字层，已提交后台识别；识别完成后仍需先预览、确认才会回发'
      };
    }
    updateFileRecord(id, (item) => ({ ...item, summary }));
    // 预览展示的必须是限长后真正会发出去的文本；摘要器重复带标题时不再二次包裹。
    const summaryBody = summary.startsWith(`【${file.fileName} 内容摘要】`)
      ? summary.slice(`【${file.fileName} 内容摘要】`.length).trim()
      : summary;
    content = applyWechatTextLimit(`【${file.fileName} 内容摘要】\n${summaryBody}`, SUMMARY_MAX_LENGTH);
  }

  const now = new Date();
  const plan: WechatDeliveryPlan = {
    planId: `wdp_${crypto.randomUUID()}`,
    kind,
    fileId: file.id,
    fileName: file.fileName,
    fileSha256: digest,
    to: source.to,
    sourceConversation: {
      fromUserId: source.to,
      messageId: file.sourceMessageId,
      receivedAt: file.downloadedAt,
      bindingEpoch: source.bindingEpoch
    },
    sendMethod,
    content,
    contentDigest: crypto.createHash('sha256').update(content).digest('hex'),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PLAN_TTL_MS).toISOString(),
    state: 'previewed'
  };
  saveWechatDeliveryPlan(plan);
  return { ok: true, plan };
}

/** 对象查询返回的最小摘要：不包含回发正文、收件凭据或本机路径。 */
export function toWechatDeliverySummary(plan: WechatDeliveryPlan): WechatDeliverySummary {
  return {
    planId: plan.planId,
    ...(plan.operationId ? { operationId: plan.operationId } : {}),
    kind: plan.kind,
    fileId: plan.fileId,
    fileName: plan.fileName,
    fileSha256: plan.fileSha256,
    state: plan.state,
    to: plan.to,
    sourceConversation: { ...plan.sourceConversation },
    sendMethod: plan.sendMethod,
    createdAt: plan.createdAt,
    expiresAt: plan.expiresAt,
    ...(plan.registeredAt ? { registeredAt: plan.registeredAt } : {}),
    ...(plan.acceptedAt ? { acceptedAt: plan.acceptedAt } : {}),
    ...(plan.receipt ? { receipt: { ...plan.receipt } } : {}),
    ...(plan.error ? { error: plan.error } : {})
  };
}

/**
 * 重开页面/重开文件后的受权对象查询：只返回当前绑定代次、原会话和文件指纹都一致的最近意图。
 * 换绑、来源未知、文件变化、错对象或台账不可读时既不返回摘要，也不触发发送。
 */
export function findWechatDeliveryForFile(id: string, kind: WechatDeliveryKind): WechatDeliveryFindResponse {
  let resolved: { file: WechatDownloadedFile; absPath: string };
  try {
    resolved = resolveWechatFile(id);
  } catch (error) {
    return { ok: false, code: 'FILE_NOT_FOUND', message: error instanceof Error ? error.message : String(error) };
  }
  const { file, absPath } = resolved;
  const state = readState();
  const source = verifyDeliverySource(file, state);
  if (!source.ok) return { ok: false, code: source.code, message: source.message };
  let digest: string;
  try {
    digest = currentFileDigest(absPath);
  } catch (error) {
    return { ok: false, code: 'FILE_UNREADABLE', message: error instanceof Error ? error.message : String(error) };
  }
  if (!file.sha256?.trim() || file.sha256.trim().toLowerCase() !== digest.toLowerCase()) {
    return { ok: false, code: 'FILE_CHANGED', message: '文件内容与接收时不一致，无法核对旧回发；请重新核对来源' };
  }
  let plans: WechatDeliveryPlan[];
  try {
    plans = listWechatDeliveryPlans();
  } catch (error) {
    return { ok: false, code: 'DELIVERY_LEDGER_UNREADABLE', message: error instanceof Error ? error.message : '微信回发台账不可读' };
  }
  const matched = plans
    .filter((item) =>
      item.fileId === id &&
      item.kind === kind &&
      item.to === source.to &&
      item.sourceConversation.fromUserId === source.to &&
      item.sourceConversation.messageId === source.messageId &&
      item.sourceConversation.bindingEpoch === source.bindingEpoch &&
      item.fileSha256.toLowerCase() === digest.toLowerCase())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // 新预览不得覆盖原已受理/未决证据；只有完全没有执行记录时才返回最新预览。
  const evidence = matched.find((item) => item.state !== 'previewed') || matched[0];
  return evidence ? { ok: true, plan: toWechatDeliverySummary(evidence) } : { ok: true };
}

/** 通道错误分类：只有协议明确拒绝才算「未发送」，其余一律结果未知、禁止自动重发。 */
export function classifyDeliveryError(error: unknown): 'rejected' | 'unknown' {
  const message = error instanceof Error ? error.message : String(error);
  if (/ret=\d+/.test(message)) return 'rejected';
  if (/HTTP 4\d\d/.test(message)) return 'rejected';
  return 'unknown';
}

/**
 * 按计划执行回发：发送前登记操作号，成功后写通道回执。
 * 同号重放只返回原结果；结果未知时只核对、不重发。
 */
export async function executeWechatDelivery(
  id: string,
  kind: WechatDeliveryKind,
  input: WechatDeliveryExecuteInput,
  deps: WechatDeliveryDeps = {}
): Promise<WechatDeliveryExecuteResponse> {
  const planId = input.planId?.trim();
  const operationId = input.operationId?.trim();
  if (!planId || !operationId) {
    return {
      ok: false,
      state: 'blocked',
      code: 'DELIVERY_PLAN_REQUIRED',
      message: '回发必须先预览并带计划与操作号；旧入口已停用'
    };
  }
  if (input.confirmed !== true) {
    return {
      ok: false,
      state: 'blocked',
      code: 'CONFIRMATION_REQUIRED',
      message: '回发需要本人确认收件人与实际内容'
    };
  }
  // 台账的读取、冲突判定与登记必须在同一同步段内完成，避免并发双计划同时通过检查。
  let plan: WechatDeliveryPlan | undefined;
  try {
    plan = getWechatDeliveryPlan(planId);
    if (!plan || plan.fileId !== id || plan.kind !== kind) {
      return { ok: false, state: 'blocked', code: 'PLAN_NOT_FOUND', message: '回发计划不存在或与当前文件不符，请重新预览' };
    }
    if (plan.operationId && plan.operationId !== operationId) {
      return {
        ok: false,
        state: 'blocked',
        code: 'OPERATION_CONFLICT',
        message: '该计划已绑定另一个操作号，请重新预览'
      };
    }
    if (plan.state === 'accepted') {
      return {
        ok: true,
        state: 'accepted',
        planId,
        operationId,
        receipt: plan.receipt,
        message: '该计划此前已由通道受理，本次只核对，未重复发送'
      };
    }
    if (plan.state === 'unknown' || plan.state === 'registered') {
      return {
        ok: false,
        state: 'unknown',
        planId,
        operationId,
        code: 'RESULT_UNKNOWN',
        message: '上次发送结果未知，已停止自动重发；请先核对通道记录'
      };
    }
    const sameOperation = findWechatDeliveryPlanByOperationId(operationId);
    if (sameOperation && sameOperation.planId !== planId) {
      return {
        ok: false,
        state: 'blocked',
        code: 'OPERATION_CONFLICT',
        message: '该操作号已用于另一份回发计划，请使用原计划核对或换新操作号重新预览'
      };
    }
    const otherActive = listWechatDeliveryPlans().find((item) =>
      item.planId !== planId &&
      item.fileId === id &&
      item.kind === kind &&
      (item.state === 'unknown' || item.state === 'registered'));
    if (otherActive) {
      return {
        ok: false,
        state: 'unknown',
        planId,
        operationId,
        code: 'DELIVERY_RESULT_UNKNOWN',
        message: '该文件已有另一笔结果未知或正在发送的回发，请先按原操作号核对，不能换计划重发'
      };
    }
  } catch (error) {
    return {
      ok: false,
      state: 'blocked',
      code: 'DELIVERY_LEDGER_UNREADABLE',
      message: error instanceof Error ? error.message : '微信回发台账不可读，已停止回发'
    };
  }
  if (Date.parse(plan.expiresAt) < Date.now()) {
    return { ok: false, state: 'blocked', code: 'PLAN_EXPIRED', message: '回发计划已过期，请重新预览' };
  }

  const { file, absPath } = resolveWechatFile(id);
  const state = readState();
  const source = verifyDeliverySource(file, state);
  if (!source.ok) return { ok: false, state: 'blocked', code: source.code, message: source.message };
  if (!state.credentials) {
    return { ok: false, state: 'blocked', code: 'WECHAT_NOT_BOUND', message: '微信助理尚未绑定' };
  }
  if (source.to !== plan.to) {
    return { ok: false, state: 'blocked', code: 'RECIPIENT_CHANGED', message: '收件人与预览时不一致，请重新预览' };
  }
  if (
    source.bindingEpoch !== plan.sourceConversation.bindingEpoch ||
    source.messageId !== plan.sourceConversation.messageId
  ) {
    return { ok: false, state: 'blocked', code: 'SOURCE_CHANGED', message: '原会话凭据与预览时不一致，请重新预览' };
  }
  if (currentFileDigest(absPath).toLowerCase() !== plan.fileSha256.toLowerCase()) {
    return { ok: false, state: 'blocked', code: 'FILE_CHANGED', message: '文件内容与预览时不一致，请重新预览' };
  }

  // 发送前登记：先落盘再调用通道，回包丢失也能按原号核对。
  const registered: WechatDeliveryPlan = {
    ...plan,
    operationId,
    state: 'registered',
    registeredAt: new Date().toISOString()
  };
  try {
    saveWechatDeliveryPlan(registered);
  } catch (error) {
    return {
      ok: false,
      state: 'blocked',
      code: 'DELIVERY_LEDGER_UNREADABLE',
      message: error instanceof Error ? error.message : '微信回发台账不可写，已停止回发'
    };
  }

  try {
    if (kind === 'original') {
      const result = await trackedWechatFileSend(deps.sendFile || sendFile)({
        baseUrl: state.credentials.baseUrl,
        botToken: state.credentials.botToken,
        to: plan.to,
        filePath: absPath,
        fileName: file.fileName,
        contextToken: source.contextToken,
        clientId: `lh_file_${operationId}`
      });
      const accepted = saveWechatDeliveryPlan({
        ...registered,
        state: 'accepted',
        acceptedAt: new Date().toISOString(),
        receipt: { channel: 'ilink', messageId: result.messageId }
      });
      return {
        ok: true,
        state: 'accepted',
        planId,
        operationId,
        receipt: accepted.receipt,
        message: `原件 ${file.fileName} 已由微信通道受理（不代表对方已阅读）`
      };
    }
    const textClientId = `lh_text_${operationId}`;
    await trackedWechatSend(deps.sendText || sendText)({
      baseUrl: state.credentials.baseUrl,
      botToken: state.credentials.botToken,
      to: plan.to,
      text: plan.content,
      contextToken: source.contextToken,
      maxLength: SUMMARY_MAX_LENGTH,
      clientId: textClientId
    });
    const accepted = saveWechatDeliveryPlan({
      ...registered,
      state: 'accepted',
      acceptedAt: new Date().toISOString(),
      // 文本通道不返回独立消息号时记录本次幂等 clientId 作为通道回执凭据。
      receipt: { channel: 'ilink', messageId: textClientId }
    });
    return {
      ok: true,
      state: 'accepted',
      planId,
      operationId,
      receipt: accepted.receipt,
      message: '摘要已由微信通道受理（不代表对方已阅读）'
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const outcome = classifyDeliveryError(err);
    saveWechatDeliveryPlan({ ...registered, state: outcome, error: message });
    return outcome === 'rejected'
      ? {
          ok: false,
          state: 'rejected',
          planId,
          operationId,
          code: 'CHANNEL_REJECTED',
          message: `通道明确拒绝，未发出：${message}`
        }
      : {
          ok: false,
          state: 'unknown',
          planId,
          operationId,
          code: 'RESULT_UNKNOWN',
          message: `发送结果未知，已停止自动重发：${message}`
        };
  }
}

/** 按操作号只核对回执，不触发任何发送。 */
export function getWechatDeliveryByOperationId(operationId: string): WechatDeliveryPlan | null {
  return findWechatDeliveryPlanByOperationId(operationId.trim()) || null;
}

/**
 * 受权的原操作号查询：换绑、来源不明、错对象、文件变化或台账异常时不返回回发正文。
 */
export function getAuthorizedWechatDeliveryByOperationId(operationId: string):
  | { ok: true; plan: WechatDeliveryPlan }
  | { ok: false; code: string; message: string } {
  const normalized = operationId.trim();
  if (!normalized) return { ok: false, code: 'OPERATION_REQUIRED', message: '缺少回发操作号' };
  let plan: WechatDeliveryPlan | null;
  try {
    plan = getWechatDeliveryByOperationId(normalized);
  } catch (error) {
    return { ok: false, code: 'DELIVERY_LEDGER_UNREADABLE', message: error instanceof Error ? error.message : '微信回发台账不可读' };
  }
  if (!plan) return { ok: false, code: 'NOT_FOUND', message: '没有这个操作号的回发记录' };
  let resolved: { file: WechatDownloadedFile; absPath: string };
  try {
    resolved = resolveWechatFile(plan.fileId);
  } catch (error) {
    return { ok: false, code: 'FILE_NOT_FOUND', message: error instanceof Error ? error.message : String(error) };
  }
  const { file, absPath } = resolved;
  const state = readState();
  const source = verifyDeliverySource(file, state);
  if (!source.ok) return { ok: false, code: source.code, message: source.message };
  if (
    plan.to !== source.to ||
    plan.sourceConversation.fromUserId !== source.to ||
    plan.sourceConversation.messageId !== source.messageId ||
    plan.sourceConversation.bindingEpoch !== source.bindingEpoch
  ) {
    return { ok: false, code: 'SOURCE_CHANGED', message: '原回发计划与当前可核实来源不一致，已停止核对' };
  }
  try {
    if (currentFileDigest(absPath).toLowerCase() !== plan.fileSha256.toLowerCase()) {
      return { ok: false, code: 'FILE_CHANGED', message: '文件内容与原回发计划不一致，已停止核对' };
    }
  } catch (error) {
    return { ok: false, code: 'FILE_UNREADABLE', message: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true, plan };
}

/** 只允许读取微信私有暂存区内的绝对路径。 */
function resolveWechatFileByPath(filePath: string): { absPath: string; fileName: string; size: number } {
  const absPath = resolvePrivateWechatOriginal(filePath);
  const stat = fs.statSync(absPath);
  return { absPath, fileName: path.basename(absPath), size: stat.size };
}

function rememberSavedPath(filePath: string, savedCaseId: string | undefined, savedPath: string): void {
  const state = readState();
  const target = path.resolve(filePath);
  state.downloadedFiles = state.downloadedFiles.map((item) => {
    const current = path.resolve(item.filePath);
    if (current === target) return { ...item, savedCaseId, savedPath };
    try {
      return fs.realpathSync(current) === target ? { ...item, savedCaseId, savedPath } : item;
    } catch { return item; }
  });
  writeState(state);
}

/** 把法院短信 PDF 复制到指定案件的具体目录并登记，源文件保留。 */
export async function archiveWechatFileToCaseFolder(input: {
  filePath: string;
  caseId: string;
  folderPath: string;
  fileName?: string;
}): Promise<SaveWechatFileResult> {
  const file = resolveWechatFileByPath(input.filePath);
  const row = getCaseRow(input.caseId);
  if (!row) throw new Error('案件不存在');
  assertValidTargetFolder(input.caseId, input.folderPath);
  const duplicate = findDuplicateDocumentOnDisk(input.caseId, row.rootPath, computeSha256(fs.readFileSync(file.absPath)));
  if (duplicate) {
    rememberSavedPath(file.absPath, input.caseId, duplicate.relPath);
    return { caseId: input.caseId, relPath: duplicate.relPath, docId: duplicate.id };
  }
  const dirAbs = resolveSafeCasePath(row.rootPath, input.folderPath);
  inspectSafeCasePath(row.rootPath, input.folderPath, 'directory', 'allow');
  fs.mkdirSync(dirAbs, { recursive: true });
  const { absPath: target, fileName: savedName } = getUniqueFilePath(dirAbs, path.basename(input.fileName || file.fileName));
  fs.copyFileSync(file.absPath, target, fs.constants.COPYFILE_EXCL);
  const relPath = path.posix.join(input.folderPath.replace(/\\/g, '/'), savedName);

  let docId: string | undefined;
  let warning: string | undefined;
  try {
    const { document } = await registerCaseFile(input.caseId, relPath, { previewOnly: true });
    docId = document.id;
  } catch (err) {
    warning = `文件已放入案件目录，但解析未完成：${err instanceof Error ? err.message : String(err)}`;
  }
  rememberSavedPath(file.absPath, input.caseId, relPath);
  return { caseId: input.caseId, relPath, docId, warning };
}

/** 把法院短信 PDF 复制到设置中的「暂未归档」目录，源文件保留。 */
export function stageWechatFileToUnarchived(input: {
  filePath: string;
}): { absPath: string; relPath: string } {
  const file = resolveWechatFileByPath(input.filePath);
  const root = getUnarchivedFolderPath();
  const today = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const dateFolder = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const dir = path.join(root, dateFolder);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { absPath: target, fileName: savedName } = getUniqueFilePath(dir, file.fileName);
  fs.copyFileSync(file.absPath, target, fs.constants.COPYFILE_EXCL);
  rememberSavedPath(file.absPath, undefined, target);
  return { absPath: target, relPath: path.posix.join('暂未归档', dateFolder, savedName) };
}

/** 把已确认保留的文件复制进指定案件的收件箱并登记台账，源文件保留。 */
export async function saveWechatFileToCase(
  id: string,
  caseId: string
): Promise<SaveWechatFileResult> {
  const { file, absPath } = resolveWechatFile(id);
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  assertValidTargetFolder(caseId, INBOX_FOLDER_PATH);
  const inboxAbs = resolveSafeCasePath(row.rootPath, INBOX_FOLDER_PATH);
  fs.mkdirSync(inboxAbs, { recursive: true });
  const { absPath: target, fileName: savedName } = getUniqueFilePath(inboxAbs, file.fileName);
  fs.copyFileSync(absPath, target, fs.constants.COPYFILE_EXCL);
  const relPath = path.posix.join(INBOX_FOLDER_PATH, savedName);

  let docId: string | undefined;
  let warning: string | undefined;
  try {
    const { document } = await registerCaseFile(caseId, relPath, { previewOnly: true });
    docId = document.id;
  } catch (err) {
    // 文件已复制进收件箱并登记（parseStatus 为 failed），不把另存判为失败。
    warning = `文件已放入收件箱，但解析未完成：${err instanceof Error ? err.message : String(err)}`;
  }

  const state = readState();
  state.downloadedFiles = state.downloadedFiles.map((item) =>
    item.id === id ? { ...item, savedCaseId: caseId, savedPath: relPath } : item
  );
  writeState(state);
  return { caseId, relPath, docId, warning };
}
