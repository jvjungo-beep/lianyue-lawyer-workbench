/**
 * 微信下载法院文书的后台处理：
 * 正文（本地文字层 / 扫描件才走远程 MinerU）→ 结构化抽取 → 案号或唯一当事人关联案件
 * → 仅在「文书明示日期 + 唯一案件」时落待办 → 一条纯文本回执发回微信。
 *
 * 红线：保全到期日只取文书明示值，缺失绝不按 1 年/2 年/3 年推算；案件歧义不猜。
 * MinerU 复用 parsePdfWithMineru()（自带串行队列 / 逐页分片 / 19MiB / 隐私守卫）。
 */
import crypto from 'node:crypto';
import type { DocumentAnalysis } from '@litigation/shared';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getEffectiveMineruApiKey, runtimeConfig } from '../config.js';
import { listCases } from '../db.js';
import { parseDocumentFile } from '../docParser.js';
import { normalizeCaseNumber } from '../intakeEngine.js';
import { parsePdfWithMineru } from '../mineruClient.js';
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';
import { getSkillWithBody } from '../skillLoader.js';
import { createDeadline } from '../workflowService.js';
import { sendText } from './ilinkClient.js';
import {
  readState,
  wechatInboxDir,
  writeState,
  type WechatCredentials
} from './store.js';

const SKILL_ID = 'wechat-court-document';
const MAX_SOURCE_CHARS = 12000;

const DEFAULT_SYSTEM_PROMPT = `你是律师工作台的法院文书信息提取器。只输出一个 JSON 对象：isCourtDocument, docType, summary, caseNumber, court, parties, hearing{date,time,place}, preservation{explicitExpiryDate,propertyType,propertySummary,court,notes}, relationAnalysis。
红线：explicitExpiryDate 只填文书正文明确写出的到期日（YYYY-MM-DD）；只写「查封之日起一年/三年」等未写出具体到期日时必须填 null。绝不根据财产类型（银行账户1年/股权2年/不动产3年）推算日期，绝不根据裁定日计算。案号照抄，不补全不改写。summary 只写正文真实存在的事实。`;

export interface DocumentStructure {
  isCourtDocument: boolean;
  docType: string;
  summary: string;
  caseNumber: string | null;
  court: string | null;
  parties: string[];
  hearing: { date: string | null; time: string | null; place: string | null };
  preservation: {
    explicitExpiryDate: string | null;
    propertyType: string | null;
    propertySummary: string | null;
    court: string | null;
    notes: string | null;
  };
  relationAnalysis: string;
}

export interface DocumentIntakeParams {
  filePath: string;
  fileName: string;
  from: string;
  creds: WechatCredentials;
  send?: typeof sendText;
  sourceUrl?: string;
  /** 测试注入 */
  extractText?: (
    absPath: string,
    fileName: string
  ) => Promise<{ text: string; usedOcr: boolean; error?: string }>;
  extractStructure?: (text: string) => Promise<DocumentStructure | null>;
  cases?: Array<{ id: string; name: string; caseNumber?: string }>;
  createDeadlineFn?: typeof createDeadline;
}

function mimeForExt(ext: string): string {
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc') return 'application/msword';
  return 'application/octet-stream';
}

function copyToTemp(filePath: string, fileName: string): string {
  const dir = path.join(wechatInboxDir(), 'intake');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `${crypto.randomUUID().slice(0, 8)}-${path.basename(fileName)}`);
  fs.copyFileSync(filePath, target);
  return target;
}

/** 本地文字层优先；仅扫描件（无正文）才提交远程 MinerU，不另写队列/分片。 */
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
    const parsed = await parseDocumentFile({
      absPath,
      fileName,
      ext,
      mimeType: mimeForExt(ext),
      cacheDir,
      skipVision: true,
      preferRawText: true
    });
    localText = (parsed.pages || []).map((page) => page.text || '').join('\n').trim();
  } catch (err) {
    localError = err instanceof Error ? err.message : String(err);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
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
    caseNumber: typeof raw.caseNumber === 'string' ? raw.caseNumber : null,
    court: typeof raw.court === 'string' ? raw.court : null,
    parties: Array.isArray(raw.parties) ? raw.parties.filter((p): p is string => typeof p === 'string') : [],
    hearing: {
      date: typeof hearing.date === 'string' ? hearing.date : null,
      time: typeof hearing.time === 'string' ? hearing.time : null,
      place: typeof hearing.place === 'string' ? hearing.place : null
    },
    preservation: {
      explicitExpiryDate:
        typeof preservation.explicitExpiryDate === 'string' ? preservation.explicitExpiryDate : null,
      propertyType: typeof preservation.propertyType === 'string' ? preservation.propertyType : null,
      propertySummary:
        typeof preservation.propertySummary === 'string' ? preservation.propertySummary : null,
      court: typeof preservation.court === 'string' ? preservation.court : null,
      notes: typeof preservation.notes === 'string' ? preservation.notes : null
    },
    relationAnalysis: typeof raw.relationAnalysis === 'string' ? raw.relationAnalysis.slice(0, 400) : ''
  };
}

/** skill 正文作为抽取模型的 system prompt；skill 缺失时用内置兜底提示。 */
async function extractStructure(text: string): Promise<DocumentStructure | null> {
  const skill = getSkillWithBody(SKILL_ID);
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

/** 日期必须真的出现在正文里，杜绝模型根据财产类型或起算日推算/幻觉。 */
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
  // 台账案号常为空：退到「最长当事人名在案件名中唯一命中」，多命中仍不猜。
  const names = [...new Set((parties || []).map((p) => p.trim()).filter((p) => p.length >= 2))].sort(
    (a, b) => b.length - a.length
  );
  const longest = names[0];
  if (!longest) return { reason: caseNumber ? 'no_match' : 'no_case_number' };
  const hits = cases.filter((item) => item.name.includes(longest));
  if (hits.length === 1) return { unique: hits[0], reason: 'party_unique' };
  return { reason: hits.length ? 'ambiguous' : 'no_match' };
}

function caseReasonLabel(reason: string): string {
  if (reason === 'ambiguous') return '案号或当事人匹配到多个案件，待律师指定';
  if (reason === 'no_match') return '台账中未找到该案号或唯一当事人对应案件，待律师指定案件';
  return '文书未写出完整案号或可识别当事人，待律师核对';
}

interface TodoOutcome {
  todoIds: string[];
  pendingNotes: string[];
  created: string[];
}

async function writeTodos(
  params: DocumentIntakeParams,
  structure: DocumentStructure,
  matched: ReturnType<typeof matchUniqueCase>,
  hearingDate: string | null,
  expiryDate: string | null
): Promise<TodoOutcome> {
  const outcome: TodoOutcome = { todoIds: [], pendingNotes: [], created: [] };
  const isPreservation = /保全|查封|冻结/.test(structure.docType);
  const isHearing = /传票|开庭/.test(structure.docType);
  if (!isPreservation && !isHearing) return outcome;

  if (isPreservation && !expiryDate) {
    outcome.pendingNotes.push('文书未写明保全到期日（系统不推算），保全到期待办待律师确认');
  }
  if (isHearing && !hearingDate) {
    outcome.pendingNotes.push('文书未写明庭期或庭期未通过正文校验，开庭待办待律师确认');
  }
  if (!matched.unique) {
    outcome.pendingNotes.push(`${caseReasonLabel(matched.reason)}，待办未自动登记`);
    return outcome;
  }

  const create = params.createDeadlineFn || createDeadline;
  const opBase = `wechat-intake:${crypto
    .createHash('sha256')
    .update(`${params.fileName}|${params.sourceUrl || ''}`)
    .digest('hex')
    .slice(0, 12)}`;
  const caseId = matched.unique.id;

  if (isHearing && hearingDate) {
    try {
      const record = create({
        caseId,
        eventType: '开庭',
        title: `开庭：${structure.caseNumber || matched.unique.name}`,
        eventDate: hearingDate,
        eventTime: structure.hearing.time || undefined,
        place: structure.hearing.place || undefined,
        notes: `微信下载文书自动登记：${params.fileName}`,
        operationId: `${opBase}:hearing:${hearingDate}`
      });
      outcome.todoIds.push(record.id);
      outcome.created.push(
        `开庭 ${hearingDate}${structure.hearing.time ? ` ${structure.hearing.time}` : ''}${structure.hearing.place ? ` · ${structure.hearing.place}` : ''}`
      );
    } catch (err) {
      outcome.pendingNotes.push(`开庭待办登记失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (isPreservation && expiryDate) {
    const parts = [
      structure.caseNumber ? `案号：${structure.caseNumber}` : '',
      structure.preservation.propertySummary || structure.preservation.notes || ''
    ].filter(Boolean).join('；');
    try {
      const record = create({
        caseId,
        eventType: '保全到期',
        title: `保全到期：${structure.caseNumber || matched.unique.name}`,
        eventDate: expiryDate,
        notes: `微信下载文书自动登记：${params.fileName}；${parts}；到期日 ${expiryDate}（文书明示）`,
        propertySummary: structure.preservation.propertySummary || undefined,
        preservationCourt: structure.preservation.court || structure.court || undefined,
        operationId: `${opBase}:preservation:${expiryDate}`
      });
      outcome.todoIds.push(record.id);
      outcome.created.push(
        `保全到期 ${expiryDate}${structure.preservation.propertySummary ? ` · ${structure.preservation.propertySummary}` : ''}`
      );
    } catch (err) {
      outcome.pendingNotes.push(`保全到期待办登记失败：${err instanceof Error ? err.message : String(err)}`);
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

function persistAnalysis(fileName: string, summary: string, analysis: DocumentAnalysis): void {
  try {
    const state = readState();
    state.downloadedFiles = state.downloadedFiles.map((item) =>
      item.fileName === fileName ? { ...item, summary, documentAnalysis: analysis } : item
    );
    for (const [owner, pending] of Object.entries(state.pendingArchives)) {
      if (pending.fileName === fileName) {
        state.pendingArchives[owner] = { ...pending, summary, documentAnalysis: analysis };
      }
    }
    for (const [owner, batch] of Object.entries(state.pendingArchiveBatches)) {
      state.pendingArchiveBatches[owner] = batch.map((pending) =>
        pending.fileName === fileName ? { ...pending, summary, documentAnalysis: analysis } : pending
      );
    }
    writeState(state);
  } catch {
    // 状态回写失败不影响微信回执
  }
}

/** 失败也要留痕：否则工作台卡片看不到原因，排查时只能空等。 */
function persistFailure(params: DocumentIntakeParams, usedOcr: boolean, note: string): void {
  persistAnalysis(params.fileName, '', {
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
): Promise<{ ok: boolean; text: string; analysis?: DocumentAnalysis }> {
  const send = params.send || sendText;
  let tempPath = '';
  let usedOcr = false;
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
      await safeSend(send, params, reply);
      persistFailure(params, usedOcr, note);
      return { ok: false, text: reply };
    }

    const structure = params.extractStructure
      ? await params.extractStructure(text)
      : await extractStructure(text);
    if (!structure) {
      const reply = `【${params.fileName}】已读取正文，但结构化识别未完成；文件已保留，可在工作台打开或另存到案卷。`;
      await safeSend(send, params, reply);
      persistFailure(params, usedOcr, '结构化识别未完成（模型未返回可用 JSON）');
      return { ok: false, text: reply };
    }

    const cases = params.cases || listCases().filter((item) => !item.excluded);
    const matched = matchUniqueCase(structure.caseNumber, structure.parties, cases);
    const hearingDate = verifyExplicitDate(structure.hearing.date, text);
    const expiryDate = verifyExplicitDate(structure.preservation.explicitExpiryDate, text);
    const outcome = await writeTodos(params, structure, matched, hearingDate, expiryDate);

    const analysis: DocumentAnalysis = {
      docType: structure.docType,
      usedOcr: extraction.usedOcr,
      caseNumber: structure.caseNumber || undefined,
      matchedCaseId: matched.unique?.id,
      matchedCaseName: matched.unique?.name,
      expiryDate: expiryDate || undefined,
      expirySource: expiryDate
        ? 'explicit'
        : /保全|查封|冻结/.test(structure.docType)
          ? 'missing'
          : 'none',
      todoIds: outcome.todoIds,
      pendingNotes: outcome.pendingNotes,
      relationAnalysis: structure.relationAnalysis
    };
    const reply = buildReply(params, structure, analysis, outcome);
    await safeSend(send, params, reply);
    persistAnalysis(params.fileName, structure.summary, analysis);
    return { ok: true, text: reply, analysis };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reply = `【${params.fileName}】自动识别未完成：${message}。文件已保留，可在工作台打开或另存到案卷。`;
    await safeSend(send, params, reply);
    persistFailure(params, usedOcr, `自动识别未完成：${message}`);
    return { ok: false, text: reply };
  } finally {
    if (tempPath) fs.rmSync(tempPath, { force: true });
  }
}
