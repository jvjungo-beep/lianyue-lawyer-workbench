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
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';
import { completeStandaloneTodosBySourceIntakeId, listStandaloneTodos } from '../standaloneTodoService.js';
import { createDeadline } from '../workflowService.js';
import { sendText } from './ilinkClient.js';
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
  const targetCaseId = exactCaseIds.length === 1 ? exactCaseIds[0] : undefined;
  const targetCaseName = targetCaseId
    ? ready.find((item) => item.matchedCaseId === targetCaseId)?.matchedCaseName
    : undefined;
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
    lines.push('', `【关联案件】${targetCaseName || '已匹配案件'}（案号精确匹配）`);
    if (suggestedFolders.length) {
      lines.push(`【建议归档】${suggestedFolders.join('；')}`);
    }
    lines.push(
      '',
      `【是否归档】是否把本批文书归档到「${targetCaseName || '该案'}」？回复「归档」确认整批归档；回复「暂未归档」整批放入暂存目录。`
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
  const settings = getPublicSettings();
  if (!settings.unarchivedFolderConfigured) {
    lines.push('', `【暂存目录】尚未在初始设置中选择，当前使用默认目录：${settings.unarchivedFolderPath}`);
  }

  const question = lines.join('\n').slice(0, 1200);
  const updated: PendingCourtIntakeBatch = {
    ...batch,
    status: 'awaiting_decision',
    targetCaseId,
    targetCaseName,
    question
  };
  saveBatches(params.from, activeBatches(params.from).map((item) => (item.id === batch.id ? updated : item)));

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

function caseKeywordOf(text: string): string | undefined {
  const prefixes = ['归档到', '归入', '放到', '存入', '存到'];
  const trimmed = text.trim();
  for (const prefix of prefixes) {
    if (!trimmed.startsWith(prefix)) continue;
    const rest = trimmed.slice(prefix.length).trim();
    if (!rest) return undefined;
    const stopAt = [rest.indexOf('，'), rest.indexOf(','), rest.indexOf('。'), rest.indexOf('；'), rest.indexOf(';')]
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)[0];
    return (stopAt === undefined ? rest : rest.slice(0, stopAt)).trim();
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

function moveStandaloneTodosToCase(
  item: PendingCourtIntakeItem,
  caseId: string,
  caseName: string,
  deps: CourtDecisionDeps
): void {
  if (!item.standaloneSourceId) return;
  const create = deps.createDeadlineFn || createDeadline;
  const completeStandalone = deps.completeStandaloneFn || completeStandaloneTodosBySourceIntakeId;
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
          operationId: `${item.standaloneSourceId}:hearing:${item.hearing.date}:case`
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
          operationId: `${item.standaloneSourceId}:preservation:${expiry.eventDate}:case`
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
        operationId: `${item.standaloneSourceId}:process:case`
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
          : operation.startsWith(`${source}:preservation:`) ? '保全到期' : '法院文书';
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
      if (!result.warning) moveStandaloneTodosToCase(item, caseId, caseName, deps);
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
  const batches = activeBatches(params.from);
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

  const intent = await classifyCourtIntent(params.text, awaiting, deps);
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
      return {
        handled: true,
        text: `本批文书（${batchSummary(awaiting)}）尚未匹配到可确认的案件号。请回复「归档到<案件名或案号>」，或回复「暂未归档」放入暂存目录。`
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
  return {
    handled: true,
    text: (await archiveBatch(params.from, awaiting, matches[0].id, matches[0].name, deps)).text
  };
}

/** 供测试和状态排查：列出某发送人当前待决策批次。 */
export function listPendingCourtIntakes(from: string): PendingCourtIntakeBatch[] {
  return activeBatches(from);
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
        updated.push({ ...batch, status: 'awaiting_decision', items: fixedItems });
      }
    }
    if (updated.length > 0) nextMap[from] = updated.slice(-10);
  }
  if (changed) {
    state.pendingCourtIntakes = nextMap;
    writeState(state);
  }
}
