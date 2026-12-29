import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { visibleMessages } from './modules/system/taskAccess.js';
import OpenAI from 'openai';
import { DeepSeekHarness, type HarnessNotification } from '@deepseek-ai/dsh-sdk-client';
import {
  DEEPSEEK_REASONING_EFFORTS,
  localDateString,
  QWEN_REASONING_EFFORTS,
  type CaseProfile,
  type ChatMessageChannel,
  type ChatMessageRecord,
  type QwenReasoningEffort
} from '@litigation/shared';
import { RETAINER_AGENT_TOOL_DESCRIPTION, RETAINER_AGENT_TOOL_NAME, RETAINER_AGENT_TOOL_PARAMETERS } from '@litigation/shared';
import { getEffectiveChatApiKey, runtimeConfig, WORKSPACE_ROOT } from './config.js';
import { listWorkLogsForAgentContext } from './modules/teamCollab/logQuery.js';
import { getDb } from './db.js';
import { listDeadlines } from './workflowService.js';
import {
  canUseDshRuntime,
  createModelClient,
  describeActualModel,
  DSH_LOCAL_KEY_ENV,
  getModelRequestDefaults,
  MODEL_TASK_TIMEOUT_MS,
  resolveChatModel,
  resolveDshRoutePlan,
  type DshRoutePlan
} from './modelProvider.js';
import {
  getCaseRow,
  getChatSessionRevision,
  getDocument,
  getDocumentPages,
  listDocuments,
  searchEvidence
} from './db.js';
import { updateCaseProfile } from './caseManager.js';
import { moveCaseDocumentSafely } from './caseFiles.js';
import { generateEvidenceListDocx } from './docxExporter.js';
import { generateAgentRetainerDocuments } from './retainerService.js';
import { getSkillWithBody } from './skillLoader.js';
import { syncLedgerFiles } from './ledgerService.js';
import {
  abortAgentRun,
  agentRunControlErrorFromSignal,
  AgentRunControlError,
  cancelAgentRunsForCase,
  closeAllAgentRuns,
  finishAgentRun,
  getAgentRun,
  getAgentRunControlError,
  heartbeatAgentRun,
  registerAgentRun,
  setAgentRunCleanup,
  throwIfAgentRunAborted
} from './agentRunRegistry.js';

export const DEFAULT_AGENT_TURN_TIMEOUT_MS = 30 * 60_000;
export const DEFAULT_AGENT_IDLE_TIMEOUT_MS = 30 * 60_000;
export const DEFAULT_AGENT_HEARTBEAT_INTERVAL_MS = 15_000;

export interface AgentRunHeartbeat {
  taskId?: string;
  caseId: string;
  message: string;
  elapsedMs: number;
  idleMs: number;
  timestamp: string;
}

export interface AgentStreamCallbacks {
  onStatus?: (msg: string) => void;
  onTool?: (tool: { name: string; status: string; summary?: string }) => void;
  /** 仅在服务端传递，不能把工具参数和完整回执混入 SSE。 */
  onToolResult?: (result: unknown) => void;
  onDelta?: (text: string) => void;
  onHeartbeat?: (heartbeat: AgentRunHeartbeat) => void;
}

export interface AgentPresentedFile {
  path: string;
  description?: string;
}

export interface AgentTurnResult {
  finalText: string;
  toolTrace: Array<{ name: string; status: string; summary?: string }>;
  /** 结构化工具回执（仅本进程内用于任务产物/审批关联，不直接下发客户端）。 */
  toolResults?: unknown[];
  engineUsed: 'dsh' | 'direct';
  modelLabel: string;
  presentedFiles?: AgentPresentedFile[];
  caseId?: string;
  todoId?: string;
  taskId?: string;
}

interface CachedHarnessEntry {
  harness: DeepSeekHarness;
  caseId: string;
  /** provider|model|baseUrl|contextWindow|reasoningEffort|key 的指纹，任一变化即重建内核子进程。 */
  routeKey: string;
}

const harnessPool = new Map<string, CachedHarnessEntry>();
const harnessClosePromises = new WeakMap<DeepSeekHarness, Promise<void>>();
const caseRuntimeTails = new Map<string, Promise<void>>();
const openedCaseSessions = new WeakMap<DeepSeekHarness, Set<string>>();

function hasOpenedCaseSession(harness: DeepSeekHarness, sessionId: string): boolean {
  return Boolean(openedCaseSessions.get(harness)?.has(sessionId));
}

function markOpenedCaseSession(harness: DeepSeekHarness, sessionId: string): void {
  let sessions = openedCaseSessions.get(harness);
  if (!sessions) {
    sessions = new Set<string>();
    openedCaseSessions.set(harness, sessions);
  }
  sessions.add(sessionId);
}

type DshHarnessFactory = (options: ConstructorParameters<typeof DeepSeekHarness>[0]) => DeepSeekHarness;
let dshHarnessFactory: DshHarnessFactory = (options) => new DeepSeekHarness(options);

/** Test seam only: production keeps the real SDK factory. */
export function __setDshHarnessFactoryForTests(factory?: DshHarnessFactory): void {
  dshHarnessFactory = factory || ((options) => new DeepSeekHarness(options));
}

export function __getDshHarnessPoolSizeForTests(): number {
  return harnessPool.size;
}

const HEARING_PREPARATION_TOOLS = new Set([
  'get_case_profile', 'list_case_tree', 'search_case_evidence', 'read_document_pages'
]);

/**
 * 解析 dsh 启动方式。
 *
 * Windows 上不能直接 spawn `node_modules/.bin/dsh`（无扩展名 shell 脚本）或 dsh.CMD
 * （Node 在不打开 shell 时拒绝执行 .cmd），因此优先用当前 node 可执行文件跑 dsh 包的 CLI 入口：
 * `process.execPath <pkg>/lib/bin.js`，在 macOS/Linux 上同样成立且不依赖 PATH。
 */
export function resolveDshLaunch(workspaceRoot: string = WORKSPACE_ROOT): { command: string; prefixArgs: string[] } {
  const cliCandidates = [
    path.join(workspaceRoot, 'apps/server/node_modules/@deepseek-ai/dsh/lib/bin.js'),
    path.join(workspaceRoot, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  ];
  for (const cli of cliCandidates) {
    if (fs.existsSync(cli)) return { command: process.execPath, prefixArgs: [cli] };
  }
  const binCandidates = [
    path.join(workspaceRoot, 'apps/server/node_modules/.bin/dsh'),
    path.join(workspaceRoot, 'node_modules/.bin/dsh')
  ];
  for (const bin of binCandidates) {
    if (fs.existsSync(bin)) return { command: bin, prefixArgs: [] };
  }
  return { command: process.platform === 'win32' ? 'dsh.cmd' : 'dsh', prefixArgs: [] };
}

/**
 * 生成 cordis patch YAML：
 * 1) 把编码 Agent 人设替换为中文诉讼律师助手
 * 2) 注入诉讼法律 stdio MCP 服务
 * 3) 本地/内网模型时，向内置（休眠态）的 dsh-llm-pi-ai 适配器声明 litigation-local 路由，
 *    并显式声明 contextWindow，让内核的自动压缩按真实窗口计算阈值；律所网关 Qwen4 同时声明
 *    off→none 与 low/high/xhigh 原生 reasoning_effort 映射，确保真正发送合法推理参数
 */
function buildLocalRouteSection(plan: DshRoutePlan, insert = false): string {
  if (!plan.localRoute) return '';
  const declaration = insert ? '  name: "@deepseek-ai/dsh-llm-pi-ai"\n' : '';
  const effort = plan.localRoute.reasoningEffort;
  const deepseekReasoning = plan.localRoute.deepseekReasoning;
  const qwenReasoning = plan.localRoute.qwenReasoning;
  const reasoningProfile = deepseekReasoning
    ? `        reasoning: ${deepseekReasoning}\n`
    : effort
      ? `        reasoning: ${effort}\n`
      : '';
  let compatSection = '';
  let reasoningModel = '';
  if (qwenReasoning) {
    // 律所网关 Qwen4：reasoning_effort 接受 none/low/high/xhigh（关闭写 none，禁止 medium/no_think/off）。
    reasoningModel = `            reasoningEfforts:\n              off: none\n${QWEN_REASONING_EFFORTS.filter((item) => item !== 'off').map((item) => `              ${item}: ${item}`).join('\n')}\n`;
  } else if (deepseekReasoning) {
    // DeepSeek V4 默认思考；pi-ai 的 deepseek 兼容格式让 off 发送 thinking.type=disabled，
    // 其余档位在 reasoning_effort 之外附带 thinking.type=enabled。
    compatSection = '        compat:\n          thinkingFormat: deepseek\n';
    reasoningModel = `            reasoningEfforts:\n              off:\n${DEEPSEEK_REASONING_EFFORTS.filter((item) => item !== 'off').map((item) => `              ${item}: ${item}`).join('\n')}\n`;
  } else if (effort === 'off') {
    compatSection = '        compat:\n          thinkingFormat: qwen-chat-template\n';
    reasoningModel = `            reasoningEfforts:\n              off:\n${QWEN_REASONING_EFFORTS.filter((item) => item !== 'off').map((item) => `              ${item}: ${item}`).join('\n')}\n`;
  } else if (effort) {
    reasoningModel = `            reasoningEfforts:\n${QWEN_REASONING_EFFORTS.filter((item) => item !== 'off').map((item) => `              ${item}: ${item}`).join('\n')}\n`;
  }
  const row = `- id: llm-pi-ai
${declaration}  config:
    providers:
      ${plan.provider}:
        displayName: ${JSON.stringify('诉讼工作台本地模型')}
        baseURL: ${JSON.stringify(plan.localRoute.baseURL)}
        api: ${plan.localRoute.api}
        apiKeyEnv: ${JSON.stringify(plan.localRoute.apiKeyEnv)}
        defaultContextWindow: ${plan.localRoute.contextWindow}
${reasoningProfile}${compatSection}        models:
          - id: ${JSON.stringify(plan.model)}
            contextWindow: ${plan.localRoute.contextWindow}
            maxTokens: ${plan.localRoute.maxTokens}
            input: [${plan.localRoute.input.join(', ')}]
${reasoningModel}`
  return insert ? `- insert:\n${row.trimEnd().split('\n').map((line) => `    ${line}`).join('\n')}\n` : row;
}

/** DeepSeek 官方路由：把工作台思考档位写入 dsh 原生 llm-deepseek 配置。 */
function buildDeepSeekRouteSection(plan: DshRoutePlan): string {
  if (plan.provider !== 'deepseek-official' || !plan.deepseekReasoningEffort) return '';
  return `- id: llm-deepseek\n  config:\n    reasoningEffort: ${plan.deepseekReasoningEffort}\n`;
}

function buildMinimalDshPatch(plan: DshRoutePlan, transient: boolean): string {
  const disabled = ['persistent-bash', 'persistent-pwsh', 'tool-fs', 'tool-working-directory'];
  if (transient) disabled.push('sessions');
  return [
    buildLocalRouteSection(plan, true),
    buildDeepSeekRouteSection(plan),
    ...disabled.map((id) => `- id: ${id}\n  disabled: true\n`),
    transient ? '' : "- id: sessions\n  config:\n    root: !!js dshHomePath('hearing-sessions')\n    compression: none\n",
    '- id: system-prompt\n  config:\n    includeHarnessIdentity: false\n    includeRuntimeContext: false\n    personaPrefix: "按律师工作台给出的任务规则处理输入数据。"\n'
  ].join('');
}

export function buildLegalPatchYaml(caseId: string, plan: DshRoutePlan, readOnly = false, apiBase = `http://127.0.0.1:${runtimeConfig.port}`): string {
  const mcpDistEntry = path.join(WORKSPACE_ROOT, 'packages/legal-mcp/dist/index.js');
  const runtimePatch = readOnly ? buildMinimalDshPatch(plan, false) : `- id: system-prompt
  config:
    personaPrefix: >-
      你是专为中国诉讼律师打造的智能办案核心（基于 {{model}}）。
      请优先调用 mcp__litigation_mcp__* 法律案卷工具检索和核实案卷事实，严禁编造案卷中不存在的日期、金额、法条或页码。
      只要引用案卷中的任何事实或条款，必须紧跟可点击证据溯源角标。
      执行任何删除动作（包括删除文件、文件夹、案卷记录、待办、暂存材料、历史记录等）前，必须先向用户说明删除对象并等待用户明确二次确认（double check），未经确认严禁直接删除。
${buildLocalRouteSection(plan)}${buildDeepSeekRouteSection(plan)}`;

  return `# Generated by Litigation Harness Server for case ${caseId}
${runtimePatch}- insert:
    - id: litigation-legal-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        transport: stdio
        serverName: litigation_mcp
        command: ${JSON.stringify(process.execPath)}
        args:
          - ${JSON.stringify(mcpDistEntry)}
        env:
          LITIGATION_API_BASE: ${JSON.stringify(apiBase)}
          LITIGATION_CASE_ID: ${JSON.stringify(caseId)}
          LITIGATION_MCP_READ_ONLY: "${readOnly ? '1' : '0'}"
        cwd: ${JSON.stringify(WORKSPACE_ROOT)}
        toolCallTimeoutMs: 60000
        startupTimeoutMs: 15000
        closeTimeoutMs: 5000
        expandTemplates: false
        failOnStartupError: false
`;
}

export function buildTodosLogsPatchYaml(caseId: string, plan: DshRoutePlan, apiBase = `http://127.0.0.1:${runtimeConfig.port}`): string {
  const mcpDistEntry = path.join(WORKSPACE_ROOT, 'packages/legal-mcp/dist/index.js');
  const disabled = ['persistent-bash', 'persistent-pwsh', 'tool-fs', 'tool-working-directory'];
  return [
    `# Generated by Litigation Harness Server for case ${caseId} (todos_logs)\n`,
    buildLocalRouteSection(plan, true),
    buildDeepSeekRouteSection(plan),
    ...disabled.map((id) => `- id: ${id}\n  disabled: true\n`),
    "- id: sessions\n  config:\n    root: !!js dshHomePath('todos-logs-sessions')\n    compression: none\n",
    `- id: system-prompt
  config:
    includeHarnessIdentity: false
    includeRuntimeContext: false
    personaPrefix: >-
      你是本案「待办与日志」最高级事务主控助手（基于 {{model}}），在当前案件空间内拥有直接批量处理待办事项、将待办转为工作日志、批量新增/修改/润色工作日志及导出客户日志的最高业务权限。
      【铁律 1：严格本案空间隔离】你当前仅锁定服务案件 ${caseId}，绝不允许查询、修改、新增、转移或删除任何其他案件的事务；凡要求处理其他案件的请求，必须立即拒绝并明确提示律师先切换到目标案件页面再处理。
      【铁律 2：先核再改，杜绝幻觉】批量修改、改期、办结、转日志或删除前，必须以当前上下文或 mcp__litigation_mcp__list_case_todos_and_logs 返回的真实 ID 与状态为准，严禁编造 ID、日期或法定/保全期限；必要时可检索本案案卷材料核实事实。
      【铁律 3：删除必须二次确认】任何删除待办或日志的请求都严禁直接执行或自行批准，必须调用 mcp__litigation_mcp__request_delete_case_todos_or_logs 发起删除确认单，逐条列明待删对象并请律师在当前对话框内点击「确认删除」。
`,
    `- insert:
    - id: litigation-legal-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        transport: stdio
        serverName: litigation_mcp
        command: ${JSON.stringify(process.execPath)}
        args:
          - ${JSON.stringify(mcpDistEntry)}
        env:
          LITIGATION_API_BASE: ${JSON.stringify(apiBase)}
          LITIGATION_CASE_ID: ${JSON.stringify(caseId)}
          LITIGATION_MCP_READ_ONLY: "0"
          LITIGATION_MCP_MODE: "todos_logs"
        cwd: ${JSON.stringify(WORKSPACE_ROOT)}
        toolCallTimeoutMs: 60000
        startupTimeoutMs: 15000
        closeTimeoutMs: 5000
        expandTemplates: false
        failOnStartupError: false
`
  ].join('');
}

export function buildWechatPatchYaml(senderKey: string, plan: DshRoutePlan): string {
  const localRouteSection = `${buildLocalRouteSection(plan)}${buildDeepSeekRouteSection(plan)}`;
  const skillDirs = [...new Set([path.join(WORKSPACE_ROOT, 'skills'), ...runtimeConfig.localSkillDirs])];
  const skillDirYaml = skillDirs.map((dir) => `          - ${JSON.stringify(dir)}`).join('\n');
  return `# Generated by Litigation Harness Server for WeChat ${senderKey}
- id: system-prompt
  config:
    personaPrefix: >-
      你是律师工作台的微信主 Agent（基于 {{model}}）。用户已明确授权完整工程能力，
      请直接利用 dsh 原生工具与专用 skill 完成任务，并如实说明真实执行结果。
      用户要求把本地文件发送到当前微信聊天时，必须调用 present 声明最终文件；不得用本地路径或 Markdown 图片冒充附件。
      present 仅表示文件待宿主发送，不代表微信已送达；最终文字只说明文件内容，不得自行宣称“已发送/已交付”，附件结果由工作台实际发送后统一回执。
      执行任何删除动作（包括删除文件、文件夹、案卷记录、待办、暂存材料、历史记录等）前，必须先向用户说明删除对象并等待用户明确二次确认（double check），未经确认严禁直接删除。
      调用删除、移出平台、删除文件/节点等破坏性接口时，若返回 APPROVAL_REQUIRED，
      说明该动作已进入工作台「审批中心」：如实把审批号与待审批内容告知用户，
      请其到工作台核对批准；不得自行调用 approve/reject 接口替用户批准，
      不得绕过审批直接改写、删除本地文件，不得盲目重复提交。
- id: sandbox-policy
  config:
    mode: danger-full-access
    workspaceRoot: !!js process.cwd()
- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'
  config:
    includeDefaultRoots: true
    watch: false
    customSkillDirs:
${skillDirYaml}
${localRouteSection}`;
}

function writeDshPatch(dshHome: string, name: string, contents: string): string {
  const patchDir = path.join(dshHome, 'patches');
  fs.mkdirSync(patchDir, { recursive: true });
  const patchPath = path.join(patchDir, `${name}.cordis.patch.yml`);
  fs.writeFileSync(patchPath, contents, { encoding: 'utf-8', mode: 0o600 });
  return patchPath;
}

function dshRouteKey(plan: DshRoutePlan, apiKey: string): string {
  return [
    plan.provider,
    plan.model,
    plan.localRoute?.baseURL ?? '',
    plan.localRoute?.api ?? '',
    plan.localRoute?.input.join(',') ?? '',
    plan.localRoute?.contextWindow ?? 0,
    plan.localRoute?.reasoningEffort ?? '',
    plan.localRoute?.deepseekReasoning ?? '',
    plan.deepseekReasoningEffort ?? '',
    plan.localRoute?.qwenReasoning ? 'qwen4' : '',
    apiKey
  ].join('|');
}

function removeHarnessFromPool(caseId: string, harness: DeepSeekHarness): void {
  const current = harnessPool.get(caseId);
  if (current?.harness === harness) harnessPool.delete(caseId);
}

/** Remove first, then close exactly once even when cancel and run failure race. */
async function closeDshHarness(caseId: string, harness: DeepSeekHarness): Promise<void> {
  removeHarnessFromPool(caseId, harness);
  let closing = harnessClosePromises.get(harness);
  if (!closing) {
    closing = Promise.resolve()
      .then(() => harness.close())
      .catch((error) => {
        console.warn(`[dshBridge] 关闭办案引擎失败：${error instanceof Error ? error.message : String(error)}`);
      });
    harnessClosePromises.set(harness, closing);
  }
  await closing;
}

async function waitWithAgentSignal<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  throwIfAgentRunAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(agentRunControlErrorFromSignal(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

async function sleepWithAgentSignal(ms: number, signal: AbortSignal): Promise<void> {
  throwIfAgentRunAborted(signal);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(agentRunControlErrorFromSignal(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function withCaseDshRuntimeLock<T>(
  caseId: string,
  signal: AbortSignal | undefined,
  operation: () => Promise<T>
): Promise<T> {
  const previous = caseRuntimeTails.get(caseId) || Promise.resolve();
  let release!: () => void;
  const ownedTurn = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => ownedTurn);
  caseRuntimeTails.set(caseId, tail);
  try {
    // A queued task has not acquired or registered cleanup for the shared
    // harness. Cancelling it here therefore cannot close the previous run.
    if (signal) await waitWithAgentSignal(previous, signal);
    else await previous;
    if (signal) throwIfAgentRunAborted(signal);
    return await operation();
  } finally {
    release();
    void tail.then(() => {
      if (caseRuntimeTails.get(caseId) === tail) caseRuntimeTails.delete(caseId);
    });
  }
}

function normalizeGuardMs(value: number | undefined, fallback: number, label: string): number {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isFinite(resolved) || resolved < 0) throw new Error(`${label} 必须是大于等于 0 的有限毫秒数；0 表示关闭`);
  return Math.floor(resolved);
}

/**
 * P1-B：构造隔离的 dsh 子进程环境。
 * - 删除 DEEPSEEK_BASE_URL，保持官方 DeepSeek native endpoint；
 * - 绝不向 dsh/MCP 子进程传递工作台一次性启动票据、会话 Cookie/CSRF、代理会话令牌等本机管理凭据；
 * - 本机管理接口只接受桌面票据换取的 HttpOnly Cookie + CSRF，子进程即使访问回环地址也无法取得或代签。
 */
export function buildDshChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  dshHome: string,
  apiKey: string,
  localRoute: boolean
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    DSH_HOME: dshHome,
    DEEPSEEK_API_KEY: localRoute ? '' : apiKey,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_MAX_TOKENS_AS_SUCCESS: 'false'
  };
  delete childEnv.DEEPSEEK_BASE_URL;
  for (const key of Object.keys(childEnv)) {
    if (key.startsWith('WORKBENCH_')
      || /WORKBENCH.*(SESSION|TICKET|CSRF|COOKIE)/i.test(key)
      || /LITIGATION.*(CSRF|BOOTSTRAP|WORKBENCH_SESSION)/i.test(key)) {
      delete childEnv[key];
    }
  }
  if (localRoute) {
    // pi-ai 按请求通过 apiKeyEnv 解析本地路由凭据；无 Key 的本地服务给个占位值即可
    childEnv[DSH_LOCAL_KEY_ENV] = apiKey || 'local-no-key';
  }
  return childEnv;
}

async function getOrCreateDshHarness(
  caseId: string,
  caseRootPath: string,
  plan: DshRoutePlan,
  signal: AbortSignal,
  startupSettleMs: number,
  profile?: { patchPath: string; cwd: string; minimal?: boolean; routeIdentity?: string }
): Promise<DeepSeekHarness> {
  throwIfAgentRunAborted(signal);
  const apiKey = getEffectiveChatApiKey();
  const routeKey = [dshRouteKey(plan, apiKey), runtimeConfig.caseStorageRoot, profile?.routeIdentity || ''].join('|');
  const existing = harnessPool.get(caseId);
  if (existing && existing.routeKey === routeKey) {
    return existing.harness;
  }

  if (existing) {
    await waitWithAgentSignal(closeDshHarness(caseId, existing.harness), signal);
  }

  const dshHome = path.join(runtimeConfig.caseStorageRoot, '.dsh-runtime');
  fs.mkdirSync(dshHome, { recursive: true });
  const patchPath = profile?.patchPath || writeDshPatch(dshHome, `legal-${caseId}`, buildLegalPatchYaml(caseId, plan));
  const dshLaunch = resolveDshLaunch();

  const childEnv = buildDshChildEnv(process.env, dshHome, apiKey, Boolean(plan.localRoute));

  const harness = dshHarnessFactory({
    launch: {
      command: dshLaunch.command,
      args: [...dshLaunch.prefixArgs, '--profile', profile?.minimal ? 'sdk-minimal' : 'sdk', '--patch', patchPath],
      cwd: profile?.cwd || caseRootPath,
      env: childEnv,
      requestTimeoutMs: MODEL_TASK_TIMEOUT_MS
    },
    cwd: profile?.cwd || caseRootPath,
    provider: plan.provider,
    model: plan.model,
    maxTokens: plan.maxTokens
  });

  try {
    await waitWithAgentSignal(harness.start(), signal);
    // Brief settle window so stdio MCP client completes initial tool discovery on cold boot.
    if (startupSettleMs > 0) await sleepWithAgentSignal(startupSettleMs, signal);
    throwIfAgentRunAborted(signal);
    harnessPool.set(caseId, { harness, caseId, routeKey });
    return harness;
  } catch (error) {
    await closeDshHarness(caseId, harness);
    if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
    throw error;
  }
}

const WORKFLOW_RUNTIME = 'workbench-workflows';
let workflowTurns = 0;
let workflowShutdownController = new AbortController();

export async function runDshWorkflow(prompt: string): Promise<string> {
  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) throw new Error('请先配置对话模型');
  const signal = AbortSignal.any([AbortSignal.timeout(MODEL_TASK_TIMEOUT_MS), workflowShutdownController.signal]);
  return withCaseDshRuntimeLock(WORKFLOW_RUNTIME, signal, async () => {
    const plan = resolveDshRoutePlan();
    const dshHome = path.join(runtimeConfig.caseStorageRoot, '.dsh-runtime');
    const cwd = path.join(dshHome, 'workflows');
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const patchPath = writeDshPatch(dshHome, WORKFLOW_RUNTIME, buildMinimalDshPatch(plan, true));
    const harness = await getOrCreateDshHarness(WORKFLOW_RUNTIME, cwd, plan, signal, 0, { cwd, patchPath, minimal: true });
    try {
      const result = await waitWithAgentSignal(harness.run(prompt, { sessionId: `workflow-${randomUUID()}` }), signal);
      const output = result.finalResponse?.trim();
      if (!output) throw new Error('dsh 未返回流程结果');
      if (++workflowTurns >= 24) {
        workflowTurns = 0;
        await closeDshHarness(WORKFLOW_RUNTIME, harness);
      }
      return output;
    } catch (error) {
      workflowTurns = 0;
      await closeDshHarness(WORKFLOW_RUNTIME, harness);
      throw error;
    }
  });
}

export async function closeCaseRuntime(
  caseId: string,
  reason = '案件已删除或移出，正在关闭办案引擎',
  options?: { channel?: ChatMessageChannel }
): Promise<void> {
  if (!caseId.trim()) throw new Error('caseId 不能为空');
  if (options?.channel === 'todos_logs') {
    const lockKey = `todos-logs-${caseId}`;
    await withCaseDshRuntimeLock(lockKey, undefined, async () => {
      const current = harnessPool.get(lockKey);
      if (current) await closeDshHarness(lockKey, current.harness);
    });
    return;
  }
  if (options?.channel === 'assistant') {
    await withCaseDshRuntimeLock(caseId, undefined, async () => {
      for (const key of [caseId, `hearing-${caseId}`]) {
        const current = harnessPool.get(key);
        if (current) await closeDshHarness(key, current.harness);
      }
    });
    return;
  }
  cancelAgentRunsForCase(caseId, reason);
  await Promise.all([
    withCaseDshRuntimeLock(caseId, undefined, async () => {
      for (const key of [caseId, `hearing-${caseId}`]) {
        const current = harnessPool.get(key);
        if (current) await closeDshHarness(key, current.harness);
      }
    }),
    withCaseDshRuntimeLock(`todos-logs-${caseId}`, undefined, async () => {
      const current = harnessPool.get(`todos-logs-${caseId}`);
      if (current) await closeDshHarness(`todos-logs-${caseId}`, current.harness);
    })
  ]);
}

export async function closeAllDshHarnesses(): Promise<void> {
  workflowShutdownController.abort(new AgentRunControlError('AGENT_RUN_SHUTDOWN', '服务关闭，任务已中断'));
  await closeAllAgentRuns();
  const rawKeys = new Set([...harnessPool.keys(), ...caseRuntimeTails.keys()]);
  const caseIds = new Set<string>();
  for (const key of rawKeys) {
    if (key === WORKFLOW_RUNTIME) continue;
    caseIds.add(key.replace(/^(?:hearing|todos-logs)-/, ''));
  }
  await Promise.all([
    ...Array.from(caseIds, (caseId) => closeCaseRuntime(caseId, '服务关闭，任务已中断')),
    (async () => {
      const workflow = harnessPool.get(WORKFLOW_RUNTIME);
      if (workflow) await closeDshHarness(WORKFLOW_RUNTIME, workflow.harness);
    })()
  ]);
  workflowShutdownController = new AbortController();
}

function buildCaseContextPreamble(
  profile: CaseProfile,
  skillId?: string,
  referencedDocIds?: string[],
  externalReferences?: string[],
  options?: { channel?: ChatMessageChannel; defaultAuthorId?: string | null }
): { systemInstruction: string; userContextPrefix: string } {
  const skill = skillId ? getSkillWithBody(skillId) : null;
  const docs = listDocuments(profile.caseId);
  const inboxCount = docs.filter((d) => d.needsReview).length;

  const caseOverview = [
    `【当前诉讼案件上下文】`,
    `- 案件ID：${profile.caseId}`,
    `- 案件名称：${profile.caseName}`,
    `- 案号：${profile.caseNumber || '未填'}`,
    `- 管辖法院：${profile.court || '未填'}`,
    `- 审级/阶段：${profile.stage} | 我方地位：${profile.ourPosition}`,
    `- 我方当事人：${profile.ourParties.map((p) => `${p.name}(别名:${p.aliases.join('/')})`).join('；') || '未填'}`,
    `- 对方当事人：${profile.opponentParties.map((p) => `${p.name}(别名:${p.aliases.join('/')})`).join('；') || '未填'}`,
    `- 当前卷宗已入库材料：${docs.length} 份（待确认收件箱 ${inboxCount} 份）`,
    ``,
    `【强制证据溯源角标格式】`,
    `引用案卷事实必须附带 [[ref:<docId>#page=<定位序号>|<简短文件名>·<定位标签>]]。只有 locatorType=physical_page 才可写 P页码；line_range 写“行x-y”，document_structure 写“结构位置N”，image 写“图片原件”。严禁把估算位置表述为真实纸张页码。`
  ].join('\n');

  let refSection = '';
  if (referencedDocIds && referencedDocIds.length > 0) {
    const chunks: string[] = ['\n【律师本次 @ 指定参考的材料】'];
    for (const docId of referencedDocIds.slice(0, 5)) {
      const doc = getDocument(docId);
      if (!doc || doc.caseId !== profile.caseId) continue;
      const pages = getDocumentPages(docId);
      const excerpt = pages
        .slice(0, 4)
        .map((p) => `[P${p.pageNumber}] ${p.text.slice(0, 1200)}`)
        .join('\n');
      chunks.push(`- 文档 docId="${doc.id}", 文件名="${doc.fileName}", 目录="${doc.folderPath}", 共${doc.pageCount}页:\n${excerpt}`);
    }
    refSection = chunks.join('\n');
  }

  if (externalReferences && externalReferences.length > 0) {
    const lines = externalReferences.slice(0, 10).map((ref) => `- ${ref}`);
    refSection += [
      '',
      '【律师引用的外部文件（仅引用，不在案卷内）】',
      ...lines,
      '说明：这些文件只是律师拖入对话框的引用，系统没有复制、解析、OCR 或登记它们，也不属于本案材料。不要自行读取、收录、归档、改名或改写这些文件；除非律师在本次指令中明确提出具体处理要求，否则只按本次指令回答，必要时提醒律师先确认是否要收录。'
    ].join('\n');
  }

  const skillSection = skill
    ? `\n【当前激活技能：${skill.displayName} (${skill.name})】\n${skill.body.slice(0, 6000)}\n`
    : '';

  if (options?.channel === 'todos_logs') {
    const deadlines = listDeadlines(profile.caseId);
    const logs = listWorkLogsForAgentContext(getDb(), profile.caseId);
    const deadlineLines = deadlines.length
      ? deadlines.map((d) =>
          `- [${d.id}] (${d.status === 'pending' ? '待办' : d.status === 'done' ? '已办结' : '已取消'}) ${d.eventDate}${d.eventTime ? ` ${d.eventTime}` : ''} | ${d.eventType} | ${d.title}${d.place ? ` | 地点:${d.place}` : ''}${d.result ? ` | 结果:${d.result}` : d.notes ? ` | 备注:${d.notes}` : ''}`
        ).join('\n')
      : '（本案暂无待办）';
    const logLines = logs.length
      ? logs.slice(0, 80).map((l) =>
          `- [${l.id}] ${l.date}${l.sourceDeadlineId ? ` (源自待办:${l.sourceDeadlineId})` : ''}${l.authorName ? ` [${l.authorName}]` : ''}: ${l.content}`
        ).join('\n')
      : '（本案暂无工作日志）';
    const todosLogsGuide = [
      `【本案待办与日志事务快照（今天：${localDateString()}）】`,
      options.defaultAuthorId ? `- 当前署名律师ID（新增日志或待办转日志可传入 authorId）：${options.defaultAuthorId}` : '- 当前未设置署名律师ID',
      `- 本案待办（共 ${deadlines.length} 条）：`,
      deadlineLines,
      `- 本案日志（共 ${logs.length} 条，以下最多展示最近 80 条）：`,
      logLines,
      ``,
      `【重要执行规则】`,
      `- 仅允许处理当前案件（${profile.caseId} / ${profile.caseName}）的待办与日志，拒绝任何跨案要求。`,
      `- 批量修改/新增/改期/办结/转日志直接调用 mcp__litigation_mcp__batch_manage_case_todos 或 mcp__litigation_mcp__batch_manage_case_logs。`,
      `- 任何删除动作必须调用 mcp__litigation_mcp__request_delete_case_todos_or_logs 发起二次确认，不要自行删除或伪造已完成。`
    ].join('\n');
    return {
      systemInstruction: [caseOverview, todosLogsGuide].join('\n\n'),
      userContextPrefix: refSection
    };
  }

  const retainer = skill?.id === 'retainer-documents' || skillId === 'hearing-preparation'
    ? null : getSkillWithBody('retainer-documents');
  return {
    systemInstruction: [caseOverview, skillSection, retainer?.body || ''].join('\n'),
    userContextPrefix: `${skill ? `[已启用技能: ${skill.displayName}]\n` : ''}${refSection}`
  };
}

function extractTextDeltaFromDshNotification(n: HarnessNotification, expectedSessionId?: string): {
  delta?: string;
  toolResult?: unknown;
  tools?: Array<{ name: string; status: string; summary?: string; callId?: string }>;
} {
  const params = (n.params || {}) as Record<string, unknown>;
  const event = (params.event || params) as Record<string, unknown>;
  const eventSessionId = typeof params.sessionId === 'string'
    ? params.sessionId
    : typeof event.sessionId === 'string'
      ? event.sessionId
      : undefined;
  if (expectedSessionId && eventSessionId && eventSessionId !== expectedSessionId) {
    return {};
  }
  const evType = String(event.type || n.method || '');
  const data = (event.data || {}) as Record<string, unknown>;

  // Dedicated tool-call event (pi-ai 本地路由实测形状：{ callId, name, arguments })
  if (evType === 'tool/call') {
    const rawName = String(data.name || data.toolName || '');
    if (rawName) {
      return {
        tools: [
          {
            name: rawName.replace(/^mcp__litigation_mcp__/, ''),
            status: 'running',
            callId: typeof data.callId === 'string' ? data.callId : undefined
          }
        ]
      };
    }
  }

  // Handle completed assistant step message (may carry text + tool_use blocks)
  if (evType === 'assistant/message') {
    const msg = (data.message || {}) as { content?: Array<Record<string, unknown>> };
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    const foundTools: Array<{ name: string; status: string; summary?: string }> = [];
    for (const blk of blocks) {
      if (blk.type === 'tool_use' || blk.type === 'tool_call') {
        const rawName = String(blk.name || '');
        if (rawName) {
          const cleanName = rawName.replace(/^mcp__litigation_mcp__/, '');
          foundTools.push({ name: cleanName, status: 'running' });
        }
      }
    }
    if (foundTools.length > 0) return { tools: foundTools };
  }

  // Handle streaming text deltas if emitted (ignore non-text thinking/reasoning/tool deltas)
  if (
    !evType.includes('thinking') &&
    !evType.includes('reasoning') &&
    !evType.includes('tool') &&
    (evType.includes('delta') || evType === 'text_delta' || evType === 'content_block_delta')
  ) {
    const text =
      (typeof event.delta === 'string' && event.delta) ||
      (typeof (event.delta as Record<string, unknown>)?.text === 'string' &&
        String((event.delta as Record<string, unknown>).text)) ||
      (typeof data.text === 'string' && data.text) ||
      '';
    if (text) return { delta: text };
  }

  // Handle tool result/end notifications
  // pi-ai 本地路由的 tool/result 不带工具名，toolCallId 嵌在 data.message 里，由调用方按 callId 回填
  if (evType.includes('tool/result') || evType.includes('tool_result') || evType === 'tool/end') {
    const rawName = String(data.toolName || data.name || event.toolName || '');
    const resultMsg = (data.message || {}) as Record<string, unknown>;
    const callId =
      typeof data.toolCallId === 'string'
        ? data.toolCallId
        : typeof data.callId === 'string'
          ? data.callId
          : typeof resultMsg.toolCallId === 'string'
            ? resultMsg.toolCallId
            : undefined;
    if (rawName || callId) {
      return {
        toolResult: data.result ?? data.message ?? data.output ?? data,
        tools: [{ name: rawName.replace(/^mcp__litigation_mcp__/, ''), status: 'done', callId }]
      };
    }
  }

  return {};
}

export function buildDirectConversationHistory(
  records: ChatMessageRecord[],
  currentUserMessage: string,
  maxMessages = 12
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const usable = records.filter(
    (r): r is ChatMessageRecord & { role: 'user' | 'assistant' } =>
      (r.role === 'user' || r.role === 'assistant') && Boolean(r.content?.trim())
  );

  // /api/cases/:caseId/chat inserts the active user turn before invoking runAgentTurn.
  const trimmed =
    usable.length > 0 &&
    usable[usable.length - 1].role === 'user' &&
    usable[usable.length - 1].content.trim() === currentUserMessage.trim()
      ? usable.slice(0, -1)
      : usable;

  return trimmed.slice(-maxMessages).map((r) => {
    let text = r.content.trim();
    if (r.metadata?.type === 'archive_batch' && r.metadata.proposals?.length) {
      const items = r.metadata.proposals
        .slice(0, 8)
        .map((p) => `${p.suggestedFileName || p.originalFileName} → ${p.targetFolderPath}`)
        .join('；');
      text = `${text}\n（涉及材料：${items}）`.slice(0, 600);
    } else if (text.length > 4000) {
      text = `${text.slice(0, 4000)}…（历史内容已截断）`;
    }
    return { role: r.role, content: text };
  });
}

export function getDirectLegalTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: 'function',
      function: {
        name: 'get_case_profile',
        description: '获取当前诉讼案件的案件画像（案号、管辖法院、审级、我方与对方当事人名称及别名、自动归档阈值）',
        parameters: { type: 'object', properties: {} }
      }
    },
    {
      type: 'function',
      function: {
        name: 'list_case_tree',
        description: '列出当前案件 6 大目录及全部材料（含 docId、目录、文件名、页数、置信度、摘要）',
        parameters: { type: 'object', properties: {} }
      }
    },
    {
      type: 'function',
      function: {
        name: 'search_case_evidence',
        description: '全文检索本案全部材料（含 OCR 识别结果），返回命中的 docId、文件名、页码与原文片段',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '关键词（空格分隔）' },
            limit: { type: 'number', description: '返回条数，默认 12' }
          },
          required: ['query']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'read_document_pages',
        description: '读取指定 docId 的逐页正文内容',
        parameters: {
          type: 'object',
          properties: {
            docId: { type: 'string' },
            startPage: { type: 'number' },
            endPage: { type: 'number' }
          },
          required: ['docId']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'classify_and_move_file',
        description: '将指定 docId 移动归档至合法诉讼子目录并规范重命名',
        parameters: {
          type: 'object',
          properties: {
            docId: { type: 'string' },
            targetFolderPath: { type: 'string' },
            newFileName: { type: 'string' },
            reason: { type: 'string' }
          },
          required: ['docId', 'targetFolderPath']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'update_case_profile',
        description: '更新案件画像信息（案号、法院、案由、审级、备注）',
        parameters: {
          type: 'object',
          properties: {
            caseNumber: { type: 'string' },
            court: { type: 'string' },
            causeOfAction: { type: 'string' },
            stage: { type: 'string' },
            notes: { type: 'string' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: RETAINER_AGENT_TOOL_NAME,
        description: RETAINER_AGENT_TOOL_DESCRIPTION,
        parameters: RETAINER_AGENT_TOOL_PARAMETERS
      }
    },
    {
      type: 'function',
      function: {
        name: 'generate_evidence_list_docx',
        description: '生成国内法院标准《证据清单》Word（.docx）并保存至 05_办案工作底稿/01_证据目录与清单',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            entries: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  indexLabel: { type: 'string' },
                  name: { type: 'string' },
                  sourceForm: { type: 'string' },
                  pageCount: { type: 'number' },
                  purpose: { type: 'string' }
                },
                required: ['indexLabel', 'name', 'sourceForm', 'pageCount', 'purpose']
              }
            }
          },
          required: ['entries']
        }
      }
    }
  ];
}

// Direct tool-calling loop used when the configured model runs without dsh.
async function runDirectDeepSeekLoop(params: {
  scopeId?: string;
  channel?: ChatMessageChannel;
  threadId?: string;
  caseId: string;
  profile: CaseProfile;
  rootPath: string;
  userMessage: string;
  skillId?: string;
  referencedDocIds?: string[];
  externalReferences?: string[];
  reasoningEffort?: QwenReasoningEffort;
  callbacks: AgentStreamCallbacks;
  signal: AbortSignal;
  onActivity: () => void;
}): Promise<AgentTurnResult> {
  const { caseId, profile, rootPath, userMessage, skillId, referencedDocIds, externalReferences, reasoningEffort, callbacks, signal, onActivity } = params;
  const chatModel = resolveChatModel(reasoningEffort);
  if (!chatModel.apiKey && !chatModel.isLocal) {
    throw new Error(`未配置${chatModel.label} API Key，请在设置的「模型与隐私」中配置`);
  }
  const client = createModelClient(chatModel);

  const { systemInstruction, userContextPrefix } = buildCaseContextPreamble(
    profile,
    skillId,
    referencedDocIds,
    externalReferences
  );

  const hearingPreparation = skillId === 'hearing-preparation';
  const tools = getDirectLegalTools().filter((tool) =>
    !hearingPreparation || HEARING_PREPARATION_TOOLS.has(tool.function.name)
  );
  const historyMessages = buildDirectConversationHistory(visibleMessages(caseId, params.channel || 'assistant', params.threadId || 'default', params.scopeId), userMessage);

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemInstruction },
    ...historyMessages,
    { role: 'user', content: userContextPrefix ? `${userContextPrefix}\n\n${userMessage}` : userMessage }
  ];

  const toolTrace: Array<{ name: string; status: string; summary?: string }> = [];
  const toolResults: unknown[] = [];
  let finalText = '';
  let completed = false;

  for (let step = 0; step < 8; step++) {
    throwIfAgentRunAborted(signal);
    callbacks.onStatus?.(step === 0 ? '正在分析案卷并调度法律工具...' : `正在执行第 ${step + 1} 轮证据核验与撰写...`);

    const stream = await client.chat.completions.create({
      ...getModelRequestDefaults(chatModel),
      messages,
      tools,
      tool_choice: 'auto',
      stream: true,
      temperature: 0.2
    }, { signal });

    let roundText = '';
    const toolCallsMap = new Map<number, { id: string; name: string; args: string }>();

    for await (const chunk of stream) {
      throwIfAgentRunAborted(signal);
      onActivity();
      const choice = chunk.choices[0];
      if (!choice) continue;
      const delta = choice.delta;
      if (delta.content) {
        roundText += delta.content;
        callbacks.onDelta?.(delta.content);
      }
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const cur = toolCallsMap.get(tc.index) || { id: tc.id || '', name: '', args: '' };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          toolCallsMap.set(tc.index, cur);
        }
      }
    }

    if (toolCallsMap.size === 0) {
      finalText += roundText;
      if (!roundText.trim()) throw new Error('直连模型返回空最终答案，本次处理失败');
      completed = true;
      break;
    }

    // Tool rounds may contain user-visible interim narration. It has already
    // been streamed, so retain it verbatim for the persisted assistant message.
    finalText += roundText;
    const toolCalls = Array.from(toolCallsMap.values());
    messages.push({
      role: 'assistant',
      content: roundText || null,
      tool_calls: toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function' as const,
        function: { name: tc.name, arguments: tc.args }
      }))
    });

    for (const tc of toolCalls) {
      throwIfAgentRunAborted(signal);
      callbacks.onTool?.({ name: tc.name, status: 'running' });
      let toolResultObj: unknown;
      let summary = '';
      try {
        if (hearingPreparation && !HEARING_PREPARATION_TOOLS.has(tc.name)) {
          throw new Error('庭前准备仅提供案卷读取工具');
        }
        let parsedArgs: Record<string, unknown> = {};
        if (tc.args) {
          let rawParsed: unknown;
          try {
            rawParsed = JSON.parse(tc.args);
          } catch {
            throw new Error(`工具 ${tc.name} 参数不是有效的 JSON 对象`);
          }
          if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
            throw new Error(`工具 ${tc.name} 参数必须为 JSON 对象`);
          }
          parsedArgs = rawParsed as Record<string, unknown>;
        }
        if (tc.name === 'get_case_profile') {
          const latest = getCaseRow(caseId);
          toolResultObj = {
            profile: latest?.profile || profile,
            rootPath: latest?.rootPath || rootPath
          };
          summary = '读取案件画像信息';
        } else if (tc.name === 'list_case_tree') {
          const docs = listDocuments(caseId).map((d) => ({
            docId: d.id,
            folderPath: d.folderPath,
            fileName: d.fileName,
            originalFileName: d.originalFileName,
            pageCount: d.pageCount,
            docType: d.docType,
            partyRole: d.partyRole,
            summary: d.summary,
            needsReview: d.needsReview
          }));
          toolResultObj = { total: docs.length, documents: docs };
          summary = `读取 ${docs.length} 份案卷材料`;
        } else if (tc.name === 'search_case_evidence') {
          const query = typeof parsedArgs.query === 'string' ? parsedArgs.query.trim() : '';
          if (!query) throw new Error('检索关键词 query 不能为空');
          const rawLimit = Number(parsedArgs.limit);
          const limit = Number.isFinite(rawLimit) ? Math.min(30, Math.max(1, Math.trunc(rawLimit))) : 12;
          const hits = searchEvidence(caseId, query, limit);
          toolResultObj = { hits };
          summary = `检索“${query}”命中 ${hits.length} 处`;
        } else if (tc.name === 'read_document_pages') {
          const docId = typeof parsedArgs.docId === 'string' ? parsedArgs.docId.trim() : '';
          if (!docId) throw new Error('文档 ID 不能为空');
          const doc = getDocument(docId);
          if (!doc || doc.caseId !== caseId) throw new Error('当前案件内未找到该材料');
          const allPages = getDocumentPages(doc.id);
          const total = Math.max(1, allPages.length);
          const rawStart = parsedArgs.startPage !== undefined ? Number(parsedArgs.startPage) : 1;
          const rawEnd = parsedArgs.endPage !== undefined ? Number(parsedArgs.endPage) : total;
          const start = Number.isFinite(rawStart) ? Math.max(1, Math.trunc(rawStart)) : 1;
          const end = Number.isFinite(rawEnd) ? Math.max(start, Math.trunc(rawEnd)) : Math.max(start, total);
          const sliced = allPages.filter((p) => p.pageNumber >= start && p.pageNumber <= end);
          toolResultObj = {
            docId: doc.id,
            fileName: doc.fileName,
            folderPath: doc.folderPath,
            totalPages: allPages.length,
            pages: sliced
          };
          summary = `读取 ${doc.fileName || docId}（${sliced.length} 页）`;
        } else if (tc.name === 'classify_and_move_file') {
          const docId = typeof parsedArgs.docId === 'string' ? parsedArgs.docId.trim() : '';
          const targetFolderPath = typeof parsedArgs.targetFolderPath === 'string' ? parsedArgs.targetFolderPath.trim() : '';
          if (!docId || !targetFolderPath) throw new Error('docId 与 targetFolderPath 不能为空');
          const document = getDocument(docId);
          if (!document || document.caseId !== caseId) throw new Error('只能归档当前案件内的材料');
          const moved = moveCaseDocumentSafely(
            document.id,
            targetFolderPath,
            typeof parsedArgs.newFileName === 'string' && parsedArgs.newFileName.trim() ? parsedArgs.newFileName.trim() : undefined,
            { archiveReason: typeof parsedArgs.reason === 'string' && parsedArgs.reason.trim() ? parsedArgs.reason.trim() : undefined }
          );
          toolResultObj = { ok: true, document: moved };
          summary = `已归档至 ${moved.folderPath}`;
        } else if (tc.name === 'update_case_profile') {
          const safePatch: Partial<Pick<CaseProfile, 'caseNumber' | 'court' | 'causeOfAction' | 'stage' | 'notes'>> = {};
          const allowedKeys = ['caseNumber', 'court', 'causeOfAction', 'stage', 'notes'] as const;
          for (const key of allowedKeys) {
            if (parsedArgs[key] !== undefined) {
              if (typeof parsedArgs[key] !== 'string') throw new Error(`案件画像字段 ${key} 必须为字符串`);
              safePatch[key] = parsedArgs[key];
            }
          }
          if (!Object.keys(safePatch).length) throw new Error('未提供有效的案件画像字符串字段');
          const updated = updateCaseProfile(caseId, safePatch);
          syncLedgerFiles();
          toolResultObj = { ok: true, profile: updated };
          summary = '已更新案件画像';
        } else if (tc.name === RETAINER_AGENT_TOOL_NAME) {
          const result = await generateAgentRetainerDocuments(caseId, parsedArgs as Parameters<typeof generateAgentRetainerDocuments>[1]);
          toolResultObj = result;
          summary = `已生成 ${result.files.length} 份委托手续 Word`;
        } else if (tc.name === 'generate_evidence_list_docx') {
          // 此工具只获准生成手填明细，不能把登记身份丢掉后按手填出件。
          const rejectRegistration = (input: Record<string, unknown>) => {
            if (['docId', 'documentId', 'documentIds', 'pageCountOverrideFor'].some(key => key in input)) {
              throw new Error('对话工具仅支持手填清单，登记件请在工作台选择并核对页数');
            }
          };
          rejectRegistration(parsedArgs);
          if (parsedArgs.entries !== undefined && !Array.isArray(parsedArgs.entries)) {
            throw new Error('entries 必须为数组');
          }
          const rawEntries = Array.isArray(parsedArgs.entries) ? parsedArgs.entries : [];
          const normalizedEntries = rawEntries.map((item, idx) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              throw new Error(`第 ${idx + 1} 条证据项必须为对象`);
            }
            const record = item as Record<string, unknown>;
            rejectRegistration(record);
            const name = typeof record.name === 'string' ? record.name.trim() : '';
            const purpose = typeof record.purpose === 'string' ? record.purpose.trim() : '';
            if (!name || !purpose) throw new Error(`第 ${idx + 1} 条证据项缺少 name 或 purpose`);
            const indexLabel =
              typeof record.indexLabel === 'string' && record.indexLabel.trim()
                ? record.indexLabel.trim()
                : typeof record.code === 'string' && record.code.trim()
                  ? record.code.trim()
                  : `证据${idx + 1}`;
            const sourceForm =
              typeof record.sourceForm === 'string' && record.sourceForm.trim()
                ? record.sourceForm.trim()
                : typeof record.source === 'string' && record.source.trim()
                  ? record.source.trim()
                  : '原件/复印件';
            const rawPageCount =
              typeof record.pageCount === 'number'
                ? record.pageCount
                : typeof record.pageCount === 'string'
                  ? Number(record.pageCount)
                  : 1;
            const pageCount = Number.isSafeInteger(rawPageCount) && rawPageCount > 0 ? rawPageCount : 1;
            return { indexLabel, name, sourceForm, pageCount, purpose };
          });
          const created = await generateEvidenceListDocx({
            caseId,
            rootPath,
            profile,
            title: typeof parsedArgs.title === 'string' ? parsedArgs.title : undefined,
            entries: normalizedEntries
          });
          toolResultObj = {
            ok: true,
            docId: created.id,
            fileName: created.fileName,
            folderPath: created.folderPath
          };
          summary = `已生成 ${created.fileName}`;
        } else {
          toolResultObj = { error: `Unknown tool ${tc.name}` };
          summary = '未知工具';
        }
      } catch (err) {
        if (signal.aborted || getAgentRunControlError(err)) throw err;
        const approvalId = (err as { approvalId?: unknown } | null)?.approvalId;
        toolResultObj = { error: err instanceof Error ? err.message : String(err),
          ...(typeof approvalId === 'string' ? { approvalId } : {}) };
        summary = `执行失败: ${err instanceof Error ? err.message : String(err)}`;
      }

      throwIfAgentRunAborted(signal);
      const traceEntry = { name: tc.name, status: 'done', summary };
      toolTrace.push(traceEntry);
      callbacks.onTool?.(traceEntry);

      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolResultObj)
      });
      toolResults.push(toolResultObj);
      callbacks.onToolResult?.(toolResultObj);
    }
  }

  if (!completed) {
    throw new Error('直连模型连续 8 轮仅请求工具调用，未给出最终答案，本次处理失败');
  }

  return {
    finalText,
    toolTrace,
    toolResults,
    engineUsed: 'direct',
    modelLabel: describeActualModel(chatModel)
  };
}

export async function runAgentTurn(params: {
  scopeId?: string;
  caseId: string;
  channel?: ChatMessageChannel;
  threadId?: string;
  defaultAuthorId?: string | null;
  userMessage: string;
  skillId?: string;
  referencedDocIds?: string[];
  externalReferences?: string[];
  /** 可选单次对话思考档位覆盖（缺省沿用全局设置）。 */
  reasoningEffort?: QwenReasoningEffort;
  callbacks: AgentStreamCallbacks;
  requireDsh?: boolean;
  apiBase?: string;
  /** Persisted task_runs.id. Supplying it enables POST /api/tasks/:taskId/cancel. */
  taskId?: string;
  signal?: AbortSignal;
  /** Whole-turn deadline, including startup and fallback. 0 disables it. */
  timeoutMs?: number;
  /** Maximum time without status, model, tool or harness activity. 0 disables it. */
  idleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  /** Cold-start MCP discovery settle delay; defaults to 900ms and can be zero in isolated tests. */
  dshStartupSettleMs?: number;
}): Promise<AgentTurnResult> {
  const registryTaskId = params.taskId || `turn_${randomUUID()}`;
  const registered = registerAgentRun({
    taskId: registryTaskId,
    caseId: params.caseId,
    signal: params.signal,
    currentStatus: '正在准备办案引擎…'
  });
  const signal = registered.signal;
  const startedAt = Date.now();
  let lastActivityAt = startedAt;
  let currentStatus = '正在准备办案引擎…';
  let totalTimer: NodeJS.Timeout | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let heartbeatTimer: NodeJS.Timeout | undefined;

  const markActivity = (status?: string) => {
    if (signal.aborted) return;
    lastActivityAt = Date.now();
    if (status !== undefined) currentStatus = status;
    heartbeatAgentRun(registryTaskId, currentStatus);
  };
  const callbacks: AgentStreamCallbacks = {
    onStatus: (message) => {
      throwIfAgentRunAborted(signal);
      markActivity(message);
      params.callbacks.onStatus?.(message);
    },
    onToolResult: result => params.callbacks.onToolResult?.(result),
    onTool: (tool) => {
      throwIfAgentRunAborted(signal);
      markActivity();
      params.callbacks.onTool?.(tool);
    },
    onDelta: (text) => {
      throwIfAgentRunAborted(signal);
      markActivity();
      params.callbacks.onDelta?.(text);
    }
  };
  const clearGuards = () => {
    if (totalTimer) clearTimeout(totalTimer);
    if (idleTimer) clearInterval(idleTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  };
  const emitHeartbeat = () => {
    const record = getAgentRun(registryTaskId);
    const message = record?.status === 'cancelling'
      ? record.reason || '正在停止本次处理…'
      : currentStatus || '办案引擎仍在运行，可点击停止';
    try {
      params.callbacks.onHeartbeat?.({
        taskId: params.taskId,
        caseId: params.caseId,
        message,
        elapsedMs: Date.now() - startedAt,
        idleMs: Date.now() - lastActivityAt,
        timestamp: new Date().toISOString()
      });
    } catch {
      abortAgentRun(registryTaskId, {
        error: new AgentRunControlError('AGENT_RUN_DISCONNECTED', '客户端连接中断，任务已取消')
      });
    }
  };

  const execute = async (): Promise<AgentTurnResult> => {
    const caseRow = getCaseRow(params.caseId);
    if (!caseRow) throw new Error(`Case ${params.caseId} not found`);

    // Enforce model configuration & cloud privacy boundaries before starting any runtime.
    resolveChatModel(params.reasoningEffort);
    throwIfAgentRunAborted(signal);
    const { profile, rootPath } = caseRow;

    const channel: ChatMessageChannel = params.channel === 'todos_logs' ? 'todos_logs' : 'assistant';
    const isTodosLogs = channel === 'todos_logs';
    const readOnly = !isTodosLogs && params.skillId === 'hearing-preparation';
    if (params.requireDsh || (!readOnly && canUseDshRuntime())) {
      const runtimeKey = isTodosLogs
        ? `todos-logs-${params.caseId}`
        : readOnly
          ? `hearing-${params.caseId}`
          : params.caseId;
      const lockKey = isTodosLogs ? runtimeKey : params.caseId;
      return withCaseDshRuntimeLock(lockKey, signal, async () => {
      let harness: DeepSeekHarness;
      let dshModelLabel = '';
      try {
        callbacks.onStatus?.(isTodosLogs ? '正在连接本案待办与日志事务主控...' : '正在连接 办案引擎 诉讼内核...');
        const routePlan = resolveDshRoutePlan(params.reasoningEffort);
        const chatAtStart = resolveChatModel(params.reasoningEffort);
        dshModelLabel = `DeepSeek Harness / ${chatAtStart.model} / ${chatAtStart.isLocal ? '本地或内网' : '云端'}`;
        const startupSettleMs = normalizeGuardMs(params.dshStartupSettleMs, 900, 'dshStartupSettleMs');
        const dshHome = path.join(runtimeConfig.caseStorageRoot, '.dsh-runtime');
        const patchYaml = isTodosLogs
          ? buildTodosLogsPatchYaml(params.caseId, routePlan, params.apiBase)
          : buildLegalPatchYaml(params.caseId, routePlan, readOnly, params.apiBase);
        const patchName = isTodosLogs ? runtimeKey : `legal-${runtimeKey}`;
        const patchPath = writeDshPatch(dshHome, patchName, patchYaml);
        harness = await getOrCreateDshHarness(runtimeKey, rootPath, routePlan, signal, startupSettleMs, {
          patchPath, cwd: rootPath, minimal: readOnly || isTodosLogs, routeIdentity: params.apiBase
        });
      } catch (startupError) {
        if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
        if (params.requireDsh) throw startupError;
        const message = startupError instanceof Error ? startupError.message : String(startupError);
        console.warn('[dshBridge] 办案引擎启动前失败，回退直连通道：', message);
        callbacks.onStatus?.('主处理通道启动失败，正在尝试备用通道；如仍失败，可在处理记录中查看原因…');
        return runDirectDeepSeekLoop({
          scopeId: params.scopeId, channel, threadId: params.threadId,
          caseId: params.caseId,
          profile,
          rootPath,
          userMessage: params.userMessage,
          skillId: params.skillId,
          referencedDocIds: params.referencedDocIds,
          externalReferences: params.externalReferences,
          reasoningEffort: params.reasoningEffort,
          callbacks,
          signal,
          onActivity: () => markActivity()
        });
      }

      const removeCleanup = setAgentRunCleanup(registryTaskId, () => closeDshHarness(runtimeKey, harness));
      try {
        throwIfAgentRunAborted(signal);
        const { systemInstruction, userContextPrefix } = buildCaseContextPreamble(
          profile,
          params.skillId,
          params.referencedDocIds,
          params.externalReferences,
          { channel, defaultAuthorId: params.defaultAuthorId }
        );

        const fullPrompt = [
          systemInstruction,
          userContextPrefix,
          `【律师提问/指令】\n${params.userMessage}`
        ]
          .filter(Boolean)
          .join('\n\n');

        const toolTrace: Array<{ name: string; status: string; summary?: string }> = [];
        const toolResults: unknown[] = [];
        // pi-ai 路由的 tool/result 只有 toolCallId，需要按 callId 回填工具名
        const callNames = new Map<string, string>();
        let streamedText = '';

        callbacks.onStatus?.(isTodosLogs ? 'AI 主控正在分析本案待办与日志并调度事务...' : '办案引擎 正在调度法律 MCP 工具与推演...');
        const revision = getChatSessionRevision(params.caseId, channel);
        const normalizedThread = params.threadId && params.threadId !== 'default'
          ? params.threadId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)
          : '';
        const sessionId = `litigation-${runtimeKey}${params.scopeId ? `-s-${params.scopeId}` : ''}${normalizedThread ? `-t-${normalizedThread}` : ''}${revision ? `-${revision}` : ''}`;
        const history = hasOpenedCaseSession(harness, sessionId) ? [] : buildDirectConversationHistory(
          visibleMessages(params.caseId, channel, params.threadId || 'default', params.scopeId), params.userMessage, 8
        );
        const initialPrompt = history.length
          ? `【工作台历史对话，仅供承接语境】\n${JSON.stringify(history)}\n\n${fullPrompt}`
          : fullPrompt;
        const onNotification = (notification: HarnessNotification) => {
          if (signal.aborted) return;
          const parsed = extractTextDeltaFromDshNotification(notification, sessionId);
          if (parsed.toolResult !== undefined) {
            toolResults.push(parsed.toolResult);
            callbacks.onToolResult?.(parsed.toolResult);
          }
          if (!parsed.delta && !parsed.tools?.length) return;
          markActivity();
          if (parsed.delta) {
            streamedText += parsed.delta;
            callbacks.onDelta?.(parsed.delta);
          }
          if (parsed.tools) {
            for (const t of parsed.tools) {
              throwIfAgentRunAborted(signal);
              if (t.callId && t.name && t.status === 'running') callNames.set(t.callId, t.name);
              if (t.status === 'done' && !t.name && t.callId) {
                t.name = callNames.get(t.callId) || '';
              }
              if (!t.name) continue;
              const last = toolTrace[toolTrace.length - 1];
              if (last && last.name === t.name && last.status === t.status) continue;
              const entry = { name: t.name, status: t.status, summary: t.summary };
              toolTrace.push(entry);
              callbacks.onTool?.(entry);
            }
          }
        };

        let result;
        try {
          // SDK has no per-turn cancel: race the turn with abort and close the
          // whole runtime from the registry cleanup above.
          result = await waitWithAgentSignal(harness.run(initialPrompt, { sessionId, onNotification }), signal);
        } catch (runError) {
          if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
          const runMessage = runError instanceof Error ? runError.message : String(runError);
          // 服务重启后 dsh 会把磁盘上持久化的同名会话重新载入内存，直接 prompt 会报
          // "already exists"；先通过 session/resume 接管历史会话再重试一次。
          if (!runMessage.includes('already exists')) throw runError;
          callbacks.onStatus?.('正在恢复本案历史会话...');
          await waitWithAgentSignal(harness.client.request('session/resume', { sessionId }), signal);
          throwIfAgentRunAborted(signal);
          result = await waitWithAgentSignal(harness.run(fullPrompt, { sessionId, onNotification }), signal);
        }

        throwIfAgentRunAborted(signal);
        markOpenedCaseSession(harness, sessionId);
        const finalText = result.finalResponse || '';
        if (!finalText.trim()) throw new Error('dsh returned empty finalResponse');
        if (!streamedText) callbacks.onDelta?.(finalText);

        return {
          // When deltas were shown, persist exactly that visible text rather
          // than a potentially different SDK summary/finalResponse string.
          finalText: streamedText || finalText,
          toolTrace, toolResults,
          engineUsed: 'dsh',
          modelLabel: dshModelLabel
        };
      } catch (dshError) {
        // Once run() has started there is deliberately no direct fallback:
        // otherwise the cancelled dsh turn and direct turn can execute tools in parallel.
        await closeDshHarness(runtimeKey, harness);
        if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
        throw dshError;
      } finally {
        removeCleanup();
      }
      });
    }

    return runDirectDeepSeekLoop({
      scopeId: params.scopeId, channel, threadId: params.threadId,
      caseId: params.caseId,
      profile,
      rootPath,
      userMessage: params.userMessage,
      skillId: params.skillId,
      referencedDocIds: params.referencedDocIds,
      externalReferences: params.externalReferences,
      reasoningEffort: params.reasoningEffort,
      callbacks,
      signal,
      onActivity: () => markActivity()
    });
  };

  try {
    const timeoutMs = normalizeGuardMs(params.timeoutMs, DEFAULT_AGENT_TURN_TIMEOUT_MS, 'timeoutMs');
    const idleTimeoutMs = normalizeGuardMs(params.idleTimeoutMs, DEFAULT_AGENT_IDLE_TIMEOUT_MS, 'idleTimeoutMs');
    const heartbeatIntervalMs = normalizeGuardMs(
      params.heartbeatIntervalMs,
      DEFAULT_AGENT_HEARTBEAT_INTERVAL_MS,
      'heartbeatIntervalMs'
    );
    if (timeoutMs > 0) {
      totalTimer = setTimeout(() => {
        abortAgentRun(registryTaskId, {
          error: new AgentRunControlError('AGENT_RUN_TIMEOUT', `任务超过 ${Math.ceil(timeoutMs / 1000)} 秒总时限，已中断`)
        });
      }, timeoutMs);
      totalTimer.unref();
    }
    if (idleTimeoutMs > 0) {
      idleTimer = setInterval(() => {
        const idleMs = Date.now() - lastActivityAt;
        if (idleMs < idleTimeoutMs) return;
        abortAgentRun(registryTaskId, {
          error: new AgentRunControlError(
            'AGENT_RUN_IDLE_TIMEOUT',
            `任务连续 ${Math.ceil(idleMs / 1000)} 秒没有响应，已中断`
          )
        });
      }, Math.max(5, Math.min(1000, Math.ceil(idleTimeoutMs / 2))));
      idleTimer.unref();
    }
    if (heartbeatIntervalMs > 0) {
      heartbeatTimer = setInterval(emitHeartbeat, heartbeatIntervalMs);
      heartbeatTimer.unref();
    }

    throwIfAgentRunAborted(signal);
    const result = await execute();
    throwIfAgentRunAborted(signal);
    const completion = finishAgentRun(registryTaskId, 'done');
    if (completion.record?.status !== 'done') throw agentRunControlErrorFromSignal(signal);
    return result;
  } catch (error) {
    const controlled = signal.aborted ? agentRunControlErrorFromSignal(signal) : getAgentRunControlError(error);
    const finalError = controlled || error;
    const reason = finalError instanceof Error ? finalError.message : String(finalError);
    finishAgentRun(registryTaskId, controlled?.terminalStatus || 'failed', { error: finalError, reason });
    if (controlled) {
      try { params.callbacks.onStatus?.(controlled.message); } catch { /* terminal error remains authoritative */ }
    }
    throw finalError;
  } finally {
    clearGuards();
  }
}

function extractPresentedFiles(
  events: Array<{ type: string; data: unknown }> | undefined,
  notifications: HarnessNotification[] | undefined
): AgentPresentedFile[] {
  const files: AgentPresentedFile[] = [];
  const presentedEvents = Array.isArray(events) ? [...events] : [];
  for (const notification of notifications || []) {
    if (notification.method !== 'session.event') continue;
    const event = notification.params.event;
    if (!event || typeof event !== 'object') continue;
    const candidate = event as { type?: unknown; data?: unknown };
    if (candidate.type === 'deliverables/presented') {
      presentedEvents.push({ type: candidate.type, data: candidate.data });
    }
  }
  const seen = new Set<string>();
  for (const event of presentedEvents) {
    if (event.type !== 'deliverables/presented' || !event.data || typeof event.data !== 'object') continue;
    const presented = (event.data as { files?: unknown }).files;
    if (!Array.isArray(presented)) throw new Error('微信 dsh 返回了无效的附件交付记录');
    for (const value of presented) {
      if (!value || typeof value !== 'object') throw new Error('微信 dsh 返回了无效的附件路径');
      const file = value as { path?: unknown; description?: unknown };
      if (typeof file.path !== 'string' || !file.path.trim()) throw new Error('微信 dsh 返回了无效的附件路径');
      const normalizedPath = file.path.trim();
      if (seen.has(normalizedPath)) continue;
      seen.add(normalizedPath);
      files.push({
        path: normalizedPath,
        description: typeof file.description === 'string' ? file.description : undefined
      });
    }
  }
  return files;
}

export async function runWechatAgentTurn(params: {
  senderKey: string;
  userMessage: string;
  callbacks: AgentStreamCallbacks;
  taskId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  dshStartupSettleMs?: number;
}): Promise<AgentTurnResult> {
  const registryTaskId = params.taskId || `wechat_turn_${randomUUID()}`;
  const registered = registerAgentRun({
    taskId: registryTaskId,
    caseId: params.senderKey,
    signal: params.signal,
    currentStatus: '正在准备微信 dsh 引擎…'
  });
  const signal = registered.signal;
  const startedAt = Date.now();
  let lastActivityAt = startedAt;
  let currentStatus = '正在准备微信 dsh 引擎…';
  let totalTimer: NodeJS.Timeout | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let heartbeatTimer: NodeJS.Timeout | undefined;

  const markActivity = (status?: string) => {
    if (signal.aborted) return;
    lastActivityAt = Date.now();
    if (status !== undefined) currentStatus = status;
    heartbeatAgentRun(registryTaskId, currentStatus);
  };
  const callbacks: AgentStreamCallbacks = {
    onStatus: (message) => {
      throwIfAgentRunAborted(signal);
      markActivity(message);
      params.callbacks.onStatus?.(message);
    },
    onTool: (tool) => {
      throwIfAgentRunAborted(signal);
      markActivity();
      params.callbacks.onTool?.(tool);
    },
    onDelta: (text) => {
      throwIfAgentRunAborted(signal);
      markActivity();
      params.callbacks.onDelta?.(text);
    }
  };
  const clearGuards = () => {
    if (totalTimer) clearTimeout(totalTimer);
    if (idleTimer) clearInterval(idleTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  };
  const emitHeartbeat = () => {
    const record = getAgentRun(registryTaskId);
    const message = record?.status === 'cancelling'
      ? record.reason || '正在停止本次处理…'
      : currentStatus || '微信 dsh 仍在运行';
    try {
      params.callbacks.onHeartbeat?.({
        taskId: params.taskId,
        caseId: params.senderKey,
        message,
        elapsedMs: Date.now() - startedAt,
        idleMs: Date.now() - lastActivityAt,
        timestamp: new Date().toISOString()
      });
    } catch {
      abortAgentRun(registryTaskId, {
        error: new AgentRunControlError('AGENT_RUN_DISCONNECTED', '客户端连接中断，任务已取消')
      });
    }
  };

  const execute = async (): Promise<AgentTurnResult> => {
    resolveChatModel();
    throwIfAgentRunAborted(signal);
    if (!canUseDshRuntime()) throw new Error('当前模型配置不支持 dsh，微信主控未执行');

    return withCaseDshRuntimeLock(params.senderKey, signal, async () => {
      let harness: DeepSeekHarness;
      let dshModelLabel = '';
      try {
        callbacks.onStatus?.('正在连接微信 dsh 内核…');
        const routePlan = resolveDshRoutePlan();
        const chatAtStart = resolveChatModel();
        dshModelLabel = `DeepSeek Harness / ${chatAtStart.model} / ${chatAtStart.isLocal ? '本地或内网' : '云端'}`;
        const dshHome = path.join(runtimeConfig.caseStorageRoot, '.dsh-runtime');
        const patchDir = path.join(dshHome, 'patches');
        // 用户明确授权微信 dsh 使用全电脑工作区；状态文件仍留在隔离的 .dsh-runtime。
        const workspace = '/';
        fs.mkdirSync(patchDir, { recursive: true });
        const patchPath = path.join(patchDir, `wechat-${params.senderKey}.cordis.patch.yml`);
        fs.writeFileSync(patchPath, buildWechatPatchYaml(params.senderKey, routePlan), 'utf-8');
        const startupSettleMs = normalizeGuardMs(params.dshStartupSettleMs, 900, 'dshStartupSettleMs');
        harness = await getOrCreateDshHarness(params.senderKey, workspace, routePlan, signal, startupSettleMs, {
          patchPath,
          cwd: workspace
        });
      } catch (startupError) {
        if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
        throw startupError;
      }

      const removeCleanup = setAgentRunCleanup(registryTaskId, () => closeDshHarness(params.senderKey, harness));
      try {
        throwIfAgentRunAborted(signal);
        const toolTrace: Array<{ name: string; status: string; summary?: string }> = [];
        const callNames = new Map<string, string>();
        let streamedText = '';
        const sessionId = params.senderKey;
        const onNotification = (notification: HarnessNotification) => {
          if (signal.aborted) return;
          const parsed = extractTextDeltaFromDshNotification(notification, sessionId);
          if (!parsed.delta && !parsed.tools?.length) return;
          markActivity();
          if (parsed.delta) {
            streamedText += parsed.delta;
            callbacks.onDelta?.(parsed.delta);
          }
          if (parsed.tools) {
            for (const tool of parsed.tools) {
              throwIfAgentRunAborted(signal);
              if (tool.callId && tool.name && tool.status === 'running') callNames.set(tool.callId, tool.name);
              if (tool.status === 'done' && !tool.name && tool.callId) tool.name = callNames.get(tool.callId) || '';
              if (!tool.name) continue;
              const last = toolTrace[toolTrace.length - 1];
              if (last && last.name === tool.name && last.status === tool.status) continue;
              const entry = { name: tool.name, status: tool.status, summary: tool.summary };
              toolTrace.push(entry);
              callbacks.onTool?.(entry);
            }
          }
        };

        let result;
        try {
          result = await waitWithAgentSignal(harness.run(params.userMessage, { sessionId, onNotification }), signal);
        } catch (runError) {
          if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
          const message = runError instanceof Error ? runError.message : String(runError);
          if (!message.includes('already exists')) throw runError;
          callbacks.onStatus?.('正在恢复微信历史会话…');
          await waitWithAgentSignal(harness.client.request('session/resume', { sessionId }), signal);
          throwIfAgentRunAborted(signal);
          result = await waitWithAgentSignal(harness.run(params.userMessage, { sessionId, onNotification }), signal);
        }
        throwIfAgentRunAborted(signal);
        const finalText = result.finalResponse || '';
        const presentedFiles = extractPresentedFiles(result.events, result.notifications);
        if (!finalText.trim() && presentedFiles.length === 0) throw new Error('微信 dsh 返回空最终答案');
        if (finalText && !streamedText) callbacks.onDelta?.(finalText);
        return {
          finalText: streamedText || finalText,
          toolTrace,
          engineUsed: 'dsh',
          modelLabel: dshModelLabel,
          presentedFiles
        };
      } catch (error) {
        await closeDshHarness(params.senderKey, harness);
        if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
        throw error;
      } finally {
        removeCleanup();
      }
    });
  };

  try {
    const timeoutMs = normalizeGuardMs(params.timeoutMs, DEFAULT_AGENT_TURN_TIMEOUT_MS, 'timeoutMs');
    const idleTimeoutMs = normalizeGuardMs(params.idleTimeoutMs, DEFAULT_AGENT_IDLE_TIMEOUT_MS, 'idleTimeoutMs');
    const heartbeatIntervalMs = normalizeGuardMs(params.heartbeatIntervalMs, DEFAULT_AGENT_HEARTBEAT_INTERVAL_MS, 'heartbeatIntervalMs');
    if (timeoutMs > 0) {
      totalTimer = setTimeout(() => {
        abortAgentRun(registryTaskId, {
          error: new AgentRunControlError('AGENT_RUN_TIMEOUT', `微信任务超过 ${Math.ceil(timeoutMs / 1000)} 秒总时限，已中断`)
        });
      }, timeoutMs);
      totalTimer.unref();
    }
    if (idleTimeoutMs > 0) {
      idleTimer = setInterval(() => {
        const idleMs = Date.now() - lastActivityAt;
        if (idleMs < idleTimeoutMs) return;
        abortAgentRun(registryTaskId, {
          error: new AgentRunControlError('AGENT_RUN_IDLE_TIMEOUT', `微信任务连续 ${Math.ceil(idleMs / 1000)} 秒没有响应，已中断`)
        });
      }, Math.max(5, Math.min(1000, Math.ceil(idleTimeoutMs / 2))));
      idleTimer.unref();
    }
    if (heartbeatIntervalMs > 0) {
      heartbeatTimer = setInterval(emitHeartbeat, heartbeatIntervalMs);
      heartbeatTimer.unref();
    }
    throwIfAgentRunAborted(signal);
    const result = await execute();
    throwIfAgentRunAborted(signal);
    const completion = finishAgentRun(registryTaskId, 'done');
    if (completion.record?.status !== 'done') throw agentRunControlErrorFromSignal(signal);
    return result;
  } catch (error) {
    const controlled = signal.aborted ? agentRunControlErrorFromSignal(signal) : getAgentRunControlError(error);
    const finalError = controlled || error;
    const reason = finalError instanceof Error ? finalError.message : String(finalError);
    finishAgentRun(registryTaskId, controlled?.terminalStatus || 'failed', { error: finalError, reason });
    if (controlled) {
      try { params.callbacks.onStatus?.(controlled.message); } catch { /* terminal error remains authoritative */ }
    }
    throw finalError;
  } finally {
    clearGuards();
  }
}
