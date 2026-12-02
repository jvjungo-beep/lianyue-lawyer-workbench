import crypto from 'node:crypto';
import type OpenAI from 'openai';
import { listCases, getCaseRow } from '../db.js';
import { routeCaseCommand } from '../commandRouter.js';
import { extractDeliveryLink } from '../smsDelivery.js';
import {
  createTaskRun,
  finishTaskRun,
  getDashboardData,
  listDeadlines,
  listTasks
} from '../workflowService.js';
import { getTeamTodoOverview } from '../teamTodoService.js';
import { searchOnDiskDetailed } from './diskSearch.js';
import {
  handleCourtDelivery,
  handleWechatCommand,
  type CommandResult,
  type ConfirmedFile,
  type WechatCommandOptions
} from './commandAdapter.js';
import {
  handleTeamTodoCommand,
  type TeamTodoGateway,
  type TeamTodoIntent,
  type WechatMessageContext,
  type WechatSenderContext
} from './teamTodoIntent.js';
import {
  readState,
  writeState,
  type PendingArchive,
  type WechatChannelState
} from './store.js';

export interface WechatAgentContext {
  rawText: string;
  fromUserId: string;
  operationId: string;
  confirmArchive: boolean;
  sender?: WechatSenderContext;
  message?: WechatMessageContext;
  teamTodoGateway?: TeamTodoGateway;
  courtDownloader?: WechatCommandOptions['courtDownloader'];
  downloader?: WechatCommandOptions['downloader'];
  cases?: Array<{ id: string; name: string; caseNumber?: string; excluded?: boolean }>;
}

export interface WechatAgentToolResult {
  ok: boolean;
  [key: string]: unknown;
}

interface AgentTokenEntry {
  context: WechatAgentContext;
  expiresAt: number;
}

const agentTokens = new Map<string, AgentTokenEntry>();
const AGENT_TOKEN_TTL_MS = 20 * 60_000;
const MAX_AGENT_OPERATIONS = 200;

export function createWechatAgentToken(context: WechatAgentContext): string {
  const token = crypto.randomUUID();
  agentTokens.set(token, { context, expiresAt: Date.now() + AGENT_TOKEN_TTL_MS });
  return token;
}

export function releaseWechatAgentToken(token: string): void {
  agentTokens.delete(token);
}

export function getWechatAgentContext(token: string): WechatAgentContext {
  const entry = agentTokens.get(token);
  if (!entry || entry.expiresAt < Date.now()) {
    agentTokens.delete(token);
    throw new Error('微信 dsh 工具上下文不存在或已过期');
  }
  return entry.context;
}

export const WECHAT_AGENT_TOOL_DEFINITIONS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'search_case_materials',
      description: '跨案件只读检索案卷磁盘材料，返回案件名、相对路径和正文片段。用于回答案卷事实，不用于凭空猜测。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          terms: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10, description: '由你根据用户问题选择的检索词' }
        },
        required: ['terms']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_today_overview',
      description: '读取今日待办、逾期节点、在办案件与近期节点概览',
      parameters: { type: 'object', additionalProperties: false, properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_cases',
      description: '按案件名、案号或 ID 搜索案件，返回后续工具可使用的 caseId',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { query: { type: 'string', description: '可选搜索词；为空时返回最近案件' } }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_case_deadlines',
      description: '读取指定 caseId 的未完成案件节点；必须先通过 search_cases 唯一定位案件',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { caseId: { type: 'string' } }, required: ['caseId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_tasks',
      description: '读取最近后台任务状态',
      parameters: { type: 'object', additionalProperties: false, properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_team_todo_overview',
      description: '读取真实团队待办成员、当前待办与历史，不得用案卷问答代替',
      parameters: { type: 'object', additionalProperties: false, properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'download_court_delivery',
      description: '用户明确要求下载法院送达文书时，通过全国法院专用 API 下载并暂存真实 PDF；返回 fileId，绝不下载平台 HTML 充当文书',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { url: { type: 'string', description: '短信中的完整 zxfw 链接' } }, required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'download_file',
      description: '用户明确要求下载或归档普通文件链接时，下载到微信私有暂存区；解释链接或不要下载时禁止调用',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { url: { type: 'string', description: '完整 http/https 文件链接' } }, required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_team_todo',
      description: '用户明确要求新建团队待办或派活时创建并读回；查询待办应改用 get_team_todo_overview',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          content: { type: 'string', description: '用户原话中的待办正文，不得增加事实' },
          assigneeName: { type: 'string', description: '用户明确指定的负责人姓名，未指定则省略' },
          dueAt: { type: 'string', description: '用户明确给出的 YYYY-MM-DD 或 ISO 日期时间，不换算相对日期' },
          caseName: { type: 'string', description: '用户明确提到的案件名或案号，仅在原文存在时提供' }
        },
        required: ['content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_case_task',
      description: '将用户明确要求的案件起草/分析工作受理为待工作台确认任务；只创建 waiting_approval，不直接生成成果',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          caseId: { type: 'string', description: 'search_cases 唯一定位的案件 ID' },
          instruction: { type: 'string', description: '用户要求办理的具体内容' },
          title: { type: 'string', description: '可选任务标题' },
          skillId: { type: 'string', description: '可选已存在技能 ID，不确定时省略' }
        },
        required: ['caseId', 'instruction']
      }
    }
  }
];

const TOOL_NAMES = new Set(WECHAT_AGENT_TOOL_DEFINITIONS.map((tool) => tool.function.name));
const IDEMPOTENT_TOOLS = new Set(['download_court_delivery', 'download_file', 'create_team_todo', 'create_case_task']);

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('工具参数必须是对象');
  return value as Record<string, unknown>;
}

function assertKeys(args: Record<string, unknown>, allowed: string[]): void {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) throw new Error(`工具参数含未允许字段 ${key}`);
  }
}

function requiredText(args: Record<string, unknown>, key: string, maxLength = 4000): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} 不能为空`);
  const text = value.trim();
  if (Array.from(text).length > maxLength) throw new Error(`${key} 超过长度上限`);
  return text;
}

function optionalText(args: Record<string, unknown>, key: string, maxLength = 512): string | undefined {
  if (args[key] === undefined) return undefined;
  return requiredText(args, key, maxLength);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function operationHash(toolName: string, args: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(stableJson(args)).digest('hex');
}

function ensureFileId(state: WechatChannelState, pending: PendingArchive): PendingArchive {
  const existing = Object.entries(state.agentFiles).find(([, file]) => file.filePath === pending.filePath)?.[0];
  const fileId = existing || pending.fileId || crypto.randomUUID();
  return { ...pending, fileId };
}

function appendDownloadedFile(state: WechatChannelState, file: ConfirmedFile, fromUserId: string): void {
  const withId = ensureFileId(state, {
    fileId: file.fileId,
    fileName: file.fileName,
    filePath: file.filePath,
    url: file.url,
    size: file.size,
    summary: file.summary,
    documentAnalysis: file.documentAnalysis
  });
  const fileId = withId.fileId!;
  state.agentFiles[fileId] = withId;
  state.downloadedFiles = [
    ...state.downloadedFiles,
    {
      id: crypto.randomUUID().slice(0, 8),
      fileId,
      fileName: withId.fileName,
      filePath: withId.filePath,
      size: withId.size || file.size,
      downloadedAt: new Date().toISOString(),
      sourceUrl: withId.url,
      fromUserId,
      summary: withId.summary,
      documentAnalysis: withId.documentAnalysis
    }
  ].slice(-20);
}

function applyCommandResult(result: CommandResult, context: WechatAgentContext): CommandResult {
  const state = readState();
  if (result.pendingArchive) {
    const pending = ensureFileId(state, result.pendingArchive);
    state.pendingArchiveBatches = Object.fromEntries(Object.entries(state.pendingArchiveBatches).filter(([owner]) => owner !== context.fromUserId));
    state.pendingArchives = Object.fromEntries([
      ...Object.entries(state.pendingArchives).filter(([owner]) => owner !== context.fromUserId),
      [context.fromUserId, pending]
    ]);
    state.agentFiles[pending.fileId!] = pending;
    result.pendingArchive = pending;
  }
  if (result.pendingArchiveBatch?.length) {
    const batch = result.pendingArchiveBatch.map((pending) => ensureFileId(state, pending));
    state.pendingArchives = Object.fromEntries(Object.entries(state.pendingArchives).filter(([owner]) => owner !== context.fromUserId));
    state.pendingArchiveBatches = Object.fromEntries([
      ...Object.entries(state.pendingArchiveBatches).filter(([owner]) => owner !== context.fromUserId),
      [context.fromUserId, batch]
    ]);
    for (const pending of batch) state.agentFiles[pending.fileId!] = pending;
    result.pendingArchiveBatch = batch;
  }
  if (result.downloadedFile) {
    result.downloadedFile = { ...result.downloadedFile, fileId: result.downloadedFile.fileId || crypto.randomUUID() };
    appendDownloadedFile(state, result.downloadedFile, context.fromUserId);
  }
  for (const file of result.downloadedFiles || []) {
    appendDownloadedFile(state, { ...file, fileId: file.fileId || crypto.randomUUID() }, context.fromUserId);
  }
  writeState(state);
  return result;
}

function fileMetadata(file: PendingArchive): Record<string, unknown> {
  return {
    fileId: file.fileId,
    fileName: file.fileName,
    size: file.size,
    url: file.url,
    summary: file.summary,
    documentAnalysis: file.documentAnalysis
  };
}

function commandMetadata(result: CommandResult): Record<string, unknown> {
  return {
    text: result.text,
    taskId: result.taskId,
    caseId: result.caseId,
    todoId: result.todoId,
    pendingArchive: result.pendingArchive ? fileMetadata(result.pendingArchive) : undefined,
    pendingArchiveBatch: result.pendingArchiveBatch?.map(fileMetadata),
    downloadedFile: result.downloadedFile ? fileMetadata(result.downloadedFile as PendingArchive) : undefined,
    downloadedFiles: result.downloadedFiles?.map((file) => fileMetadata(file as PendingArchive))
  };
}

function hasDownload(result: CommandResult): boolean {
  return Boolean(result.pendingArchive || result.pendingArchiveBatch?.length || result.downloadedFile || result.downloadedFiles?.length);
}

async function executeTool(
  toolName: string,
  rawArgs: unknown,
  context: WechatAgentContext
): Promise<WechatAgentToolResult> {
  if (!TOOL_NAMES.has(toolName)) throw new Error(`未知微信工具 ${toolName}`);
  const args = assertObject(rawArgs);
  if (toolName === 'search_case_materials') {
    assertKeys(args, ['terms']);
    if (!Array.isArray(args.terms) || !args.terms.length || args.terms.length > 10) throw new Error('terms 必须包含 1～10 个检索词');
    const terms = args.terms.map((term) => {
      if (typeof term !== 'string' || !term.trim() || term.trim().length > 100) throw new Error('检索词格式无效');
      return term.trim();
    });
    try {
      const result = await searchOnDiskDetailed(terms);
      return { ok: !result.degraded, hits: result.hits, degraded: result.degraded };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), degraded: true };
    }
  }
  if (toolName === 'get_today_overview') {
    assertKeys(args, []);
    const data = getDashboardData();
    return {
      ok: true,
      today: data.today,
      totalCases: data.totalCases,
      pendingDocuments: data.pendingDocuments,
      overdueDeadlines: data.overdueDeadlines,
      upcomingDeadlines: data.upcomingDeadlines.slice(0, 8)
    };
  }
  if (toolName === 'search_cases') {
    assertKeys(args, ['query']);
    const query = optionalText(args, 'query', 300)?.toLowerCase() || '';
    const available = (context.cases || listCases()).filter((item) => !item.excluded);
    const matched = query
      ? available.filter((item) => `${item.name} ${item.caseNumber || ''} ${item.id}`.toLowerCase().includes(query))
      : available;
    return { ok: true, cases: matched.slice(0, 8).map((item) => ({ id: item.id, name: item.name, caseNumber: item.caseNumber })) };
  }
  if (toolName === 'list_case_deadlines') {
    assertKeys(args, ['caseId']);
    const caseId = requiredText(args, 'caseId', 256);
    if (!getCaseRow(caseId)) throw new Error('案件不存在或不属于当前台账');
    return { ok: true, deadlines: listDeadlines(caseId).filter((item) => !item.completedAt).slice(0, 20) };
  }
  if (toolName === 'list_tasks') {
    assertKeys(args, []);
    return { ok: true, tasks: listTasks().slice(0, 8) };
  }
  if (toolName === 'get_team_todo_overview') {
    assertKeys(args, []);
    const overview = await getTeamTodoOverview();
    return {
      ok: true,
      members: overview.members,
      activeItems: overview.activeItems.slice(0, 30),
      historyItems: overview.historyItems.slice(0, 10),
      issues: overview.issues
    };
  }
  if (toolName === 'download_court_delivery') {
    assertKeys(args, ['url']);
    const url = requiredText(args, 'url', 4000);
    const link = extractDeliveryLink(url);
    if (!link || link.kind !== 'zxfw') throw new Error('不是可自动下载的全国法院统一送达链接');
    const result = await handleCourtDelivery(link, {
      confirmArchive: context.confirmArchive,
      courtDownloader: context.courtDownloader
    });
    if (!hasDownload(result)) return { ok: false, error: result.text };
    return { ok: true, result: commandMetadata(applyCommandResult(result, context)) };
  }
  if (toolName === 'download_file') {
    assertKeys(args, ['url']);
    const url = requiredText(args, 'url', 4000);
    const result = await handleWechatCommand(`/归档 ${url}`, {
      confirmArchive: context.confirmArchive,
      downloader: context.downloader,
      teamTodoGateway: context.teamTodoGateway
    });
    if (!hasDownload(result)) return { ok: false, error: result.text };
    return { ok: true, result: commandMetadata(applyCommandResult(result, context)) };
  }
  if (toolName === 'create_team_todo') {
    assertKeys(args, ['content', 'assigneeName', 'dueAt', 'caseName']);
    const intent: TeamTodoIntent = {
      kind: 'team_todo',
      content: requiredText(args, 'content'),
      assigneeName: optionalText(args, 'assigneeName', 100),
      dueAt: optionalText(args, 'dueAt', 64),
      caseName: optionalText(args, 'caseName', 300)
    };
    const result = await handleTeamTodoCommand(context.rawText, {
      preclassifiedIntent: intent,
      sender: context.sender || { fromUserId: context.fromUserId },
      message: context.message,
      gateway: context.teamTodoGateway,
      loadCases: () => (context.cases || listCases()).map((item) => ({
        id: item.id,
        name: item.name,
        caseNumber: item.caseNumber,
        excluded: item.excluded
      }))
    });
    if (!result.todoId) return { ok: false, error: result.text || '团队待办未创建' };
    return { ok: true, todoId: result.todoId, caseId: result.caseId, text: result.text };
  }
  if (toolName === 'create_case_task') {
    assertKeys(args, ['caseId', 'instruction', 'title', 'skillId']);
    const caseId = requiredText(args, 'caseId', 256);
    const instruction = requiredText(args, 'instruction');
    if (!getCaseRow(caseId)) throw new Error('案件不存在或不属于当前台账');
    const route = routeCaseCommand(instruction);
    const skillId = optionalText(args, 'skillId', 200) || route.skillId;
    const title = optionalText(args, 'title', 200) || `微信远程：${instruction.slice(0, 40)}`;
    const task = createTaskRun({ caseId, title, skillId, inputSummary: instruction });
    finishTaskRun(task.id, 'waiting_approval', { outputSummary: '微信 dsh 受理，待工作台确认执行' });
    return { ok: true, taskId: task.id, caseId, status: 'waiting_approval', reason: route.reason };
  }
  throw new Error(`未实现的微信工具 ${toolName}`);
}

export async function executeWechatAgentTool(
  toolName: string,
  args: unknown,
  context: WechatAgentContext
): Promise<WechatAgentToolResult> {
  const normalizedArgs = assertObject(args);
  if (IDEMPOTENT_TOOLS.has(toolName)) {
    const argsHash = operationHash(toolName, normalizedArgs);
    const operationKey = `${context.operationId}:${toolName}:${argsHash}`;
    const existing = readState().agentOperations[operationKey];
    if (existing) return existing.result as WechatAgentToolResult;
    // 与持久化重放保持完全一致的 JSON 形状，去掉首次结果中的 undefined 字段。
    const result = JSON.parse(JSON.stringify(await executeTool(toolName, normalizedArgs, context))) as WechatAgentToolResult;
    const state = readState();
    state.agentOperations[operationKey] = {
      toolName,
      argsHash,
      result,
      createdAt: new Date().toISOString()
    };
    const keys = Object.keys(state.agentOperations);
    if (keys.length > MAX_AGENT_OPERATIONS) {
      for (const key of keys.slice(0, keys.length - MAX_AGENT_OPERATIONS)) delete state.agentOperations[key];
    }
    writeState(state);
    return result;
  }
  return executeTool(toolName, normalizedArgs, context);
}

export async function executeWechatAgentToolWithToken(
  token: string,
  toolName: string,
  args: unknown
): Promise<WechatAgentToolResult> {
  return executeWechatAgentTool(toolName, args, getWechatAgentContext(token));
}
