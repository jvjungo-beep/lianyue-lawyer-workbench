/**
 * 微信团队待办：规则只负责召回候选，自然语言创建意图由对话模型输出 JSON。
 * 团队服务通过 gateway 隔离，测试不会触碰真实数据库、模型或网络。
 */
import crypto from 'node:crypto';
import { validateTeamTodoDueAt } from '../teamTodoStore.js';
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';

export type TeamTodoIntentKind = 'team_todo' | 'question' | 'other';

export interface TeamTodoIntent {
  kind: TeamTodoIntentKind;
  content: string;
  assigneeName?: string;
  dueAt?: string;
  caseName?: string;
}

export interface WechatSenderContext {
  fromUserId: string;
}

/** 原样保留入站消息中用于审计和幂等的字段。 */
export interface WechatMessageContext {
  text: string;
  fromUserId?: string;
  messageId?: number;
  seq?: number;
  clientId?: string;
  createTimeMs?: number;
}

export interface TeamPersonLike {
  personKey?: string;
  key?: string;
  id?: string;
  name?: string;
  displayName?: string;
  available?: boolean;
}

export interface TeamTodoRecordLike {
  id?: string;
  todoId?: string;
  todo_id?: string;
  operationId?: string;
  operation_id?: string;
  caseId?: string;
  case_id?: string;
  content?: string;
  recordedByPersonKey?: string;
  recordedBy?: string;
  assigneePersonKey?: string;
  assignee?: string;
  assigneeName?: string;
  dueAt?: string;
  caseNameSnapshot?: string;
  source?: string;
  [key: string]: unknown;
}

export interface CreateTeamTodoInput {
  content: string;
  recordedByPersonKey: string;
  assigneePersonKey?: string;
  operationId: string;
  source: 'wechat';
  dueAt?: string;
  caseId?: string;
  caseNameSnapshot?: string;
}

type MaybePromise<T> = T | Promise<T>;

export interface TeamTodoGateway {
  resolveWechatUser(fromUserId: string): MaybePromise<TeamPersonLike | null>;
  getTeamTodoOverview(): MaybePromise<unknown>;
  createTeamTodo(input: CreateTeamTodoInput): MaybePromise<unknown>;
}

export interface TeamTodoCaseLite {
  id: string;
  name: string;
  caseNumber?: string;
  excluded?: boolean;
}

export interface TeamTodoCommandOptions {
  sender?: WechatSenderContext;
  message?: WechatMessageContext;
  gateway?: TeamTodoGateway;
  /** 测试注入；生产默认调用当前对话模型。 */
  classifyIntent?: (text: string) => Promise<unknown>;
  /** 延迟加载案件，普通问答不会读取案件台账。 */
  loadCases?: () => TeamTodoCaseLite[];
}

export interface TeamTodoCommandResult {
  handled: boolean;
  text?: string;
  todoId?: string;
  caseId?: string;
}

interface TeamTodoServiceModule {
  resolveWechatUser(fromUserId: string): MaybePromise<TeamPersonLike | null>;
  getTeamTodoOverview(): MaybePromise<unknown>;
  createTeamTodo(input: CreateTeamTodoInput): MaybePromise<unknown>;
}

const CANDIDATE_PATTERN = /团队待办|待办|派活|分派|指派|提醒|交办|督办|布置/;
const INTENT_KEYS = new Set(['kind', 'content', 'assigneeName', 'dueAt', 'caseName']);
const TODO_COLLECTION_KEYS = ['todos', 'items', 'records', 'teamTodos', 'activeItems', 'historyItems'] as const;

export function isTeamTodoCandidate(text: string): boolean {
  return CANDIDATE_PATTERN.test(text);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalGroundedText(
  source: Record<string, unknown>,
  key: 'assigneeName' | 'caseName',
  rawText: string,
  maxLength: number
): string | undefined {
  const value = source[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${key} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength || !rawText.includes(trimmed)) {
    throw new Error(`${key} 不是原文中明确出现的信息`);
  }
  return trimmed;
}

function validDueAt(value: string, rawText: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) throw new Error('dueAt 格式无效');
  // 只接受原文明确给出的 ISO 日期/时间。相对日期不补年份、不猜时区。
  if (!rawText.includes(trimmed)) throw new Error('dueAt 不是原文中明确出现的日期');
  return validateTeamTodoDueAt(trimmed)!;
}

/** 严格校验模型输出；任何额外字段、伪造人名/案件/日期都会使本次候选失效。 */
export function parseTeamTodoIntent(rawJson: string, rawText: string): TeamTodoIntent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.trim());
  } catch {
    throw new Error('模型未返回有效 JSON');
  }
  const source = asObject(parsed);
  if (!source) throw new Error('意图结果必须是 JSON 对象');
  for (const key of Object.keys(source)) {
    if (!INTENT_KEYS.has(key)) throw new Error(`意图结果含未允许字段 ${key}`);
  }
  if (source.kind !== 'team_todo' && source.kind !== 'question' && source.kind !== 'other') {
    throw new Error('kind 无效');
  }
  if (typeof source.content !== 'string' || Array.from(source.content).length > 4000) {
    throw new Error('content 必须是长度不超过 4000 的字符串');
  }
  const intent: TeamTodoIntent = {
    kind: source.kind,
    content: source.content.trim()
  };
  if (intent.kind === 'team_todo' && intent.content && !rawText.includes(intent.content)) {
    throw new Error('content 含原文没有的内容');
  }
  const assigneeName = optionalGroundedText(source, 'assigneeName', rawText, 100);
  const caseName = optionalGroundedText(source, 'caseName', rawText, 300);
  if (assigneeName) intent.assigneeName = assigneeName;
  if (caseName) intent.caseName = caseName;
  if (source.dueAt !== undefined) {
    if (typeof source.dueAt !== 'string') throw new Error('dueAt 必须是字符串');
    intent.dueAt = validDueAt(source.dueAt, rawText);
  }
  return intent;
}

export async function classifyTeamTodoIntent(text: string): Promise<TeamTodoIntent> {
  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) throw new Error('未配置对话模型，无法识别团队待办意图');
  const client = createModelClient(model);
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(model),
    messages: [
      {
        role: 'system',
        content: `你是微信团队待办意图分类器。只输出一个 JSON 对象，不要 Markdown，不要解释。
结构：{"kind":"team_todo"|"question"|"other","content":"...","assigneeName":"可选","dueAt":"可选","caseName":"可选"}。
- 只有明确要求新建待办、派活、分派、指派、交办或设置未来提醒时，kind 才是 team_todo。
- 查询、列举、询问状态或完成情况的句子（即使含“待办”“提醒”）都是 question；普通问答和聊天是 other。
- team_todo 的 content 是待办事项本身，去掉“帮我设置待办”等指令外壳，但不得增加原文没有的事实。
- assigneeName 只填原文明确要求接收任务的人名；原文提到其他人不等于派给对方。未明确时省略，不得猜测。
- dueAt 只复制原文明确写出的 ISO 日期或日期时间（YYYY-MM-DD 或 ISO 时间）；相对日期和缺日期的表达一律省略，不得换算或编造。
- caseName 只填原文明确出现的案件名或案号；不确定就省略。
- 所有可选字段都只能来自用户原话。`
      },
      { role: 'user', content: text }
    ],
    temperature: 0
  });
  const output = completion.choices[0]?.message?.content;
  if (!output) throw new Error('模型没有返回意图 JSON');
  return parseTeamTodoIntent(output, text);
}

async function loadTeamTodoService(): Promise<TeamTodoServiceModule> {
  // 后端 teamTodoService 与微信模块由不同工作流维护；延迟加载也保证纯规则/问答测试不加载业务台账。
  return (await import('../teamTodoService.js')) as TeamTodoServiceModule;
}

async function defaultGateway(): Promise<TeamTodoGateway> {
  const service = await loadTeamTodoService();
  return {
    resolveWechatUser: (fromUserId) => service.resolveWechatUser(fromUserId),
    getTeamTodoOverview: () => service.getTeamTodoOverview(),
    createTeamTodo: (input) => service.createTeamTodo(input)
  };
}

export const WECHAT_SENDER_BINDING_GUIDANCE =
  '当前微信发送人尚未绑定团队成员，本次查询或操作已拒绝，未调用模型、台账、下载或任务。请在设置页「团队待办 → 微信发送人绑定」把 from_user_id 绑定到可用成员后重试；发送 /help 可查看指令。';

export function isWechatHelpRequest(rawText: string): boolean {
  const text = rawText.trim();
  return !text || /^(\/help|帮助|指令|菜单)$/.test(text);
}

/** command 层的独立门禁；service 入口另有同样的检查，任何单层改动都不会绕过身份核验。 */
export async function resolveCommandSender(options: TeamTodoCommandOptions): Promise<TeamPersonLike | null> {
  const fromUserId = (options.message?.fromUserId || options.sender?.fromUserId || '').trim();
  if (!fromUserId) return null;
  const gateway = options.gateway || (await defaultGateway());
  return gateway.resolveWechatUser(fromUserId);
}

function personKey(person: TeamPersonLike | null): string {
  if (!person) return '';
  for (const value of [person.personKey, person.key, person.id]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function personNames(person: TeamPersonLike): string[] {
  return [person.name, person.displayName]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map((value) => value.trim());
}

function overviewMembers(overview: unknown): TeamPersonLike[] {
  const source = asObject(overview);
  return source && Array.isArray(source.members)
    ? source.members.filter((member): member is TeamPersonLike => Boolean(asObject(member)))
    : [];
}

function overviewDegradedReason(overview: unknown): string {
  const source = asObject(overview);
  if (!source || !Array.isArray(source.issues)) return '';
  const degraded = source.issues.find((issue) => {
    const record = asObject(issue);
    return record && typeof record.code === 'string' && ['worklog_root_unavailable', 'todo_root_unavailable', 'items_unavailable', 'events_unavailable'].includes(record.code);
  });
  const record = asObject(degraded);
  return record && typeof record.message === 'string' ? record.message : degraded ? '团队目录不可用' : '';
}

function unwrapTodo(value: unknown): TeamTodoRecordLike | null {
  const source = asObject(value);
  if (!source) return null;
  const nested = asObject(source.todo);
  return (nested || source) as TeamTodoRecordLike;
}

function todoId(todo: TeamTodoRecordLike | null): string {
  if (!todo) return '';
  for (const value of [todo.id, todo.todoId, todo.todo_id]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function todoOperationId(todo: TeamTodoRecordLike): string {
  for (const value of [todo.operationId, todo.operation_id]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function overviewTodos(overview: unknown): TeamTodoRecordLike[] {
  const source = asObject(overview);
  if (!source) return [];
  const todos: TeamTodoRecordLike[] = [];
  for (const key of TODO_COLLECTION_KEYS) {
    const collection = source[key];
    if (Array.isArray(collection)) {
      todos.push(
        ...collection
          .map(unwrapTodo)
          .filter((todo): todo is TeamTodoRecordLike => Boolean(todo))
      );
    }
  }
  return todos;
}

function todosForOperation(overview: unknown, operationId: string): TeamTodoRecordLike[] {
  if (!operationId) return [];
  return overviewTodos(overview).filter((todo) => todoOperationId(todo) === operationId);
}

function todoText(todo: TeamTodoRecordLike, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = todo[key];
    if (typeof value === 'string' && value) return value;
  }
  return undefined;
}

function sameCreateRequest(todo: TeamTodoRecordLike, input: CreateTeamTodoInput): boolean {
  return todoOperationId(todo) === input.operationId
    && (todo.content || '') === input.content
    && (todoText(todo, ['recordedByPersonKey', 'recordedBy', 'recorded_by']) || '') === input.recordedByPersonKey
    && (todoText(todo, ['assigneePersonKey', 'assignee', 'assignee_person_key']) || input.recordedByPersonKey) === (input.assigneePersonKey || input.recordedByPersonKey)
    && (todo.dueAt || undefined) === input.dueAt
    && (todoText(todo, ['caseId', 'case_id']) || undefined) === input.caseId
    && (todo.caseNameSnapshot || undefined) === input.caseNameSnapshot
    && (!todo.source || todo.source === input.source);
}

function operationConflict(todo?: TeamTodoRecordLike | null): TeamTodoCommandResult {
  return {
    handled: true,
    text: '同一微信消息 operationId 已对应不同的正文、记录人、负责人、日期或案件，已按冲突处理；未复用原回执，也未重复创建。请在团队待办历史中核对。',
    todoId: todoId(todo || null) || undefined
  };
}

function exactUniqueCase(caseName: string, cases: TeamTodoCaseLite[]): TeamTodoCaseLite | undefined {
  const keyword = caseName.trim().toLowerCase();
  if (!keyword) return undefined;
  const available = cases.filter((item) => !item.excluded);
  const exact = available.filter((item) =>
    [item.name, item.caseNumber || '', item.id].some((value) => value.trim().toLowerCase() === keyword)
  );
  const matches = exact.length
    ? exact
    : available.filter((item) =>
        [item.name, item.caseNumber || '', item.id].some((value) =>
          value.trim().toLowerCase().includes(keyword)
        )
      );
  return matches.length === 1 ? matches[0] : undefined;
}

export function wechatTodoOperationId(
  rawText: string,
  sender?: WechatSenderContext,
  message?: WechatMessageContext
): string {
  const from = (message?.fromUserId || sender?.fromUserId || 'unknown').trim() || 'unknown';
  if (message?.messageId !== undefined) return `wechat:${from}:${message.messageId}`;
  if (message?.seq !== undefined) return `wechat:${from}:seq:${message.seq}`;
  if (message?.clientId?.trim()) return `wechat:${from}:client:${message.clientId.trim()}`;
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify([from, message?.text ?? rawText, message?.createTimeMs ?? null]))
    .digest('hex');
  return `wechat:${from}:hash:${digest}`;
}

function parseSlashIntent(text: string): TeamTodoIntent | null {
  if (/^\/团队待办(?:\s|$)/.test(text)) {
    return {
      kind: 'team_todo',
      content: text.replace(/^\/团队待办\s*/, '').trim()
    };
  }
  if (/^\/派活(?:\s|$)/.test(text)) {
    const body = text.replace(/^\/派活\s*/, '').trim();
    const match = body.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    return {
      kind: 'team_todo',
      assigneeName: match?.[1]?.trim() || '',
      content: match?.[2]?.trim() || ''
    };
  }
  return null;
}

function emptyContentText(intent: TeamTodoIntent): string {
  return intent.assigneeName !== undefined
    ? '请补充要派发的待办内容，例如：/派活 张三 核对证据目录。未创建待办。'
    : '请补充待办内容，例如：/团队待办 明天核对证据目录。未创建待办。';
}

function shortContent(content: string): string {
  return content.length > 100 ? `${content.slice(0, 100)}…` : content;
}

function successResult(
  intent: TeamTodoIntent,
  todo: TeamTodoRecordLike,
  fallbackCaseId?: string
): TeamTodoCommandResult {
  const id = todoId(todo);
  const caseId =
    (typeof todo.caseId === 'string' && todo.caseId) ||
    (typeof todo.case_id === 'string' && todo.case_id) ||
    fallbackCaseId;
  return {
    handled: true,
    text: intent.assigneeName
      ? `已派给${intent.assigneeName}：${shortContent(intent.content)}`
      : `已记录团队待办：${shortContent(intent.content)}`,
    todoId: id || undefined,
    caseId: caseId || undefined
  };
}

async function readBack(
  gateway: TeamTodoGateway,
  expected: CreateTeamTodoInput,
  expectedTodoId = ''
): Promise<{ todo: TeamTodoRecordLike | null; conflict: boolean; conflictTodo?: TeamTodoRecordLike }> {
  const overview = await gateway.getTeamTodoOverview();
  const matches = todosForOperation(overview, expected.operationId);
  const divergent = matches.find((todo) => !sameCreateRequest(todo, expected));
  if (divergent) return { todo: null, conflict: true, conflictTodo: divergent };
  const todo = matches.find((candidate) => expectedTodoId && todoId(candidate) === expectedTodoId) || matches[0] || null;
  return { todo, conflict: false };
}

/**
 * 返回 handled=false 表示普通问题/其它聊天，应继续 answerGlobally。
 * 所有失败分支都不得调用 createTeamTodo 后谎称成功。
 */
export async function handleTeamTodoCommand(
  rawText: string,
  options: TeamTodoCommandOptions
): Promise<TeamTodoCommandResult> {
  const text = rawText.trim();
  const slashIntent = parseSlashIntent(text);
  if (!slashIntent && !isTeamTodoCandidate(text)) return { handled: false };

  let intent: TeamTodoIntent;
  if (slashIntent) {
    intent = slashIntent;
  } else {
    try {
      const classify = options.classifyIntent || classifyTeamTodoIntent;
      const classified = await classify(rawText);
      // 测试与自定义 gateway 可直接返回对象；生产分类器已完成同样的严格校验。
      intent =
        typeof classified === 'string'
          ? parseTeamTodoIntent(classified, rawText)
          : parseTeamTodoIntent(JSON.stringify(classified), rawText);
    } catch (err) {
      return {
        handled: true,
        text: `暂时无法确认待办意图，未创建。${err instanceof Error ? err.message : String(err)}。可改用 /团队待办 <内容> 或 /派活 <姓名> <内容>。`
      };
    }
  }

  if (intent.kind !== 'team_todo') return { handled: false };
  if (!intent.content) return { handled: true, text: emptyContentText(intent) };

  let gateway: TeamTodoGateway;
  try {
    gateway = options.gateway || (await defaultGateway());
  } catch (err) {
    return {
      handled: true,
      text: `团队待办服务暂不可用，未创建：${err instanceof Error ? err.message : String(err)}`
    };
  }

  const fromUserId = options.message?.fromUserId || options.sender?.fromUserId || '';
  let recorder: TeamPersonLike | null;
  try {
    recorder = fromUserId.trim() ? await gateway.resolveWechatUser(fromUserId) : null;
  } catch (err) {
    return {
      handled: true,
      text: `无法核对微信绑定，未创建待办：${err instanceof Error ? err.message : String(err)}`
    };
  }
  const recordedByPersonKey = personKey(recorder);
  if (!recorder || !recordedByPersonKey) {
    return {
      handled: true,
      text: '请先在设置页把当前微信账号绑定到团队成员，再创建团队待办。本次未创建。'
    };
  }

  let overview: unknown;
  try {
    overview = await gateway.getTeamTodoOverview();
  } catch (err) {
    return {
      handled: true,
      text: `读取团队成员失败，未创建待办：${err instanceof Error ? err.message : String(err)}`
    };
  }

  let assigneePersonKey = recordedByPersonKey;
  if (intent.assigneeName !== undefined) {
    const matches = overviewMembers(overview).filter(
      (member) =>
        member.available !== false &&
        personKey(member) &&
        personNames(member).includes(intent.assigneeName || '')
    );
    if (!matches.length) {
      return {
        handled: true,
        text: `团队成员中没有精确匹配「${intent.assigneeName}」，未创建待办。请核对姓名后重试。`
      };
    }
    if (matches.length !== 1) {
      return {
        handled: true,
        text: `「${intent.assigneeName}」匹配到多名团队成员，未创建待办。请使用能唯一区分成员的完整姓名。`
      };
    }
    assigneePersonKey = personKey(matches[0]);
  }

  let targetCase: TeamTodoCaseLite | undefined;
  if (intent.caseName && options.loadCases) {
    try {
      targetCase = exactUniqueCase(intent.caseName, options.loadCases());
    } catch {
      // 案件关联只是可选快照，读取失败或匹配不唯一都不阻断待办。
    }
  }

  const operationId = wechatTodoOperationId(rawText, options.sender, options.message);
  const request: CreateTeamTodoInput = {
    content: intent.content,
    recordedByPersonKey,
    assigneePersonKey,
    operationId,
    source: 'wechat',
    dueAt: intent.dueAt,
    caseId: targetCase?.id,
    caseNameSnapshot: targetCase?.name
  };
  const duplicates = todosForOperation(overview, operationId);
  const divergent = duplicates.find((todo) => !sameCreateRequest(todo, request));
  if (divergent) return operationConflict(divergent);
  const duplicate = duplicates[0];
  if (duplicate) return successResult(intent, duplicate, targetCase?.id);

  let created: TeamTodoRecordLike | null;
  try {
    created = unwrapTodo(await gateway.createTeamTodo(request));
  } catch (err) {
    // 写结果不明时按完整请求回查；字段不一致必须报冲突，不能只凭 operationId 宣称成功。
    try {
      const existing = await readBack(gateway, request);
      if (existing.conflict) return operationConflict(existing.conflictTodo);
      if (existing.todo) return successResult(intent, existing.todo, targetCase?.id);
    } catch {
      // 落入统一的不确定回执，不宣称已落盘。
    }
    return {
      handled: true,
      text: `待办写入结果未确认，已尝试回查，仍无法确认是否落盘。请稍后在团队待办中核对，不要重复发送。${err instanceof Error ? `（${err.message}）` : ''}`
    };
  }

  // 成功回执也必须逐项匹配完整请求；只核对 todoId/operationId 会误认其他内容。
  if (created && todoId(created) && todoOperationId(created) === operationId) {
    if (!sameCreateRequest(created, request)) return operationConflict(created);
    return successResult(intent, created, targetCase?.id);
  }
  try {
    const persisted = await readBack(gateway, request, todoId(created));
    if (persisted.conflict) return operationConflict(persisted.conflictTodo);
    if (persisted.todo) return successResult(intent, persisted.todo, targetCase?.id);
  } catch {
    // 下方统一返回未确认，不输出“已记录/已派给”。
  }
  return {
    handled: true,
    text: '待办已提交，但暂未读回落盘记录，不能确认成功。请稍后在团队待办中核对，不要重复发送。'
  };
}
