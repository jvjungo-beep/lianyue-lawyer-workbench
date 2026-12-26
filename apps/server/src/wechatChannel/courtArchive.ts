/**
 * 法院短信整批归档决策。
 *
 * 同一条法院短信只可能是同一个案件的档案：整批 PDF 识别完成后只统一询问
 * 一次「归档 / 暂未归档 / 归档到某案 / 取消」，不逐份发问。
 *
 * 决策解析优先用简单字符串；复杂自然语言才调用现有 AI 模型做意图分类，
 * 不新增正则解析。文件写入复用 fileDelivery 的微信暂存区沙箱与案件目录守卫。
 */
import path from 'node:path';
import { listCaseDirectories } from '../caseFiles.js';
import { getPublicSettings } from '../config.js';
import { getCaseRow, listCases } from '../db.js';
import { isCaseUnderExcludedSyncRoot } from '../excludedSyncRoots.js';
import { normalizeCaseNumber } from '../intakeEngine.js';
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';
import { completeStandaloneTodosBySourceIntakeId, listStandaloneTodos } from '../standaloneTodoService.js';
import { createDeadline } from '../workflowService.js';
import { sendText } from './ilinkClient.js';
import { recallCasesForCourtBatch } from './courtCaseMatcher.js';
import { findWechatCourtSource, rememberWechatCourtSource } from './courtSources.js';
import { recommendArchiveFolder, type StandaloneTodoRecord } from '@litigation/shared';
import type { WechatCredentials } from './store.js';
import {
  resolveSuggestedFolder,
  standardFolderForDocType
} from './documentIntake.js';
import {
  archiveWechatFileToCaseFolder,
  stageWechatFileToUnarchived
} from './fileDelivery.js';
import {
  readState,
  writeState,
  type LastFocusedWechatCase,
  type PendingCourtCandidateCase,
  type PendingCourtIntakeBatch,
  type PendingCourtIntakeItem
} from './store.js';

export type CourtDecisionAction = 'archive' | 'stage' | 'assign_case' | 'cancel' | 'other';

export interface CourtDecisionIntent {
  action: CourtDecisionAction;
  caseKeyword?: string;
  reason?: string;
}

export interface CourtDecisionDeps {
  cases?: Array<{ id: string; name: string; caseNumber?: string; excluded?: boolean }>;
  classify?: (text: string, batch: PendingCourtIntakeBatch) => Promise<CourtDecisionIntent | null>;
  archiveFile?: typeof archiveWechatFileToCaseFolder;
  stageFile?: typeof stageWechatFileToUnarchived;
  createDeadlineFn?: typeof createDeadline;
  completeStandaloneFn?: typeof completeStandaloneTodosBySourceIntakeId;
  listCaseDirectoriesFn?: (caseId: string) => string[];
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function unique(items: string[]): string[] {
  return Array.from(new Set(items.filter(Boolean)));
}

function activeBatches(from: string): PendingCourtIntakeBatch[] {
  return readState().pendingCourtIntakes[from] || [];
}

function saveBatches(from: string, batches: PendingCourtIntakeBatch[]): void {
  const state = readState();
  const next = batches.filter((batch) => batch.status !== 'done').slice(-10);
  if (next.length) state.pendingCourtIntakes = { ...state.pendingCourtIntakes, [from]: next };
  else {
    const { [from]: _removed, ...rest } = state.pendingCourtIntakes;
    state.pendingCourtIntakes = rest;
  }
  writeState(state);
}

export function appendCourtIntakeBatch(from: string, batch: PendingCourtIntakeBatch): void {
  const batches = activeBatches(from);
  const existing = batches.findIndex((item) => item.id === batch.id);
  const next = existing >= 0
    ? batches.map((item) => (item.id === batch.id ? mergeBatch(item, batch) : item))
    : [...batches, batch];
  saveBatches(from, next);
}

function mergeBatch(current: PendingCourtIntakeBatch, incoming: PendingCourtIntakeBatch): PendingCourtIntakeBatch {
  const byPath = new Map(current.items.map((item) => [path.resolve(item.filePath), item]));
  for (const item of incoming.items) {
    const key = path.resolve(item.filePath);
    const previous = byPath.get(key);
    byPath.set(key, previous ? { ...previous, ...item } : item);
  }
  return { ...current, ...incoming, items: Array.from(byPath.values()) };
}

export function updateCourtIntakeBatchItem(
  from: string,
  batchId: string,
  filePath: string,
  patch: Partial<PendingCourtIntakeItem>
): PendingCourtIntakeBatch | null {
  const batches = activeBatches(from);
  let updated: PendingCourtIntakeBatch | null = null;
  const next = batches.map((batch) => {
    if (batch.id !== batchId) return batch;
    const target = path.resolve(filePath);
    const items = batch.items.map((item) =>
      path.resolve(item.filePath) === target ? { ...item, ...patch } : item
    );
    updated = { ...batch, items };
    return updated;
  });
  saveBatches(from, next);
  return updated;
}

export function findCourtIntakeBatch(from: string, batchId: string): PendingCourtIntakeBatch | null {
  return activeBatches(from).find((batch) => batch.id === batchId) || null;
}

/** 发送整批汇总问题；所有文书识别完成后只调用一次。 */
export async function finalizeCourtIntakeBatch(params: {
  from: string;
  batchId: string;
  creds: WechatCredentials;
  send?: typeof sendText;
  /** 是否自动把识别结果/提问发给联系人；服务入口显式传 false，默认仅在直接调用时发送。 */
  deliverPrompt?: boolean;
  deps?: CourtDecisionDeps;
}): Promise<void> {
  const deps = params.deps || {};
  const batch = findCourtIntakeBatch(params.from, params.batchId);
  if (!batch) return;
  if (batch.status === 'awaiting_decision') return;
  if (batch.items.some((item) => item.status === 'analyzing')) return;

  const ready = batch.items.filter((item) => item.status === 'ready');
  const failed = batch.items.filter((item) => item.status === 'failed');

  const exactCaseIds = unique(
    ready.filter((item) => item.caseNumberExact && item.matchedCaseId).map((item) => item.matchedCaseId as string)
  );
  let targetCaseId = exactCaseIds.length === 1 ? exactCaseIds[0] : undefined;
  let targetCaseName = targetCaseId
    ? ready.find((item) => item.matchedCaseId === targetCaseId)?.matchedCaseName
    : undefined;
  let diskVerifiedEvidence: string | undefined;
  let candidateCases: PendingCourtCandidateCase[] = [];

  // 未精确命中案号时，合并整批文书的案号、当事人（含公司字号简称）、案由与法院做多维召回与卷内案号核验。
  if (exactCaseIds.length === 0 && ready.length > 0) {
    const recall = await recallCasesForCourtBatch(
      {
        caseNumbers: ready.map((item) => item.caseNumber || '').filter(Boolean),
        parties: ready.flatMap((item) => item.parties || []),
        causeOfAction: ready.map((item) => item.causeOfAction || '').filter(Boolean),
        courts: ready.map((item) => item.court || '').filter(Boolean),
        summaries: ready.map((item) => item.summary || '').filter(Boolean)
      },
      {
        cases: deps.cases,
        verifyOnDisk: !deps.cases
      }
    );
    if (recall.exactCase) {
      targetCaseId = recall.exactCase.id;
      targetCaseName = recall.exactCase.name;
      diskVerifiedEvidence = recall.exactCase.evidenceFile;
    } else if (recall.candidates.length > 0) {
      candidateCases = recall.candidates;
    }
  }
  const suspected = ready.find((item) => item.matchedCaseId && !item.caseNumberExact);

  // 同一条短信只对应一个案件：整批共享目标案件；若出现多个不同案号则
  // 按歧义处理，不替律师猜。逐份补齐目标案件下的建议目录。
  if (targetCaseId) {
    for (const item of ready) {
      // 同一条短信整批共享目标案件，逐份按该案真实目录重新落建议目录。
      item.suggestedFolderPath = targetFolderFor(item, targetCaseId, deps, false);
    }
  }

  const suggestedFolders = unique(ready.map((item) => item.suggestedFolderPath || '').filter(Boolean));
  const todoTitles = unique(ready.flatMap((item) => item.todoTitles)).slice(0, 4);

  const lines: string[] = [
    `【本批 ${batch.items.length} 份法院文书识别完成】`,
    ...batch.items.map((item) => {
      if (item.status === 'failed') {
        return `• ${item.fileName} — 识别未完成：${(item.error || '未知原因').slice(0, 50)}`;
      }
      const hearing = item.hearing?.date ? `（开庭 ${item.hearing.date}）` : '';
      return `• ${item.fileName} — ${item.docType}${hearing}`;
    })
  ];
  if (failed.length) lines.push(`（${failed.length} 份识别未完成，文件仍在暂存区，仍可整批归档/暂存）`);

  if (exactCaseIds.length > 1) {
    lines.push('', '【关联案件】同一短信识别出多个不同案号，暂不能自动确定案件，请直接告诉我应归入哪个案件。');
  } else if (targetCaseId) {
    const matchTag = diskVerifiedEvidence
      ? `卷内文书案号精确匹配：${diskVerifiedEvidence}`
      : '案号精确匹配';
    lines.push('', `【关联案件】${targetCaseName || '已匹配案件'}（${matchTag}）`);
    if (suggestedFolders.length) {
      lines.push(`【建议归档】${suggestedFolders.join('；')}`);
    }
    lines.push(
      '',
      `【是否归档】是否把本批文书归档到「${targetCaseName || '该案'}」？回复「归档」确认整批归档；回复「暂未归档」整批放入暂存目录。`
    );
  } else if (candidateCases.length > 0) {
    lines.push(
      '',
      '【关联案件】未匹配到案件号，按当事人/案由检索到以下候选案件：',
      ...candidateCases.map(
        (candidate, idx) =>
          `${idx + 1}. ${candidate.caseName}${candidate.caseNumber ? `（${candidate.caseNumber}）` : ''}${
            candidate.reasons.length ? ` — ${candidate.reasons.join('；')}` : ''
          }`
      ),
      '请回复编号（如「1」）、完整案件名或案号确认归档，或回复「暂未归档」整批放入暂存目录。'
    );
  } else if (suspected) {
    lines.push(
      '',
      `【关联案件】未匹配到案件号，仅按当事人疑似「${suspected.matchedCaseName || '未知案件'}」。`,
      '请直接告诉我应归入哪个案件（案件名或案号），或回复「暂未归档」整批放入暂存目录。'
    );
  } else {
    lines.push(
      '',
      '【关联案件】未匹配到案件号。',
      '请直接告诉我应归入哪个案件（案件名或案号），或回复「暂未归档」整批放入暂存目录。'
    );
  }
  if (todoTitles.length) lines.push('', `【已登记待办】${todoTitles.join('；')}`);
  const unconfirmedAppeals = ready.filter((item) => item.appealDeadline && !item.appealDeadline.receiptDateConfirmed);
  if (unconfirmedAppeals.length) {
    const daysHint = unconfirmedAppeals.some((item) => item.appealDeadline?.isCriminal) ? '刑事 10 日 / 民事行政 15 日' : '15 日';
    lines.push('', `【待确认送达日】检测到一审判决书，请确认您实际收到/送达判决书的日期（落款日期往往不是收到日期），确认后再按 ${daysHint} 设置上诉期届满提醒。`);
  }
  const settings = getPublicSettings();
  if (!settings.unarchivedFolderConfigured) {
    lines.push('', `【暂存目录】尚未在初始设置中选择，当前使用默认目录：${settings.unarchivedFolderPath}`);
  }

  const question = lines.join('\n').slice(0, 1200);
  // 只有明确要求才允许把识别结果或询问发给联系人；缺省不自动外发（安全默认）。
  const deliverPrompt = params.deliverPrompt === true;
  const updated: PendingCourtIntakeBatch = {
    ...batch,
    status: 'awaiting_decision',
    targetCaseId,
    targetCaseName,
    candidateCases: candidateCases.length ? candidateCases : undefined,
    question,
    promptDelivered: deliverPrompt
  };
  saveBatches(params.from, activeBatches(params.from).map((item) => (item.id === batch.id ? updated : item)));

  if (!deliverPrompt) return;
  const send = params.send || sendText;
  try {
    await send({
      baseUrl: params.creds.baseUrl,
      botToken: params.creds.botToken,
      to: params.from,
      text: question,
      maxLength: 1200
    });
  } catch {
    // 发送失败不回滚状态；用户下次消息仍可触发决策处理。
  }
}

function caseCandidates(keyword: string, deps: CourtDecisionDeps): Array<{ id: string; name: string; caseNumber?: string }> {
  const cases = (deps.cases || listCases().filter((item) => !item.excluded))
    .filter((item) => !('excluded' in item) || !item.excluded);
  const match = (raw: string) => {
    const key = raw.trim().toLowerCase();
    if (!key) return [] as Array<{ id: string; name: string; caseNumber?: string }>;
    const values = (item: { id: string; name: string; caseNumber?: string }) =>
      [item.name, item.caseNumber || '', item.id].filter(Boolean);
    const exact = cases.filter((item) => values(item).some((value) => value.trim().toLowerCase() === key));
    if (exact.length) return exact;
    return cases.filter((item) => values(item).some((value) => value.toLowerCase().includes(key)));
  };
  const direct = match(keyword);
  if (direct.length) return direct;
  // 用户常说「归档到张三案」，案件名本身通常已经包含「诉」，末尾的「案」
  // 不应成为匹配障碍。
  const trimmed = keyword.trim();
  if (trimmed.endsWith('案') && trimmed.length > 1) return match(trimmed.slice(0, -1));
  return [];
}

const FOCUSED_CASE_TTL_MS = 15 * 60 * 1000;

const DEICTIC_CASE_KEYWORDS = [
  '这个项目', '这个案件', '这个案子', '这个文件夹', '该项目', '该案', '该案件',
  '上面那个', '刚才那个', '上面这个', '刚才这个', '那个项目', '那个案子', '那个案件', '这个'
];

/** 记录某微信发送人最近一次明确锁定的案件（用于「放到这个项目」指代消解）。 */
export function rememberWechatFocusedCase(from: string, caseId: string, caseName: string): void {
  if (!from || !caseId || !caseName) return;
  const state = readState();
  state.lastFocusedCases = {
    ...(state.lastFocusedCases || {}),
    [from]: { caseId, caseName, updatedAt: new Date().toISOString() }
  };
  writeState(state);
}

/** 读取 15 分钟内有效的最近锁定案件。 */
export function getRecentWechatFocusedCase(
  from: string,
  maxAgeMs = FOCUSED_CASE_TTL_MS
): LastFocusedWechatCase | null {
  if (!from) return null;
  const entry = readState().lastFocusedCases?.[from];
  if (!entry) return null;
  const ts = Date.parse(entry.updatedAt);
  if (!Number.isFinite(ts) || Date.now() - ts > maxAgeMs) return null;
  return entry;
}

/** 为微信主 Agent 生成当前待归档法院文书上下文，避免主 Agent 误判为「查字段」。 */
export function formatPendingCourtContextForAgent(from: string): string | null {
  if (!from) return null;
  const batches = activeBatches(from);
  const awaiting = [...batches].reverse().find((batch) => batch.status === 'awaiting_decision');
  if (!awaiting) return null;
  const files = awaiting.items.map((item) => item.fileName).join('、');
  const caseNumbers = unique(awaiting.items.map((item) => item.caseNumber || '').filter(Boolean));
  const parties = unique(awaiting.items.flatMap((item) => item.parties || []));
  const lines = [
    '【当前待归档法院文书（正在等待用户确认应归入哪个案件）】',
    `- 文件：${files}`,
    ...(caseNumbers.length ? [`- 文书案号：${caseNumbers.join('、')}`] : []),
    ...(parties.length ? [`- 文书当事人：${parties.join('、')}`] : []),
    ...(awaiting.targetCaseName ? [`- 已精确匹配案件：${awaiting.targetCaseName}`] : []),
    ...(awaiting.candidateCases?.length
      ? [
          `- 已检索到的候选案件：${awaiting.candidateCases
            .map((c, idx) => `${idx + 1}. ${c.caseName}${c.reasons.length ? `（${c.reasons.join('；')}）` : ''}`)
            .join(' | ')}`
        ]
      : []),
    '如果用户当前消息是在让你帮忙查找、确认或指定这批法院文书应归入哪个案件，请直接检索案卷并明确给出推荐的台账案件名（及 caseId），提示用户回复「放到这个项目」或「归档到<案件名>」即可归档，不要把用户的消息误判为查询单一字段。'
  ];
  return lines.join('\n');
}

function isDeicticCaseKeyword(keyword: string): boolean {
  const clean = keyword.trim();
  if (!clean) return false;
  return DEICTIC_CASE_KEYWORDS.some((token) => clean === token || clean.startsWith(token));
}

function stripTrailingFolderWords(raw: string): string {
  let value = raw.trim();
  const tails = [
    '这个文件夹里去', '这个文件夹里', '这个文件夹中', '这个文件夹',
    '文件夹里去', '文件夹里', '文件夹中', '文件夹',
    '这个项目里去', '这个项目里', '这个项目',
    '项目文件夹里去', '项目文件夹里', '项目文件夹',
    '里面去', '里去', '里面', '里', '中', '去', '吧'
  ];
  let changed = true;
  while (changed && value.length > 0) {
    changed = false;
    for (const tail of tails) {
      if (value.endsWith(tail) && value.length > tail.length) {
        value = value.slice(0, -tail.length).trim();
        changed = true;
        break;
      }
    }
  }
  return value;
}

function parseCandidateIndex(text: string, maxCount: number): number | null {
  if (maxCount <= 0) return null;
  const compact = text.trim().split(' ').join('').split('\n').join('').split('\t').join('');
  if (!compact) return null;
  const prefixes = ['归档到第', '归档到', '归入第', '归入', '放到第', '放到', '存到第', '存到', '选第', '选', '第'];
  let rest = compact;
  for (const prefix of prefixes) {
    if (rest.startsWith(prefix)) {
      rest = rest.slice(prefix.length);
      break;
    }
  }
  for (const suffix of ['个', '号', '项', '吧']) {
    if (rest.endsWith(suffix)) {
      rest = rest.slice(0, -suffix.length);
      break;
    }
  }
  if (!/^\d{1,2}$/.test(rest)) return null;
  const num = Number(rest);
  if (!Number.isInteger(num) || num < 1 || num > maxCount) return null;
  return num - 1;
}

function caseKeywordOf(text: string): string | undefined {
  const prefixes = ['归档到', '归入', '放到', '存入', '存到'];
  const trimmed = text.trim();
  for (const prefix of prefixes) {
    const idx = trimmed.indexOf(prefix);
    if (idx < 0) continue;
    // 允许前面出现简短口语主语（如「你就放到...」「你把刚才收到的传票放到...」），但避免长篇普通提问误命中
    if (idx > 20) continue;
    const rest = trimmed.slice(idx + prefix.length).trim();
    if (!rest) return undefined;
    const stopAt = [rest.indexOf('，'), rest.indexOf(','), rest.indexOf('。'), rest.indexOf('；'), rest.indexOf(';')]
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)[0];
    const segment = (stopAt === undefined ? rest : rest.slice(0, stopAt)).trim();
    if (!segment) return undefined;
    if (isDeicticCaseKeyword(segment)) return segment;
    const cleaned = stripTrailingFolderWords(segment);
    return cleaned || segment;
  }
  return undefined;
}

/** 简单回复直接判定；复杂自然语言交给 AI 分类。全部不使用正则。 */
export function simpleCourtIntent(text: string): CourtDecisionIntent | null {
  const compact = text.trim().split(' ').join('').split('\n').join('').split('\t').join('');
  if (!compact) return null;
  if (
    compact.includes('暂未归档') ||
    compact.includes('暂存') ||
    compact.includes('先不归档')
  ) {
    return { action: 'stage', reason: '用户要求暂存' };
  }
  if (['取消', '不要', '算了', '否', '丢弃', '删除'].includes(compact)) {
    return { action: 'cancel', reason: '用户取消本次归档选择' };
  }
  // 只把明确的归档词当作法院批次确认；「确认/好/是」留给通用下载的
  // pendingArchive 状态机，避免两类待确认互相抢占。
  if (compact === '归档' || compact === '归档吧' || compact === '确认归档') {
    return { action: 'archive', reason: '用户确认归档' };
  }
  const keyword = caseKeywordOf(compact);
  if (keyword) {
    if (keyword.includes('暂未归档') || keyword.includes('暂存')) {
      return { action: 'stage', reason: '用户要求暂存' };
    }
    return { action: 'assign_case', caseKeyword: keyword, reason: '用户指定案件' };
  }
  return null;
}

async function classifyCourtIntent(
  text: string,
  batch: PendingCourtIntakeBatch,
  deps: CourtDecisionDeps
): Promise<CourtDecisionIntent | null> {
  if (deps.classify) return deps.classify(text, batch);
  const simple = simpleCourtIntent(text);
  if (simple) return simple;
  // 只有可能涉及归档决策的句子才调用模型，避免把普通提问误判成归档。
  const hints = ['归档', '归入', '暂存', '暂未', '取消', '放到', '存到', '存入'];
  if (!hints.some((hint) => text.includes(hint))) return null;
  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) return null;
  try {
    const client = createModelClient(model);
    const completion = await client.chat.completions.create({
      ...getModelRequestDefaults(model),
      messages: [
        {
          role: 'system',
          content: [
            '你是微信法院文书归档决策解析器。根据待处理文书和用户回复，只输出一个 JSON 对象：',
            '{"action":"archive|stage|assign_case|cancel|other","caseKeyword":"用户指定的案件名或案号，没有则 null","reason":"一句话"}',
            'archive=同意归档到已匹配案件；stage=放入暂未归档/暂存/先不归档；assign_case=用户指定了案件；cancel=明确取消或丢弃；other=与归档决策无关。',
            '不要猜测案件；用户没有明确案件时就填 null。'
          ].join('\n')
        },
        {
          role: 'user',
          content: `待处理文书：${batch.items.map((item) => item.fileName).join('、')}\n已匹配案件：${batch.targetCaseName || '无'}\n用户回复：${text}`
        }
      ],
      response_format: { type: 'json_object' },
      temperature: 0
    });
    const raw = completion.choices[0]?.message?.content || '{}';
    const parsed = JSON.parse(raw) as { action?: unknown; caseKeyword?: unknown; reason?: unknown };
    const action = parsed.action;
    if (action !== 'archive' && action !== 'stage' && action !== 'assign_case' && action !== 'cancel' && action !== 'other') {
      return null;
    }
    return {
      action,
      caseKeyword: typeof parsed.caseKeyword === 'string' ? parsed.caseKeyword.trim() : undefined,
      reason: typeof parsed.reason === 'string' ? parsed.reason : undefined
    };
  } catch {
    return null;
  }
}

function targetFolderFor(
  item: PendingCourtIntakeItem,
  caseId: string,
  deps: CourtDecisionDeps,
  useStored = true
): string {
  if (useStored && item.suggestedFolderPath) return item.suggestedFolderPath;
  const standard = item.suggestedStandardFolder || standardFolderForDocType(item.docType);
  const dirs = deps.listCaseDirectoriesFn ? deps.listCaseDirectoriesFn(caseId) : listCaseDirectories(caseId);
  return resolveSuggestedFolder(standard, item.docType || '法院文书', item.fileName, dirs);
}

/** 后台识别阶段不写业务待办；真正归档/暂存时按已冻结的识别结果补建庭期、保全与上诉提醒。 */
function createTodosFromTrackedItem(
  item: PendingCourtIntakeItem,
  caseId: string,
  caseName: string,
  deps: CourtDecisionDeps,
  batchId?: string
): void {
  const create = deps.createDeadlineFn || createDeadline;
  const normalizedCaseKey = item.caseNumber ? normalizeCaseNumber(item.caseNumber) : '';
  const dedupeKey = batchId
    ? `wechat-batch:${batchId}:${normalizedCaseKey || item.docType || '法院文书'}`
    : item.standaloneSourceId || `wechat-court:${item.id}`;
  const safeCreate = (input: Parameters<typeof createDeadline>[0]) => {
    try {
      create(input);
    } catch {
      // 单项提醒写入失败不阻断其余已识别提醒；原件已入卷，可在工作台核对补齐。
    }
  };
  if (item.hearing?.date) {
    safeCreate({
      caseId,
      eventType: '开庭',
      title: `开庭：${caseName}`,
      eventDate: item.hearing.date,
      eventTime: item.hearing.time || undefined,
      place: item.hearing.place || undefined,
      notes: `微信法院短信归档转入：${item.fileName}${item.hearing.quote ? `；原文：${item.hearing.quote}` : ''}`,
      operationId: `${dedupeKey}:hearing:${item.hearing.date}:case`
    });
  }
  for (const expiry of item.preservationExpiries || []) {
    safeCreate({
      caseId,
      eventType: '保全到期',
      title: `保全到期：${caseName}`,
      eventDate: expiry.eventDate,
      notes: `微信法院短信归档转入：${item.fileName}${expiry.quote ? `；原文：${expiry.quote}` : ''}`,
      propertySummary: expiry.propertySummary,
      operationId: `${dedupeKey}:preservation:${expiry.eventDate}:case`
    });
  }
  if (item.appealDeadline?.eventDate) {
    safeCreate({
      caseId,
      eventType: '上诉',
      title: item.appealDeadline.title || `一审判决上诉期届满：${caseName}`,
      eventDate: item.appealDeadline.eventDate,
      notes: `微信法院短信归档转入：${item.fileName}${item.appealDeadline.notes ? `；${item.appealDeadline.notes}` : ''}`,
      operationId: `${dedupeKey}:appeal:${item.appealDeadline.eventDate}:${item.appealDeadline.receiptDateConfirmed ? 'due' : 'confirm'}:case`
    });
  }
}

function moveStandaloneTodosToCase(
  item: PendingCourtIntakeItem,
  caseId: string,
  caseName: string,
  deps: CourtDecisionDeps,
  batchId?: string
): void {
  if (!item.standaloneSourceId) {
    createTodosFromTrackedItem(item, caseId, caseName, deps, batchId);
    return;
  }
  const create = deps.createDeadlineFn || createDeadline;
  const completeStandalone = deps.completeStandaloneFn || completeStandaloneTodosBySourceIntakeId;
  const normalizedCaseKey = item.caseNumber ? normalizeCaseNumber(item.caseNumber) : '';
  const dedupeKey = batchId
    ? `wechat-batch:${batchId}:${normalizedCaseKey || item.docType || '法院文书'}`
    : item.standaloneSourceId;
  try {
    if (item.hearing?.date) {
      try {
        create({
          caseId,
          eventType: '开庭',
          title: `开庭：${caseName}`,
          eventDate: item.hearing.date,
          eventTime: item.hearing.time || undefined,
          place: item.hearing.place || undefined,
          notes: `微信法院短信归档转入：${item.fileName}${item.hearing.quote ? `；原文：${item.hearing.quote}` : ''}`,
          operationId: `${dedupeKey}:hearing:${item.hearing.date}:case`
        });
      } catch {
        // 材料已归档；待办转换失败不回滚文件，保留原未立项待办。
        return;
      }
    }
    for (const expiry of item.preservationExpiries || []) {
      try {
        create({
          caseId,
          eventType: '保全到期',
          title: `保全到期：${caseName}`,
          eventDate: expiry.eventDate,
          notes: `微信法院短信归档转入：${item.fileName}${expiry.quote ? `；原文：${expiry.quote}` : ''}`,
          propertySummary: expiry.propertySummary,
          operationId: `${dedupeKey}:preservation:${expiry.eventDate}:case`
        });
      } catch {
        return;
      }
    }
    if (item.appealDeadline?.eventDate) {
      try {
        create({
          caseId,
          eventType: '上诉',
          title: item.appealDeadline.title || `一审判决上诉期届满：${caseName}`,
          eventDate: item.appealDeadline.eventDate,
          notes: `微信法院短信归档转入：${item.fileName}${item.appealDeadline.notes ? `；${item.appealDeadline.notes}` : ''}`,
          operationId: `${dedupeKey}:appeal:${item.appealDeadline.eventDate}:${item.appealDeadline.receiptDateConfirmed ? 'due' : 'confirm'}:case`
        });
      } catch {
        return;
      }
    }
    try {
      create({
        caseId,
        eventType: '法院文书',
        title: `处理法院文书：${item.docType || '法院文书'}`,
        eventDate: todayLocal(),
        notes: `微信法院短信归档转入：${item.fileName}`,
        operationId: `${dedupeKey}:process:${item.docType || '法院文书'}:case`
      });
    } catch {
      // 材料已归档，保留原处理待办直至转换成功。
      return;
    }
    completeStandalone(item.standaloneSourceId);
  } catch {
    // 保留原未立项待办，避免丢失提醒
  }
}

function batchSummary(batch: PendingCourtIntakeBatch): string {
  return batch.items.map((item) => item.fileName).join('、');
}

const archivingCourtSources = new Set<string>();

export function recommendWechatCourtArchive(item: PendingCourtIntakeItem, caseId: string) {
  const row = getCaseRow(caseId);
  if (!row || row.profile.excluded || isCaseUnderExcludedSyncRoot(row.rootPath)) throw new Error('案件不存在或已从看板移出');
  if (item.archivedCaseId && item.archivedCaseId !== caseId) throw new Error('这份文书已入卷，请选择原归档案件继续转入待办');
  const suggestion = recommendArchiveFolder({
    targetFolderPath: item.suggestedStandardFolder || standardFolderForDocType(item.docType),
    docType: item.docType || '法院文书',
    fileName: item.fileName,
    realDirs: listCaseDirectories(caseId)
  });
  return { ...suggestion, caseId };
}

export async function archiveStandaloneWechatTodo(
  todo: StandaloneTodoRecord,
  caseId: string,
  confirmedFolder: string,
  writeDeadline: (input: Parameters<typeof createDeadline>[0]) => unknown | Promise<unknown> = createDeadline
) {
  const item = findWechatCourtSource(todo);
  if (!item || !item.standaloneSourceId) throw new Error('未找到可核验的微信文书原件');
  const source = item.standaloneSourceId;
  if (todo.status !== 'pending' || archivingCourtSources.has(source)) throw new Error('这份文书已处理或正在归档');
  const suggestion = recommendWechatCourtArchive(item, caseId);
  if (confirmedFolder !== suggestion.folderPath) throw new Error('归档目录建议已变化，请重新选择案件并确认');
  archivingCourtSources.add(source);
  try {
    const result = await archiveWechatFileToCaseFolder({ ...item, caseId, folderPath: confirmedFolder });
    rememberWechatCourtSource({ ...item, archivedCaseId: caseId });
    // Remove the individual item from any pending WeChat decision after the copy.
    const state = readState();
    for (const [owner, batches] of Object.entries(state.pendingCourtIntakes)) {
      state.pendingCourtIntakes[owner] = batches.map(batch => ({
        ...batch,
        items: batch.items.filter(entry => entry.standaloneSourceId !== source)
      })).filter(batch => batch.items.length > 0);
    }
    writeState(state);
    if (result.warning) return { ...result, warning: `${result.warning}；未立项待办仍保留` };
    try {
      for (const entry of listStandaloneTodos().filter(record => record.sourceIntakeId === source)) {
        const operation = entry.operationId || '';
        const eventType = operation.startsWith(`${source}:hearing:`) ? '开庭'
          : operation.startsWith(`${source}:preservation:`) ? '保全到期'
            : (operation.startsWith(`${source}:appeal:`) || operation.includes(':appeal:')) ? '上诉'
              : '法院文书';
        await writeDeadline({
          caseId, eventType, title: entry.title, eventDate: entry.eventDate, eventTime: entry.eventTime,
          place: entry.place, notes: entry.notes, sourceDocId: result.docId,
          propertySummary: eventType === '保全到期' ? item.preservationExpiries?.find(expiry => expiry.eventDate === entry.eventDate)?.propertySummary : undefined,
          operationId: operation ? `${operation}:case` : `${source}:${entry.id}:case`
        });
      }
      completeStandaloneTodosBySourceIntakeId(source);
    } catch (error) {
      return { ...result, warning: `材料已归档，未立项待办仍保留：${error instanceof Error ? error.message : String(error)}` };
    }
    return result;
  } finally {
    archivingCourtSources.delete(source);
  }
}

async function archiveBatch(
  from: string,
  batch: PendingCourtIntakeBatch,
  caseId: string,
  caseName: string,
  deps: CourtDecisionDeps
): Promise<{ text: string; ok: boolean }> {
  const archive = deps.archiveFile || archiveWechatFileToCaseFolder;
  const done: string[] = [];
  const failed: string[] = [];
  let remaining = batch.items.filter((item) => item.status !== 'done');
  for (const item of remaining) {
    if (item.status === 'analyzing') continue;
    const source = item.standaloneSourceId;
    if (source && archivingCourtSources.has(source)) {
      failed.push(`${item.fileName}：工作台正在处理`);
      continue;
    }
    if (source) archivingCourtSources.add(source);
    try {
      const folderPath = targetFolderFor(item, caseId, deps, caseId === batch.targetCaseId);
      const result = await archive({ filePath: item.filePath, caseId, folderPath, fileName: item.fileName });
      if (source && !deps.archiveFile) rememberWechatCourtSource({ ...item, archivedCaseId: caseId });
      if (!result.warning) moveStandaloneTodosToCase(item, caseId, caseName, deps, batch.id);
      done.push(`${item.fileName} → ${result.relPath}`);
      item.status = 'done';
      item.suggestedFolderPath = folderPath;
    } catch (err) {
      failed.push(`${item.fileName}：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (source) archivingCourtSources.delete(source);
    }
  }
  remaining = remaining.filter((item) => item.status !== 'done');
  if (remaining.some((item) => item.status !== 'done')) {
    saveBatches(from, activeBatches(from).map((item) =>
      item.id === batch.id ? { ...item, status: 'awaiting_decision', items: remaining } : item
    ));
  } else {
    saveBatches(from, activeBatches(from).filter((item) => item.id !== batch.id));
  }
  const lines = [
    `已归档 ${done.length} 份到「${caseName}」：`,
    ...done.map((item) => `• ${item}`)
  ];
  if (failed.length) lines.push('', '以下文书归档失败，仍保留在待处理批次：', ...failed.map((item) => `• ${item}`));
  return { text: lines.join('\n').slice(0, 1200), ok: failed.length === 0 };
}

async function stageBatch(
  from: string,
  batch: PendingCourtIntakeBatch,
  deps: CourtDecisionDeps
): Promise<{ text: string }> {
  const stage = deps.stageFile || stageWechatFileToUnarchived;
  const done: string[] = [];
  const failed: string[] = [];
  for (const item of batch.items) {
    if (item.status === 'analyzing' || item.status === 'done') continue;
    try {
      const result = stage({ filePath: item.filePath });
      done.push(`${item.fileName} → ${result.absPath}`);
      item.status = 'done';
    } catch (err) {
      failed.push(`${item.fileName}：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const remaining = batch.items.filter((item) => item.status !== 'done');
  if (remaining.length) {
    saveBatches(from, activeBatches(from).map((item) =>
      item.id === batch.id ? { ...item, status: 'awaiting_decision', items: remaining } : item
    ));
  } else {
    saveBatches(from, activeBatches(from).filter((item) => item.id !== batch.id));
  }
  const lines = [
    `已放入「暂未归档」暂存目录 ${done.length} 份：`,
    ...done.map((item) => `• ${item}`),
    '',
    '待办已保留；后续可在工作台继续归档到案件。'
  ];
  if (failed.length) lines.push('', '以下文书暂存失败：', ...failed.map((item) => `• ${item}`));
  return { text: lines.join('\n').slice(0, 1200) };
}

/** 处理微信回复中的整批归档决策；返回 handled=false 时继续走原 agent。 */
export async function handlePendingCourtIntakeReply(params: {
  text: string;
  from: string;
  deps?: CourtDecisionDeps;
}): Promise<{ handled: boolean; text?: string }> {
  const deps = params.deps || {};
  const allBatches = activeBatches(params.from);
  // 只自动拦截确实问过联系人的批次；未发询问的工作台待预览批次不得吞掉普通聊天，
  // 但允许用户明确说出「归档/暂未归档/归档到某案」时主动触发归档。
  let batches = allBatches.filter((batch) => batch.promptDelivered !== false);
  if (!batches.length && /^(?:归档|暂未归档|放到暂未归档|取消归档|归档到.+|请归档|确认归档)/.test(params.text.trim())) {
    batches = allBatches.filter((batch) => batch.promptDelivered === false);
  }
  if (!batches.length) return { handled: false };

  // 只处理最新的一批：若最新批次仍在识别，先让用户等它，避免把回复误用到
  // 更早的待决策批次上。
  const latest = batches[batches.length - 1];
  if (latest.status === 'analyzing') {
    return {
      handled: true,
      text: '法院文书仍在识别中，全部完成后会统一询问归档方式，请稍候。'
    };
  }
  const awaiting = latest.status === 'awaiting_decision'
    ? latest
    : [...batches].reverse().find((batch) => batch.status === 'awaiting_decision');
  if (!awaiting) return { handled: false };

  // 1) 候选编号快捷确认：回复「1」「归档到1」「选1」等直接归档到对应候选案件。
  const candidateIdx = parseCandidateIndex(params.text, awaiting.candidateCases?.length || 0);
  if (candidateIdx !== null && awaiting.candidateCases?.[candidateIdx]) {
    const picked = awaiting.candidateCases[candidateIdx];
    rememberWechatFocusedCase(params.from, picked.caseId, picked.caseName);
    return {
      handled: true,
      text: (await archiveBatch(params.from, awaiting, picked.caseId, picked.caseName, deps)).text
    };
  }

  let intent = await classifyCourtIntent(params.text, awaiting, deps);

  // 2) 直接回复完整案件名/案号（未写「归档到」前缀）：若精确唯一命中台账案件，直接按指定案件归档。
  if (!intent || intent.action === 'other') {
    const trimmedReply = params.text.trim();
    if (trimmedReply.length >= 4 && !trimmedReply.startsWith('/')) {
      const directMatches = caseCandidates(trimmedReply, deps);
      const exactNameOrNumber = directMatches.filter((item) => {
        const key = trimmedReply.toLowerCase();
        return (
          item.name.trim().toLowerCase() === key ||
          (item.caseNumber && normalizeCaseNumber(item.caseNumber) === normalizeCaseNumber(trimmedReply))
        );
      });
      if (exactNameOrNumber.length === 1) {
        intent = { action: 'assign_case', caseKeyword: exactNameOrNumber[0].name, reason: '用户直接回复了案件名' };
      } else if (trimmedReply.length >= 6 && directMatches.length === 1) {
        intent = { action: 'assign_case', caseKeyword: directMatches[0].name, reason: '用户直接回复了唯一匹配案件' };
      }
    }
  }

  if (!intent || intent.action === 'other') return { handled: false };

  if (intent.action === 'cancel') {
    saveBatches(params.from, batches.filter((batch) => batch.id !== awaiting.id));
    return {
      handled: true,
      text: '已取消本次归档选择。文件仍保留在微信助理暂存区，已登记待办保留，可在工作台查看或完成。'
    };
  }

  if (intent.action === 'stage') {
    return { handled: true, text: (await stageBatch(params.from, awaiting, deps)).text };
  }

  if (intent.action === 'archive') {
    if (!awaiting.targetCaseId || !awaiting.targetCaseName) {
      const focused = getRecentWechatFocusedCase(params.from);
      if (focused) {
        return {
          handled: true,
          text: (await archiveBatch(params.from, awaiting, focused.caseId, focused.caseName, deps)).text
        };
      }
      return {
        handled: true,
        text: `本批文书（${batchSummary(awaiting)}）尚未匹配到可确认的案件号。请回复${
          awaiting.candidateCases?.length ? '候选编号（如「1」）、' : ''
        }「归档到<案件名或案号>」，或回复「暂未归档」放入暂存目录。`
      };
    }
    return {
      handled: true,
      text: (await archiveBatch(params.from, awaiting, awaiting.targetCaseId, awaiting.targetCaseName, deps)).text
    };
  }

  // assign_case
  const keyword = intent.caseKeyword?.trim();
  if (!keyword) {
    return { handled: true, text: '请告诉我应归入哪个案件（案件名或案号），或回复「暂未归档」。' };
  }
  // 3) 指代消解：「放到这个项目文件夹里去」「归档到这个案子」→ 读取最近对话锁定的案件。
  if (isDeicticCaseKeyword(keyword)) {
    const focused = getRecentWechatFocusedCase(params.from);
    if (focused) {
      return {
        handled: true,
        text: (await archiveBatch(params.from, awaiting, focused.caseId, focused.caseName, deps)).text
      };
    }
    return {
      handled: true,
      text: `未识别到您指代的案件。请回复${
        awaiting.candidateCases?.length ? '候选编号（如「1」）、' : ''
      }完整案件名或案号，或回复「暂未归档」。`
    };
  }
  const matches = caseCandidates(keyword, deps);
  if (matches.length === 0) {
    return { handled: true, text: `未找到匹配「${keyword}」的案件。请改用完整案件名或案号，或回复「暂未归档」。` };
  }
  if (matches.length > 1) {
    return {
      handled: true,
      text: [`「${keyword}」匹配到多个案件，请改用完整案号或更精确的案件名；本批文书尚未归档。`,
        ...matches.slice(0, 8).map((item) => `• ${item.name}${item.caseNumber ? `（${item.caseNumber}）` : ''}`)].join('\n')
    };
  }
  rememberWechatFocusedCase(params.from, matches[0].id, matches[0].name);
  return {
    handled: true,
    text: (await archiveBatch(params.from, awaiting, matches[0].id, matches[0].name, deps)).text
  };
}

/** 供测试和状态排查：列出某发送人当前待决策批次。 */
export function listPendingCourtIntakes(from: string): PendingCourtIntakeBatch[] {
  return activeBatches(from);
}

/**
 * 工作台确认归档：后台识别结果默认仅在待预览批次中，不向联系人自动外发询问。
 * 律师在工作台看到识别出的庭期/保全/上诉后，确认目标案件即直接归档并补建提醒。
 */
export async function archivePendingCourtIntakeFromWorkbench(params: {
  batchId: string;
  caseId?: string;
}, deps: CourtDecisionDeps = {}): Promise<{ ok: boolean; message: string }> {
  const state = readState();
  let owner = '';
  let batch: PendingCourtIntakeBatch | undefined;
  for (const [from, batches] of Object.entries(state.pendingCourtIntakes || {})) {
    const found = batches.find((item) => item.id === params.batchId);
    if (found) {
      owner = from;
      batch = found;
      break;
    }
  }
  if (!batch) return { ok: false, message: '找不到待确认的法院文书批次（可能已处理）' };
  if (batch.status === 'analyzing' || batch.items.some((item) => item.status === 'analyzing')) {
    return { ok: false, message: '法院文书仍在识别中，请稍候再确认归档' };
  }
  if (!batch.items.some((item) => item.status !== 'done')) {
    return { ok: false, message: '该批文书已全部处理' };
  }
  const caseId = (params.caseId || batch.targetCaseId || '').trim();
  if (!caseId) {
    return { ok: false, message: '该批文书尚未匹配到确定案件，请先选择候选案件或在工作台归入案件' };
  }
  const row = getCaseRow(caseId);
  if (!row || row.profile.excluded) {
    return { ok: false, message: '目标案件不存在或已从看板移出' };
  }
  try {
    const result = await archiveBatch(owner, batch, row.profile.caseId, row.profile.caseName, deps);
    return { ok: result.ok, message: result.text };
  } catch (error) {
    return { ok: false, message: `归档失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

/** 服务重启后清理卡在 analyzing 状态的旧批次，避免永久拦截发送者普通消息。 */
export function reconcileStaleCourtIntakes(): void {
  const state = readState();
  const entries = Object.entries(state.pendingCourtIntakes || {});
  let changed = false;
  const nextMap: Record<string, PendingCourtIntakeBatch[]> = {};
  for (const [from, batches] of entries) {
    const updated: PendingCourtIntakeBatch[] = [];
    for (const batch of batches) {
      if (batch.status !== 'analyzing') {
        if (batch.status !== 'done') updated.push(batch);
        continue;
      }
      changed = true;
      const fixedItems = batch.items.map((item) =>
        item.status === 'analyzing'
          ? { ...item, status: 'failed' as const, error: '服务重启导致识别中断' }
          : item
      );
      if (fixedItems.some((item) => item.status === 'ready')) {
        updated.push({ ...batch, status: 'awaiting_decision', promptDelivered: batch.promptDelivered ?? false, items: fixedItems });
      }
    }
    if (updated.length > 0) nextMap[from] = updated.slice(-10);
  }
  if (changed) {
    state.pendingCourtIntakes = nextMap;
    writeState(state);
  }
}
