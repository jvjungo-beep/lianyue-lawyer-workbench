/**
 * 微信下载法院文书的后台处理：
 * 正文（本地文字层 / 扫描件才走 PRO 4000 当前 OCR）→ 结构化抽取 → 案号或唯一当事人关联案件
 * → 仅在「文书明示日期 + 唯一案件」时落待办 → 一条纯文本回执发回微信。
 *
 * 红线：保全到期日只取文书明示值，缺失绝不按 1 年/2 年/3 年推算；案件歧义不猜。
 * OCR 复用 parsePdfWithMineru()（自带串行队列 / 逐页分片 / 19MiB / 隐私守卫，不指定模型）。
 */
import crypto from 'node:crypto';
import {
  cleanCaseNumberDisplay,
  extractCausesOfAction,
  extractPartyTokenGroups
} from './courtCaseMatcher.js';
import { rememberWechatCourtSource, wechatIntakeSourceId } from './courtSources.js';
import { trackedWechatSend } from './conversation.js';
import {
  DEFAULT_COURT_FOLDER,
  INBOX_FOLDER_PATH,
  recommendArchiveFolder,
  type DocumentAnalysis
} from '@litigation/shared';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractFirstInstanceAppealDeadline, type AppealDeadlineCandidate } from '../appealCandidate.js';
import { listCaseDirectories } from '../caseFiles.js';
import { getEffectiveMineruApiKey, runtimeConfig } from '../config.js';
import { listCases } from '../db.js';
import { parseDocumentForUse } from '../documentAccess.js';
import { normalizeCaseNumber } from '../intakeEngine.js';
import { parsePdfWithMineru } from '../mineruClient.js';
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';
import { getBuiltinWorkflowSkill } from '../skillLoader.js';
import { createStandaloneTodo } from '../standaloneTodoService.js';
import { createDeadline } from '../workflowService.js';
import { sendText } from './ilinkClient.js';
import {
  assertSafeWechatDataRoot,
  readState,
  wechatInboxDir,
  writeState,
  type WechatCredentials
} from './store.js';

const SKILL_ID = 'wechat-court-document';
const MAX_SOURCE_CHARS = 12000;

const DEFAULT_SYSTEM_PROMPT = `你是律师工作台的法院文书信息提取器。只输出一个 JSON 对象：isCourtDocument, docType, summary, caseNumber, court, parties, hearing{date,time,place,quote}, preservation{explicitExpiryDate,propertyType,propertySummary,court,notes,quote}, relationAnalysis。
红线：hearing.date/hearing.time 和 preservation.explicitExpiryDate 只能来自文书正文明确写出的日期；没有写出具体日期时必须填 null。hearing.quote/preservation.quote 必须是正文中连续出现的原文句子（逐字照抄，不得改写），日期和时间只能从该引句读出，不得根据财产类型（银行账户1年/股权2年/不动产3年）或裁定日推算。案号照抄，不补全不改写。summary 只写正文真实存在的事实。`;

export interface DocumentStructure {
  isCourtDocument: boolean;
  docType: string;
  summary: string;
  caseNumber: string | null;
  court: string | null;
  parties: string[];
  hearing: {
    date: string | null;
    time: string | null;
    place: string | null;
    /** AI 从正文逐字摘出的开庭信息原文；用于引句校验，不参与正则解析。 */
    quote: string | null;
  };
  preservation: {
    explicitExpiryDate: string | null;
    propertyType: string | null;
    propertySummary: string | null;
    court: string | null;
    notes: string | null;
    /** AI 从正文逐字摘出的保全到期日原文；用于引句校验。 */
    quote: string | null;
  };
  relationAnalysis: string;
}

/** 整批归档决策需要的单份文书结果（不逐份发微信）。 */
export interface TrackedIntakeResult {
  status: 'ready' | 'failed';
  fileName: string;
  filePath: string;
  docType: string;
  summary: string;
  caseNumber?: string;
  parties?: string[];
  court?: string;
  causeOfAction?: string;
  matchedCaseId?: string;
  matchedCaseName?: string;
  caseNumberExact: boolean;
  suggestedStandardFolder?: string;
  suggestedFolderPath?: string;
  todoIds: string[];
  todoTitles: string[];
  standaloneSourceId?: string;
  hearing?: TrackedIntakeHearing | null;
  preservationExpiries?: TrackedIntakePreservation[];
  appealDeadline?: TrackedIntakeAppeal | null;
  error?: string;
}

export interface TrackedIntakeAppeal {
  eventDate: string;
  baseDate: string;
  days: number;
  receiptDateConfirmed?: boolean;
  isCriminal?: boolean;
  title?: string;
  notes?: string;
}

export interface TrackedIntakeHearing {
  date: string;
  time?: string;
  place?: string;
  quote?: string;
}

export interface TrackedIntakePreservation {
  eventDate: string;
  propertySummary?: string;
  quote?: string;
}

/** 待办规格：未立项时先建 standalone，晚归档时据此转成案件待办。 */
interface TodoSpec {
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  notes?: string;
  remindBeforeDays?: number[];
  propertySummary?: string;
  preservationCourt?: string;
  operationId: string;
  caseOperationId: string;
}

export interface DocumentIntakeParams {
  filePath: string;
  fileName: string;
  from: string;
  creds: WechatCredentials;
  send?: typeof sendText;
  sourceUrl?: string;
  /** 同一条法院短信的批次号；trackDecision 时由 service 统一汇总发问。 */
  batchId?: string;
  /** 法院短信整批追踪：不逐份发回执，返回 TrackedIntakeResult。 */
  trackDecision?: boolean;
  /**
   * 只识别、不外发：结果与失败原因都留给调用方做预览确认，
   * 识别完成或失败都不得直接把内容或错误详情发给联系人。
   */
  deferDelivery?: boolean;
  /** 每份法院文书都登记当天「处理法院文书」待办。 */
  ensureProcessingTodo?: boolean;
  /** 测试注入 */
  extractText?: (
    absPath: string,
    fileName: string
  ) => Promise<{ text: string; usedOcr: boolean; error?: string }>;
  extractStructure?: (text: string) => Promise<DocumentStructure | null>;
  cases?: Array<{ id: string; name: string; caseNumber?: string }>;
  createDeadlineFn?: typeof createDeadline;
  createStandaloneTodoFn?: typeof createStandaloneTodo;
  caseDirectoriesFn?: (caseId: string) => string[];
}

function mimeForExt(ext: string): string {
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc') return 'application/msword';
  return 'application/octet-stream';
}

function copyToTemp(filePath: string, fileName: string): string {
  const dir = path.join(wechatInboxDir(), 'intake');
  assertSafeWechatDataRoot(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `${crypto.randomUUID().slice(0, 8)}-${path.basename(fileName)}`);
  fs.copyFileSync(filePath, target);
  return target;
}

/** 本地文字层优先；仅扫描件（无正文）才提交 PRO 4000 当前 OCR，不另写队列/分片，也不指定模型。 */
async function extractFileText(
  absPath: string,
  fileName: string
): Promise<{ text: string; usedOcr: boolean; error?: string }> {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.txt' || ext === '.md') return { text: fs.readFileSync(absPath, 'utf8'), usedOcr: false };

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-intake-'));
  let localText = '';
  let localError = '';
  try {
    const parsed = await parseDocumentForUse('preview', {
      absPath,
      fileName,
      ext,
      mimeType: mimeForExt(ext),
      cacheDir,
      preferRawText: true
    });
    localText = (parsed.pages || []).map((page) => page.text || '').join('\n').trim();
  } catch (err) {
    localError = err instanceof Error ? err.message : String(err);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  if (localText) return { text: localText, usedOcr: false };

  if (
    ext !== '.pdf' ||
    !runtimeConfig.allowCloudModels ||
    !getEffectiveMineruApiKey().trim()
  ) {
    return {
      text: '',
      usedOcr: false,
      error: localError ? `本地解析失败：${localError}` : undefined
    };
  }
  try {
    const buffer = fs.readFileSync(absPath);
    const result = await parsePdfWithMineru(buffer, fileName);
    const text = (result.markdown || (result.pages || []).map((page) => page.text).join('\n') || '').trim();
    return {
      text,
      usedOcr: Boolean(text),
      error: text ? undefined : '远程 OCR 完成，但未返回可用正文'
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { text: '', usedOcr: false, error: `远程 OCR 失败：${message}` };
  }
}

function normalizeStructure(raw: Partial<DocumentStructure>): DocumentStructure {
  const hearing = (raw.hearing || {}) as Partial<DocumentStructure['hearing']>;
  const preservation = (raw.preservation || {}) as Partial<DocumentStructure['preservation']>;
  return {
    isCourtDocument: Boolean(raw.isCourtDocument),
    docType: typeof raw.docType === 'string' ? raw.docType : '未知',
    summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 600) : '',
    caseNumber: cleanCaseNumberDisplay(typeof raw.caseNumber === 'string' ? raw.caseNumber : null) || null,
    court: typeof raw.court === 'string' ? raw.court : null,
    parties: Array.isArray(raw.parties) ? raw.parties.filter((p): p is string => typeof p === 'string') : [],
    hearing: {
      date: typeof hearing.date === 'string' ? hearing.date : null,
      time: typeof hearing.time === 'string' ? hearing.time : null,
      place: typeof hearing.place === 'string' ? hearing.place : null,
      quote: typeof hearing.quote === 'string' ? hearing.quote : null
    },
    preservation: {
      explicitExpiryDate:
        typeof preservation.explicitExpiryDate === 'string' ? preservation.explicitExpiryDate : null,
      propertyType: typeof preservation.propertyType === 'string' ? preservation.propertyType : null,
      propertySummary:
        typeof preservation.propertySummary === 'string' ? preservation.propertySummary : null,
      court: typeof preservation.court === 'string' ? preservation.court : null,
      notes: typeof preservation.notes === 'string' ? preservation.notes : null,
      quote: typeof preservation.quote === 'string' ? preservation.quote : null
    },
    relationAnalysis: typeof raw.relationAnalysis === 'string' ? raw.relationAnalysis.slice(0, 400) : ''
  };
}

/** skill 正文作为抽取模型的 system prompt；skill 缺失时用内置兜底提示。 */
async function extractStructure(text: string): Promise<DocumentStructure | null> {
  const skill = getBuiltinWorkflowSkill(SKILL_ID);
  const systemPrompt = skill?.body.slice(0, 6000) || DEFAULT_SYSTEM_PROMPT;
  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) return null;
  const client = createModelClient(model);
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(model),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `文书正文：\n${text.slice(0, MAX_SOURCE_CHARS)}` }
    ],
    response_format: { type: 'json_object' },
    temperature: 0
  });
  const raw = completion.choices[0]?.message?.content || '{}';
  try {
    return normalizeStructure(JSON.parse(raw) as Partial<DocumentStructure>);
  } catch {
    return null;
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * @deprecated 旧的全文本正则校验，仅保留给历史单文件摘要测试兼容。
 * 微信法院短信整批流程一律使用 verifyExplicitDateByQuote（AI 原文引句校验），
 * 不再用正则从正文抓取庭期或到期日。
 */
export function verifyExplicitDate(
  raw: string | null | undefined,
  text: string
): string | null {
  if (!raw) return null;
  const source = String(raw).trim();
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(source);
  const cn = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(source);
  const match = iso || cn;
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const normalized = `${year}-${pad(month)}-${pad(day)}`;
  const variants = [
    source,
    normalized,
    `${year}/${month}/${day}`,
    `${year}.${month}.${day}`,
    `${year}年${month}月${day}日`
  ];
  // PDF 文字层常把「2025 年 12 月 16 日」拆开；只忽略排版空白，仍要求日期真实出现。
  const compactText = text.replace(/\s+/g, '');
  return variants.some((variant) => compactText.includes(variant.replace(/\s+/g, '')))
    ? normalized
    : null;
}

/** 去掉空白（不用正则），用于 AI 原文引句与正文的逐字比对。 */
function compactForQuote(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x3000) continue;
    out += ch;
  }
  return out;
}

/** 解析 YYYY-MM-DD / YYYY/M/D / YYYY年M月D日；不用正则。 */
function parseLooseDate(raw: string | null | undefined): { iso: string; year: number; month: number; day: number } | null {
  if (!raw) return null;
  let source = String(raw).trim();
  const tAt = source.indexOf('T');
  if (tAt > 0) source = source.slice(0, tAt);
  const spaceAt = source.indexOf(' ');
  if (spaceAt > 0) source = source.slice(0, spaceAt);
  source = source.split(' ').join('');
  const cnYear = source.indexOf('年');
  if (cnYear > 0) {
    const monthAt = source.indexOf('月', cnYear);
    const dayAt = source.indexOf('日', monthAt);
    if (monthAt > cnYear && dayAt > monthAt) {
      const year = Number(source.slice(0, cnYear));
      const month = Number(source.slice(cnYear + 1, monthAt));
      const day = Number(source.slice(monthAt + 1, dayAt));
      return buildValidatedDate(year, month, day);
    }
    return null;
  }
  const parts = source.split(source.includes('/') ? '/' : source.includes('.') ? '.' : '-');
  if (parts.length !== 3) return null;
  return buildValidatedDate(Number(parts[0]), Number(parts[1]), Number(parts[2]));
}

function buildValidatedDate(year: number, month: number, day: number): { iso: string; year: number; month: number; day: number } | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  return { iso: `${year}-${pad(month)}-${pad(day)}`, year, month, day };
}

function dateVariants(date: { iso: string; year: number; month: number; day: number }): string[] {
  return [
    date.iso,
    `${date.year}/${date.month}/${date.day}`,
    `${date.year}.${date.month}.${date.day}`,
    `${date.year}年${date.month}月${date.day}日`,
    `${date.year}年${pad(date.month)}月${pad(date.day)}日`
  ];
}

/**
 * AI 引句校验：日期必须同时满足「AI 给出的日期合法」和「该日期出现在 AI
 * 逐字摘出的原文引句中」。不解析整篇正文、不用正则抓日期，避免模型或正则
 * 把非明示内容猜成庭期。
 */
export function verifyExplicitDateByQuote(
  rawDate: string | null | undefined,
  quote: string | null | undefined,
  text: string
): string | null {
  const date = parseLooseDate(rawDate);
  const sourceQuote = String(quote || '').trim();
  if (!date || !sourceQuote) return null;
  const compactText = compactForQuote(text);
  const compactQuote = compactForQuote(sourceQuote);
  if (!compactQuote || !compactText.includes(compactQuote)) return null;
  return dateVariants(date).some((variant) => compactQuote.includes(compactForQuote(variant)))
    ? date.iso
    : null;
}

/** 开庭时间同样只从 AI 原文引句校验；支持 HH:MM 与 H时M分。 */
export function verifyExplicitTimeByQuote(
  rawTime: string | null | undefined,
  quote: string | null | undefined
): string | null {
  const source = String(rawTime || '').trim().split('：').join(':');
  const sourceQuote = compactForQuote(String(quote || ''));
  if (!source || !sourceQuote) return null;
  let hour = -1;
  let minute = -1;
  if (source.includes(':')) {
    const parts = source.split(':');
    if (parts.length !== 2) return null;
    hour = Number(parts[0]);
    minute = Number(parts[1]);
  } else if (source.includes('时')) {
    const at = source.indexOf('时');
    hour = Number(source.slice(0, at));
    const rest = source.slice(at + 1);
    const minuteAt = rest.indexOf('分');
    minute = minuteAt >= 0 ? Number(rest.slice(0, minuteAt)) : 0;
  }
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const canonical = `${pad(hour)}:${pad(minute)}`;
  const variants = [canonical, `${hour}:${minute}`, `${hour}时${minute}分`, `${pad(hour)}时${pad(minute)}分`];
  return variants.some((variant) => sourceQuote.includes(compactForQuote(variant))) ? canonical : null;
}

function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 按文书类型给出标准目录；真实目录落位由 recommendArchiveFolder 再校正。 */
export function standardFolderForDocType(docType: string | null | undefined): string {
  const value = String(docType || '');
  if (value.includes('判决') || value.includes('裁定') || value.includes('调解') || value.includes('裁判')) {
    return '04_法院程序文件/03_裁定书与判决书';
  }
  if (value.includes('送达') || value.includes('缴费') || value.includes('退费') || value.includes('回证')) {
    return '04_法院程序文件/04_送达回证与缴费凭证';
  }
  if (value.includes('笔录')) {
    return '04_法院程序文件/02_庭审笔录与谈话笔录';
  }
  if (
    value.includes('传票') ||
    value.includes('开庭') ||
    value.includes('立案') ||
    value.includes('受理') ||
    value.includes('应诉') ||
    value.includes('举证') ||
    value.includes('告知') ||
    value.includes('通知') ||
    value.includes('合议庭')
  ) {
    return '04_法院程序文件/01_立案与传票通知';
  }
  return DEFAULT_COURT_FOLDER;
}

export function resolveSuggestedFolder(
  standardFolder: string,
  docType: string,
  fileName: string,
  realDirs: string[]
): string {
  try {
    const suggestion = recommendArchiveFolder({
      targetFolderPath: standardFolder,
      docType,
      fileName,
      realDirs
    });
    // 目录读取失败/案件尚无目录时不要把法院文书退回收件箱；法院文件可在
    // 确认归档时自动创建。
    if (suggestion.folderPath === INBOX_FOLDER_PATH && standardFolder) return standardFolder;
    return suggestion.folderPath;
  } catch {
    return standardFolder || INBOX_FOLDER_PATH;
  }
}

function matchUniqueCase(
  caseNumber: string | null,
  parties: string[],
  cases: Array<{ id: string; name: string; caseNumber?: string }>
): { unique?: { id: string; name: string; caseNumber?: string }; reason: string } {
  if (caseNumber) {
    const normalized = normalizeCaseNumber(caseNumber);
    if (normalized.length >= 6) {
      const hits = cases.filter(
        (item) => item.caseNumber && normalizeCaseNumber(item.caseNumber) === normalized
      );
      if (hits.length === 1) return { unique: hits[0], reason: 'unique' };
      if (hits.length > 1) return { reason: 'ambiguous' };
    }
  }
  // 台账案号常为空：退到当事人全称/企业字号简称在案件名中唯一命中，多命中仍不猜。
  const groups = extractPartyTokenGroups(parties || []);
  if (!groups.length) return { reason: caseNumber ? 'no_match' : 'no_case_number' };
  const candidateTokens = Array.from(
    new Set(groups.flatMap((group) => [group.full, ...(group.short ? [group.short] : [])]))
  ).sort((a, b) => b.length - a.length);
  let sawMultiple = false;
  for (const token of candidateTokens) {
    const hits = cases.filter((item) => item.name.includes(token));
    if (hits.length === 1) return { unique: hits[0], reason: 'party_unique' };
    if (hits.length > 1) sawMultiple = true;
  }
  return { reason: sawMultiple ? 'ambiguous' : 'no_match' };
}

function caseReasonLabel(reason: string): string {
  if (reason === 'ambiguous') return '案号或当事人匹配到多个案件，待律师指定';
  if (reason === 'no_match') return '台账中未找到该案号或唯一当事人对应案件，待律师指定案件';
  if (reason === 'party_unique') return '仅按当事人疑似匹配，案号未通过精确核验，待律师确认归档案件';
  return '文书未写出完整案号或可识别当事人，待律师核对';
}

interface TodoOutcome {
  todoIds: string[];
  pendingNotes: string[];
  created: string[];
  titles: string[];
  standaloneSourceId?: string;
  specs: TodoSpec[];
}

async function writeTodos(
  params: DocumentIntakeParams,
  structure: DocumentStructure,
  matched: ReturnType<typeof matchUniqueCase>,
  hearingDate: string | null,
  hearingTime: string | null,
  expiryDate: string | null,
  appealDeadline: AppealDeadlineCandidate | null = null
): Promise<TodoOutcome> {
  const outcome: TodoOutcome = {
    todoIds: [],
    pendingNotes: [],
    created: [],
    titles: [],
    specs: []
  };
  const isPreservation = structure.docType.includes('保全') || structure.docType.includes('查封') || structure.docType.includes('冻结');
  const isHearing = structure.docType.includes('传票') || structure.docType.includes('开庭');
  // 法院短信整批流程只有案号精确命中才把待办挂到案件；仅当事人疑似匹配
  // 先按未立项登记，避免把开庭/保全日期写进错误案件。旧的单文件摘要流程
  // 保持原行为（仅当事人唯一命中仍挂案件）。
  const caseTarget = matched.unique && (matched.reason === 'unique' || !params.ensureProcessingTodo)
    ? matched.unique
    : null;

  if (isPreservation && !expiryDate) {
    outcome.pendingNotes.push('文书未写明保全到期日（系统不推算），保全到期待办待律师确认');
  }
  if (isHearing && !hearingDate) {
    outcome.pendingNotes.push('文书未写明庭期或庭期未通过原文引句校验，开庭待办待律师确认');
  }
  if (!caseTarget) {
    outcome.pendingNotes.push(`${caseReasonLabel(matched.reason)}，先登记未立项待办`);
  }

  const opBase = wechatIntakeSourceId(params.fileName, params.sourceUrl);
  const normalizedCaseKey = structure.caseNumber ? normalizeCaseNumber(structure.caseNumber) : '';
  // 同一条法院短信可能含多份同案号传票（不同被传唤人）：按批次+归一化案号/文书类型幂等去重，
  // 避免同一场开庭生成多条重复待办。
  const dedupeKey = params.batchId
    ? `wechat-batch:${params.batchId}:${normalizedCaseKey || structure.docType}`
    : opBase;
  const caseLabel = caseTarget?.name || structure.caseNumber || structure.docType;
  const standaloneSourceId = caseTarget ? undefined : opBase;
  if (standaloneSourceId) outcome.standaloneSourceId = standaloneSourceId;

  if (isHearing && hearingDate) {
    outcome.specs.push({
      eventType: '开庭',
      title: `开庭：${caseLabel}`,
      eventDate: hearingDate,
      eventTime: hearingTime || undefined,
      place: structure.hearing.place || undefined,
      notes: `微信下载文书自动登记：${params.fileName}${structure.hearing.quote ? `；原文：${structure.hearing.quote}` : ''}`,
      operationId: `${dedupeKey}:hearing:${hearingDate}`,
      caseOperationId: `${dedupeKey}:hearing:${hearingDate}:case`
    });
  }

  if (isPreservation && expiryDate) {
    const parts = [
      structure.caseNumber ? `案号：${structure.caseNumber}` : '',
      structure.preservation.propertySummary || structure.preservation.notes || ''
    ].filter(Boolean).join('；');
    outcome.specs.push({
      eventType: '保全到期',
      title: `保全到期：${caseLabel}`,
      eventDate: expiryDate,
      notes: `微信下载文书自动登记：${params.fileName}；${parts}；到期日 ${expiryDate}（文书明示）${structure.preservation.quote ? `；原文：${structure.preservation.quote}` : ''}`,
      propertySummary: structure.preservation.propertySummary || undefined,
      preservationCourt: structure.preservation.court || structure.court || undefined,
      operationId: `${dedupeKey}:preservation:${expiryDate}`,
      caseOperationId: `${dedupeKey}:preservation:${expiryDate}:case`
    });
  }

  if (appealDeadline) {
    if (!appealDeadline.receiptDateConfirmed) {
      outcome.pendingNotes.push(
        `检测到${appealDeadline.isCriminal ? '刑事' : ''}一审判决书：请确认实际收到/送达判决书的日期（落款日期往往不是收到日期），确认后按 +${appealDeadline.days} 日准确设置上诉期届满日`
      );
    }
    outcome.specs.push({
      eventType: '上诉',
      title: appealDeadline.title,
      eventDate: appealDeadline.eventDate,
      remindBeforeDays: appealDeadline.remindBeforeDays,
      notes: `微信下载文书自动登记：${params.fileName}；${appealDeadline.notes}`,
      operationId: `${dedupeKey}:appeal:${appealDeadline.eventDate}:${appealDeadline.receiptDateConfirmed ? 'due' : 'confirm'}`,
      caseOperationId: `${dedupeKey}:appeal:${appealDeadline.eventDate}:${appealDeadline.receiptDateConfirmed ? 'due' : 'confirm'}:case`
    });
  }

  if (params.ensureProcessingTodo) {
    const today = todayLocal();
    outcome.specs.push({
      eventType: '法院文书',
      title: `处理法院文书：${structure.docType}${structure.caseNumber ? `（${structure.caseNumber}）` : ''}`,
      eventDate: today,
      notes: `来源：微信法院短信；文件：${params.fileName}${caseTarget ? `；案件：${caseTarget.name}` : '；尚未确认归档案件'}`,
      operationId: `${dedupeKey}:process:${structure.docType}`,
      caseOperationId: `${dedupeKey}:process:${structure.docType}:case`
    });
  }

  if (!outcome.specs.length) return outcome;

  if (standaloneSourceId) {
    rememberWechatCourtSource({
      id: standaloneSourceId, standaloneSourceId, filePath: params.filePath, fileName: params.fileName,
      status: 'ready', docType: structure.docType, caseNumber: structure.caseNumber || undefined,
      matchedCaseId: matched.unique?.id, summary: structure.summary,
      suggestedStandardFolder: standardFolderForDocType(structure.docType), todoIds: [], todoTitles: [],
      preservationExpiries: expiryDate ? [{
        eventDate: expiryDate, propertySummary: structure.preservation.propertySummary || undefined
      }] : [],
      appealDeadline: appealDeadline ? {
        eventDate: appealDeadline.eventDate,
        baseDate: appealDeadline.baseDate,
        days: appealDeadline.days,
        receiptDateConfirmed: appealDeadline.receiptDateConfirmed,
        isCriminal: appealDeadline.isCriminal,
        title: appealDeadline.title,
        notes: appealDeadline.notes
      } : null
    });
  }

  const createDeadlineFn = params.createDeadlineFn || createDeadline;
  const createStandaloneFn = params.createStandaloneTodoFn || createStandaloneTodo;

  for (const spec of outcome.specs) {
    try {
      if (caseTarget) {
        const record = createDeadlineFn({
          caseId: caseTarget.id,
          eventType: spec.eventType,
          title: spec.title,
          eventDate: spec.eventDate,
          eventTime: spec.eventTime,
          place: spec.place,
          notes: spec.notes,
          remindBeforeDays: spec.remindBeforeDays,
          propertySummary: spec.propertySummary,
          preservationCourt: spec.preservationCourt,
          operationId: spec.caseOperationId
        });
        outcome.todoIds.push(record.id);
      } else {
        const record = createStandaloneFn({
          title: spec.title,
          eventDate: spec.eventDate,
          eventTime: spec.eventTime,
          place: spec.place,
          notes: spec.notes,
          source: 'intake',
          sourceIntakeId: standaloneSourceId,
          operationId: spec.operationId
        });
        outcome.todoIds.push(record.id);
      }
      outcome.titles.push(spec.title);
      if (spec.eventType === '开庭') {
        outcome.created.push(
          `开庭 ${spec.eventDate}${spec.eventTime ? ` ${spec.eventTime}` : ''}${spec.place ? ` · ${spec.place}` : ''}`
        );
      } else if (spec.eventType === '保全到期') {
        outcome.created.push(
          `保全到期 ${spec.eventDate}${spec.propertySummary ? ` · ${spec.propertySummary}` : ''}`
        );
      } else if (spec.eventType === '上诉') {
        outcome.created.push(
          spec.title.includes('待确认送达日')
            ? `【待确认送达日】核对一审判决实际收到日期（${spec.eventDate}，未按落款日期起算）`
            : `一审判决上诉期届满 ${spec.eventDate}（请核实基准日为实际收到日）`
        );
      } else {
        outcome.created.push(`处理法院文书（${spec.eventDate}）`);
      }
    } catch (err) {
      outcome.pendingNotes.push(`${spec.eventType}待办登记失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return outcome;
}

function buildReply(
  params: DocumentIntakeParams,
  structure: DocumentStructure,
  analysis: DocumentAnalysis,
  outcome: TodoOutcome
): string {
  const lines = [
    `【${params.fileName} 内容摘要】`,
    structure.summary || '（未提取到摘要）',
    '',
    `【文书类型】${structure.docType}${analysis.usedOcr ? ' · 远程 OCR 识别' : ' · 本地文字层'}`,
    `【关联案件】${analysis.matchedCaseName || '待律师确认'}${structure.caseNumber ? ` · 案号 ${structure.caseNumber}` : ''}`
  ];
  if (structure.relationAnalysis) lines.push(`【与本案关联】${structure.relationAnalysis}`);
  if (outcome.created.length) lines.push('', '【已自动登记待办】', ...outcome.created.map((item) => `• ${item}`));
  if (outcome.pendingNotes.length) {
    lines.push('', '【待律师确认】', ...outcome.pendingNotes.map((item) => `• ${item}`));
  }
  lines.push('', '保全到期日只取文书明示值；未写明绝不按 1 年/2 年/3 年推算。');
  return lines.join('\n').slice(0, 1200);
}

function persistAnalysis(fileName: string, filePath: string, summary: string, analysis: DocumentAnalysis): void {
  try {
    const state = readState();
    const resolvedTarget = path.resolve(filePath);
    const hasExactPath = state.downloadedFiles.some(
      (item) => item.filePath && path.resolve(item.filePath) === resolvedTarget
    );
    const matchTarget = (item: { filePath?: string; fileName: string }) => {
      if (item.filePath && path.resolve(item.filePath) === resolvedTarget) return true;
      return !hasExactPath && item.fileName === fileName;
    };
    state.downloadedFiles = state.downloadedFiles.map((item) =>
      matchTarget(item) ? { ...item, summary, documentAnalysis: analysis } : item
    );
    for (const [owner, pending] of Object.entries(state.pendingArchives)) {
      if (matchTarget(pending)) {
        state.pendingArchives[owner] = { ...pending, summary, documentAnalysis: analysis };
      }
    }
    for (const [owner, batch] of Object.entries(state.pendingArchiveBatches)) {
      state.pendingArchiveBatches[owner] = batch.map((pending) =>
        matchTarget(pending) ? { ...pending, summary, documentAnalysis: analysis } : pending
      );
    }
    writeState(state);
  } catch {
    // 状态回写失败不影响微信回执
  }
}

/** 失败也要留痕：否则工作台卡片看不到原因，排查时只能空等。 */
function persistFailure(params: DocumentIntakeParams, usedOcr: boolean, note: string): void {
  persistAnalysis(params.fileName, params.filePath, '', {
    docType: '识别未完成',
    usedOcr,
    expirySource: 'none',
    todoIds: [],
    pendingNotes: [note],
    relationAnalysis: ''
  });
}

async function safeSend(
  send: typeof sendText,
  params: DocumentIntakeParams,
  text: string
): Promise<void> {
  try {
    await send({
      baseUrl: params.creds.baseUrl,
      botToken: params.creds.botToken,
      to: params.from,
      text,
      maxLength: 1200
    });
  } catch {
    // 回执失败不阻断后台流程；原件与状态仍在
  }
}

export async function runDocumentIntake(
  params: DocumentIntakeParams
): Promise<{ ok: boolean; text: string; analysis?: DocumentAnalysis; tracked?: TrackedIntakeResult }> {
  const send = params.send || trackedWechatSend(sendText);
  // 安全默认：识别阶段不自动外发、不写业务待办；只有显式声明为交互式直发才放行。
  const deferDelivery = params.deferDelivery !== false;
  let tempPath = '';
  let usedOcr = false;
  const failedTracked = (error: string): TrackedIntakeResult => ({
    status: 'failed',
    fileName: params.fileName,
    filePath: params.filePath,
    docType: '识别未完成',
    summary: '',
    caseNumberExact: false,
    todoIds: [],
    todoTitles: [],
    error
  });
  try {
    tempPath = copyToTemp(params.filePath, params.fileName);
    const extraction = params.extractText
      ? await params.extractText(tempPath, params.fileName)
      : await extractFileText(tempPath, params.fileName);
    usedOcr = extraction.usedOcr;
    const text = (extraction.text || '').trim();
    if (!text) {
      const note = extraction.error || '本地文字层为空，远程 OCR 不可用或未返回结果';
      const reply =
        `【${params.fileName}】${note}。` +
        `请在「微信助理」卡片打开原件，或在工作台收录后人工核对。`;
      if (!params.trackDecision && !deferDelivery) await safeSend(send, params, reply);
      persistFailure(params, usedOcr, note);
      return {
        ok: false,
        text: reply,
        tracked: params.trackDecision ? failedTracked(note) : undefined
      };
    }

    const rawStructure = params.extractStructure
      ? await params.extractStructure(text)
      : await extractStructure(text);
    const structure = rawStructure
      ? {
          ...rawStructure,
          caseNumber: cleanCaseNumberDisplay(rawStructure.caseNumber) || null
        }
      : null;
    if (!structure) {
      const reply = `【${params.fileName}】已读取正文，但结构化识别未完成；文件已保留，可在工作台打开或另存到案卷。`;
      if (!params.trackDecision && !deferDelivery) await safeSend(send, params, reply);
      persistFailure(params, usedOcr, '结构化识别未完成（模型未返回可用 JSON）');
      return {
        ok: false,
        text: reply,
        tracked: params.trackDecision ? failedTracked('结构化识别未完成（模型未返回可用 JSON）') : undefined
      };
    }

    const cases = params.cases || listCases().filter((item) => !item.excluded);
    const matched = matchUniqueCase(structure.caseNumber, structure.parties, cases);
    const caseNumberExact = matched.reason === 'unique' && Boolean(matched.unique);
    // 庭期/到期日只认 AI 从正文逐字摘出的引句，不再用正则扫描全文。
    const hearingDate = verifyExplicitDateByQuote(structure.hearing.date, structure.hearing.quote, text);
    const hearingTime = hearingDate
      ? verifyExplicitTimeByQuote(structure.hearing.time, structure.hearing.quote)
      : null;
    const expiryDate = verifyExplicitDateByQuote(
      structure.preservation.explicitExpiryDate,
      structure.preservation.quote,
      text
    );
    const appealCaseLabel = matched.unique && (matched.reason === 'unique' || !params.ensureProcessingTodo)
      ? matched.unique.name
      : (structure.caseNumber || structure.docType);
    const appealDeadline = extractFirstInstanceAppealDeadline(text, {
      docType: structure.docType,
      fileName: params.fileName,
      caseLabel: appealCaseLabel
    });
    // 识别阶段默认只产出结果；预览/待确认路径禁止顺带创建待办等业务写入。
    const outcome: TodoOutcome = deferDelivery
      ? { todoIds: [], pendingNotes: structure ? [] : [], created: [], titles: [], specs: [] }
      : await writeTodos(params, structure, matched, hearingDate, hearingTime, expiryDate, appealDeadline);
    const standardFolder = standardFolderForDocType(structure.docType);
    let suggestedFolderPath: string | undefined;
    if (matched.unique) {
      const directories = params.caseDirectoriesFn
        ? params.caseDirectoriesFn(matched.unique.id)
        : listCaseDirectories(matched.unique.id);
      suggestedFolderPath = resolveSuggestedFolder(
        standardFolder,
        structure.docType,
        params.fileName,
        directories
      );
    }

    const isPreservationDoc =
      structure.docType.includes('保全') || structure.docType.includes('查封') || structure.docType.includes('冻结');
    const analysis: DocumentAnalysis = {
      docType: structure.docType,
      usedOcr: extraction.usedOcr,
      caseNumber: structure.caseNumber || undefined,
      matchedCaseId: matched.unique?.id,
      matchedCaseName: matched.unique?.name,
      expiryDate: expiryDate || undefined,
      expirySource: expiryDate ? 'explicit' : isPreservationDoc ? 'missing' : 'none',
      todoIds: outcome.todoIds,
      pendingNotes: outcome.pendingNotes,
      relationAnalysis: structure.relationAnalysis
    };
    const reply = buildReply(params, structure, analysis, outcome);
    if (!params.trackDecision && !deferDelivery) await safeSend(send, params, reply);
    persistAnalysis(params.fileName, params.filePath, structure.summary, analysis);
    const tracked: TrackedIntakeResult | undefined = params.trackDecision
      ? {
          status: 'ready',
          fileName: params.fileName,
          filePath: params.filePath,
          docType: structure.docType,
          summary: structure.summary,
          caseNumber: structure.caseNumber || undefined,
          parties: structure.parties.length ? structure.parties : undefined,
          court: structure.court || undefined,
          causeOfAction: extractCausesOfAction(structure.summary, structure.relationAnalysis)[0],
          matchedCaseId: matched.unique?.id,
          matchedCaseName: matched.unique?.name,
          caseNumberExact,
          suggestedStandardFolder: standardFolder,
          suggestedFolderPath,
          todoIds: outcome.todoIds,
          todoTitles: outcome.titles,
          standaloneSourceId: outcome.standaloneSourceId,
          hearing: hearingDate
            ? {
                date: hearingDate,
                time: hearingTime || undefined,
                place: structure.hearing.place || undefined,
                quote: structure.hearing.quote || undefined
              }
            : null,
          preservationExpiries: expiryDate
            ? [{
                eventDate: expiryDate,
                propertySummary: structure.preservation.propertySummary || undefined,
                quote: structure.preservation.quote || undefined
              }]
            : [],
          appealDeadline: appealDeadline
            ? {
                eventDate: appealDeadline.eventDate,
                baseDate: appealDeadline.baseDate,
                days: appealDeadline.days,
                receiptDateConfirmed: appealDeadline.receiptDateConfirmed,
                isCriminal: appealDeadline.isCriminal,
                title: appealDeadline.title,
                notes: appealDeadline.notes
              }
            : null
        }
      : undefined;
    return { ok: true, text: reply, analysis, tracked };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reply = `【${params.fileName}】自动识别未完成：${message}。文件已保留，可在工作台打开或另存到案卷。`;
    if (!params.trackDecision && !deferDelivery) await safeSend(send, params, reply);
    persistFailure(params, usedOcr, `自动识别未完成：${message}`);
    return {
      ok: false,
      text: reply,
      tracked: params.trackDecision ? failedTracked(`自动识别未完成：${message}`) : undefined
    };
  } finally {
    if (tempPath) fs.rmSync(tempPath, { force: true });
  }
}
