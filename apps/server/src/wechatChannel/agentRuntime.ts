import crypto from 'node:crypto';
import path from 'node:path';
import { runtimeConfig, WORKSPACE_ROOT } from '../config.js';
import {
  runWechatAgentTurn,
  type AgentStreamCallbacks,
  type AgentTurnResult
} from '../dshBridge.js';
import type { WechatCommandOptions } from './commandAdapter.js';
import { formatPendingCourtContextForAgent } from './courtArchive.js';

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

export function buildWechatAgentPrompt(rawText: string, pendingCourtContext?: string | null): string {
  const bashArg = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;
  const caseEvidenceCommand = [process.execPath, path.join(WORKSPACE_ROOT, 'scripts', 'wechat-case-evidence.mjs'),
    '--root', runtimeConfig.caseStorageRoot].map(bashArg).join(' ');
  const sections = [
    '你是律师工作台的微信主 Agent。请直接理解用户意图，充分利用 dsh 原生工具、专用 skill、持久会话和全电脑工作区完成任务。',
    '用户已明确授权你在这台电脑上使用完整工程能力。需要读取、编写、运行或调用什么，就通过 dsh 原生能力直接完成，不要先另写一套规则系统。',
    '涉及法院短信或法院文书时，优先使用 court-sms 与 wechat-court-document 专用技能。回复微信时使用简洁中文，并如实说明真实执行结果。',
    '只读查询案卷里的单一字段时，先用 wechat-case-evidence 技能。一次定位并核对材料；无充分依据时反馈已查范围，避免扩大成全盘检索。',
    `【案卷字段核查命令】${caseEvidenceCommand} --subject <姓名或案号> --term <所查字段>`
  ];
  if (pendingCourtContext) {
    sections.push(pendingCourtContext);
  }
  sections.push(`【当前微信用户消息】\n${rawText}`);
  return sections.join('\n\n');
}

export async function runWechatAgent(options: WechatAgentRunOptions): Promise<AgentTurnResult> {
  const { context } = options;
  const pendingCourtContext = formatPendingCourtContextForAgent(context.fromUserId);
  return runWechatAgentTurn({
    senderKey: wechatSenderKey(context.fromUserId),
    userMessage: buildWechatAgentPrompt(context.rawText, pendingCourtContext),
    callbacks: options.callbacks || {},
    taskId: options.taskId,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    idleTimeoutMs: options.idleTimeoutMs,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    dshStartupSettleMs: options.dshStartupSettleMs
  });
}
