/**
 * 微信回发计划与回执的本机私有台账（0600，不进任何同步目录）。
 *
 * 一次意图一个操作号：计划在预览时固定收件人、来源会话、文件指纹与实际内容；
 * 执行前先登记 operationId，再调用通道，成功后写通道回执。回包丢失或结果不明
 * 时状态停在 unknown，重启后按原操作号只核对、不重发。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { WechatDeliveryPlan } from '@litigation/shared';
import { wechatDataRoot } from './store.js';
import { assertSafeLocalSqliteRoot } from '../nutstoreGuard.js';

const MAX_PLANS = 50;

interface DeliveryLedger {
  plans: Record<string, WechatDeliveryPlan>;
}

function ledgerFile(): string {
  return path.join(wechatDataRoot(), 'wechat-deliveries.json');
}

function readLedger(): DeliveryLedger {
  let text: string;
  try {
    text = fs.readFileSync(ledgerFile(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { plans: {} };
    // 台账读取异常必须 fail-closed，不能退化为空记录绕过未知结果检查。
    throw new Error('微信回发台账读取失败，已停止回发；请检查本机私有存储权限');
  }
  const raw = JSON.parse(text) as { plans?: unknown };
  const plans: Record<string, WechatDeliveryPlan> = {};
  if (raw.plans && typeof raw.plans === 'object' && !Array.isArray(raw.plans)) {
    for (const [planId, plan] of Object.entries(raw.plans as Record<string, WechatDeliveryPlan>)) {
      if (plan && typeof plan === 'object' && typeof plan.planId === 'string') plans[planId] = plan;
    }
  }
  return { plans };
}

function writeLedger(ledger: DeliveryLedger): void {
  const root = wechatDataRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  let realRoot = root;
  try { realRoot = fs.realpathSync(root); } catch { /* use resolved */ }
  assertSafeLocalSqliteRoot(realRoot);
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
