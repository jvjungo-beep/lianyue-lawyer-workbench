import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  FactChronologyAttempt,
  FactChronologyBatchView,
  FactChronologyEvent,
  FactChronologyExcerpt,
  FactChronologyFact,
  FactChronologyPerson,
  FactChronologyRelation,
  FactChronologyResponse,
  FactChronologyValidationView
} from '@litigation/shared';
import { runtimeConfig } from './config.js';
import { getCaseRow, getDocument, listDocumentsWithSha } from './db.js';
import { inspectSafeCasePath } from './caseFiles.js';
import { parseDocumentForFactExtraction } from './documentAccess.js';
import { assertSafeLocalSqliteRoot } from './nutstoreGuard.js';
import { buildAnchoredOcrText } from './ocrQuality.js';
import {
  describeSkillFailure,
  parseSkillJsonOutput,
  runLegalFactPython
} from './factChronologyBridge.js';
import {
  checkFactContentReview,
  factContentSourceDigests,
  factRevisionDigestFromSources,
  readFactContentReview,
  readFactOutputCurrent,
  readFactPublicationManifest
} from './factChronologyGovernance.js';
import { buildFactSourceCitation } from './factSourceCitation.js';
import {
  extractFactsForRevision,
  resolveFactModelForRun,
  type FactModelClassifier,
  type FactWorkerBlock,
  type FactWorkerValidation
} from './factChronologyWorker.js';

export class FactChronologyError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'FACT_CHRONOLOGY_ERROR') {
    super(message);
    this.name = 'FactChronologyError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface FactChronologyRunDeps {
  parseDocument?: typeof parseDocumentForFactExtraction;
  /** 缺省使用工作台当前 chat 模型；显式 null 表示禁用模型（不会发起外呼）。 */
  classifier?: FactModelClassifier | null;
  maxAttempts?: number;
  onProgress?: (message: string) => void;
}

export interface FactChronologyRunResult {
  ok: boolean;
  status: 'ready' | 'partial' | 'blocked' | 'failed';
  message?: string;
  batch?: FactChronologyBatchView;
  validation?: FactChronologyValidationView;
}

interface WorkbenchMeta {
  version: 1;
  batchFolder: string;
  batchId: string;
  revisionId: string;
  materialId: string;
  sourceDocumentId?: string;
  sourceDocumentName: string;
  sourceSha256: string;
  sourceMtimeMs?: number;
  sourceCtimeMs?: number;
  ocrMethod: string;
  ocrPageCount: number;
  ocrAnchorCount: number;
  textLayerVerdict: string;
  textLayerReasons: string[];
  workerStatus?: 'succeeded' | 'blocked' | 'failed';
  workerError?: string;
  candidateStatus?: 'processing' | 'published' | 'failed';
  candidateError?: string;
  validation?: FactWorkerValidation;
  updatedAt: string;
}

const FACT_LOCK_CHAIN = new Map<string, Promise<unknown>>();

/** 同一案件的事实梳理操作串行执行，避免案件索引/批次元数据并发改写。 */
export async function withFactCaseLock<T>(caseId: string, task: () => Promise<T>): Promise<T> {
  const previous = FACT_LOCK_CHAIN.get(caseId) || Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.then(() => undefined, () => undefined);
  FACT_LOCK_CHAIN.set(caseId, settled);
  try {
    return await run;
  } finally {
    if (FACT_LOCK_CHAIN.get(caseId) === settled) FACT_LOCK_CHAIN.delete(caseId);
  }
}

function factBaseDir(): string {
  const base = path.join(runtimeConfig.caseStorageRoot, '.litigation_index', 'fact-chronology');
  assertSafeLocalSqliteRoot(base);
  return base;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

function readJsonl<T>(filePath: string): T[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    return fs.readFileSync(filePath, 'utf-8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .flatMap((line) => {
        try { return [JSON.parse(line) as T]; } catch { return []; }
      });
  } catch {
    return [];
  }
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

function safeInputName(name: string): string {
  const base = path.basename(name || '原件.pdf').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim();
  return base || '原件.pdf';
}

async function ensureSkillCaseDir(caseId: string): Promise<string> {
  const base = factBaseDir();
  fs.mkdirSync(base, { recursive: true });
  const caseDir = path.join(base, caseId);
  const infoPath = path.join(caseDir, '案件信息.json');
  if (fs.existsSync(infoPath)) {
    const info = readJson<{ case_id?: string }>(infoPath, {});
    if (!info.case_id) throw new FactChronologyError('事实梳理案件目录缺少有效案件信息', 500);
    return caseDir;
  }
  if (fs.existsSync(caseDir)) {
    throw new FactChronologyError('事实梳理案件目录存在但缺少案件信息，请人工核查后再试', 500);
  }
  const created = await runLegalFactPython(
    'scripts/case_manager.py',
    ['create-case', '--library', base, '--name', caseId],
    { timeoutMs: 30_000 }
  );
  if (created.exitCode !== 0) {
    throw new FactChronologyError(describeSkillFailure(created, '创建事实梳理案件目录失败'), 500);
  }
  const createdPath = created.stdout.trim().split(/\r?\n/).filter(Boolean).pop() || '';
  if (!createdPath || !fs.existsSync(createdPath)) {
    throw new FactChronologyError('事实梳理技能未返回案件目录', 500);
  }
  if (path.dirname(path.resolve(createdPath)) !== path.resolve(base)) {
    throw new FactChronologyError('事实梳理技能返回了案件库之外的目录，拒绝使用', 500);
  }
  fs.renameSync(createdPath, caseDir);
  return caseDir;
}

async function runSkillChecked(
  script: string,
  args: string[],
  prefix: string,
  timeoutMs = 120_000
): Promise<string> {
  const result = await runLegalFactPython(script, args, { timeoutMs });
  if (result.exitCode !== 0) {
    throw new FactChronologyError(describeSkillFailure(result, prefix), 500);
  }
  return result.stdout;
}

async function createBatchFolder(caseDir: string): Promise<{ batchDir: string; batchFolder: string; batchId: string }> {
  // create-batch 的锁与批次命名由技能维护；这里调用其 Python CLI 以保持契约单一来源。
  const result = await runLegalFactPython(
    'scripts/case_manager.py',
    ['create-batch', '--case-root', caseDir],
    { timeoutMs: 30_000 }
  );
  if (result.exitCode !== 0) throw new FactChronologyError(`创建事实输入批次失败：${result.stderr || result.stdout}`, 500);
  const batchDir = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop() || '';
  if (!batchDir || path.dirname(path.resolve(batchDir)) !== path.resolve(caseDir)) {
    throw new FactChronologyError('事实梳理技能返回了案件目录之外的批次路径', 500);
  }
  const batchFolder = path.basename(batchDir);
  if (!batchFolder.startsWith('输入案件事实-')) {
    throw new FactChronologyError('事实梳理技能返回了非法批次名称', 500);
  }
  const record = readJson<{ batch_id?: string }>(path.join(batchDir, 'work', 'batch.json'), {});
  if (!record.batch_id) throw new FactChronologyError('新建批次缺少 batch_id', 500);
  return { batchDir, batchFolder, batchId: record.batch_id };
}

function parseAnchors(text: string): number[] {
  const pages: number[] = [];
  for (const match of text.matchAll(/<!--\s*=+\s*PDF页序\s+P(\d+)\s*=+\s*-->/g)) {
    pages.push(Number(match[1]));
  }
  return pages;
}

function factAttemptsPath(caseId: string): string {
  return path.join(factBaseDir(), '.attempts', `${caseId}.json`);
}

export function listFactChronologyAttempts(caseId: string): FactChronologyAttempt[] {
  const raw = readJson<FactChronologyAttempt[]>(factAttemptsPath(caseId), []);
  return Array.isArray(raw)
    ? raw.filter((item) => item && typeof item.attemptId === 'string' && typeof item.documentId === 'string')
      .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    : [];
}

function saveFactChronologyAttempt(caseId: string, attempt: FactChronologyAttempt): void {
  const attempts = listFactChronologyAttempts(caseId).filter((item) => item.attemptId !== attempt.attemptId);
  attempts.push(attempt);
  attempts.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  // 仅保留最近 200 次尝试，避免无限增长；旧失败仍可在保留范围内按 attemptId 追溯。
  writeJson(factAttemptsPath(caseId), attempts.slice(0, 200));
}

function updateFactChronologyAttempt(caseId: string, attemptId: string, patch: Partial<FactChronologyAttempt>): void {
  const current = listFactChronologyAttempts(caseId).find((item) => item.attemptId === attemptId);
  if (!current) return;
  saveFactChronologyAttempt(caseId, { ...current, ...patch });
}

/**
 * 对一份已登记 PDF 执行：PRO 4000 强制 OCR → 新 skill 批次 → import-text → 抽取 worker → 候选 render。
 * 原文件只读；skill 案件目录位于本机私有 CASE_STORAGE_ROOT/.litigation_index。
 */
export async function runFactChronologyForDocument(
  caseId: string,
  documentId: string,
  deps: FactChronologyRunDeps = {}
): Promise<FactChronologyRunResult> {
  return withFactCaseLock(caseId, async () => {
    const row = getCaseRow(caseId);
    if (!row) throw new FactChronologyError('案件不存在', 404, 'CASE_NOT_FOUND');
    const doc = getDocument(documentId);
    if (!doc || doc.caseId !== caseId) {
      throw new FactChronologyError('材料不存在或不属于当前案件', 404, 'DOCUMENT_NOT_FOUND');
    }
    const extension = path.extname(doc.fileName || doc.relPath || '').toLowerCase();
    if (extension !== '.pdf') {
      throw new FactChronologyError('事实提炼入口当前仅接受 PDF；其他格式请先转换或走专门入口', 400, 'UNSUPPORTED_FORMAT');
    }
    const safe = inspectSafeCasePath(row.rootPath, String(doc.relPath || '').replace(/\\/g, '/'), 'file');
    if (!safe) throw new FactChronologyError('材料原件不可访问', 404, 'SOURCE_MISSING');
    const sourceAbs = safe.absPath;
    const sourceShaBefore = sha256File(sourceAbs);
    const parseDocument = deps.parseDocument || parseDocumentForFactExtraction;
    // 隐私/密钥前置：模型显式禁用、未配置或隐私模式禁止云端时，必须在任何 OCR 外呼之前返回 blocked。
    const modelPreflight = resolveFactModelForRun(deps.classifier);
    if (!modelPreflight.classifier) {
      return {
        ok: false,
        status: 'blocked',
        message: `${modelPreflight.blockedMessage || '模型通道不可用'}；未发起任何外部 OCR 或模型请求`
      };
    }
    const previousFailed = listFactChronologyAttempts(caseId)
      .find((item) => item.documentId === documentId && item.status === 'failed');
    const attempt: FactChronologyAttempt = {
      attemptId: `fact_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      documentId,
      documentName: doc.fileName || path.basename(sourceAbs),
      sourceSha256: sourceShaBefore,
      status: 'running',
      startedAt: new Date().toISOString(),
      ...(previousFailed ? { retriedFromAttemptId: previousFailed.attemptId } : {})
    };
    saveFactChronologyAttempt(caseId, attempt);
    let observedTotalPages: number | undefined;
    let observedAnchorPages: number[] = [];
    try {
    const caseDir = await ensureSkillCaseDir(caseId);
    const cacheDir = path.join(factBaseDir(), '.ocr-cache', caseId);
    fs.mkdirSync(cacheDir, { recursive: true });

    // 显式强制 OCR：即便旧文字层“可打印、字数多”，也不直接进入事实输入。
    deps.onProgress?.('正在通过工作台 PRO 4000 逐页 OCR（同 Key 串行，单页任务）...');
    let ocr;
    try {
      ocr = await parseDocument({
        absPath: sourceAbs,
        fileName: doc.fileName,
        ext: extension,
        mimeType: doc.mimeType || 'application/pdf',
        cacheDir,
        forceMineru: true,
        allowOcr: true,
        allowVision: false,
        skipVision: false,
        preferRawText: false,
        onProgress: deps.onProgress
      });
    } catch (error) {
      throw new FactChronologyError(`PRO 4000 OCR 失败：${error instanceof Error ? error.message : String(error)}`, 502, 'OCR_FAILED');
    }
    if (ocr.parseStatus === 'failed' || ocr.parseMethod !== 'mineru_ocr') {
      throw new FactChronologyError(
        `事实提炼强制使用 PRO 4000 OCR，但未得到有效 OCR 结果（${ocr.visualNotes || ocr.parseStatus || ocr.parseMethod || '无说明'}）`,
        503,
        'OCR_UNAVAILABLE'
      );
    }
    const expectedPages = Math.max(1, Number(ocr.pageCount) || 1);
    if (ocr.pages.length !== expectedPages) {
      throw new FactChronologyError(`OCR 返回 ${ocr.pages.length} 页，与 PDF 总页数 ${expectedPages} 不一致，拒绝生成伪完整有效文本`, 502, 'OCR_INCOMPLETE');
    }
    if (!ocr.pages.some((page) => String(page.text || '').trim())) {
      throw new FactChronologyError('PRO 4000 OCR 未返回任何有效页面文本', 502, 'OCR_EMPTY');
    }
    const anchoredText = buildAnchoredOcrText(ocr.pages);
    const anchorPages = parseAnchors(anchoredText);
    if (anchorPages.length !== expectedPages) {
      throw new FactChronologyError('OCR 有效文本的物理页锚点不完整，拒绝导入 skill', 502, 'OCR_ANCHOR_MISMATCH');
    }
    for (let page = 1; page <= expectedPages; page += 1) {
      if (!anchorPages.includes(page)) {
        throw new FactChronologyError(`OCR 有效文本缺少第 ${page} 页锚点`, 502, 'OCR_ANCHOR_MISSING');
      }
    }

    observedTotalPages = expectedPages;
    observedAnchorPages = [...anchorPages].sort((a, b) => a - b);
    updateFactChronologyAttempt(caseId, attempt.attemptId, {
      status: 'ocr_completed',
      totalPages: expectedPages,
      pageRange: observedAnchorPages.length ? { from: observedAnchorPages[0], to: observedAnchorPages[observedAnchorPages.length - 1] } : null,
      coveredPages: observedAnchorPages,
      message: 'OCR 完成，正在抽取事实候选；尚未完成核实。'
    });
    const { batchDir, batchFolder, batchId } = await createBatchFolder(caseDir);
    const originalName = safeInputName(doc.fileName);
    const batchOriginalDir = path.join(batchDir, 'input', '原件');
    fs.mkdirSync(batchOriginalDir, { recursive: true });
    const batchOriginal = path.join(batchOriginalDir, originalName);
    fs.copyFileSync(sourceAbs, batchOriginal, fs.constants.COPYFILE_EXCL);

    // 素材导入前先 prepare，取得 r000001 与材料/内容块契约；旧文字层会被 OCR 有效文本覆盖。
    const prepareStdout = await runSkillChecked(
      'scripts/stage_runner.py',
      ['prepare', '--case-root', caseDir, '--batch', batchFolder],
      '准备事实输入批次失败'
    );
    let revisionId = '';
    try {
      revisionId = String(parseSkillJsonOutput<{ revision?: string }>(prepareStdout).revision || '');
    } catch (error) {
      throw new FactChronologyError(`准备批次未返回修订号：${error instanceof Error ? error.message : String(error)}`, 500);
    }
    if (!/^r\d{6}$/.test(revisionId)) throw new FactChronologyError('准备批次返回了非法修订号', 500);

    const revisionAbs = path.join(batchDir, 'work', 'revisions', revisionId);
    const ocrTextPath = path.join(batchDir, 'work', 'workbench-ocr-effective.md');
    fs.writeFileSync(ocrTextPath, anchoredText, 'utf-8');
    const rawOcrPath = path.join(batchDir, 'work', 'workbench-raw-ocr.md');
    fs.writeFileSync(rawOcrPath, anchoredText, 'utf-8');
    const materials = readJson<Array<{ material_id?: string; effective_text_digest?: string }>>(path.join(revisionAbs, 'materials.json'), []);
    const materialId = String(materials[0]?.material_id || 'M001');

    const metaPath = path.join(revisionAbs, 'workbench-meta.json');
    let meta: WorkbenchMeta = {
      version: 1,
      batchFolder,
      batchId,
      revisionId,
      materialId,
      sourceDocumentId: doc.id,
      sourceDocumentName: originalName,
      sourceSha256: sourceShaBefore,
      sourceMtimeMs: safe.stat.mtimeMs,
      sourceCtimeMs: safe.stat.ctimeMs,
      ocrMethod: 'mineru_ocr',
      ocrPageCount: expectedPages,
      ocrAnchorCount: anchorPages.length,
      textLayerVerdict: 'forced_pro_4000',
      textLayerReasons: ['事实提炼强制使用工作台 PRO 4000 OCR，旧文字层不进入事实输入'],
      updatedAt: new Date().toISOString()
    };
    // 抽取校验即使通过也不代表候选已经渲染并核实原件。
    writeJson(metaPath, { ...meta, candidateStatus: 'processing' });
    try {
      await runSkillChecked(
        'scripts/stage_runner.py',
        [
          'import-text', '--case-root', caseDir, '--batch', batchFolder, '--revision', revisionId,
          '--material', materialId, '--text', ocrTextPath, '--raw-ocr', rawOcrPath
        ],
        '导入 PRO 4000 OCR 有效文本失败'
      );
      const refreshedMaterials = readJson<Array<{ material_id?: string; effective_text_digest?: string; effective_text?: string; processing_status?: string; verification_ref?: string | null }>>(
        path.join(revisionAbs, 'materials.json'), []
      );
      const material = refreshedMaterials.find((item) => item.material_id === materialId);
      if (!material?.effective_text_digest || !material.effective_text) {
        throw new FactChronologyError('OCR 有效文本未写入 skill 来源链', 500);
      }
      if (!fs.existsSync(sourceAbs) || sha256File(sourceAbs) !== sourceShaBefore) {
        throw new FactChronologyError('OCR 过程中原 PDF 摘要发生变化，已停止且未产出事实', 409, 'SOURCE_CHANGED');
      }
      const blocksRaw = readJsonl<Record<string, unknown>>(path.join(revisionAbs, 'blocks.jsonl'));
      const blocks: FactWorkerBlock[] = blocksRaw.map((block) => ({
        block_id: String(block.block_id || ''),
        material_id: String(block.material_id || materialId),
        locator: String(block.locator || '定位待核'),
        text: String(block.text || '')
      })).filter((block) => block.block_id);
      if (!blocks.length) throw new FactChronologyError('OCR 导入后没有可整理的内容块', 500);

      deps.onProgress?.('PRO 4000 OCR 完成，正在抽取原文、人物、事实与覆盖账...');
      const workerResult = await extractFactsForRevision(revisionAbs, blocks, {
        classifier: modelPreflight.classifier,
        attempts: deps.maxAttempts ?? 2,
        materialId,
        effectiveTextDigest: material.effective_text_digest,
        onProgress: deps.onProgress
      });
      meta = {
        ...meta,
        workerStatus: workerResult.status,
        workerError: workerResult.status === 'succeeded' ? undefined : (workerResult.message || workerResult.errors.join('；')),
        validation: workerResult.validation,
        updatedAt: new Date().toISOString()
      };
      if (workerResult.status !== 'succeeded') writeJson(metaPath, meta);
      if (workerResult.status === 'blocked') {
        updateFactChronologyAttempt(caseId, attempt.attemptId, {
          status: 'failed', finishedAt: new Date().toISOString(), failedPages: observedAnchorPages,
          message: workerResult.message || '模型通道不可用，未发起外呼'
        });
        return { ok: false, status: 'blocked', message: workerResult.message || '模型通道不可用，未发起外呼', validation: workerResult.validation as FactChronologyValidationView | undefined };
      }
      if (workerResult.status !== 'succeeded') {
        const message = workerResult.message || workerResult.errors.join('；') || '事实抽取校验失败';
        updateFactChronologyAttempt(caseId, attempt.attemptId, {
          status: 'failed', finishedAt: new Date().toISOString(), failedPages: observedAnchorPages, message
        });
        return {
          ok: false,
          status: 'failed',
          message,
          validation: workerResult.validation
        };
      }

      // render 只生成候选报告与确定性 chronology.json，不做语义复核、不封存、不标“已确认”。
      await runSkillChecked(
        'scripts/stage_runner.py',
        ['render', '--case-root', caseDir, '--batch', batchFolder, '--revision', revisionId],
        '生成候选事实投影失败'
      );
      const projection = readJson<{ events?: unknown[] } | null>(path.join(revisionAbs, 'chronology.json'), null);
      if (!Array.isArray(projection?.events)) {
        throw new FactChronologyError('事实候选已抽取但未生成有效的 chronology.json', 500);
      }
      if (!fs.existsSync(sourceAbs) || sha256File(sourceAbs) !== sourceShaBefore) {
        throw new FactChronologyError('抽取过程中原 PDF 摘要发生变化，拒绝发布候选', 409, 'SOURCE_CHANGED');
      }
      writeJson(metaPath, { ...meta, candidateStatus: 'published', updatedAt: new Date().toISOString() });
      const batch = normalizeBatchView(caseId, caseDir, batchFolder);
      if (!batch) throw new FactChronologyError('事实候选已生成但读取失败', 500);
      const resultOk = batch.status === 'ready' || batch.status === 'partial';
      updateFactChronologyAttempt(caseId, attempt.attemptId, {
        status: resultOk ? (batch.status === 'partial' ? 'partial' : 'completed') : 'failed',
        finishedAt: new Date().toISOString(),
        totalPages: observedTotalPages,
        pageRange: observedAnchorPages.length ? { from: observedAnchorPages[0], to: observedAnchorPages[observedAnchorPages.length - 1] } : null,
        coveredPages: resultOk ? observedAnchorPages : [],
        failedPages: resultOk ? [] : observedAnchorPages,
        ...(resultOk && attempt.retriedFromAttemptId ? { recovered: true } : {}),
        message: batch.error || (resultOk ? '候选已生成，等待律师核实；未核实前不得作为正式依据。' : '抽取未完成')
      });
      return { ok: resultOk, status: batch.status === 'ready' || batch.status === 'partial' ? batch.status : 'failed', batch, validation: batch.validation, message: batch.error };
    } catch (error) {
      // 仅持久化服务端阶段说明，不将 Python 异常栈或本机路径带入批次视图。
      const candidateError = error instanceof FactChronologyError
        ? error.message.split('：', 1)[0]
        : '事实候选处理失败，未完成发布';
      writeJson(metaPath, { ...meta, candidateStatus: 'failed', candidateError, updatedAt: new Date().toISOString() });
      throw error;
    }
    } catch (error) {
      updateFactChronologyAttempt(caseId, attempt.attemptId, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        ...(observedTotalPages ? { totalPages: observedTotalPages } : {}),
        ...(observedAnchorPages.length ? { failedPages: observedAnchorPages } : {}),
        message: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  });
}

function resolveCitationDocumentId(caseId: string, meta: WorkbenchMeta | null): string | undefined {
  if (!meta) return undefined;
  try {
    // 兼容 v0.142 旧批次没有 sourceDocumentId：只接受本案 SHA-256 唯一命中的已登记材料。
    const matches = !meta.sourceDocumentId && meta.sourceSha256 ? listDocumentsWithSha(caseId, meta.sourceSha256) : [];
    const doc = meta.sourceDocumentId ? getDocument(meta.sourceDocumentId) : matches.length === 1 ? matches[0] : undefined;
    if (!doc || doc.caseId !== caseId || (meta.sourceSha256 && doc.sha256 !== meta.sourceSha256)) return undefined;
    const row = getCaseRow(caseId);
    if (!row) return undefined;
    const source = inspectSafeCasePath(row.rootPath, doc.relPath.replace(/\\/g, '/'), 'file');
    if (!source || source.stat.size !== doc.sizeBytes) return undefined;
    // 预览读取实际路径。每批只核对一次；时间变化时再读内容，兼容旧批次未记录文件时间。
    const { mtimeMs, ctimeMs } = source.stat;
    const recordedAt = Date.parse(meta.updatedAt);
    const changed = meta.sourceMtimeMs === undefined
      ? !Number.isFinite(recordedAt) || Math.max(mtimeMs, ctimeMs) > recordedAt
      : mtimeMs !== meta.sourceMtimeMs || (meta.sourceCtimeMs !== undefined && ctimeMs !== meta.sourceCtimeMs);
    if (changed && sha256File(source.absPath) !== (meta.sourceSha256 || doc.sha256)) return undefined;
    return doc.id;
  } catch {
    return undefined;
  }
}

function normalizeBatchView(caseId: string, caseDir: string, batchFolder: string): FactChronologyBatchView | null {
  const batchDir = path.join(caseDir, batchFolder);
  const record = readJson<Record<string, unknown>>(path.join(batchDir, 'work', 'batch.json'), {});
  const revisionsRoot = path.join(batchDir, 'work', 'revisions');
  let revisionIds: string[] = [];
  try {
    revisionIds = fs.readdirSync(revisionsRoot).filter((name) => /^r\d{6}$/.test(name)).sort().reverse();
  } catch { /* no revisions yet */ }
  const revisionId = revisionIds[0] || String(record.current_revision_id || '');
  if (!revisionId) return null;
  const revisionAbs = path.join(revisionsRoot, revisionId);
  if (!fs.existsSync(revisionAbs)) return null;

  const meta = readJson<WorkbenchMeta | null>(path.join(revisionAbs, 'workbench-meta.json'), null);
  const manifest = readJson<Record<string, unknown>>(path.join(revisionAbs, 'manifest.json'), {});
  const storedValidation = readJson<FactWorkerValidation | null>(path.join(revisionAbs, 'validation.json'), null);
  const validationRaw = meta?.validation || storedValidation || null;
  const validation: FactChronologyValidationView | undefined = validationRaw
    ? {
        status: String(validationRaw.status || (validationRaw.errors?.length ? 'blocked' : 'ready')),
        errors: Array.isArray(validationRaw.errors) ? validationRaw.errors.map(String) : [],
        warnings: Array.isArray(validationRaw.warnings) ? validationRaw.warnings.map(String) : [],
        counts: validationRaw.counts || {}
      }
    : undefined;

  const chronology = readJson<{ events?: FactChronologyEvent[] } | null>(
    path.join(revisionAbs, 'chronology.json'), null
  );
  let status: FactChronologyBatchView['status'];
  let error = meta?.workerError;
  if (meta?.candidateStatus === 'failed') {
    status = 'failed';
    error = meta.candidateError || '事实候选处理失败，未完成发布';
  } else if (meta?.candidateStatus === 'processing') {
    status = 'blocked';
    error = '事实候选尚未完成渲染与原件核对';
  } else if (meta?.workerStatus === 'blocked') {
    status = 'blocked';
  } else if (meta?.workerStatus === 'failed' || validation?.status === 'failed' || (validation?.errors.length || 0) > 0) {
    status = 'failed';
    if (!error && validation?.errors.length) error = validation.errors.slice(0, 8).join('；');
  } else if (validation?.status === 'blocked') {
    status = 'blocked';
  } else if (meta?.workerStatus === 'succeeded' && !Array.isArray(chronology?.events)) {
    status = 'failed';
    error = '事实候选缺少有效的 chronology.json，请核查渲染结果';
  } else if (validation) {
    status = validation.status === 'partial' ? 'partial' : 'ready';
  } else if (manifest.finalized) {
    status = manifest.status === 'partial' ? 'partial' : manifest.status === 'blocked' ? 'blocked' : 'ready';
  } else {
    status = 'blocked';
    error = error || '候选修订尚未完成事实校验';
  }

  const persons = readJson<FactChronologyPerson[]>(path.join(revisionAbs, 'persons.json'), []);
  const facts = readJsonl<FactChronologyFact>(path.join(revisionAbs, 'facts.jsonl'));
  const storedExcerpts = readJsonl<FactChronologyExcerpt>(path.join(revisionAbs, 'excerpts.jsonl'));
  const available = status === 'ready' || status === 'partial';
  const sourceDocumentId = available ? resolveCitationDocumentId(caseId, meta) : undefined;
  const excerpts: FactChronologyExcerpt[] = storedExcerpts.map((excerpt) => ({
    ...excerpt,
    source_citation: buildFactSourceCitation({
      documentId: sourceDocumentId,
      documentName: meta?.sourceDocumentName,
      materialId: excerpt.material_id,
      locator: excerpt.locator,
      blockIds: excerpt.block_ids,
      quote: excerpt.literal_text,
      verificationStatus: excerpt.verification_status
    })
  }));
  const relations = readJsonl<FactChronologyRelation>(path.join(revisionAbs, 'relations.jsonl'));
  const coverageRaw = readJson<{ entries?: unknown[]; counts?: { total?: number; resolved?: number } }>(path.join(revisionAbs, 'coverage.json'), {});
  const sourceDigests = factContentSourceDigests(revisionAbs);
  const revisionDigest = factRevisionDigestFromSources(sourceDigests);
  const contentReview = readFactContentReview(revisionAbs);
  const reviewCheck = checkFactContentReview(contentReview, sourceDigests);
  const reviewed = reviewCheck.valid;
  const publication = readFactPublicationManifest(revisionAbs);
  const finalized = publication.finalized === true;
  const outputCurrent = readFactOutputCurrent(batchDir);
  const publicationDigest = publication.publication_digest;
  const publicationAligned = Boolean(
    finalized && publicationDigest && reviewed &&
    outputCurrent?.revision_id === revisionId &&
    outputCurrent?.revision_digest === publicationDigest
  );
  const exportAvailable = available && publicationAligned;
  const reviewStatus: FactChronologyBatchView['reviewStatus'] = finalized ? 'finalized' : reviewed ? 'reviewed' : 'pending_lawyer';

  return {
    batchFolder,
    batchId: String(meta?.batchId || record.batch_id || ''),
    revisionId,
    status,
    reviewStatus,
    confirmedExportAvailable: exportAvailable,
    reviewed,
    finalized,
    revisionDigest,
    exportAvailable,
    ...(contentReview?.reviewer ? { reviewedBy: String(contentReview.reviewer) } : {}),
    ...(contentReview?.reviewed_at ? { reviewedAt: String(contentReview.reviewed_at) } : {}),
    ...(finalized && publication.finalized_at ? { finalizedAt: String(publication.finalized_at) } : {}),
    ...(finalized ? { finalizedRevision: revisionId } : {}),
    ...(finalized && publicationDigest ? { publicationDigest: String(publicationDigest) } : {}),
    ...(exportAvailable && publicationDigest ? { exportDigest: String(publicationDigest) } : {}),
    ...(contentReview && !reviewed ? { reviewStale: true } : {}),
    createdAt: String(meta?.updatedAt || record.created_at || ''),
    sourceDocumentName: meta?.sourceDocumentName,
    sourceSha256: meta?.sourceSha256,
    ocrMethod: meta?.ocrMethod,
    ocrPageCount: meta?.ocrPageCount,
    ocrAnchorCount: meta?.ocrAnchorCount,
    textLayerVerdict: meta?.textLayerVerdict,
    textLayerReasons: meta?.textLayerReasons,
    validation,
    chronology: { events: Array.isArray(chronology?.events) ? chronology.events : [] },
    persons,
    facts,
    excerpts,
    relations,
    coverage: {
      total: Number(coverageRaw.counts?.total ?? coverageRaw.entries?.length ?? 0),
      resolved: Number(coverageRaw.counts?.resolved ?? 0)
    },
    ...(error ? { error } : {})
  };
}

function getCaseFactDir(caseId: string): string {
  return path.join(factBaseDir(), caseId);
}

/**
 * 返回案件事实梳理候选及其复核/封存状态。绝不暴露内部绝对路径/密钥；
 * ready/partial 仅是结构状态，只有存在真实绑定复核且封存完整时才 exportAvailable=true。
 */
export function getFactChronologyView(caseId: string): FactChronologyResponse {
  const caseDir = getCaseFactDir(caseId);
  const index = readJson<{ batches?: Array<{ folder?: string; created_at?: string }> }>(path.join(caseDir, '案件索引.json'), { batches: [] });
  const folders = new Set<string>();
  for (const item of index.batches || []) if (item.folder) folders.add(item.folder);
  try {
    for (const name of fs.readdirSync(caseDir)) {
      if (name.startsWith('输入案件事实-') && fs.statSync(path.join(caseDir, name)).isDirectory()) folders.add(name);
    }
  } catch { /* no case directory yet */ }
  const batches = Array.from(folders)
    .map((folder) => normalizeBatchView(caseId, caseDir, folder))
    .filter((item): item is FactChronologyBatchView => item !== null)
    .sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
  const latest = batches[0];
  return {
    caseId,
    status: latest ? latest.status : 'not_started',
    ...(latest ? { latestBatchFolder: latest.batchFolder } : {}),
    batches,
    attempts: listFactChronologyAttempts(caseId)
  };
}
