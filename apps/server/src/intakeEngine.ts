import { parseDshJsonObject } from './commandRouter.js';
import { runDshWorkflow } from './dshBridge.js';
import { getBuiltinWorkflowSkill } from './skillLoader.js';
import { extractFirstInstanceAppealDeadline } from './appealCandidate.js';
import { extractHearing } from './hearingCandidate.js';
import { createDeadline, findImportedDeadline, type DeadlineInput } from './workflowService.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_COURT_FOLDER,
  getAllValidFolderPaths,
  INBOX_FOLDER_PATH,
  recommendArchiveFolder,
  type CaseDocument,
  type CaseProfile,
  type ChatMessageRecord,
  type DocumentPage,
  type IntakeGuidanceField,
  type IntakeGuidanceItemScope,
  type IntakeGuidanceRequest,
  type IntakeGuidanceResponse,
  type IntakeGuidanceUpdate,
  type IntakeClearFailedItem,
  type IntakeClearPreservedItem,
  type IntakeClearResult,
  type IntakeCommitStep,
  type IntakeStagedGovernance,
  type IntakeStagedItem,
  type IntakeStageResult,
  type IntakeStagingSnapshot,
  type SmsIntakeResponse,
  type SuggestedNewCaseInfo
} from '@litigation/shared';
import { ensureStorageRoot, runtimeConfig } from './config.js';
import { createModelClient, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import {
  assertValidTargetFolder,
  caseEvents,
  computeSha256,
  createNewCase,
  resolveSafeCasePath,
  sanitizeSegment
} from './caseManager.js';
import {
  getCaseRow,
  getDb,
  getDocument,
  insertChatMessage,
  canUseChatThread,
  listCases,
  saveDocumentPages,
  upsertDocument,
  withDocumentTransaction
} from './db.js';
import { parseDocumentForUse } from './documentAccess.js';
import { findDuplicateDocumentOnDisk, getUniqueCaseFilePath, listCaseDirectories } from './caseFiles.js';
import { extractPreservationExpiries } from './preservationCandidate.js';
import { createStandaloneTodo, completeStandaloneTodoByOperationId, completeStandaloneTodosBySourceIntakeId, listStandaloneTodos } from './standaloneTodoService.js';
import { downloadZxfwDocuments, extractDeliveryLink, type SmsDownloadedFile } from './smsDelivery.js';
import {
  caseNamePartyTokens,
  extractNormalizedCaseNumbers,
  normalizeCaseNumber,
  verifyCaseNumbersOnDisk
} from './caseNumberIndex.js';

export { normalizeCaseNumber };

interface StagedBundleOnDisk {
  item: IntakeStagedItem;
  rawFileName: string;
  mimeType: string;
  sha256: string;
  pages: DocumentPage[];
}

function getStagingRoot(): string {
  ensureStorageRoot();
  const dir = path.join(runtimeConfig.caseStorageRoot, '.intake_staging');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function buildExcerpt(pages: DocumentPage[], maxChars = 5500): string {
  if (!pages.length) return '';
  const head = pages
    .slice(0, 3)
    .map((p) => `[第${p.pageNumber}页]\n${p.text}`)
    .join('\n\n');
  if (pages.length <= 3) return head.slice(0, maxChars);
  const tail = `[末页 第${pages[pages.length - 1].pageNumber}页]\n${pages[pages.length - 1].text}`;
  return `${head.slice(0, Math.floor(maxChars * 0.72))}\n\n...\n\n${tail.slice(0, Math.floor(maxChars * 0.25))}`;
}

function buildExistingCasesCatalog(allCaseProfiles: Array<{ profile: CaseProfile; rootPath: string }>): string {
  if (allCaseProfiles.length === 0) return '（当前系统尚无已有案件）';
  return allCaseProfiles
    .map(
      (c) =>
        `- caseId="${c.profile.caseId}" | 案名="${c.profile.caseName}" | 案号="${c.profile.caseNumber || '无'}" | 法院="${c.profile.court || '无'}" | 我方(${c.profile.ourPosition})=[${c.profile.ourParties
          .map((p) => `${p.name}(${p.aliases.join('/')})`)
          .join('、')}] | 对方=[${c.profile.opponentParties
          .map((p) => `${p.name}(${p.aliases.join('/')})`)
          .join('、')}]`
    )
    .join('\n');
}

function recallCandidateCases(
  fullText: string,
  allCaseProfiles: Array<{ profile: CaseProfile; rootPath: string }>
): Array<{ profile: CaseProfile; rootPath: string }> {
  // Loose recall only: tokens from registered parties plus names parsed from
  // the case title / folder name. Precision comes from case-number verification.
  const scored = allCaseProfiles
    .map((c) => {
      const partyTokens = [...c.profile.ourParties, ...c.profile.opponentParties].flatMap((p) => [
        p.name,
        ...p.aliases
      ]);
      const tokens = [...partyTokens, ...caseNamePartyTokens(c.profile.caseName, c.rootPath)].filter(
        (s) => s.trim().length >= 2
      );
      const hits = tokens.filter((t) => fullText.includes(t)).length;
      return { candidate: c, hits };
    })
    .filter((x) => x.hits > 0);
  // Strongest recall first, so the 5-candidate verification cap keeps the best.
  scored.sort((a, b) => b.hits - a.hits);
  return scored.map((x) => x.candidate);
}

function isValidIntakeId(intakeId: string): boolean {
  return (
    typeof intakeId === 'string' &&
    path.basename(intakeId) === intakeId &&
    /^intake_[a-zA-Z0-9_-]+$/.test(intakeId)
  );
}

function writeBundleAtomically(bundlePath: string, bundle: StagedBundleOnDisk): void {
  const tmpPath = `${bundlePath}.${crypto.randomUUID()}.tmp`;
  const payload = JSON.stringify(bundle, null, 2);
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, payload, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, bundlePath);
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    // 写盘/回读失败必须清理临时文件，避免遗留半截清单。
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
  try {
    const dirFd = fs.openSync(path.dirname(bundlePath), fs.constants.O_RDONLY);
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  } catch { /* directory fsync unsupported on some filesystems */ }
  // 回读校验清单：无法读回或关键字段不一致即失败，调用方保留原输入并重试。
  const readBack = JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as StagedBundleOnDisk;
  if (!readBack
    || readBack.item?.intakeId !== bundle.item.intakeId
    || readBack.sha256 !== bundle.sha256
    || readBack.rawFileName !== bundle.rawFileName
    || !Array.isArray(readBack.pages)
    || readBack.pages.length !== bundle.pages.length) {
    throw new Error('暂存清单回读校验失败');
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsExactNormalizedCaseNumber(normDoc: string, rawCaseNumber: string): boolean {
  const normCn = normalizeCaseNumber(rawCaseNumber);
  if (!normCn || normCn.length < 6) return false;
  const re = new RegExp(`(?<!\\d)${escapeRegExp(normCn)}(?!\\d)`);
  return re.test(normDoc);
}

export function deterministicPreMatch(
  fullText: string,
  allCases: Array<{ profile: CaseProfile }>
): {
  caseId: string;
  caseName: string;
  confidence: number;
  method: 'case_number' | 'parties';
  reason: string;
} | null {
  const normDoc = normalizeCaseNumber(fullText);
  const caseNumberHits = allCases.filter((c) => {
    const cn = c.profile.caseNumber?.trim();
    return Boolean(cn && containsExactNormalizedCaseNumber(normDoc, cn));
  });
  // A case number shared by multiple matters is an ambiguity, never a first-row match.
  if (caseNumberHits.length > 1) return null;
  if (caseNumberHits.length === 1) {
    const hit = caseNumberHits[0].profile;
    return {
      caseId: hit.caseId,
      caseName: hit.caseName,
      confidence: 0.99,
      method: 'case_number',
      reason: `正文精确命中案号 ${hit.caseNumber}`
    };
  }

  const partyMatches: Array<{
    caseId: string;
    caseName: string;
    confidence: number;
    method: 'parties';
    reason: string;
  }> = [];
  for (const c of allCases) {
    const ourTokens = c.profile.ourParties.flatMap((p) => [p.name, ...p.aliases]).filter((s) => s.length >= 2);
    const oppTokens = c.profile.opponentParties.flatMap((p) => [p.name, ...p.aliases]).filter((s) => s.length >= 2);
    const hitOurs = ourTokens.filter((t) => fullText.includes(t));
    const hitOpps = oppTokens.filter((t) => fullText.includes(t));
    if (hitOurs.length > 0 && hitOpps.length > 0) {
      partyMatches.push({
        caseId: c.profile.caseId,
        caseName: c.profile.caseName,
        confidence: 0.93,
        method: 'parties',
        reason: `正文同时命中双方当事人：我方「${hitOurs[0]}」与对方「${hitOpps[0]}」`
      });
    } else if (hitOurs.length > 0 || hitOpps.length > 0) {
      const hitLabel = hitOurs[0] || hitOpps[0];
      partyMatches.push({
        caseId: c.profile.caseId,
        caseName: c.profile.caseName,
        confidence: hitLabel.length >= 4 ? 0.78 : 0.65,
        method: 'parties',
        reason: `正文命中当事人名称「${hitLabel}」`
      });
    }
  }
  partyMatches.sort((a, b) => b.confidence - a.confidence);
  if (partyMatches.length > 1 && partyMatches[0].confidence === partyMatches[1].confidence) return null;
  return partyMatches[0] || null;
}

function writeFileDurably(target: string, buffer: Buffer): void {
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, buffer);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function localDateSlug(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function findStagedByOperationId(operationId: string): LoadedStagedBundle | undefined {
  const stagingRoot = getStagingRoot();
  const ids = fs.readdirSync(stagingRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('intake_'))
    .map((entry) => entry.name);
  return loadStagedBundles(ids).find((entry) => entry.bundle.item?.operationId === operationId);
}

function stageResultFor(bundle: StagedBundleOnDisk): IntakeStageResult {
  return {
    intakeId: bundle.item.intakeId,
    operationId: bundle.item.operationId || '',
    contentDigest: bundle.item.contentDigest || bundle.sha256,
    state: 'pending_analysis',
    originalFileName: bundle.item.originalFileName,
    createdAt: bundle.item.createdAt || new Date().toISOString()
  };
}

/**
 * 粘贴材料暂存：只把原文按原字节落盘并回读校验，不触发模型、OCR、自动归档或创建日志。
 * 同一操作号重试返回原暂存项；同号异内容拒绝。
 */
export function stageIntakeText(input: {
  text: string;
  sourceName?: string;
  operationId?: string;
}): IntakeStageResult {
  if (typeof input.text !== 'string' || input.text.length === 0) {
    throw Object.assign(new Error('请先粘贴需要收件的材料原文'), { statusCode: 400 });
  }
  const operationId = (input.operationId || '').trim();
  if (!operationId) {
    throw Object.assign(new Error('暂存材料必须携带操作号'), { statusCode: 400, code: 'INTAKE_OPERATION_REQUIRED' });
  }
  const buffer = Buffer.from(input.text, 'utf8');
  const digest = computeSha256(buffer);
  const prior = findStagedByOperationId(operationId);
  if (prior) {
    const priorDigest = prior.bundle.item.contentDigest || prior.bundle.sha256;
    if (priorDigest !== digest) {
      throw Object.assign(new Error('同一操作号已用于不同的材料原文'), { statusCode: 409, code: 'INTAKE_OPERATION_CONFLICT' });
    }
    // 同号重试必须重新读取原件：原件缺失或指纹变化时禁止返回「已保存」。
    const priorRawPath = path.join(getStagingRoot(), prior.intakeId, prior.bundle.rawFileName);
    let priorActual = '';
    try {
      priorActual = computeSha256(fs.readFileSync(priorRawPath));
    } catch {
      priorActual = '';
    }
    if (priorActual !== priorDigest) {
      throw Object.assign(new Error('暂存原件已丢失或内容指纹变化，不能返回已保存，请重新核对后收件'), {
        statusCode: 409, code: 'INTAKE_ORIGINAL_CHANGED'
      });
    }
    return stageResultFor(prior.bundle);
  }

  const stale = () => Date.now();
  const stagingRoot = getStagingRoot();
  const intakeId = `intake_${crypto.randomUUID().slice(0, 8)}`;
  const itemDir = path.join(stagingRoot, intakeId);
  fs.mkdirSync(itemDir, { recursive: true, mode: 0o700 });
  const baseName = sanitizeSegment(path.basename(input.sourceName || `粘贴材料-${localDateSlug()}`), '粘贴材料');
  const fileName = baseName.toLowerCase().endsWith('.txt') ? baseName : `${baseName}.txt`;
  const rawPath = path.join(itemDir, fileName);
  try {
    writeFileDurably(rawPath, buffer);
    // 回读校验：只有可读回且原字节一致才允许调用方清空原输入。
    const readBack = fs.readFileSync(rawPath);
    if (computeSha256(readBack) !== digest) throw new Error('原文回读校验失败');
    const createdAt = new Date().toISOString();
    const item: IntakeStagedItem = {
      intakeId,
      originalFileName: fileName,
      ext: '.txt',
      sizeBytes: buffer.length,
      pageCount: 0,
      extractedCaseNumber: '',
      extractedCourt: '',
      extractedParties: [],
      extractedCauseOfAction: '',
      docType: '待分析材料',
      docDate: '',
      summary: '已存本机，待分析（原文按原字节保存，未触发模型或 OCR）',
      suggestedFileName: path.basename(fileName, '.txt'),
      matchedCaseId: null,
      matchedCaseName: null,
      matchConfidence: 0,
      matchReason: '已存本机，待分析',
      matchMethod: 'none',
      targetFolderPath: INBOX_FOLDER_PATH,
      status: 'pending_analysis',
      createdAt,
      source: 'paste',
      sourceName: input.sourceName || fileName,
      operationId,
      contentDigest: digest,
      rawTextPreserved: true
    };
    const bundle: StagedBundleOnDisk = {
      item,
      rawFileName: fileName,
      mimeType: 'text/plain; charset=utf-8',
      sha256: digest,
      pages: []
    };
    writeBundleAtomically(path.join(itemDir, 'bundle.json'), bundle);
    void stale;
    return stageResultFor(bundle);
  } catch (error) {
    // 写盘或回读失败：清理本次半成品并抛出，调用方保留原输入。
    fs.rmSync(itemDir, { recursive: true, force: true });
    throw error;
  }
}

function intakeCandidateId(kind: 'hearing' | 'preservation' | 'appeal', sha256: string, index: number, key: string): string {
  return `${kind}_${crypto.createHash('sha256').update(`${kind}|${sha256}|${index}|${key}`).digest('hex').slice(0, 10)}`;
}

export interface StagedAnalyzeMeta {
  intakeId: string;
  rawFileName: string;
  rawPath: string;
  createdAt?: string;
  source?: IntakeStagedItem['source'];
  sourceName?: string;
  operationId?: string;
  contentDigest?: string;
}

export async function analyzeIntakeFiles(params: {
  files: Array<{ filename: string; mimetype: string; buffer: Buffer; staged?: StagedAnalyzeMeta }>;
  mode: 'auto' | 'manual';
  manualCaseId?: string;
  forceMineru?: boolean;
}): Promise<IntakeStagedItem[]> {
  const { files, mode, manualCaseId, forceMineru } = params;
  const stagingRoot = getStagingRoot();

  // Load full CaseProfiles for all existing cases
  const caseSummaries = listCases();
  const allCaseProfiles: Array<{ profile: CaseProfile; rootPath: string }> = [];
  for (const cs of caseSummaries) {
    const row = getCaseRow(cs.id);
    if (row) allCaseProfiles.push(row);
  }

  const validFolders = getAllValidFolderPaths('civil_first');
  const validFolderSet = new Set(validFolders.map((f) => f.path));

  const results: IntakeStagedItem[] = [];

  for (const file of files) {
    const staged = file.staged;
    const intakeId = staged?.intakeId || `intake_${crypto.randomUUID().slice(0, 8)}`;
    const itemDir = path.join(stagingRoot, intakeId);
    if (!staged) fs.mkdirSync(itemDir, { recursive: true });
    const metaCreatedAt = staged?.createdAt || new Date().toISOString();

    const ext = path.extname(file.filename).toLowerCase();
    const safeOrigName = staged?.rawFileName || (sanitizeSegment(path.basename(file.filename, ext), '材料') + ext);
    const rawPath = staged?.rawPath || path.join(itemDir, safeOrigName);
    if (!staged) writeFileDurably(rawPath, file.buffer);
    const sha256 = computeSha256(file.buffer);

    try {
      const parseParams = {
        absPath: rawPath,
        fileName: file.filename,
        ext,
        mimeType: file.mimetype,
        cacheDir: path.join(itemDir, 'cache')
      };
      // C1 显式策略：只有调用方 forceMineru=true 才允许 OCR；否则本地登记策略，零外呼。
      const parsed = forceMineru
        ? await parseDocumentForUse('ocr', { ...parseParams, forceMineru: true })
        : await parseDocumentForUse('register', parseParams);

      const fullText = parsed.pages.map((p) => p.text).join('\n\n');
      const excerpt = buildExcerpt(parsed.pages);

      let preMatch =
        mode === 'manual' && manualCaseId
          ? (() => {
              const target = allCaseProfiles.find((c) => c.profile.caseId === manualCaseId);
              return target
                ? {
                    caseId: target.profile.caseId,
                    caseName: target.profile.caseName,
                    confidence: 1,
                    method: 'manual' as const,
                    reason: '律师手动指定关联案件'
                  }
                : null;
            })()
          : deterministicPreMatch(fullText, allCaseProfiles);

      // Disk-only matters (empty profile case number / parties, unregistered
      // files) need case-number verification against their own folder contents.
      // A single verified matter upgrades the pre-match to an exact case-number
      // hit; anything ambiguous keeps the original (fails-closed) pre-match.
      if (mode !== 'manual' && preMatch?.method !== 'case_number') {
        const docNumbers = extractNormalizedCaseNumbers(fullText);
        if (docNumbers.length > 0) {
          const candidates = recallCandidateCases(fullText, allCaseProfiles);
          if (candidates.length > 0) {
            const verified = await verifyCaseNumbersOnDisk({ fullText, candidates });
            if (verified) {
              preMatch = {
                caseId: verified.caseId,
                caseName: verified.caseName,
                confidence: 0.97,
                method: 'case_number',
                reason: `案号 ${verified.caseNumber} 与该案卷宗内${
                  verified.evidenceFile ? `《${verified.evidenceFile}》` : '已有文书'
                }正文一致（案件资料未登记案号，已按卷内文书核验）`
              };
            }
          }
        }
      }

      let extracted: {
        extractedCaseNumber: string;
        extractedCourt: string;
        extractedParties: string[];
        extractedCauseOfAction: string;
        docType: string;
        docDate: string;
        summary: string;
        suggestedBaseName: string;
        matchedCaseId: string | null;
        matchConfidence: number;
        matchReason: string;
        targetFolderPath: string;
        suggestedNewCase?: SuggestedNewCaseInfo;
      } = {
        extractedCaseNumber: '',
        extractedCourt: '',
        extractedParties: [],
        extractedCauseOfAction: '',
        docType: '待分类材料',
        docDate: '',
        summary: excerpt.slice(0, 80),
        suggestedBaseName: path.basename(file.filename, ext),
        matchedCaseId: preMatch?.caseId ?? null,
        matchConfidence: preMatch?.confidence ?? 0,
        matchReason: preMatch?.reason ?? '尚未匹配到已有案件',
        targetFolderPath: INBOX_FOLDER_PATH
      };

      try {
        const chatModel = resolveChatModel();
        if (chatModel.apiKey || chatModel.isLocal) {
          const client = createModelClient(chatModel);

          const existingCasesCatalog = buildExistingCasesCatalog(allCaseProfiles);

          const folderCatalog = validFolders.map((f) => `- "${f.path}"（${f.description}）`).join('\n');

          const promptSystem = `你是服务于中国诉讼律师的「跨案件材料智能分拣与归档专家」。
请阅读上传材料的内容节选，完成两件事：
1. 提取材料中的核心案件线索：案号（如（2026）沪0104民初1284号）、法院名称、涉及当事人名单、案由、文书类型、日期、核心摘要，并生成规范化文件名（不含扩展名）。
2. 将该材料与【系统中已有案件清单】逐一比对（优先案号，其次当事人名称与别名，再次法院与案由），判断它属于哪一个案件以及该案件内的哪个标准子目录。
   - ${mode === 'manual' && manualCaseId ? `注意：律师已手动指定目标案件为 caseId="${manualCaseId}"，请直接按该案件的当事人视角判断 target_folder_path！` : '若命中已有案件，填对应 caseId；若明显属于一个尚未建档的新案件，matched_case_id 填 null，并在 suggested_new_case 中给出可直接一键建案的结构化信息。'}

【系统中已有案件清单】
${existingCasesCatalog}

【合法的子目录路径列表（target_folder_path 必须严格从中选取）】
${folderCatalog}

请严格输出合法 JSON：
{
  "extracted_case_number": "提取到的案号或空字符串",
  "extracted_court": "提取到的法院或空字符串",
  "extracted_parties": ["当事人1", "当事人2"],
  "extracted_cause_of_action": "提取到的案由或空字符串",
  "doc_type": "如 开庭传票 / 民事起诉状 / 施工合同 / 银行回单 / 微信聊天记录",
  "doc_date": "YYYYMMDD 或空字符串",
  "summary": "30-60字摘要",
  "suggested_base_name": "规范文件名（不含扩展名），格式 [YYYYMMDD]_[文书类型]_[核心主体/摘要]",
  "matched_case_id": "命中的 caseId 或 null",
  "match_confidence": 0.95,
  "match_reason": "一句话说明为何关联该案件（例如：传票案号与本案完全一致）",
  "target_folder_path": "严格匹配上方目录列表之一",
  "suggested_new_case": {
    "caseName": "如 张三诉李四借款纠纷",
    "caseNumber": "案号或空",
    "court": "法院或空",
    "causeOfAction": "案由或空",
    "ourPosition": "plaintiff",
    "ourParties": [{"name": "原告全称", "aliases": []}],
    "opponentParties": [{"name": "被告全称", "aliases": []}]
  }
}`;

          const completion = await client.chat.completions.create({
            ...getModelRequestDefaults(chatModel),
            messages: [
              { role: 'system', content: promptSystem },
              {
                role: 'user',
                content: `原文件名：${file.filename}\n页数：${parsed.pageCount}\n解析方式：${parsed.parseMethod}\n预匹配线索：${preMatch ? `${preMatch.caseId} (${preMatch.reason})` : '无'}\n\n【材料正文节选】\n${excerpt || '(正文为空，请根据文件名谨慎判断)'}`
              }
            ],
            response_format: { type: 'json_object' },
            temperature: 0.1
          });

          const rawJson = completion.choices[0]?.message?.content || '{}';
          const j = parseDshJsonObject(rawJson);
          const llmMatchedId =
            typeof j.matched_case_id === 'string' &&
            allCaseProfiles.some((c) => c.profile.caseId === j.matched_case_id)
              ? j.matched_case_id
              : null;

          // Respect manual override first, then exact case_number deterministic match, then LLM match
          const finalMatchedId =
            mode === 'manual' && manualCaseId
              ? manualCaseId
              : preMatch?.method === 'case_number'
                ? preMatch.caseId
                : llmMatchedId || preMatch?.caseId || null;

          const folderCandidate = String(j.target_folder_path || '');
          extracted = {
            extractedCaseNumber: String(j.extracted_case_number || ''),
            extractedCourt: String(j.extracted_court || ''),
            extractedParties: Array.isArray(j.extracted_parties) ? j.extracted_parties.map(String) : [],
            extractedCauseOfAction: String(j.extracted_cause_of_action || ''),
            docType: String(j.doc_type || '未分类材料'),
            docDate: String(j.doc_date || ''),
            summary: String(j.summary || ''),
            suggestedBaseName: String(j.suggested_base_name || path.basename(file.filename, ext)),
            matchedCaseId: finalMatchedId,
            matchConfidence:
              mode === 'manual' && manualCaseId
                ? 1
                : preMatch?.method === 'case_number'
                  ? 0.99
                  : Math.max(0, Math.min(1, Number(j.match_confidence) || preMatch?.confidence || 0.5)),
            matchReason:
              mode === 'manual' && manualCaseId
                ? '律师手动指定关联案件'
                : preMatch?.method === 'case_number'
                  ? preMatch.reason
                  : String(j.match_reason || preMatch?.reason || '综合当事人与案情要素识别'),
            targetFolderPath: validFolderSet.has(folderCandidate) ? folderCandidate : INBOX_FOLDER_PATH,
            suggestedNewCase:
              j.suggested_new_case && typeof j.suggested_new_case === 'object'
                ? (j.suggested_new_case as SuggestedNewCaseInfo)
                : undefined
          };
        }
      } catch {
        extracted.matchReason += '；模型分类不可用，已保留本地结果';
      }

      const matchedProfile = extracted.matchedCaseId
        ? allCaseProfiles.find((c) => c.profile.caseId === extracted.matchedCaseId)?.profile
        : null;
      const caseValidFolderSet = matchedProfile
        ? new Set(getAllValidFolderPaths(matchedProfile.templateKey).map((f) => f.path))
        : validFolderSet;
      if (!caseValidFolderSet.has(extracted.targetFolderPath)) {
        extracted.targetFolderPath = INBOX_FOLDER_PATH;
      }

      const rawSuggestedBase = extracted.suggestedBaseName.trim();
      const baseWithoutExt = ext && rawSuggestedBase.toLowerCase().endsWith(ext.toLowerCase())
        ? rawSuggestedBase.slice(0, -ext.length)
        : rawSuggestedBase;
      const suggestedFileName = `${sanitizeSegment(baseWithoutExt, path.basename(file.filename, ext))}${ext}`;
      const matchMethod: IntakeStagedItem['matchMethod'] =
        mode === 'manual' && manualCaseId
          ? 'manual'
          : !extracted.matchedCaseId
            ? 'none'
            : preMatch && preMatch.caseId === extracted.matchedCaseId
              ? preMatch.method
              : 'llm';

      const rawHearing = extractHearing(parsed.pages);
      const hearingCandidate = rawHearing
        ? {
            ...rawHearing,
            candidateId: intakeCandidateId(
              'hearing', sha256, 0,
              `${rawHearing.eventDate}|${rawHearing.eventTime || ''}|${rawHearing.quote || ''}|${rawHearing.place || ''}`
            )
          }
        : undefined;
      const preservationCandidates = extractPreservationExpiries(parsed.pages).map((exp, index) => ({
        ...exp,
        candidateId: intakeCandidateId(
          'preservation', sha256, index,
          `${exp.eventDate}|${exp.propertySummary || ''}|${exp.quote || ''}`
        )
      }));
      const extractedAppeal = extractFirstInstanceAppealDeadline(
        parsed.pages.map((page) => page.text || '').join('\n'),
        {
          docType: extracted.docType,
          fileName: file.filename,
          caseLabel: matchedProfile?.caseName || extracted.extractedCaseNumber || extracted.docType
        }
      );
      const appealCandidate = extractedAppeal
        ? {
            eventDate: extractedAppeal.eventDate,
            baseDate: extractedAppeal.baseDate,
            days: extractedAppeal.days,
            receiptDateConfirmed: extractedAppeal.receiptDateConfirmed,
            title: extractedAppeal.title,
            notes: extractedAppeal.notes,
            remindBeforeDays: extractedAppeal.remindBeforeDays,
            candidateId: intakeCandidateId(
              'appeal', sha256, 0,
              extractedAppeal.receiptDateConfirmed === false
                // 缺实际送达日：候选身份不得包含当天占位日期或含案名的动态标题，隔天重提仍同一候选。
                ? `needs_review|${extractedAppeal.isCriminal ? 'criminal' : 'civil'}|${extractedAppeal.days}`
                : `${extractedAppeal.eventDate}|${extractedAppeal.isCriminal ? 'criminal' : 'civil'}|${extractedAppeal.days}|${extractedAppeal.baseDate || ''}`
            )
          }
        : undefined;
      const item: IntakeStagedItem = {
        intakeId,
        originalFileName: file.filename,
        ext,
        sizeBytes: file.buffer.length,
        hearing: hearingCandidate,
        preservationExpiries: preservationCandidates,
        ...(appealCandidate ? { appeal: appealCandidate } : {}),
        pageCount: parsed.pageCount,
        parseMethod: parsed.parseMethod,
        parseStatus: parsed.parseStatus || 'ready',
        visualNotes: parsed.visualNotes,
        extractedCaseNumber: extracted.extractedCaseNumber,
        extractedCourt: extracted.extractedCourt,
        extractedParties: extracted.extractedParties,
        extractedCauseOfAction: extracted.extractedCauseOfAction,
        docType: extracted.docType,
        docDate: extracted.docDate,
        summary: extracted.summary,
        suggestedFileName,
        matchedCaseId: matchedProfile ? matchedProfile.caseId : null,
        matchedCaseName: matchedProfile ? matchedProfile.caseName : null,
        matchConfidence: matchedProfile ? extracted.matchConfidence : 0,
        matchReason: extracted.matchReason,
        matchMethod,
        targetFolderPath: extracted.targetFolderPath,
        suggestedNewCase: extracted.suggestedNewCase,
        status: 'staged',
        createdAt: metaCreatedAt,
        source: staged?.source || 'upload',
        sourceName: staged?.sourceName || file.filename,
        ...(staged?.operationId ? { operationId: staged.operationId } : {}),
        ...(staged?.contentDigest ? { contentDigest: staged.contentDigest } : {}),
        ...(staged?.source === 'paste' ? { rawTextPreserved: true } : {})
      };

      const bundle: StagedBundleOnDisk = {
        item,
        rawFileName: safeOrigName,
        mimeType: file.mimetype || 'application/octet-stream',
        sha256,
        pages: parsed.pages
      };
      writeBundleAtomically(path.join(itemDir, 'bundle.json'), bundle);
      results.push(item);
    } catch (err) {
      // 解析失败不得连同已落盘的原字节一起删除：保留原件与错误记录，便于逐份重试或移除。
      const errMsg = err instanceof Error ? err.message : String(err);
      const failedItem: IntakeStagedItem = {
        intakeId,
        originalFileName: file.filename,
        ext,
        sizeBytes: file.buffer.length,
        pageCount: 0,
        extractedCaseNumber: '',
        extractedCourt: '',
        extractedParties: [],
        extractedCauseOfAction: '',
        docType: '解析失败',
        docDate: '',
        summary: errMsg,
        suggestedFileName: file.filename,
        matchedCaseId: null,
        matchedCaseName: null,
        matchConfidence: 0,
        matchReason: errMsg,
        matchMethod: 'none',
        targetFolderPath: INBOX_FOLDER_PATH,
        status: 'error',
        errorMessage: errMsg,
        createdAt: metaCreatedAt,
        source: staged?.source || 'upload',
        sourceName: staged?.sourceName || file.filename,
        ...(staged?.operationId ? { operationId: staged.operationId } : {}),
        ...(staged?.contentDigest ? { contentDigest: staged.contentDigest } : {}),
        ...(staged?.source === 'paste' ? { rawTextPreserved: true } : {})
      };
      try {
        writeBundleAtomically(path.join(itemDir, 'bundle.json'), {
          item: failedItem,
          rawFileName: safeOrigName,
          mimeType: file.mimetype || 'application/octet-stream',
          sha256,
          pages: []
        });
      } catch {
        // 连错误清单都写不下时至少保留原件目录
      }
      results.push(failedItem);
    }
  }

  return results;
}

/** 按已暂存 ID 分析：复用同一份原件，不重新上传、不新建暂存项。 */
export async function analyzeStagedIntakeFiles(
  intakeIds: string[],
  options: { mode: 'auto' | 'manual'; manualCaseId?: string; forceMineru?: boolean }
): Promise<IntakeStagedItem[]> {
  const ids = Array.from(new Set(intakeIds.map((id) => path.basename(String(id || ''))).filter(Boolean)));
  if (ids.length === 0) return [];
  const bundles = loadStagedBundles(ids);
  const files: Array<{ filename: string; mimetype: string; buffer: Buffer; staged?: StagedAnalyzeMeta }> = [];
  const failedItems: IntakeStagedItem[] = [];
  for (const { intakeId, itemDir, bundle } of bundles) {
    if (bundle.item.status === 'committed') continue;
    const rawPath = path.join(itemDir, bundle.rawFileName);
    if (!fs.lstatSync(rawPath, { throwIfNoEntry: false })?.isFile()) {
      failedItems.push({
        ...bundle.item,
        status: 'error',
        errorMessage: '暂存原件已缺失，请重新收件或移除该暂存项'
      });
      continue;
    }
    const buffer = fs.readFileSync(rawPath);
    const digest = bundle.item.contentDigest || bundle.sha256;
    if (digest && computeSha256(buffer) !== digest) {
      // 原件指纹变化：不静默覆盖，返回错误项让用户重新核对，绝不把旧 pending_analysis 项返回。
      const changed: IntakeStagedItem = {
        ...bundle.item,
        status: 'error',
        errorMessage: '暂存原件指纹已变化，请重新核对后收件'
      };
      writeBundleAtomically(path.join(itemDir, 'bundle.json'), { ...bundle, item: changed });
      failedItems.push(changed);
      continue;
    }
    files.push({
      filename: bundle.item.originalFileName,
      mimetype: bundle.mimeType || 'application/octet-stream',
      buffer,
      staged: {
        intakeId,
        rawFileName: bundle.rawFileName,
        rawPath,
        createdAt: bundle.item.createdAt,
        source: bundle.item.source,
        sourceName: bundle.item.sourceName,
        operationId: bundle.item.operationId,
        contentDigest: bundle.item.contentDigest
      }
    });
  }
  const analyzed = await analyzeIntakeFiles({ files, ...options });
  const attemptedIds = new Set([...files.map((file) => file.staged?.intakeId), ...failedItems.map((item) => item.intakeId)]);
  const changedIds = new Set(bundles
    .filter((entry) => entry.bundle.item.status === 'pending_analysis' && !attemptedIds.has(entry.intakeId))
    .map((entry) => entry.intakeId));
  const changedItems = bundles.filter((entry) => changedIds.has(entry.intakeId)).map((entry) => entry.bundle.item);
  // 按请求顺序去重返回，避免同一 intakeId 同时出现在错误项和旧项中。
  const merged = [...analyzed, ...failedItems, ...changedItems];
  const seen = new Set<string>();
  return merged.filter((item) => {
    if (seen.has(item.intakeId)) return false;
    seen.add(item.intakeId);
    return true;
  });
}


export interface IntakeCommitAssignment {
  confirmHearing?: boolean;
  /** Also register the document's explicit preservation expiry dates as todos. */
  confirmPreservation?: boolean;
  /** 上诉相关提醒：缺省按自动候选规则登记；显式 false 表示未选择。 */
  confirmAppeal?: boolean;
  intakeId: string;
  caseId?: string;
  /** User-initiated archive message target; automatic system audits stay on default. */
  threadId?: string;
  createNewCase?: SuggestedNewCaseInfo;
  targetFolderPath: string;
  fileName?: string;
  /** 一次确认一个操作号：固定目标、选择与计划；重试与单步补办都按此号回查。 */
  operationId?: string;
}

export interface IntakeCommitResultItem {
  intakeId: string;
  ok: boolean;
  caseId?: string;
  caseName?: string;
  docId?: string;
  fileName?: string;
  folderPath?: string;
  duplicate?: boolean;
  error?: string;
  /** 兼容旧字段：材料已入卷后某类提醒失败的汇总提示。 */
  hearingError?: string;
  preservationError?: string;
  appealError?: string;
  operationId?: string;
  state?: 'committed' | 'partial' | 'not_applied';
  /** 文件步骤结果：已入卷 / 复用原件 / 未写入。 */
  fileState?: 'committed' | 'reused' | 'not_applied';
  steps?: IntakeCommitStep[];
}

interface IntakeCommitPlanReminder {
  stepId: string;
  kind: 'hearing' | 'preservation' | 'appeal';
  candidateId: string;
  operationId: string;
  legacyKey: string;
  selected: boolean;
  title: string;
  date: string;
  dateStatus?: 'confirmed' | 'needs_review';
  input: DeadlineInput;
}

export interface IntakeCommitOperationRecord {
  operationId: string;
  intakeId: string;
  caseId: string;
  caseName: string;
  docId: string;
  folderPath: string;
  fileName: string;
  sha256: string;
  createdAt: string;
  updatedAt: string;
  steps: IntakeCommitStep[];
  reminders: IntakeCommitPlanReminder[];
  requestFingerprint?: string;
  planDigest?: string;
  result?: IntakeCommitResultItem;
  standaloneSource?: {
    hearing?: { date: string; time?: string };
    preservation?: Array<{ date: string }>;
  };
}

export interface IntakeRetryStepOutcome {
  ok: boolean;
  operationId: string;
  stepId: string;
  state: IntakeCommitStep['state'];
  step?: IntakeCommitStep;
  steps: IntakeCommitStep[];
  error?: string;
  message?: string;
}

const intakeCommitsInProgress = new Set<string>();
const intakeCommitOperationsInProgress = new Set<string>();

function standaloneIntakeOperationId(
  intakeId: string, sha256: string, type: 'hearing' | 'preservation', date: string, time = '', key = ''
): string {
  const dateTime = type === 'hearing' ? `${date}:${time}` : `${date}:${key}`;
  return `intake-standalone:${intakeId}:${sha256}:${type}:${dateTime}`;
}

function preservationCandidateKey(expiry: { candidateId?: string; eventDate: string; propertySummary?: string; quote?: string }): string {
  return expiry.candidateId || `${expiry.eventDate}|${expiry.propertySummary || ''}|${expiry.quote || ''}`;
}

export function saveCommitOperationRecord(record: IntakeCommitOperationRecord): void {
  getDb().prepare(`INSERT INTO intake_commit_operations(operation_id, record_json, updated_at)
    VALUES (?,?,?)
    ON CONFLICT(operation_id) DO UPDATE SET record_json=excluded.record_json, updated_at=excluded.updated_at`)
    .run(record.operationId, JSON.stringify(record), record.updatedAt);
}

export function getIntakeCommitOperation(operationId: string): IntakeCommitOperationRecord | undefined {
  const row = getDb().prepare('SELECT record_json FROM intake_commit_operations WHERE operation_id=?')
    .get(operationId) as { record_json: string } | undefined;
  if (!row) return undefined;
  try {
    const parsed = JSON.parse(row.record_json) as IntakeCommitOperationRecord;
    return parsed && parsed.operationId === operationId ? materializeReminderPlanSteps(parsed) : undefined;
  } catch {
    return undefined;
  }
}

export function listPendingIntakeCommitOperationsWithDiagnostics(): {
  operations: IntakeCommitOperationRecord[];
  readStatus: 'ready' | 'partial';
  unreadableCount: number;
} {
  const db = getDb();
  const rows = db.prepare('SELECT operation_id, record_json FROM intake_commit_operations ORDER BY updated_at DESC')
    .all() as Array<{ operation_id: string; record_json: string }>;
  const records: IntakeCommitOperationRecord[] = [];
  let unreadableCount = 0;
  const deadlineState = db.prepare('SELECT status, event_date, deleted_at FROM deadlines WHERE id = ?');
  const validStepKinds = new Set(['file', 'hearing', 'preservation', 'appeal']);
  const validStepStates = new Set(['committed', 'reused', 'already_exists', 'not_selected', 'not_applicable', 'needs_review', 'not_applied', 'unknown']);
  const validStepShape = (step: unknown): boolean => {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return false;
    const record = step as Record<string, unknown>;
    if (typeof record.stepId !== 'string' || !record.stepId.trim()) return false;
    if (typeof record.kind !== 'string' || !validStepKinds.has(record.kind)) return false;
    if (typeof record.state !== 'string' || !validStepStates.has(record.state)) return false;
    for (const optional of ['title', 'date', 'refId', 'candidateId', 'message']) {
      if (record[optional] !== undefined && typeof record[optional] !== 'string') return false;
    }
    if (record.dateStatus !== undefined && !['confirmed', 'needs_review'].includes(String(record.dateStatus))) return false;
    if (record.actions !== undefined && (!Array.isArray(record.actions) || record.actions.some((item) => typeof item !== 'string'))) return false;
    return true;
  };
  for (const row of rows) {
    try {
      const rawParsed = JSON.parse(row.record_json) as IntakeCommitOperationRecord;
      if (!rawParsed || typeof rawParsed.operationId !== 'string' || !rawParsed.operationId ||
          rawParsed.operationId !== row.operation_id || !Array.isArray(rawParsed.steps) ||
          !rawParsed.steps.length || rawParsed.steps.length > 500 || !rawParsed.steps.every(validStepShape) ||
          new Set(rawParsed.steps.map(step => step.stepId)).size !== rawParsed.steps.length) {
        unreadableCount += 1;
        continue;
      }
      const parsed = materializeReminderPlanSteps(rawParsed);
      if (parsed.steps.some((step) => {
        if (['not_applied', 'needs_review', 'unknown'].includes(step.state)) return true;
        if (step.dateStatus !== 'needs_review' || step.state === 'not_selected' || !step.refId) return false;
        const current = deadlineState.get(step.refId) as { status?: string; event_date?: string; deleted_at?: string | null } | undefined;
        return Boolean(current && !current.deleted_at && current.status === 'pending' && current.event_date === step.date);
      })) {
        records.push(parsed);
      }
    } catch { unreadableCount += 1; }
  }
  return { operations: records, readStatus: unreadableCount > 0 ? 'partial' : 'ready', unreadableCount };
}

export function listPendingIntakeCommitOperations(): IntakeCommitOperationRecord[] {
  return listPendingIntakeCommitOperationsWithDiagnostics().operations;
}

function reminderIdFromResult(result: unknown): string | undefined {
  if (result && typeof result === 'object' && 'id' in result) {
    const id = (result as { id?: unknown }).id;
    if (typeof id === 'string' && id) return id;
  }
  return undefined;
}

/**
 * 写入单条提醒：先查候选操作号与旧键别名（历史回查），再调用注入的写入器。
 * 旧键匹配多项时交人工核对，不自动合并；失败不影响已入卷文件。
 */
function intakePlanDigest(bundle: StagedBundleOnDisk): string {
  return computeSha256(Buffer.from(JSON.stringify({
    suggestedFileName: bundle.item.suggestedFileName || '',
    originalFileName: bundle.item.originalFileName || '',
    ext: bundle.item.ext || '',
    hearing: bundle.item.hearing || null,
    preservationExpiries: bundle.item.preservationExpiries || [],
    appeal: (bundle.item as { appeal?: unknown }).appeal || null,
    pagesText: (bundle.pages || []).map((page) => page.text || '').join('\n')
  })));
}

function intakeRequestFingerprint(
  assignment: IntakeCommitAssignment,
  intakeId: string,
  sha256: string,
  planDigest: string
): string {
  return crypto.createHash('sha256').update(JSON.stringify({
    intakeId,
    caseId: assignment.caseId || null,
    createNewCase: assignment.createNewCase || null,
    folderPath: assignment.targetFolderPath || INBOX_FOLDER_PATH,
    fileName: assignment.fileName || null,
    confirmHearing: assignment.confirmHearing === true,
    confirmPreservation: assignment.confirmPreservation === true,
    confirmAppeal: assignment.confirmAppeal !== false,
    threadId: assignment.threadId || 'default',
    sha256,
    planDigest
  })).digest('hex');
}

function intakeRequestFingerprintLegacy(
  assignment: IntakeCommitAssignment,
  intakeId: string,
  sha256: string
): string {
  return crypto.createHash('sha256').update(JSON.stringify({
    intakeId,
    caseId: assignment.caseId || null,
    createNewCase: assignment.createNewCase || null,
    folderPath: assignment.targetFolderPath || INBOX_FOLDER_PATH,
    fileName: assignment.fileName || null,
    confirmHearing: assignment.confirmHearing === true,
    confirmPreservation: assignment.confirmPreservation === true,
    confirmAppeal: assignment.confirmAppeal !== false,
    threadId: assignment.threadId || 'default',
    sha256
  })).digest('hex');
}

/** R07：文件已入卷/复用但中断前尚未展开的提醒，按冻结计划补齐稳定步骤（无完整计划不猜测）。 */
function materializeReminderPlanSteps(record: IntakeCommitOperationRecord): IntakeCommitOperationRecord {
  if (!Array.isArray(record.reminders) || !Array.isArray(record.steps)) return record;
  const fileStep = record.steps.find((step) => step.kind === 'file');
  if (!fileStep || !['committed', 'reused'].includes(fileStep.state)) return record;
  const existing = new Set(record.steps.map((step) => step.stepId));
  const missing = record.reminders.filter((reminder) => reminder && reminder.stepId && !existing.has(reminder.stepId));
  if (missing.length === 0) return record;
  const synthesized: IntakeCommitStep[] = missing.map((reminder) => ({
    stepId: reminder.stepId,
    kind: reminder.kind,
    state: reminder.selected ? 'not_applied' : 'not_selected',
    title: reminder.title,
    date: reminder.date,
    candidateId: reminder.candidateId,
    ...(reminder.dateStatus ? { dateStatus: reminder.dateStatus } : {}),
    message: reminder.selected ? '文件已入卷，中断前尚未展开提醒，待补办' : '本次确认未选择登记',
    actions: reminder.selected ? ['retry_step'] : []
  }));
  return { ...record, steps: [...record.steps, ...synthesized] };
}

async function writeReminderStep(
  reminder: IntakeCommitPlanReminder,
  caseId: string,
  writeDeadline: (input: DeadlineInput) => unknown,
  docId?: string,
  legacyAmbiguous = false
): Promise<{ step: IntakeCommitStep; error?: string }> {
  const base: IntakeCommitStep = {
    stepId: reminder.stepId,
    kind: reminder.kind,
    state: 'committed',
    title: reminder.title,
    date: reminder.date,
    candidateId: reminder.candidateId,
    ...(reminder.dateStatus ? { dateStatus: reminder.dateStatus } : {}),
    actions: []
  };
  if (!reminder.selected) {
    const { dateStatus: _unusedDateStatus, ...withoutDateStatus } = base;
    return { step: { ...withoutDateStatus, state: 'not_selected', message: '本次确认未选择登记' } };
  }
  // 旧键历史回查：同一旧键命中多条提醒时无法判断对应对象，要求人工核对。
  const db = getDb();
  const legacyRows = db.prepare('SELECT id FROM deadlines WHERE case_id=? AND operation_id=?').all(caseId, reminder.legacyKey) as Array<{ id: string }>;
  if (legacyRows.length > 1) {
    return {
      step: { ...base, state: 'needs_review', message: '旧键匹配多项提醒，请人工核对，未自动写入' }
    };
  }
  const existingNew = findImportedDeadline(reminder.operationId, caseId);
  const existingLegacy = existingNew ? null : findImportedDeadline(reminder.legacyKey, caseId);
  if (existingLegacy && legacyAmbiguous) {
    return {
      step: { ...base, state: 'needs_review', message: '历史旧键对应多条同日候选，无法确定对象，请人工核对' }
    };
  }
  const existing = existingNew || existingLegacy;
  if (existing) {
    return {
      step: {
        ...base,
        state: 'already_exists',
        refId: existing.deadline.id,
        message: existing.deleted ? '已存在同候选提醒（已删除，保留历史不重建）' : '已存在同候选提醒，未重复登记'
      },
      ...(existing.deleted ? { error: `${reminder.title} 已存在历史记录（已删除），请人工核对` } : {})
    };
  }
  try {
    const result = await writeDeadline({
      ...reminder.input,
      caseId,
      operationId: reminder.operationId,
      ...(docId ? { sourceDocId: docId } : reminder.input.sourceDocId ? { sourceDocId: reminder.input.sourceDocId } : {})
    });
    const refId = reminderIdFromResult(result);
    return { step: { ...base, state: 'committed', ...(refId ? { refId } : {}) } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const statusCode = (error as { statusCode?: number }).statusCode;
    const code = (error as { code?: string }).code || '';
    const unknown = (typeof statusCode === 'number' && statusCode >= 500)
      || /超时|timeout|ECONN|ETIMEDOUT|中断|unknown|结果不明/i.test(message)
      || ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND'].includes(code);
    const state: IntakeCommitStep['state'] = unknown ? 'unknown' : 'not_applied';
    return {
      step: { ...base, state, message },
      error: `${reminder.title}登记${unknown ? '结果待核实' : '失败'}：${message}`
    };
  }
}

export async function commitIntakeAssignments(assignments: IntakeCommitAssignment[], writeDeadline: (input: DeadlineInput) => unknown = createDeadline): Promise<{
  results: IntakeCommitResultItem[];
}> {
  const stagingRoot = getStagingRoot();
  const createdCaseCache = new Map<string, { caseId: string; caseName: string; rootPath: string }>();
  const results: IntakeCommitResultItem[] = [];

  for (const a of assignments) {
    const intakeId = a.intakeId;
    if (typeof intakeId !== 'string' || !intakeId || path.basename(intakeId) !== intakeId || intakeId === '.' || intakeId === '..') {
      results.push({ intakeId, ok: false, error: '无效的暂存项编号' });
      continue;
    }
    if (intakeCommitsInProgress.has(intakeId)) {
      results.push({ intakeId, ok: false, error: '该暂存项正在归档，请等待当前操作完成' });
      continue;
    }
    const operationId = a.operationId?.trim() || `intake-commit:${intakeId}:${crypto.randomUUID()}`;
    if (intakeCommitOperationsInProgress.has(operationId)) {
      results.push({ intakeId, ok: false, error: '该操作号正在归档，请等待当前操作完成', operationId, state: 'not_applied', fileState: 'not_applied', steps: [] });
      continue;
    }
    const itemDir = path.join(stagingRoot, intakeId);
    const bundlePath = path.join(itemDir, 'bundle.json');
    // N07：成功归档后暂存目录会被清理；同号回放必须按原回执快照核算本次可核验参数，
    // 同号原参返回原回执，换案/目录/勾选/换件一律 409，不依赖暂存件仍存在。
    const priorCompleted = getIntakeCommitOperation(operationId);
    if (priorCompleted?.result) {
      let conflict = '';
      let effectiveSha = priorCompleted.sha256;
      let effectivePlanDigest = priorCompleted.planDigest || '';
      if (fs.existsSync(bundlePath)) {
        try {
          const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as StagedBundleOnDisk;
          const rawSrc = path.join(itemDir, bundle.rawFileName);
          const actualSha = fs.existsSync(rawSrc) ? computeSha256(fs.readFileSync(rawSrc)) : bundle.sha256;
          if (actualSha !== priorCompleted.sha256) {
            conflict = '同一暂存 ID 的材料内容已更换，该操作号原回执不可回放';
          } else {
            const currentPlanDigest = intakePlanDigest(bundle);
            if (priorCompleted.planDigest && currentPlanDigest !== priorCompleted.planDigest) {
              conflict = '同一暂存 ID 的提醒计划已变化，需重新确认预览';
            } else {
              effectiveSha = actualSha;
              effectivePlanDigest = priorCompleted.planDigest || currentPlanDigest;
            }
          }
        } catch {
          conflict = '暂存材料无法核验，不能回放原归档回执';
        }
      }
      if (!conflict) {
        const fingerprint = priorCompleted.planDigest === undefined
          ? intakeRequestFingerprintLegacy(a, intakeId, effectiveSha)
          : intakeRequestFingerprint(a, intakeId, effectiveSha, effectivePlanDigest);
        if (priorCompleted.requestFingerprint) {
          if (priorCompleted.requestFingerprint !== fingerprint) {
            conflict = '该操作号已用于另一次归档请求（目标/勾选/材料不一致），请重新确认后使用新操作号';
          }
        } else {
          // 旧回执缺参数摘要时只做可证明的基础字段核对，绝不把不同目标当作原成功。
          const basicMismatch =
            (priorCompleted.caseId && a.caseId && priorCompleted.caseId !== a.caseId) ||
            Boolean(a.targetFolderPath && priorCompleted.folderPath !== a.targetFolderPath);
          if (basicMismatch) conflict = '旧回执缺少参数摘要且目标不一致，请重新确认后使用新操作号';
        }
      }
      if (conflict) {
        results.push({
          intakeId: a.intakeId, ok: false, operationId, state: 'not_applied', fileState: 'not_applied',
          error: conflict, steps: priorCompleted.steps
        });
      } else {
        results.push(priorCompleted.result);
      }
      continue;
    }
    if (!fs.existsSync(bundlePath)) {
      results.push({ intakeId, ok: false, error: '暂存文件已过期或已被处理' });
      continue;
    }

    intakeCommitsInProgress.add(intakeId);
    intakeCommitOperationsInProgress.add(operationId);
    let commitRecord: IntakeCommitOperationRecord | undefined;
    try {
      const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as StagedBundleOnDisk;
      const rawSrc = path.join(itemDir, bundle.rawFileName);
      if (!fs.existsSync(rawSrc)) {
        results.push({ intakeId: a.intakeId, ok: false, error: '暂存原始文件缺失', operationId, state: 'not_applied', fileState: 'not_applied', steps: [] });
        continue;
      }

      const raw = fs.readFileSync(rawSrc);
      const actualSha = computeSha256(raw);
      if (actualSha !== bundle.sha256) {
        results.push({ intakeId: a.intakeId, ok: false, error: '暂存原件指纹已变化，本次建议单失效，请重新解析', operationId, state: 'not_applied', fileState: 'not_applied', steps: [] });
        continue;
      }
      // 同操作号必须对应同一目标、冻结选择与提醒计划；异参一律 409，不重复写入。
      const planDigest = intakePlanDigest(bundle);
      const requestFingerprint = intakeRequestFingerprint(a, intakeId, bundle.sha256, planDigest);
      const priorOperation = getIntakeCommitOperation(operationId);
      if (priorOperation) {
        const legacyFingerprint = intakeRequestFingerprintLegacy(a, intakeId, bundle.sha256);
        const stored = priorOperation.requestFingerprint;
        const matches = stored
          ? (priorOperation.planDigest === undefined ? stored === legacyFingerprint : stored === requestFingerprint)
          : true;
        if (!matches) {
          results.push({
            intakeId: a.intakeId, ok: false, operationId, state: 'not_applied', fileState: 'not_applied',
            error: '该操作号已用于另一次归档请求，请重新确认后使用新操作号', steps: priorOperation.steps
          });
          continue;
        }
        if (priorOperation.result) {
          results.push(priorOperation.result);
          continue;
        }
      }

      if (a.createNewCase && a.threadId && a.threadId !== 'default') {
        results.push({ intakeId: a.intakeId, ok: false, error: '新建案件的归档消息只能写入 default 对话', operationId, state: 'not_applied', fileState: 'not_applied', steps: [] });
        continue;
      }

      let targetCaseId = a.caseId;
      let targetCaseName = '';
      let targetRootPath = '';

      if (a.createNewCase) {
        // 同操作号失败重放：沿用首次已创建的案件（记录在 SQLite 回执里），绝不再次新建同名案件。
        const cached = priorOperation?.caseId ? getCaseRow(priorOperation.caseId) : undefined;
        if (cached) {
          targetCaseId = cached.profile.caseId;
          targetCaseName = cached.profile.caseName;
          targetRootPath = cached.rootPath;
        } else {
        const cacheKey = `${a.createNewCase.caseNumber || ''}|${a.createNewCase.caseName}`;
        const cachedByKey = createdCaseCache.get(cacheKey);
        if (cachedByKey) {
          targetCaseId = cachedByKey.caseId;
          targetCaseName = cachedByKey.caseName;
          targetRootPath = cachedByKey.rootPath;
        } else {
          const created = createNewCase({
            caseName: a.createNewCase.caseName || path.basename(bundle.item.originalFileName, bundle.item.ext),
            caseNumber: a.createNewCase.caseNumber || '',
            court: a.createNewCase.court || '',
            causeOfAction: a.createNewCase.causeOfAction || '',
            ourPosition: a.createNewCase.ourPosition || 'plaintiff',
            ourParties: a.createNewCase.ourParties || [],
            opponentParties: a.createNewCase.opponentParties || []
          });
          targetCaseId = created.profile.caseId;
          targetCaseName = created.profile.caseName;
          targetRootPath = created.rootPath;
          createdCaseCache.set(cacheKey, {
            caseId: targetCaseId,
            caseName: targetCaseName,
            rootPath: targetRootPath
          });
        }
        }
      } else if (targetCaseId) {
        const row = getCaseRow(targetCaseId);
        if (!row) {
          results.push({ intakeId: a.intakeId, ok: false, error: `目标案件 ${targetCaseId} 不存在`, operationId, state: 'not_applied', fileState: 'not_applied', steps: [] });
          continue;
        }
        if (!canUseChatThread(targetCaseId, 'assistant', a.threadId || 'default')) {
          results.push({ intakeId: a.intakeId, ok: false, error: '对话线程不存在或不属于目标案件', operationId, state: 'not_applied', fileState: 'not_applied', steps: [] });
          continue;
        }
        targetCaseName = row.profile.caseName;
        targetRootPath = row.rootPath;
      } else {
        results.push({ intakeId: a.intakeId, ok: false, error: '未指定目标案件或新建案件信息', operationId, state: 'not_applied', fileState: 'not_applied', steps: [] });
        continue;
      }

      const folderPath = a.targetFolderPath || INBOX_FOLDER_PATH;
      assertValidTargetFolder(targetCaseId!, folderPath);
      const caseId = targetCaseId!;

      // 冻结提醒计划：每个候选持久化稳定 ID；同案 + 材料指纹 + 类型 + 候选 ID 共同定位。
      const hearing = bundle.item.hearing;
      const hearingCandidateId = hearing
        ? hearing.candidateId || intakeCandidateId('hearing', bundle.sha256, 0, `${hearing.eventDate}|${hearing.eventTime || ''}|${hearing.quote || ''}|${hearing.place || ''}`)
        : undefined;
      const preservationList = (bundle.item.preservationExpiries || []).map((exp, index) => ({
        ...exp,
        candidateId: exp.candidateId || intakeCandidateId('preservation', bundle.sha256, index, `${exp.eventDate}|${exp.propertySummary || ''}|${exp.quote || ''}`)
      }));
      const fullText = bundle.pages.map((p) => p.text || '').join('\n');
      const appeal = bundle.item.appeal || extractFirstInstanceAppealDeadline(fullText, {
        docType: bundle.item.docType,
        fileName: bundle.item.originalFileName,
        caseLabel: targetCaseName
      });
      const appealCandidateId = appeal
        ? ((appeal as { candidateId?: string }).candidateId
          || intakeCandidateId(
            'appeal', bundle.sha256, 0,
            appeal.receiptDateConfirmed === false
              ? `needs_review|${(appeal as { isCriminal?: boolean }).isCriminal ? 'criminal' : 'civil'}|${appeal.days}`
              : `${appeal.eventDate}|${(appeal as { isCriminal?: boolean }).isCriminal ? 'criminal' : 'civil'}|${appeal.days}|${appeal.baseDate || ''}`
          ))
        : undefined;

      const reminders: IntakeCommitPlanReminder[] = [];
      if (hearing && hearingCandidateId) {
        reminders.push({
          stepId: 'hearing-1',
          kind: 'hearing',
          candidateId: hearingCandidateId,
          operationId: `intake-hearing:${caseId}:${bundle.sha256}:${hearingCandidateId}`,
          legacyKey: `intake-hearing:${caseId}:${bundle.sha256}`,
          selected: a.confirmHearing === true,
          title: hearing.title || '开庭提醒',
          date: hearing.eventDate,
          dateStatus: 'confirmed',
          input: {
            caseId,
            eventType: hearing.eventType,
            title: hearing.title,
            eventDate: hearing.eventDate,
            ...(hearing.eventTime ? { eventTime: hearing.eventTime } : {}),
            ...(hearing.place ? { place: hearing.place } : {}),
            notes: `来源${hearing.sourceLabel || `第${hearing.sourcePage}页`}：${hearing.quote}`
          } as DeadlineInput
        });
      }
      preservationList.forEach((exp, index) => {
        reminders.push({
          stepId: `preservation-${index + 1}`,
          kind: 'preservation',
          candidateId: exp.candidateId,
          operationId: `intake-preservation:${caseId}:${bundle.sha256}:${exp.candidateId}`,
          legacyKey: `intake-preservation:${caseId}:${bundle.sha256}:${exp.eventDate}`,
          selected: a.confirmPreservation === true,
          title: `保全到期${exp.propertySummary ? `（${exp.propertySummary}）` : ''}`,
          date: exp.eventDate,
          dateStatus: 'confirmed',
          input: {
            caseId,
            eventType: '保全到期',
            title: `保全到期${exp.propertySummary ? `（${exp.propertySummary}）` : ''}`,
            eventDate: exp.eventDate,
            ...(exp.propertySummary ? { propertySummary: exp.propertySummary } : {}),
            ...(exp.preservationCourt ? { preservationCourt: exp.preservationCourt } : {}),
            notes: `来源${exp.sourceLabel || `第${exp.sourcePage}页`}：${exp.quote}`
          } as DeadlineInput
        });
      });
      if (appeal && appealCandidateId) {
        reminders.push({
          stepId: 'appeal-1',
          kind: 'appeal',
          candidateId: appealCandidateId,
          operationId: `intake-appeal:${caseId}:${bundle.sha256}:${appealCandidateId}`,
          legacyKey: appeal.receiptDateConfirmed === false
            ? `intake-appeal:${caseId}:${bundle.sha256}:needs_review`
            : `intake-appeal:${caseId}:${bundle.sha256}:${appeal.eventDate}`,
          selected: a.confirmAppeal !== false,
          title: appeal.title,
          date: appeal.eventDate,
          dateStatus: appeal.receiptDateConfirmed === false ? 'needs_review' : 'confirmed',
          input: {
            caseId,
            eventType: '上诉',
            title: appeal.title,
            eventDate: appeal.eventDate,
            remindBeforeDays: appeal.remindBeforeDays,
            notes: appeal.notes
          } as DeadlineInput
        });
      }

      const saveRecordProgress = (
        record: IntakeCommitOperationRecord,
        fileStep: IntakeCommitStep,
        reminderSteps: IntakeCommitStep[]
      ): void => {
        record.steps = [fileStep, ...reminderSteps];
        record.updatedAt = new Date().toISOString();
        saveCommitOperationRecord(record);
      };

      const runReminders = async (
        docId: string,
        record: IntakeCommitOperationRecord,
        fileStep: IntakeCommitStep
      ): Promise<{ steps: IntakeCommitStep[]; hearingError?: string; preservationError?: string; appealError?: string }> => {
        const steps: IntakeCommitStep[] = [];
        const errors: Record<'hearing' | 'preservation' | 'appeal', string[]> = { hearing: [], preservation: [], appeal: [] };
        const legacyCounts = new Map<string, number>();
        for (const reminder of reminders) legacyCounts.set(reminder.legacyKey, (legacyCounts.get(reminder.legacyKey) || 0) + 1);
        for (const reminder of reminders) {
          const { step, error } = await writeReminderStep(
            reminder, caseId, writeDeadline, docId, (legacyCounts.get(reminder.legacyKey) || 0) > 1
          );
          // 提醒步骤只记录真实提醒 ID，缺失时不拿文档 ID 顶替。
          steps.push(step);
          // 每完成一步立即持久化回执，进程中断也不会丢失已成功步骤。
          saveRecordProgress(record, fileStep, steps);
          if (error) errors[reminder.kind].push(error);
          if (step.state === 'committed' || step.state === 'already_exists') {
            if (reminder.kind === 'hearing' && hearing) {
              completeStandaloneTodoByOperationId(
                standaloneIntakeOperationId(intakeId, bundle.sha256, 'hearing', hearing.eventDate, hearing.eventTime)
              );
            } else if (reminder.kind === 'preservation') {
              completeStandaloneTodoByOperationId(
                standaloneIntakeOperationId(intakeId, bundle.sha256, 'preservation', reminder.date, '', reminder.candidateId)
              );
            }
          }
        }
        return {
          steps,
          ...(errors.hearing.length ? { hearingError: errors.hearing.join('；') } : {}),
          ...(errors.preservation.length ? { preservationError: errors.preservation.join('；') } : {}),
          ...(errors.appeal.length ? { appealError: errors.appeal.join('；') } : {})
        };
      };

      const buildRecord = (docId: string, folder: string, fileName: string, fileStep: IntakeCommitStep): IntakeCommitOperationRecord => ({
        operationId,
        intakeId,
        caseId,
        caseName: targetCaseName,
        docId,
        folderPath: folder,
        fileName,
        sha256: bundle.sha256,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        steps: [fileStep],
        reminders,
        requestFingerprint,
        planDigest,
        standaloneSource: {
          ...(hearing ? { hearing: { date: hearing.eventDate, ...(hearing.eventTime ? { time: hearing.eventTime } : {}) } } : {}),
          preservation: preservationList.map((exp) => ({ date: exp.eventDate }))
        }
      });

      // Dedup check inside target case
      const dup = findDuplicateDocumentOnDisk(caseId, targetRootPath, bundle.sha256);
      if (dup) {
        const fileStep: IntakeCommitStep = {
          stepId: 'file-1', kind: 'file', state: 'reused', refId: dup.id,
          message: '内容重复，复用已入卷原件', actions: ['open_document']
        };
        const record = buildRecord(dup.id, dup.folderPath, dup.fileName, fileStep);
        commitRecord = record;
        saveCommitOperationRecord(record);
        const reminderRun = await runReminders(dup.id, record, fileStep);
        const allSteps = [fileStep, ...reminderRun.steps];
        const partial = reminderRun.steps.some((step) => ['not_applied', 'needs_review', 'unknown'].includes(step.state));
        const result: IntakeCommitResultItem = {
          intakeId: a.intakeId,
          ok: true,
          caseId,
          caseName: targetCaseName,
          docId: dup.id,
          fileName: dup.fileName,
          folderPath: dup.folderPath,
          duplicate: true,
          hearingError: reminderRun.hearingError,
          preservationError: reminderRun.preservationError,
          appealError: reminderRun.appealError,
          operationId,
          state: partial ? 'partial' : 'committed',
          fileState: 'reused',
          steps: allSteps
        };
        record.result = result;
        saveRecordProgress(record, fileStep, reminderRun.steps);
        record.updatedAt = new Date().toISOString();
        saveCommitOperationRecord(record);
        fs.rmSync(itemDir, { recursive: true, force: true });
        results.push(result);
        continue;
      }

      const targetDirAbs = resolveSafeCasePath(targetRootPath, folderPath);
      fs.mkdirSync(targetDirAbs, { recursive: true });

      let desiredName = a.fileName || bundle.item.suggestedFileName || bundle.item.originalFileName;
      if (bundle.item.ext && !desiredName.toLowerCase().endsWith(bundle.item.ext.toLowerCase())) {
        desiredName = `${desiredName}${bundle.item.ext}`;
      }
      const { absPath: finalAbs, fileName: finalName } = getUniqueCaseFilePath(caseId, targetRootPath, folderPath, desiredName);

      const now = new Date().toISOString();
      const docId = `doc_${crypto.randomUUID().slice(0, 8)}`;
      const doc: CaseDocument = {
        id: docId,
        caseId,
        folderPath,
        fileName: finalName,
        originalFileName: bundle.item.originalFileName,
        relPath: path.posix.join(folderPath.replace(/\\/g, '/'), finalName),
        ext: bundle.item.ext,
        mimeType: bundle.mimeType,
        sizeBytes: bundle.item.sizeBytes,
        sha256: bundle.sha256,
        pageCount: bundle.item.pageCount,
        parseStatus: bundle.item.parseStatus || 'ready',
        parseMethod: bundle.item.parseMethod,
        docType: bundle.item.docType,
        docDate: bundle.item.docDate,
        summary: bundle.item.summary,
        visualNotes: bundle.item.visualNotes,
        confidence: bundle.item.matchConfidence,
        archiveReason: `全局跨案智能投递（${bundle.item.matchReason}）`,
        isArchived: folderPath !== INBOX_FOLDER_PATH,
        needsReview: folderPath === INBOX_FOLDER_PATH,
        createdAt: now,
        updatedAt: now
      };
      // Leave an audit note inside the target case's chat history
      const logMsg: ChatMessageRecord = {
        id: `msg_${crypto.randomUUID().slice(0, 8)}`,
        caseId,
        threadId: a.threadId || 'default',
        role: 'assistant',
        skillId: 'case-archive',
        content: `已通过「跨案智能投递」归入材料 [[ref:${docId}#page=1|${finalName}·P1]] 至目录 \`${folderPath}\`（依据：${bundle.item.matchReason}）。`,
        metadata: { type: 'normal' },
        createdAt: now
      };
      const initialFileStep: IntakeCommitStep = {
        stepId: 'file-1', kind: 'file', state: 'unknown', refId: docId,
        message: '原件写入与登记中，结果待核实', actions: ['retry_file_verify']
      };
      const record = buildRecord(docId, folderPath, finalName, initialFileStep);
      commitRecord = record;
      // 先登记原操作与冻结计划，再进行文件落地：中断后可按原操作号回查与补办。
      saveCommitOperationRecord(record);
      const outputFd = fs.openSync(finalAbs, 'wx', 0o600);
      try {
        try {
          fs.writeFileSync(outputFd, raw);
          fs.fsyncSync(outputFd);
        } finally {
          fs.closeSync(outputFd);
        }
        // 回读校验：目标文件可读且内容与暂存原件一致才继续登记。
        if (computeSha256(fs.readFileSync(finalAbs)) !== bundle.sha256) {
          throw new Error('落盘文件回读校验失败，已停止登记');
        }
        withDocumentTransaction(() => {
          upsertDocument(doc);
          saveDocumentPages(doc.caseId, docId, bundle.pages);
          insertChatMessage(logMsg);
          const saved = getDocument(docId);
          if (!saved || saved.caseId !== caseId || saved.sha256 !== bundle.sha256) {
            throw new Error('材料登记回读校验失败，已回滚本次入卷');
          }
        });
      } catch (error) {
        fs.rmSync(finalAbs, { force: true });
        throw error;
      }
      caseEvents.emit('case_update', { caseId, type: 'doc_created', docId });

      const fileStep: IntakeCommitStep = {
        stepId: 'file-1', kind: 'file', state: 'committed', refId: docId,
        message: '已入卷并回读校验', actions: ['open_document']
      };
      // 文件回读登记成功后立即保存文件回执，再逐项办理提醒。
      saveRecordProgress(record, fileStep, []);
      const reminderRun = await runReminders(docId, record, fileStep);
      const allSteps = [fileStep, ...reminderRun.steps];
      const partial = reminderRun.steps.some((step) => ['not_applied', 'needs_review', 'unknown'].includes(step.state));
      const result: IntakeCommitResultItem = {
        intakeId: a.intakeId,
        ok: true,
        caseId,
        caseName: targetCaseName,
        docId,
        fileName: finalName,
        folderPath,
        hearingError: reminderRun.hearingError,
        preservationError: reminderRun.preservationError,
        appealError: reminderRun.appealError,
        operationId,
        state: partial ? 'partial' : 'committed',
        fileState: 'committed',
        steps: allSteps
      };
      record.result = result;
      saveRecordProgress(record, fileStep, reminderRun.steps);
      record.updatedAt = new Date().toISOString();
      saveCommitOperationRecord(record);
      // 只有保存了 docId、来源、提醒计划与结果回执后才结束暂存流程；保存失败则保留暂存供核对/补办。
      fs.rmSync(itemDir, { recursive: true, force: true });
      results.push(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failedStep: IntakeCommitStep = {
        stepId: 'file-1', kind: 'file', state: 'not_applied', message
      };
      // 文件写入失败或中途崩溃后把 file-1 明确落为 not_applied，下次同号重放可据此补办。
      if (commitRecord) {
        try {
          commitRecord.steps = commitRecord.steps.map((step) => step.stepId === 'file-1' && step.state === 'unknown' ? failedStep : step);
          commitRecord.updatedAt = new Date().toISOString();
          saveCommitOperationRecord(commitRecord);
        } catch { /* 回执保存失败仍保留原暂存 */ }
      }
      results.push({
        intakeId: a.intakeId,
        ok: false,
        error: message,
        operationId,
        caseId: commitRecord?.caseId,
        caseName: commitRecord?.caseName,
        docId: commitRecord?.docId,
        state: 'not_applied',
        fileState: 'not_applied',
        steps: commitRecord?.steps || [failedStep]
      });
    } finally {
      intakeCommitsInProgress.delete(intakeId);
      intakeCommitOperationsInProgress.delete(operationId);
    }
  }

  return { results };
}

const intakeRetryLocks = new Map<string, Promise<unknown>>();

function withIntakeRetryLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const prior = intakeRetryLocks.get(key) || Promise.resolve();
  const run = prior.catch(() => undefined).then(work);
  intakeRetryLocks.set(key, run);
  void run.finally(() => {
    if (intakeRetryLocks.get(key) === run) intakeRetryLocks.delete(key);
  }).catch(() => undefined);
  return run;
}

/** 仅对纯同步 SQLite 回执写入开短事务，绝不跨 await 持有写锁。 */
function saveIntakeRecordShortTx(record: IntakeCommitOperationRecord): void {
  const db = getDb();
  const own = !(db as unknown as { isTransaction?: boolean }).isTransaction;
  if (own) db.exec('BEGIN IMMEDIATE');
  try {
    saveCommitOperationRecord(record);
    if (own) db.exec('COMMIT');
  } catch (error) {
    if (own) {
      try { db.exec('ROLLBACK'); } catch { /* keep original error */ }
    }
    throw error;
  }
}

/**
 * 单步补办：仅按原 docId 与冻结计划重做确认未生效的一步，不重新入卷、不重做成功项。
 * 共享总控写入结果不明时由调用方转人工核对，绝不自动重发。
 * 并发安全：按 (operationId, stepId) 进程内串行；绝不跨 await 持有 SQLite 写事务。
 */
export async function retryIntakeCommitStep(
  operationId: string,
  stepId: string,
  writeDeadline: (input: DeadlineInput) => unknown = createDeadline
): Promise<IntakeRetryStepOutcome | undefined> {
  // 同一归档操作的不同步骤共享一把锁，避免并发补办互相覆盖 record_json。
  return withIntakeRetryLock(operationId, async () => {
    const record = getIntakeCommitOperation(operationId);
    if (!record) return undefined;
    const index = record.steps.findIndex((step) => step.stepId === stepId);
    if (index < 0) return undefined;
    const current = record.steps[index];
    const terminal: IntakeCommitStep['state'][] = ['committed', 'reused', 'already_exists', 'not_selected', 'not_applicable'];
    if (terminal.includes(current.state)) {
      return {
        ok: true, operationId, stepId, state: current.state, step: current, steps: record.steps,
        message: current.dateStatus === 'needs_review'
          ? '该提醒已登记，但送达日期仍待核实，请在原提醒中核对实际日期'
          : '该步骤已有确定结果，未重复执行'
      };
    }
    const row = getCaseRow(record.caseId);
    const doc = getDocument(record.docId);
    const fileShaValid = (() => {
      if (!row || !doc || doc.caseId !== record.caseId) return false;
      try {
        const abs = path.join(row.rootPath, ...doc.relPath.split('/'));
        return fs.existsSync(abs) && computeSha256(fs.readFileSync(abs)) === record.sha256;
      } catch {
        return false;
      }
    })();
    // 文件步骤的只读恢复必须在 unknown 判断之前：崩溃可能停在文件登记后、提醒尚未展开。
    if (current.kind === 'file') {
      if (fileShaValid && current.refId === record.docId) {
        const verifiedStep: IntakeCommitStep = {
          ...current, state: 'committed', message: '已入卷并回读校验（原操作恢复）', actions: ['open_document']
        };
        const nextSteps = record.steps.map((item, i) => i === index ? verifiedStep : item);
        // 文件已入卷但提醒步骤尚未展开：按冻结计划补齐为待补办步骤，绝不静默丢失。
        const existing = new Set(nextSteps.map((item) => item.stepId));
        for (const reminder of record.reminders) {
          if (existing.has(reminder.stepId)) continue;
          nextSteps.push({
            stepId: reminder.stepId,
            kind: reminder.kind,
            state: reminder.selected ? 'not_applied' : 'not_selected',
            title: reminder.title,
            date: reminder.date,
            candidateId: reminder.candidateId,
            ...(reminder.dateStatus ? { dateStatus: reminder.dateStatus } : {}),
            message: reminder.selected ? '文件已恢复入卷，提醒待补办' : '本次确认未选择登记',
            actions: reminder.selected ? ['retry_step'] : []
          });
        }
        record.steps = nextSteps;
        if (record.result) {
          record.result.steps = nextSteps;
          record.result.state = nextSteps.some((step) => ['not_applied', 'needs_review', 'unknown'].includes(step.state))
            ? 'partial'
            : 'committed';
        }
        record.updatedAt = new Date().toISOString();
        saveIntakeRecordShortTx(record);
        return { ok: true, operationId, stepId, state: 'committed', step: verifiedStep, steps: record.steps };
      }
      if (current.state === 'unknown') {
        return {
          ok: false, operationId, stepId, state: 'needs_review', step: current, steps: record.steps,
          message: '文件步骤结果未知且未核验到已入卷原件，请人工核对，不自动重写文件'
        };
      }
      return {
        ok: false, operationId, stepId, state: 'needs_review', step: current, steps: record.steps,
        message: '文件步骤未入卷或原件指纹不一致，请在收件箱重新确认归档，不单独重试文件写入'
      };
    }
    if (current.state === 'unknown') {
      return {
        ok: false, operationId, stepId, state: 'unknown', step: current, steps: record.steps,
        message: '该步骤结果未知，仅提供核对，不会自动重发；请人工核对原提醒是否已创建'
      };
    }
    // 回查原文件：磁盘原件缺失或哈希变化时停止补办提醒，避免给错误内容补记。
    if (!fileShaValid) {
      return {
        ok: false, operationId, stepId, state: 'needs_review', step: current, steps: record.steps,
        message: '原入卷文件缺失或指纹已变化，无法补办提醒，请人工核对'
      };
    }
    const reminder = record.reminders.find((item) => item.stepId === stepId);
    if (!reminder) {
      return { ok: false, operationId, stepId, state: 'needs_review', step: current, steps: record.steps, message: '冻结计划中找不到该步骤' };
    }
    const legacyCounts = new Map<string, number>();
    for (const item of record.reminders) legacyCounts.set(item.legacyKey, (legacyCounts.get(item.legacyKey) || 0) + 1);
    const { step, error } = await writeReminderStep(
      reminder, record.caseId, writeDeadline, record.docId, (legacyCounts.get(reminder.legacyKey) || 0) > 1
    );
    const nextSteps = record.steps.map((item, i) => i === index ? step : item);
    record.steps = nextSteps;
    record.updatedAt = new Date().toISOString();
    const ok = !error && (step.state === 'committed' || step.state === 'already_exists');
    if (ok) {
      try {
        if (reminder.kind === 'hearing' && record.standaloneSource?.hearing) {
          completeStandaloneTodoByOperationId(standaloneIntakeOperationId(
            record.intakeId, record.sha256, 'hearing', record.standaloneSource.hearing.date, record.standaloneSource.hearing.time
          ));
        } else if (reminder.kind === 'preservation') {
          completeStandaloneTodoByOperationId(standaloneIntakeOperationId(
            record.intakeId, record.sha256, 'preservation', reminder.date, '', reminder.candidateId
          ));
        }
      } catch { /* 未立项待办结清失败不撤销已成功提醒 */ }
    }
    if (record.result) {
      record.result.steps = nextSteps;
      if (ok) {
        if (reminder.kind === 'hearing') record.result.hearingError = undefined;
        if (reminder.kind === 'preservation') record.result.preservationError = undefined;
        if (reminder.kind === 'appeal') record.result.appealError = undefined;
      }
      record.result.state = nextSteps.some((item) => ['not_applied', 'needs_review', 'unknown'].includes(item.state))
        ? 'partial'
        : 'committed';
    }
    saveIntakeRecordShortTx(record);
    return {
      ok,
      operationId,
      stepId,
      state: step.state,
      step,
      steps: nextSteps,
      ...(error ? { error } : {}),
      ...(ok ? {} : { message: error || step.message || '该步骤未生效' })
    };
  });
}

interface IntakeDependencyInfo {
  pendingTodos: Array<{ id: string; title: string }>;
  pendingOperations: number;
}

function visibleStagedEntries(): LoadedStagedBundle[] {
  const stagingRoot = getStagingRoot();
  const ids = fs.readdirSync(stagingRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('intake_'))
    .map((entry) => entry.name);
  return loadStagedBundles(ids).filter(stagedOriginalPath);
}

function stagedEntryVersion(entry: LoadedStagedBundle): string {
  let rawSize: number | null = null;
  let rawMtimeMs: number | null = null;
  let bundleMtimeMs: number | null = null;
  try {
    const rawPath = stagedOriginalPath(entry);
    if (rawPath) {
      const stat = fs.statSync(rawPath);
      rawSize = stat.size;
      rawMtimeMs = stat.mtimeMs;
    }
  } catch { /* identity fields below still produce a stable version */ }
  try {
    bundleMtimeMs = fs.statSync(path.join(entry.itemDir, 'bundle.json')).mtimeMs;
  } catch { /* ignore */ }
  return crypto.createHash('sha256').update(JSON.stringify([
    entry.intakeId,
    entry.bundle.sha256 || '',
    entry.bundle.item?.status || '',
    entry.bundle.item?.contentDigest || '',
    entry.bundle.item?.operationId || '',
    rawSize,
    rawMtimeMs,
    bundleMtimeMs
  ])).digest('hex').slice(0, 24);
}

/** 关联检查必须失败即拦截：库不可读时不能把「查不清」当成「没有关联」。 */
function loadIntakeDependencyIndex(): Map<string, IntakeDependencyInfo> {
  let todos: ReturnType<typeof listStandaloneTodos>;
  let pendingOperations: ReturnType<typeof listPendingIntakeCommitOperations>;
  try {
    todos = listStandaloneTodos('all');
    const diagnostics = listPendingIntakeCommitOperationsWithDiagnostics();
    if (diagnostics.readStatus !== 'ready' || diagnostics.unreadableCount > 0) {
      throw new Error('归档操作记录存在不可读项');
    }
    pendingOperations = diagnostics.operations;
  } catch {
    throw Object.assign(new Error('暂时无法核实暂存材料关联的待办与归档操作，请稍后重试'), {
      statusCode: 503,
      code: 'INTAKE_DEPENDENCY_UNAVAILABLE'
    });
  }
  const map = new Map<string, IntakeDependencyInfo>();
  const ensure = (intakeId: string) => {
    let entry = map.get(intakeId);
    if (!entry) {
      entry = { pendingTodos: [], pendingOperations: 0 };
      map.set(intakeId, entry);
    }
    return entry;
  };
  for (const todo of todos) {
    if (todo.source !== 'intake' || !todo.sourceIntakeId || todo.status !== 'pending') continue;
    ensure(todo.sourceIntakeId).pendingTodos.push({ id: todo.id, title: todo.title });
  }
  for (const operation of pendingOperations) {
    if (!operation.intakeId) continue;
    ensure(operation.intakeId).pendingOperations += 1;
  }
  return map;
}

function buildIntakeStagingSnapshot(precomputed?: {
  entries?: LoadedStagedBundle[];
  dependencyIndex?: Map<string, IntakeDependencyInfo>;
}): {
  snapshot: IntakeStagingSnapshot;
  entries: LoadedStagedBundle[];
  dependencyIndex: Map<string, IntakeDependencyInfo>;
} {
  const entries = precomputed?.entries ?? visibleStagedEntries();
  const dependencyIndex = precomputed?.dependencyIndex ?? loadIntakeDependencyIndex();
  const items: IntakeStagedGovernance[] = entries.map((entry) => {
    const item = entry.bundle.item;
    const dependency = dependencyIndex.get(entry.intakeId);
    const linkedPendingTodoCount = dependency?.pendingTodos.length ?? 0;
    const pendingCommitOperationCount = dependency?.pendingOperations ?? 0;
    const reasons: string[] = [];
    if (linkedPendingTodoCount > 0) {
      reasons.push(`该材料仍关联 ${linkedPendingTodoCount} 条未立项待办，请先归档或处理待办后再移除`);
    }
    if (pendingCommitOperationCount > 0) {
      reasons.push(`该材料仍有 ${pendingCommitOperationCount} 项待补办或待核实的归档操作，请先处理后再移除`);
    }
    return {
      intakeId: entry.intakeId,
      version: stagedEntryVersion(entry),
      originalFileName: item.originalFileName,
      sizeBytes: item.sizeBytes,
      status: item.status,
      linkedPendingTodoCount,
      linkedPendingTodoTitles: (dependency?.pendingTodos ?? []).map((todo) => todo.title).slice(0, 5),
      pendingCommitOperationCount,
      blocked: reasons.length > 0,
      ...(reasons.length ? { blockReason: reasons.join('；') } : {})
    };
  });
  const token = crypto.createHash('sha256')
    .update(items.map((item) => `${item.intakeId}:${item.version}`).sort().join('|'))
    .digest('hex')
    .slice(0, 32);
  return { snapshot: { token, items }, entries, dependencyIndex };
}

/** 收件箱列表的权威清理快照：稳定 ID、内容版本、关联影响与整体令牌。 */
export function getIntakeStagingSnapshot(): IntakeStagingSnapshot {
  return buildIntakeStagingSnapshot().snapshot;
}

export function discardIntakeItem(
  intakeId: string,
  options: { expectedVersion?: string; requireVersion?: boolean } = {}
): { snapshot: IntakeStagingSnapshot } {
  if (!isValidIntakeId(intakeId)) {
    throw Object.assign(new Error('无效的暂存项编号'), { statusCode: 400, code: 'INVALID_INTAKE_ID' });
  }
  if (intakeCommitsInProgress.has(intakeId)) {
    throw Object.assign(new Error('该暂存项正在归档，请等待当前操作完成'), {
      statusCode: 409,
      code: 'INTAKE_COMMIT_IN_PROGRESS'
    });
  }
  const { snapshot, entries } = buildIntakeStagingSnapshot();
  const governance = snapshot.items.find((item) => item.intakeId === intakeId);
  if (!governance) {
    const stagingRoot = getStagingRoot();
    const itemDir = path.resolve(stagingRoot, intakeId);
    // 直接调用方（归档成功后的清理）对已不在暂存区的项保持幂等；路由层凭版本确认时必须明确 404。
    if (!options.requireVersion && !(itemDir.startsWith(stagingRoot + path.sep) && fs.existsSync(itemDir))) {
      return { snapshot };
    }
    throw Object.assign(new Error('暂存材料已过期或已被处理，请刷新收件箱'), {
      statusCode: 404,
      code: 'INTAKE_NOT_FOUND'
    });
  }
  if (options.requireVersion && (!options.expectedVersion || options.expectedVersion !== governance.version)) {
    throw Object.assign(new Error('暂存材料内容已变化，请刷新收件箱后重新确认移除'), {
      statusCode: 409,
      code: 'INTAKE_STAGING_CHANGED',
      snapshot
    });
  }
  if (governance.blocked) {
    throw Object.assign(new Error(governance.blockReason || '暂存材料仍有关联的未结待办或待处理归档操作，不能移除'), {
      statusCode: 409,
      code: governance.linkedPendingTodoCount > 0 ? 'INTAKE_LINKED_TODO' : 'INTAKE_PENDING_OPERATION',
      governance,
      snapshot
    });
  }
  const entry = entries.find((candidate) => candidate.intakeId === intakeId);
  if (!entry) {
    throw Object.assign(new Error('暂存材料已过期或已被处理，请刷新收件箱'), {
      statusCode: 404,
      code: 'INTAKE_NOT_FOUND'
    });
  }
  try {
    fs.rmSync(entry.itemDir, { recursive: true, force: true });
  } catch {
    throw Object.assign(new Error('移除暂存材料失败，请检查本机磁盘权限或稍后重试'), {
      statusCode: 500,
      code: 'INTAKE_DISCARD_FAILED'
    });
  }
  const refreshed = buildIntakeStagingSnapshot();
  return { snapshot: refreshed.snapshot };
}

export function clearIntakeItems(input: {
  snapshotToken?: string;
  items?: Array<{ intakeId?: string; version?: string }>;
}): IntakeClearResult {
  if (
    !input ||
    typeof input.snapshotToken !== 'string' ||
    !input.snapshotToken ||
    !Array.isArray(input.items)
  ) {
    throw Object.assign(new Error('清空收件箱需要提交已核对的暂存清单，请刷新收件箱后重试'), {
      statusCode: 409,
      code: 'INTAKE_SCOPE_REQUIRED'
    });
  }
  const submitted = new Map<string, string>();
  for (const raw of input.items) {
    const intakeId = typeof raw?.intakeId === 'string' ? raw.intakeId : '';
    const version = typeof raw?.version === 'string' ? raw.version : '';
    if (!isValidIntakeId(intakeId) || !version || submitted.has(intakeId)) {
      throw Object.assign(new Error('清空收件箱的暂存清单无效，请刷新收件箱后重试'), {
        statusCode: 400,
        code: 'INVALID_INTAKE_SCOPE'
      });
    }
    submitted.set(intakeId, version);
  }
  const { snapshot, entries } = buildIntakeStagingSnapshot();
  const currentIds = new Set(snapshot.items.map((item) => item.intakeId));
  const sameSet = submitted.size === currentIds.size &&
    [...submitted.keys()].every((intakeId) => currentIds.has(intakeId));
  const sameVersions = sameSet &&
    snapshot.items.every((item) => submitted.get(item.intakeId) === item.version);
  if (input.snapshotToken !== snapshot.token || !sameSet || !sameVersions) {
    throw Object.assign(new Error('收件箱暂存内容已变化，已取消清空，请重新核对后再确认'), {
      statusCode: 409,
      code: 'INTAKE_STAGING_CHANGED',
      snapshot
    });
  }
  const clearedIds: string[] = [];
  const preserved: IntakeClearPreservedItem[] = [];
  const failed: IntakeClearFailedItem[] = [];
  for (const governance of snapshot.items) {
    const entry = entries.find((candidate) => candidate.intakeId === governance.intakeId);
    if (!entry) continue;
    if (intakeCommitsInProgress.has(governance.intakeId)) {
      preserved.push({
        intakeId: governance.intakeId,
        originalFileName: governance.originalFileName,
        code: 'INTAKE_COMMIT_IN_PROGRESS',
        reason: '该暂存项正在归档，已保留，请等待当前操作完成',
        linkedPendingTodoCount: governance.linkedPendingTodoCount,
        pendingCommitOperationCount: governance.pendingCommitOperationCount
      });
      continue;
    }
    if (governance.blocked) {
      preserved.push({
        intakeId: governance.intakeId,
        originalFileName: governance.originalFileName,
        code: governance.linkedPendingTodoCount > 0 ? 'INTAKE_LINKED_TODO' : 'INTAKE_PENDING_OPERATION',
        reason: governance.blockReason || '暂存材料仍有关联的未结待办或待处理归档操作，已保留',
        linkedPendingTodoCount: governance.linkedPendingTodoCount,
        pendingCommitOperationCount: governance.pendingCommitOperationCount
      });
      continue;
    }
    try {
      fs.rmSync(entry.itemDir, { recursive: true, force: true });
      clearedIds.push(governance.intakeId);
    } catch {
      failed.push({
        intakeId: governance.intakeId,
        originalFileName: governance.originalFileName,
        error: '移除失败，请检查本机磁盘权限或稍后重试'
      });
    }
  }
  const refreshed = buildIntakeStagingSnapshot();
  return {
    ok: true,
    cleared: clearedIds.length,
    clearedIds,
    preserved,
    failed,
    snapshot: refreshed.snapshot
  };
}

// ---------------------------------------------------------------------------
// Conversational guidance: the lawyer steers staged suggestions via chat.
// The model proposes structured updates; validation and application live here,
// so hallucinated intakeIds / caseIds / folders are rejected, never applied.
// Guidance only edits suggestions inside the staging area — committing to real
// case folders still requires the lawyer's explicit per-item confirmation.
// ---------------------------------------------------------------------------

const GUIDANCE_HISTORY_LIMIT = 10;
const GUIDANCE_ITEM_LIMIT = 40;
const GUIDANCE_EXCERPT_CHARS = 1000;

/** 对话指导可写入：标准目录、本案真实目录，或确认归档时会自动创建的「法院文件」。 */
function isAllowedGuidanceFolder(
  caseId: string | null | undefined,
  candidate: string,
  validFolderSet: Set<string>
): boolean {
  if (validFolderSet.has(candidate)) return true;
  if (!candidate || path.isAbsolute(candidate)) return false;
  const segments = candidate.replace(/\\/g, '/').split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) {
    return false;
  }
  if (candidate === DEFAULT_COURT_FOLDER) return true;
  if (!caseId) return false;
  const row = getCaseRow(caseId);
  if (!row) return false;
  try {
    const abs = resolveSafeCasePath(row.rootPath, candidate);
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    return Boolean(stat?.isDirectory() && !stat.isSymbolicLink());
  } catch {
    return false;
  }
}

interface LoadedStagedBundle {
  intakeId: string;
  itemDir: string;
  bundle: StagedBundleOnDisk;
}

function loadStagedBundles(intakeIds: string[]): LoadedStagedBundle[] {
  const stagingRoot = getStagingRoot();
  const loaded: LoadedStagedBundle[] = [];
  const seen = new Set<string>();
  for (const rawId of intakeIds) {
    const intakeId = path.basename(String(rawId || ''));
    if (!intakeId || seen.has(intakeId)) continue;
    seen.add(intakeId);
    const itemDir = path.resolve(stagingRoot, intakeId);
    if (!itemDir.startsWith(stagingRoot + path.sep)) continue;
    const bundlePath = path.join(itemDir, 'bundle.json');
    try {
      if (!fs.lstatSync(itemDir, { throwIfNoEntry: false })?.isDirectory() ||
          !fs.lstatSync(bundlePath, { throwIfNoEntry: false })?.isFile()) continue;
      const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as StagedBundleOnDisk;
      if (!bundle || typeof bundle !== 'object') continue;
      loaded.push({ intakeId, itemDir, bundle });
    } catch {
      // Skip unreadable bundles instead of failing the whole guidance turn.
    }
  }
  return loaded;
}

export function listStagedIntakeItems(): IntakeStagedItem[] {
  const stagingRoot = getStagingRoot();
  const ids = fs.readdirSync(stagingRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('intake_'))
    .map((entry) => entry.name);
  return loadStagedBundles(ids).filter(stagedOriginalPath).map(({ bundle }) => bundle.item);
}

export function getStagedIntakeItem(intakeId: string): IntakeStagedItem | undefined {
  const [entry] = loadStagedBundles([intakeId]);
  return entry?.intakeId === intakeId && stagedOriginalPath(entry) ? entry.bundle.item : undefined;
}

function stagedOriginalPath({ intakeId, itemDir, bundle }: LoadedStagedBundle): string | undefined {
  // 待分析、已暂存与解析失败项均保留可读原件；失败与待分析不再静默消失。
  if (bundle.item?.intakeId !== intakeId || !['pending_analysis', 'staged', 'error'].includes(bundle.item.status) ||
      typeof bundle.rawFileName !== 'string' || path.basename(bundle.rawFileName) !== bundle.rawFileName) return;
  const absolute = path.join(itemDir, bundle.rawFileName);
  return fs.lstatSync(absolute, { throwIfNoEntry: false })?.isFile() ? absolute : undefined;
}

export function openStagedIntakeOriginal(intakeId: string): { stream: fs.ReadStream; fileName: string } | undefined {
  const [entry] = loadStagedBundles([intakeId]);
  const absolute = entry?.intakeId === intakeId ? stagedOriginalPath(entry) : undefined;
  if (!absolute) return;
  let fd: number;
  try {
    fd = fs.openSync(absolute, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code || '')) return;
    throw error;
  }
  try {
    if (fs.fstatSync(fd).isFile()) {
      return { stream: fs.createReadStream(absolute, { fd }), fileName: entry.bundle.item.originalFileName };
    }
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
  fs.closeSync(fd);
}

export function applyIntakeGuidanceUpdates(
  updates: IntakeGuidanceUpdate[],
  intakeIds: string[]
): {
  items: IntakeStagedItem[];
  applied: Array<{ intakeId: string; summary: string }>;
  rejected: Array<{ intakeId: string; reason: string }>;
} {
  const loaded = loadStagedBundles(intakeIds);
  const byId = new Map(loaded.map((entry) => [entry.intakeId, entry]));
  const validFolderSet = new Set(getAllValidFolderPaths('civil_first').map((f) => f.path));
  const applied: Array<{ intakeId: string; summary: string }> = [];
  const rejected: Array<{ intakeId: string; reason: string }> = [];
  const seenUpdate = new Set<string>();

  for (const update of updates) {
    const intakeId = typeof update.intakeId === 'string' ? path.basename(update.intakeId) : '';
    const entry = intakeId ? byId.get(intakeId) : undefined;
    if (!entry) {
      rejected.push({ intakeId: String(update.intakeId || ''), reason: '暂存材料不存在或已处理，已忽略该变更' });
      continue;
    }
    if (seenUpdate.has(intakeId)) {
      rejected.push({ intakeId, reason: '同一份材料出现多条变更，仅生效第一条' });
      continue;
    }
    seenUpdate.add(intakeId);

    const item = entry.bundle.item;

    // Validate the whole update before mutating anything: one illegal field
    // rejects the entire proposal for this item, never a partial application.
    let nextCaseId: string | null | undefined;
    let nextCaseName: string | null = null;
    if (update.matchedCaseId !== undefined) {
      if (update.matchedCaseId === null || update.matchedCaseId === '') {
        nextCaseId = null;
      } else {
        const row = getCaseRow(String(update.matchedCaseId));
        if (!row) {
          rejected.push({ intakeId, reason: `目标案件 ${update.matchedCaseId} 不存在，已拒绝改判` });
          continue;
        }
        nextCaseId = row.profile.caseId;
        nextCaseName = row.profile.caseName;
      }
    }
    const targetCaseId = nextCaseId === undefined ? item.matchedCaseId : nextCaseId;
    const targetCaseTemplate = targetCaseId ? getCaseRow(targetCaseId)?.profile.templateKey : undefined;
    const caseValidFolders = targetCaseTemplate
      ? new Set(getAllValidFolderPaths(targetCaseTemplate).map((f) => f.path))
      : validFolderSet;
    if (update.targetFolderPath !== undefined && !isAllowedGuidanceFolder(targetCaseId, update.targetFolderPath, caseValidFolders)) {
      rejected.push({ intakeId, reason: `目录「${update.targetFolderPath}」不是本案真实目录，也不在合法目录清单内` });
      continue;
    }
    let nextNewCase: SuggestedNewCaseInfo | undefined;
    if (update.suggestedNewCase !== undefined) {
      const nc = update.suggestedNewCase;
      if (!nc || typeof nc.caseName !== 'string' || !nc.caseName.trim()) {
        rejected.push({ intakeId, reason: '新建案件建议缺少案件名称，已忽略' });
        continue;
      }
      nextNewCase = {
        caseName: nc.caseName.trim(),
        caseNumber: String(nc.caseNumber || ''),
        court: String(nc.court || ''),
        causeOfAction: String(nc.causeOfAction || ''),
        ourPosition: nc.ourPosition || 'plaintiff',
        ourParties: Array.isArray(nc.ourParties) ? nc.ourParties : [],
        opponentParties: Array.isArray(nc.opponentParties) ? nc.opponentParties : []
      };
    }

    const hasChange =
      nextCaseId !== undefined ||
      update.targetFolderPath !== undefined ||
      Boolean(update.suggestedBaseName?.trim()) ||
      Boolean(update.matchReason?.trim()) ||
      nextNewCase !== undefined;
    if (!hasChange) {
      rejected.push({ intakeId, reason: '未包含可执行的变更内容' });
      continue;
    }

    const changes: string[] = [];
    if (nextCaseId !== undefined) {
      const changedCase = item.matchedCaseId !== nextCaseId;
      item.matchedCaseId = nextCaseId;
      item.matchedCaseName = nextCaseId ? nextCaseName : null;
      item.matchMethod = nextCaseId ? 'llm' : 'none';
      item.matchConfidence = nextCaseId ? 0.9 : 0;
      item.matchReason = update.matchReason?.trim() || '按律师对话指导调整关联案件';
      if (changedCase && update.targetFolderPath === undefined) {
        item.targetFolderPath = recommendArchiveFolder({
          targetFolderPath: INBOX_FOLDER_PATH,
          docType: item.docType, fileName: item.originalFileName,
          realDirs: nextCaseId ? listCaseDirectories(nextCaseId) : []
        }).folderPath;
      }
      if (nextCaseId) item.suggestedNewCase = undefined;
      changes.push(nextCaseId ? `改判至「${nextCaseName}」` : '解除与已有案件的匹配');
    } else if (update.matchReason?.trim()) {
      item.matchReason = update.matchReason.trim();
    }
    if (nextNewCase) {
      item.suggestedNewCase = nextNewCase;
      changes.push(`新建案件建议：「${nextNewCase.caseName}」`);
    }
    if (update.targetFolderPath !== undefined) {
      item.targetFolderPath = update.targetFolderPath;
      changes.push(`目录改为 ${update.targetFolderPath}`);
    }
    if (update.suggestedBaseName?.trim()) {
      const base = sanitizeSegment(
        update.suggestedBaseName.trim(),
        path.basename(item.suggestedFileName, item.ext)
      );
      item.suggestedFileName = `${base}${item.ext}`;
      changes.push(`文件名改为 ${item.suggestedFileName}`);
    }

    entry.bundle.item = item;
    writeBundleAtomically(path.join(entry.itemDir, 'bundle.json'), entry.bundle);
    applied.push({ intakeId, summary: changes.join('；') });
  }

  return { items: loaded.map((entry) => entry.bundle.item), applied, rejected };
}

const INTAKE_GUIDANCE_FIELDS: IntakeGuidanceField[] = [
  'suggestedBaseName', 'matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase'
];

function intakeGuidanceEditVersion(bundle: StagedBundleOnDisk): string {
  const item = bundle.item;
  return computeSha256(Buffer.from(JSON.stringify({
    intakeId: item.intakeId,
    sha256: bundle.sha256,
    matchedCaseId: item.matchedCaseId || null,
    matchedCaseName: item.matchedCaseName || null,
    targetFolderPath: item.targetFolderPath || '',
    suggestedFileName: item.suggestedFileName || '',
    matchReason: item.matchReason || '',
    matchMethod: item.matchMethod || '',
    matchConfidence: item.matchConfidence || 0,
    suggestedNewCase: item.suggestedNewCase || null
  })));
}

/**
 * R11：服务端按选中集合与逐件允许/锁定字段过滤模型建议；未选中的材料、越界或锁定字段一律丢弃。
 * 旧客户端未携带任何字段范围且批量（>1 份）时停用批量指导，防止整行回填误改案件/目录。
 */
export function scopeIntakeGuidanceUpdates(
  updates: IntakeGuidanceUpdate[],
  selectedIds: string[],
  scopes: IntakeGuidanceItemScope[] = [],
  defaults: { allowedFields?: IntakeGuidanceField[]; lockedFields?: IntakeGuidanceField[] } = {}
): {
  updates: IntakeGuidanceUpdate[];
  rejected: Array<{ intakeId: string; reason: string }>;
} {
  const selected = new Set(selectedIds);
  const scopeById = new Map(scopes.map((scope) => [scope.intakeId, scope]));
  const filtered: IntakeGuidanceUpdate[] = [];
  const rejected: Array<{ intakeId: string; reason: string }> = [];
  for (const update of updates) {
    const intakeId = typeof update.intakeId === 'string' ? path.basename(update.intakeId) : '';
    if (!selected.has(intakeId)) {
      rejected.push({ intakeId: update.intakeId || '', reason: '该材料未被选中，已忽略越界建议' });
      continue;
    }
    const scope = scopeById.get(intakeId);
    const allowed = (scope?.allowedFields ?? defaults.allowedFields ?? INTAKE_GUIDANCE_FIELDS)
      .filter((field): field is IntakeGuidanceField => INTAKE_GUIDANCE_FIELDS.includes(field));
    const locked = new Set(scope?.lockedFields ?? defaults.lockedFields ?? []);
    const presentFields = INTAKE_GUIDANCE_FIELDS.filter((field) => update[field] !== undefined);
    const permitted = presentFields.filter((field) => allowed.includes(field) && !locked.has(field));
    const blocked = presentFields.filter((field) => !permitted.includes(field));
    if (blocked.length > 0) {
      rejected.push({ intakeId, reason: `已忽略未允许或锁定字段：${blocked.join('、')}` });
    }
    if (permitted.length === 0) continue;
    const next: IntakeGuidanceUpdate = { intakeId };
    for (const field of permitted) {
      (next as unknown as Record<string, unknown>)[field] = update[field];
    }
    filtered.push(next);
  }
  return { updates: filtered, rejected };
}

export async function applyIntakeGuidance(params: IntakeGuidanceRequest): Promise<IntakeGuidanceResponse> {
  const message = String(params.message || '').trim().slice(0, 2000);
  const intakeIds = Array.isArray(params.intakeIds) ? params.intakeIds.map(String).slice(0, 200) : [];
  const loaded = loadStagedBundles(intakeIds);
  const passthrough = (reply: string): IntakeGuidanceResponse => ({
    reply,
    items: loaded.map((entry) => entry.bundle.item),
    applied: [],
    rejected: []
  });

  if (!message) return passthrough('请告诉我要如何调整当前的归档建议。');
  if (loaded.length === 0) {
    return passthrough('当前收件箱没有可指导的暂存材料，请先拖入文件或粘贴法院短信完成识别。');
  }

  const selectedIds = Array.from(new Set(loaded.map((entry) => entry.intakeId)));
  const scopes: IntakeGuidanceItemScope[] = Array.isArray(params.items)
    ? params.items
        .filter((scope) => scope && typeof scope.intakeId === 'string' && selectedIds.includes(path.basename(scope.intakeId)))
        .map((scope) => ({ ...scope, intakeId: path.basename(scope.intakeId) }))
    : [];
  const hasFieldScope = scopes.some((scope) => Array.isArray(scope.allowedFields) || Array.isArray(scope.lockedFields))
    || Array.isArray(params.allowedFields) || Array.isArray(params.lockedFields);
  if (!hasFieldScope && selectedIds.length > 1) {
    return passthrough('旧客户端未提供允许字段范围，已停用批量指导；请升级后仅选择单份材料指导，或在清单中手动调整。');
  }
  const currentVersions = Object.fromEntries(loaded.map((entry) => [entry.intakeId, intakeGuidanceEditVersion(entry.bundle)]));
  for (const scope of scopes) {
    if (scope.editVersion && currentVersions[scope.intakeId] !== scope.editVersion) {
      return {
        reply: '收件建议已被其他窗口修改，已拒绝本次过期指导请求；请刷新后重新核对。',
        items: loaded.map((entry) => entry.bundle.item),
        applied: [],
        rejected: [{ intakeId: scope.intakeId, reason: '编辑版本已过期，请刷新后重试' }],
        versions: currentVersions
      };
    }
  }

  const skill = getBuiltinWorkflowSkill('intake-guidance');
  if (!skill?.enabled) return passthrough('收件指导技能不可用，仍可在清单中手动调整建议。');

  const allCaseProfiles: Array<{ profile: CaseProfile; rootPath: string }> = [];
  for (const cs of listCases()) {
    const row = getCaseRow(cs.id);
    if (row) allCaseProfiles.push(row);
  }
  const existingCasesCatalog = buildExistingCasesCatalog(allCaseProfiles);
  const folderCatalog = getAllValidFolderPaths('civil_first')
    .map((f) => `- "${f.path}"（${f.description}）`)
    .join('\n');
  const caseDirsCatalog = (() => {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const entry of loaded) {
      const it = entry.bundle.item;
      if (!it.matchedCaseId || seen.has(it.matchedCaseId)) continue;
      seen.add(it.matchedCaseId);
      const dirs = listCaseDirectories(it.matchedCaseId);
      lines.push(
        dirs.length
          ? `- ${it.matchedCaseId}（${it.matchedCaseName || '未命名案件'}）：${dirs.slice(0, 40).map((dir) => `「${dir}」`).join('、')}`
          : `- ${it.matchedCaseId}（${it.matchedCaseName || '未命名案件'}）：暂无真实子目录`
      );
    }
    return lines.length > 0 ? lines.join('\n') : '（当前材料尚未关联案件）';
  })();
  const itemsCatalog = loaded
    .slice(0, GUIDANCE_ITEM_LIMIT)
    .map((entry) => {
      const it = entry.bundle.item;
      const excerpt = buildExcerpt(entry.bundle.pages, GUIDANCE_EXCERPT_CHARS);
      return (
        `- intakeId="${it.intakeId}" | 原文件名="${it.originalFileName}" | 类型="${it.docType}" | 案号="${it.extractedCaseNumber || '无'}"` +
        ` | 法院="${it.extractedCourt || '无'}" | 当事人=[${it.extractedParties.join('、')}]` +
        ` | 当前匹配=${it.matchedCaseId ? `${it.matchedCaseId}（${it.matchedCaseName}）` : '未匹配'}` +
        ` | 当前目录="${it.targetFolderPath}" | 文件名建议="${it.suggestedFileName}"\n` +
        `  摘要：${it.summary || '无'}\n  正文节选：${excerpt || '(无正文，请依据文件名与已有信息判断)'}`
      );
    })
    .join('\n');

  const history = (Array.isArray(params.history) ? params.history : [])
    .filter((entry) => entry && (entry.role === 'user' || entry.role === 'assistant') && typeof entry.content === 'string')
    .slice(-GUIDANCE_HISTORY_LIMIT)
    .map(({ role, content }) => ({ role, content: content.slice(0, 800) }));
  let parsed: Record<string, unknown>;
  try {
    const prompt = [
      skill.body,
      `【当前待确认材料】\n${itemsCatalog}`,
      `【已有案件清单】\n${existingCasesCatalog}`,
      `【标准目录】\n${folderCatalog}`,
      `【各案真实子目录】\n${caseDirsCatalog}`,
      `【最近对话和律师当前指令】\n${JSON.stringify({ history, message })}`
    ].join('\n\n');
    parsed = parseDshJsonObject(await runDshWorkflow(prompt));
  } catch {
    return passthrough('收件指导暂未完成，建议未变更。可重试，或在清单中手动调整。');
  }

  const rawUpdates: unknown[] = Array.isArray(parsed.updates) ? parsed.updates.slice(0, GUIDANCE_ITEM_LIMIT) : [];
  const updates: IntakeGuidanceUpdate[] = rawUpdates
    .filter((u): u is Record<string, unknown> => Boolean(u) && typeof u === 'object')
    .map((u) => {
      const out: IntakeGuidanceUpdate = { intakeId: String(u.intake_id ?? '') };
      if ('matched_case_id' in u) {
        out.matchedCaseId = u.matched_case_id === null ? null : String(u.matched_case_id);
      }
      if (typeof u.target_folder_path === 'string') out.targetFolderPath = u.target_folder_path;
      if (typeof u.suggested_base_name === 'string') out.suggestedBaseName = u.suggested_base_name;
      if (typeof u.match_reason === 'string') out.matchReason = u.match_reason;
      if (u.suggested_new_case && typeof u.suggested_new_case === 'object') {
        out.suggestedNewCase = u.suggested_new_case as SuggestedNewCaseInfo;
      }
      return out;
    });

  const scoped = scopeIntakeGuidanceUpdates(updates, selectedIds, scopes, {
    ...(params.allowedFields ? { allowedFields: params.allowedFields } : {}),
    ...(params.lockedFields ? { lockedFields: params.lockedFields } : {})
  });
  const appliedResult = applyIntakeGuidanceUpdates(scoped.updates, selectedIds);
  const appliedIds = new Set(appliedResult.applied.map((item) => item.intakeId));
  const appliedChanges = scoped.updates
    .filter((update) => appliedIds.has(update.intakeId))
    .map((update) => ({ intakeId: update.intakeId, fields: update }));
  const rejected = [...scoped.rejected, ...appliedResult.rejected];
  const reply =
    typeof parsed.reply === 'string' && parsed.reply.trim()
      ? parsed.reply.trim()
      : appliedResult.applied.length > 0
        ? '已按你的指示调整归档建议，请在清单中核对后逐条确认。'
        : '已收到。';
  return {
    reply,
    items: appliedResult.items,
    applied: appliedResult.applied,
    appliedChanges,
    versions: Object.fromEntries(loaded.map((entry) => {
      const latest = appliedResult.items.find((item) => item.intakeId === entry.intakeId);
      return [entry.intakeId, intakeGuidanceEditVersion({ ...entry.bundle, item: latest || entry.bundle.item })];
    })),
    rejected
  };
}

// ---------------------------------------------------------------------------
// Court SMS automation: paste SMS / delivery link -> download documents ->
// analyze -> auto-commit ONLY on a unique exact case-number full-text hit
// (matchMethod === 'case_number', confidence 0.99, set by deterministicPreMatch,
// which already fails closed on shared or missing case numbers).
// Everything else stays staged and the lawyer is asked individually via notices.
// ---------------------------------------------------------------------------

type IntakeCommitResults = Awaited<ReturnType<typeof commitIntakeAssignments>>['results'];

function buildCaseConfirmationQuestion(
  item: IntakeStagedItem,
  allCaseProfiles: Array<{ profile: CaseProfile; rootPath: string }>
): string {
  const name = item.originalFileName;
  const num = item.extractedCaseNumber?.trim();
  const tail = '你可以在下方清单中改选案件，或直接在对话里告诉我怎么处理。';
  if (!num) {
    return item.matchedCaseId
      ? `《${name}》未提取到案号，仅按当事人疑似匹配「${item.matchedCaseName}」。按你设定的规则，非案号精准匹配一律不自动归档——请确认是否归入该案，或告诉我正确的案件。`
      : `《${name}》未提取到案号，无法自动定位案件。请告诉我它属于哪个案件，或是否按新案件处理。${tail}`;
  }
  const norm = normalizeCaseNumber(num);
  const hits = allCaseProfiles.filter((c) => {
    const cn = c.profile.caseNumber?.trim();
    return Boolean(cn && normalizeCaseNumber(cn) === norm);
  });
  if (hits.length > 1) {
    return `《${name}》案号 ${num} 同时命中 ${hits.length} 个已有案件（${hits
      .map((h) => h.profile.caseName)
      .join('、')}），无法唯一确定。请明确告诉我应归入哪一个案件。`;
  }
  if (hits.length === 0) {
    return `《${name}》案号 ${num} 在系统已有案件中查无此案。若这是新案件，请告诉我「这是新案件」；若应归入已有案件，请直接指定案件。${tail}`;
  }
  // A registered case carries this number yet the full-text exact match did not
  // fire (e.g. the model rewrote the number): still never auto-commit.
  return `《${name}》案号 ${num} 未通过正文精确核验（当前匹配方式：${item.matchMethod}），已保留待确认。请核对案号后指定案件。${tail}`;
}

export async function processSmsIntake(
  text: string,
  writeDeadline: (input: DeadlineInput) => unknown = createDeadline
): Promise<SmsIntakeResponse> {
  const message = String(text || '').trim();
  if (!message) {
    return { items: [], autoResults: [], notices: ['请先粘贴法院短信或送达链接。'], downloaded: 0 };
  }

  const asTextMaterial = async (): Promise<IntakeStagedItem[]> =>
    analyzeIntakeFiles({
      files: [{ filename: '法院短信.txt', mimetype: 'text/plain', buffer: Buffer.from(message, 'utf-8') }],
      mode: 'auto'
    });

  const link = extractDeliveryLink(message);
  if (!link) {
    return { items: await asTextMaterial(), autoResults: [], notices: [], downloaded: 0 };
  }
  if (link.kind !== 'zxfw') {
    const hostLabel = 'host' in link && link.host ? `（${link.host}）` : '';
    return {
      items: await asTextMaterial(),
      autoResults: [],
      notices: [
        `短信中的送达链接${hostLabel}暂不支持自动下载：${link.reason}。请手动打开链接下载文书后拖入本收件箱，我会继续识别、分析并按案号精准归档。原链接：${link.url}`
      ],
      downloaded: 0
    };
  }

  const notices: string[] = [];
  let files: SmsDownloadedFile[] = [];
  try {
    const dl = await downloadZxfwDocuments(link);
    files = dl.files;
    notices.push(...dl.failures.map((f) => `${f}。如需该文书，请手动下载后拖入收件箱`));
  } catch (err) {
    return {
      items: await asTextMaterial(),
      autoResults: [],
      notices: [
        `自动下载法院文书失败：${err instanceof Error ? err.message : String(err)}。请手动打开链接下载后拖入收件箱：${link.url}`
      ],
      downloaded: 0
    };
  }
  if (files.length === 0) {
    notices.push(`未能自动下载到任何文书，请手动打开链接下载后拖入收件箱：${link.url}`);
    return { items: await asTextMaterial(), autoResults: [], notices, downloaded: 0 };
  }

  const items = await analyzeIntakeFiles({ files, mode: 'auto' });
  const allCaseProfiles: Array<{ profile: CaseProfile; rootPath: string }> = [];
  for (const cs of listCases()) {
    const row = getCaseRow(cs.id);
    if (row) allCaseProfiles.push(row);
  }

  const pending: IntakeStagedItem[] = [];
  const autoAssignments: IntakeCommitAssignment[] = [];
  const autoItems = new Map<string, IntakeStagedItem>();
  const caseDirsCache = new Map<string, string[]>();
  for (const item of items) {
    if (item.status === 'staged' && item.matchMethod === 'case_number' && item.matchedCaseId) {
      let realDirs = caseDirsCache.get(item.matchedCaseId);
      if (!realDirs) {
        realDirs = listCaseDirectories(item.matchedCaseId);
        caseDirsCache.set(item.matchedCaseId, realDirs);
      }
      const suggestion = recommendArchiveFolder({
        targetFolderPath: item.targetFolderPath,
        docType: item.docType,
        fileName: item.originalFileName,
        realDirs
      });
      autoAssignments.push({
        intakeId: item.intakeId,
        caseId: item.matchedCaseId,
        targetFolderPath: suggestion.folderPath,
        fileName: item.suggestedFileName,
        // Hearings carry an explicit date printed on the document; the commit
        // path registers them with an idempotent operationId.
        confirmHearing: Boolean(item.hearing),
        // Same explicit-date-only rule for preservation expiries.
        confirmPreservation: Boolean(item.preservationExpiries?.length)
      });
      autoItems.set(item.intakeId, item);
    } else {
      pending.push(item);
      notices.push(
        item.status === 'staged'
          ? buildCaseConfirmationQuestion(item, allCaseProfiles)
          : `《${item.originalFileName}》解析失败：${item.errorMessage || item.summary}。可重新拖入原件重试。`
      );
    }
  }

  let autoResults: IntakeCommitResults = [];
  if (autoAssignments.length > 0) {
    const committed = await commitIntakeAssignments(autoAssignments, writeDeadline);
    autoResults = committed.results;
    for (const r of autoResults.filter((x) => !x.ok)) {
      const item = autoItems.get(r.intakeId);
      if (item) pending.push(item);
      notices.push(
        `《${item?.originalFileName || r.intakeId}》案号已精准匹配，但自动归档失败：${r.error || '未知原因'}。材料已保留在待确认清单，请手动确认。`
      );
    }
  }

  const okCount = autoResults.filter((r) => r.ok).length;
  notices.unshift(
    `已自动下载 ${files.length} 份法院文书：${okCount} 份案号精准匹配并已自动归档；${pending.length} 份需要您人工处理（见下方清单与逐条提问）。`
  );
  return { items: pending, autoResults, notices, downloaded: files.length };
}

/**
 * 未立项暂存：只把文书中明示的开庭/保全日期登记为“未立项待办”，
 * 不复制文件到任何案件目录，原始 PDF 继续留在收件箱暂存目录。
 */
export function commitIntakeTodoOnly(intakeId: string): {
  ok: true;
  intakeId: string;
  todos: ReturnType<typeof createStandaloneTodo>[];
} {
  if (!isValidIntakeId(intakeId)) {
    throw Object.assign(new Error('无效的暂存项编号'), { statusCode: 400 });
  }
  const stagingRoot = getStagingRoot();
  const stagingId = intakeId;
  if (intakeCommitsInProgress.has(stagingId)) throw new Error('该暂存项正在归档，请等待当前操作完成');
  const itemDir = path.resolve(stagingRoot, stagingId);
  const bundlePath = path.join(itemDir, 'bundle.json');
  if (!itemDir.startsWith(stagingRoot + path.sep) || !fs.existsSync(bundlePath)) {
    throw new Error('暂存文件已过期或已被处理');
  }
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as StagedBundleOnDisk;
  const todos: Array<ReturnType<typeof createStandaloneTodo>> = [];
  const sourceNote = `材料：${bundle.item.originalFileName}（暂存于收件箱，尚未归档）`;

  const hearing = bundle.item.hearing;
  if (hearing) {
    todos.push(createStandaloneTodo({
      title: hearing.title || hearing.eventType || '开庭',
      eventDate: hearing.eventDate,
      eventTime: hearing.eventTime,
      place: hearing.place,
      notes: `来源${hearing.sourceLabel || `第${hearing.sourcePage}页`}：${hearing.quote}；${sourceNote}`,
      source: 'intake',
      sourceIntakeId: intakeId,
      operationId: standaloneIntakeOperationId(intakeId, bundle.sha256, 'hearing', hearing.eventDate, hearing.eventTime)
    }));
  }

  const seenPreservation = new Set<string>();
  for (const expiry of bundle.item.preservationExpiries || []) {
    const key = preservationCandidateKey(expiry);
    if (seenPreservation.has(key)) continue;
    seenPreservation.add(key);
    todos.push(createStandaloneTodo({
      title: `保全到期${expiry.propertySummary ? `（${expiry.propertySummary}）` : ''}`,
      eventDate: expiry.eventDate,
      notes: `来源${expiry.sourceLabel || `第${expiry.sourcePage}页`}：${expiry.quote}；${sourceNote}`,
      source: 'intake',
      sourceIntakeId: intakeId,
      operationId: standaloneIntakeOperationId(intakeId, bundle.sha256, 'preservation', expiry.eventDate, '', key)
    }));
  }

  if (!todos.length) {
    throw new Error('文书未识别到明确开庭或保全日期，无法添加待办；请选择案件归档或人工登记');
  }
  return { ok: true, intakeId, todos };
}

/** 材料正式归档后，结束同一收件项产生的未立项待办，避免重复提醒。 */
export function settleStandaloneTodosAfterArchive(intakeId: string): number {
  return completeStandaloneTodosBySourceIntakeId(intakeId);
}
