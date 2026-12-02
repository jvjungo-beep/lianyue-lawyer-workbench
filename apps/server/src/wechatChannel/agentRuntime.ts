import crypto from 'node:crypto';
import {
  runWechatAgentTurn,
  type AgentStreamCallbacks,
  type AgentTurnResult
} from '../dshBridge.js';
import type { WechatCommandOptions } from './commandAdapter.js';

export interface WechatAgentContext {
  rawText: string;
  fromUserId: string;
  operationId: string;
  confirmArchive: boolean;
}

export interface WechatAgentRunOptions {
  context: WechatAgentContext;
  callbacks?: AgentStreamCallbacks;
  taskId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  dshStartupSettleMs?: number;
  /** 仅供旧业务契约测试读取注入项；生产 dsh 不使用。 */
  testOptions?: WechatCommandOptions;
}

export function wechatSenderKey(fromUserId: string): string {
  return `wechat-${crypto.createHash('sha256').update(fromUserId).digest('hex').slice(0, 24)}`;
}

export function buildWechatAgentPrompt(rawText: string): string {
  return [
    '你是律师工作台的微信主 Agent。请直接理解用户意图，充分利用 dsh 原生工具、专用 skill、持久会话和全电脑工作区完成任务。',
    '用户已明确授权你在这台电脑上使用完整工程能力。需要读取、编写、运行或调用什么，就通过 dsh 原生能力直接完成，不要先另写一套规则系统。',
    '涉及法院短信或法院文书时，优先使用 court-sms 与 wechat-court-document 专用技能。回复微信时使用简洁中文，并如实说明真实执行结果。',
    `【当前微信用户消息】\n${rawText}`
  ].join('\n\n');
}

export async function runWechatAgent(options: WechatAgentRunOptions): Promise<AgentTurnResult> {
  const { context } = options;
  return runWechatAgentTurn({
    senderKey: wechatSenderKey(context.fromUserId),
    userMessage: buildWechatAgentPrompt(context.rawText),
    callbacks: options.callbacks || {},
    taskId: options.taskId,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    idleTimeoutMs: options.idleTimeoutMs,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    dshStartupSettleMs: options.dshStartupSettleMs
  });
}
