/**
 * 微信回发计划与回执的本机私有台账（0600，不进任何同步目录）。
 *
 * 一次意图一个操作号：计划在预览时固定收件人、来源会话、文件指纹与实际内容；
 * 执行前先登记 operationId，再调用通道，成功后写通道回执。回包丢失或结果不明
 * 时状态停在 unknown，重启后按原操作号只核对、不重发。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { WechatCourtDeliveryState, WechatCourtDeliverySummary, WechatDeliveryPlan } from '@litigation/shared';
import { assertSafeWechatDataRoot, wechatDataRoot } from './store.js';

const MAX_PLANS = 50;
const MAX_COURT_RECORDS = 200;

export interface WechatCourtDeliveryRecord extends WechatCourtDeliverySummary {
  fileSha256: string;
  fromUserId: string;
  sourceMessageId: string;
  bindingEpoch: number;
  attemptCount?: number;
  lastAttemptAt?: string;
}

interface DeliveryLedger {
  plans: Record<string, WechatDeliveryPlan>;
  courtDeliveries: Record<string, WechatCourtDeliveryRecord>;
}

function ledgerFile(): string {
  return path.join(wechatDataRoot(), 'wechat-deliveries.json');
}

const VALID_STATES = new Set(['previewed', 'registered', 'accepted', 'rejected', 'unknown']);
const VALID_COURT_STATES = new Set<WechatCourtDeliveryState>(['registered', 'accepted', 'unknown', 'rejected', 'blocked']);

function readLedger(): DeliveryLedger {
  let text: string;
  try {
    text = fs.readFileSync(ledgerFile(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { plans: {}, courtDeliveries: {} };
    // 台账读取异常必须 fail-closed，不能退化为空记录绕过未知结果检查。
    throw new Error('微信回发台账读取失败，已停止回发；请检查本机私有存储权限');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('微信回发台账内容损坏，已停止回发；请先人工核对本机台账');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('微信回发台账结构异常，已停止回发；请先人工核对本机台账');
  }
  const candidate = raw as { plans?: unknown; courtDeliveries?: unknown };
  if (!candidate.plans || typeof candidate.plans !== 'object' || Array.isArray(candidate.plans)) {
    throw new Error('微信回发台账缺少计划清单，已停止回发；请先人工核对本机台账');
  }
  if (candidate.courtDeliveries !== undefined && (
    !candidate.courtDeliveries || typeof candidate.courtDeliveries !== 'object' || Array.isArray(candidate.courtDeliveries)
  )) {
    throw new Error('微信回发台账法院自动发送清单结构异常，已停止回发；请先人工核对本机台账');
  }
  const plans: Record<string, WechatDeliveryPlan> = {};
  for (const [planId, value] of Object.entries(candidate.plans as Record<string, unknown>)) {
    const plan = value as Partial<WechatDeliveryPlan> | null;
    if (
      !plan ||
      typeof plan !== 'object' ||
      Array.isArray(plan) ||
      typeof plan.planId !== 'string' ||
      plan.planId !== planId ||
      typeof plan.fileId !== 'string' ||
      (plan.kind !== 'original' && plan.kind !== 'summary') ||
      typeof plan.fileSha256 !== 'string' ||
      typeof plan.content !== 'string' ||
      typeof plan.contentDigest !== 'string' ||
      typeof plan.expiresAt !== 'string' ||
      !VALID_STATES.has(String(plan.state))
    ) {
      throw new Error('微信回发台账记录结构异常，已停止回发；请先人工核对本机台账');
    }
    plans[planId] = plan as WechatDeliveryPlan;
  }
  const courtDeliveries: Record<string, WechatCourtDeliveryRecord> = {};
  for (const [intentId, value] of Object.entries((candidate.courtDeliveries || {}) as Record<string, unknown>)) {
    const record = value as Partial<WechatCourtDeliveryRecord> | null;
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      record.intentId !== intentId ||
      typeof record.fileName !== 'string' ||
      typeof record.fileSha256 !== 'string' ||
      typeof record.fromUserId !== 'string' ||
      typeof record.sourceMessageId !== 'string' ||
      typeof record.bindingEpoch !== 'number' ||
      !VALID_COURT_STATES.has(record.state as WechatCourtDeliveryState) ||
      typeof record.updatedAt !== 'string'
    ) {
      throw new Error('微信回发台账法院自动发送记录结构异常，已停止回发；请先人工核对本机台账');
    }
    courtDeliveries[intentId] = record as WechatCourtDeliveryRecord;
  }
  return { plans, courtDeliveries };
}

function writeLedger(ledger: DeliveryLedger): void {
  const root = wechatDataRoot();
  assertSafeWechatDataRoot(root);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const target = ledgerFile();
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // 某些文件系统不支持 chmod，忽略
  }
}

export function getWechatDeliveryPlan(planId: string): WechatDeliveryPlan | undefined {
  return readLedger().plans[planId];
}

export function findWechatDeliveryPlanByOperationId(operationId: string): WechatDeliveryPlan | undefined {
  return Object.values(readLedger().plans).find((plan) => plan.operationId === operationId);
}

export function saveWechatDeliveryPlan(plan: WechatDeliveryPlan): WechatDeliveryPlan {
  const ledger = readLedger();
  ledger.plans[plan.planId] = plan;
  const ordered = Object.values(ledger.plans).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (ordered.length > MAX_PLANS) {
    // 只淘汰已终态且最早的记录；未决（registered/unknown）一律保留。
    const droppable = ordered.filter((item) => item.state === 'accepted' || item.state === 'rejected');
    const overflow = ordered.length - MAX_PLANS;
    for (const item of droppable.slice(0, overflow)) delete ledger.plans[item.planId];
  }
  writeLedger(ledger);
  return plan;
}

export function listWechatDeliveryPlans(): WechatDeliveryPlan[] {
  return Object.values(readLedger().plans).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getWechatCourtDelivery(intentId: string): WechatCourtDeliveryRecord | undefined {
  return readLedger().courtDeliveries[intentId];
}

export function listWechatCourtDeliveries(): WechatCourtDeliveryRecord[] {
  return Object.values(readLedger().courtDeliveries).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function findWechatCourtDeliveryByFileId(fileId: string): WechatCourtDeliveryRecord | undefined {
  return Object.values(readLedger().courtDeliveries)
    .filter((record) => record.fileId === fileId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

export function saveWechatCourtDelivery(record: WechatCourtDeliveryRecord): WechatCourtDeliveryRecord {
  const ledger = readLedger();
  ledger.courtDeliveries[record.intentId] = record;
  const ordered = Object.values(ledger.courtDeliveries).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  if (ordered.length > MAX_COURT_RECORDS) {
    const droppable = ordered.filter((item) => item.state === 'accepted' || item.state === 'rejected' || item.state === 'blocked');
    const overflow = ordered.length - MAX_COURT_RECORDS;
    for (const item of droppable.slice(0, overflow)) delete ledger.courtDeliveries[item.intentId];
  }
  writeLedger(ledger);
  return record;
}
