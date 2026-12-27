import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import { strFromU8, unzipSync } from 'fflate';
import { getEffectiveMineruApiKey, runtimeConfig } from './config.js';

const require = createRequire(import.meta.url);
type DirectDispatcher = object;
let directDispatcher: DirectDispatcher | undefined;
try {
  const undici = require('undici') as { Agent: new () => DirectDispatcher };
  directDispatcher = new undici.Agent();
} catch {
  directDispatcher = undefined;
}

const MAX_PAGES_PER_JOB = 20;
const MAX_BYTES_PER_JOB = 19 * 1024 * 1024; // stay safely under 20MiB limit
const POLL_INTERVAL_MS = 3000;
const JOB_TIMEOUT_MS = 10 * 60 * 1000;

export interface MineruChunkResult {
  startPage: number;
  endPage: number;
  jobId: string;
  markdown: string;
}

export interface MineruParseOutput {
  markdown: string;
  pageCount: number;
  chunks: MineruChunkResult[];
  pages: Array<{ pageNumber: number; text: string; locatorType: 'physical_page' }>;
}

// Strict FIFO concurrency = 1 queue (MinerU spec: max 1 active/queued job per key)
class SerialQueue {
  private chain: Promise<void> = Promise.resolve();
  private pendingCount = 0;

  get size(): number {
    return this.pendingCount;
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.pendingCount += 1;
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => {
        this.pendingCount = Math.max(0, this.pendingCount - 1);
      },
      () => {
        this.pendingCount = Math.max(0, this.pendingCount - 1);
      }
    );
    return run;
  }
}

export const mineruQueue = new SerialQueue();

const DEFAULT_LAN_OCR_ENDPOINT = 'http://192.168.8.77:18021';
const DEFAULT_PUBLIC_OCR_ENDPOINT = 'https://47.107.140.75:9443/ocr';
const UNHEALTHY_STATUS = new Set(['down', 'unhealthy', 'error', 'fail', 'failed', 'stopped']);

export interface OcrTaskRequest {
  output_formats: ['default'];
  files: Array<{ file_name: string; bytes: number }>;
}

export function buildOcrTaskRequest(fileName: string, byteLength: number): OcrTaskRequest {
  return {
    output_formats: ['default'],
    files: [{ file_name: fileName, bytes: byteLength }]
  };
}

export function interpretOcrHealth(data: unknown): { ok: boolean; detail: string } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, detail: '健康检查响应异常' };
  }
  const record = data as Record<string, unknown>;
  const status = String(record.status || '').trim();
  if (UNHEALTHY_STATUS.has(status.toLowerCase())) {
    return { ok: false, detail: `OCR 服务未就绪（${status}）` };
  }
  const positive = ['status', 'healthy', 'ok', 'model', 'engine', 'version', 'service'];
  if (record.error && !positive.some((field) => record[field])) {
    return { ok: false, detail: `健康检查报错：${String(record.error).slice(0, 60)}` };
  }
  const current = ['model', 'engine', 'version'].map((field) => record[field]).find(Boolean);
  return { ok: true, detail: String(current || status || '通用 OCR 服务已响应') };
}

export function selectOcrEndpoints(fileText: string | null, configuredBaseUrl: string): string[] {
  const fromFile = (fileText || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter((line) => /^https?:\/\//i.test(line))
    .map(normalizeOcrEndpoint);
  const unique = [...new Set(fromFile)];
  if (unique.length > 0) return unique;
  return [...new Set([
    DEFAULT_LAN_OCR_ENDPOINT,
    normalizeOcrEndpoint(configuredBaseUrl || DEFAULT_PUBLIC_OCR_ENDPOINT)
  ].filter(Boolean))];
}

function normalizeOcrEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    if (url.hostname === '47.107.140.75' && (url.pathname === '/' || url.pathname === '')) {
      url.pathname = '/ocr';
    }
    return url.toString().replace(/\/+$/, '');
  } catch {
    return trimmed;
  }
}

function readOcrEndpointsFile(): string | null {
  const override = process.env.LIANYUE_OCR_ENDPOINTS_FILE?.trim();
  const file = override || path.join(os.homedir(), '.config', 'lianyue-ocr', 'endpoints');
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function listOcrEndpoints(): string[] {
  return selectOcrEndpoints(readOcrEndpointsFile(), runtimeConfig.mineruBaseUrl);
}

export function getOcrGatewayApiKey(): string {
  const fromEnv = process.env.LIANYUE_OCR_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const dir = process.env.LIANYUE_OCR_CONFIG_DIR?.trim() || path.join(os.homedir(), '.config', 'lianyue-ocr');
  for (const name of ['api-key', 'mineru-key']) {
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf8').trim();
      if (text) return text;
    } catch {
      // 下一处来源
    }
  }
  return getEffectiveMineruApiKey();
}

function directFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const options = directDispatcher ? { ...init, dispatcher: directDispatcher } : init;
  return fetch(url, options as RequestInit);
}

async function probeOcrEndpoint(endpoint: string, apiKey: string): Promise<{ ok: boolean; detail: string }> {
  const base = endpoint.replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${apiKey}` };
  try {
    const health = await directFetch(`${base}/v1/health`, { headers, signal: AbortSignal.timeout(4000) });
    if (health.status === 401 || health.status === 403) {
      return { ok: false, detail: `密钥被拒（HTTP ${health.status}）` };
    }
    if (!health.ok) return { ok: false, detail: `HTTP ${health.status}` };
    const interpreted = interpretOcrHealth(await health.json().catch(() => null));
    if (!interpreted.ok) return interpreted;
    const tasks = await directFetch(`${base}/v1/tasks`, { headers, signal: AbortSignal.timeout(4000) });
    if (tasks.status === 401 || tasks.status === 403) {
      return { ok: false, detail: '服务在线但密钥无效' };
    }
    return interpreted;
  } catch (error) {
    const name = error instanceof Error ? error.name : 'Error';
    return { ok: false, detail: `连接失败（${name}）` };
  }
}

let cachedEndpoint: { keyHash: string; endpoint: string; detail: string; until: number } | null = null;

function apiKeyFingerprint(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}

async function pickOcrEndpoint(apiKey: string): Promise<{ endpoint: string; detail: string }> {
  const keyHash = apiKeyFingerprint(apiKey);
  if (cachedEndpoint && cachedEndpoint.keyHash === keyHash && cachedEndpoint.until > Date.now()) {
    return cachedEndpoint;
  }
  const errors: string[] = [];
  for (const endpoint of listOcrEndpoints()) {
    const result = await probeOcrEndpoint(endpoint, apiKey);
    if (result.ok) {
      cachedEndpoint = { keyHash, endpoint, detail: result.detail, until: Date.now() + 60_000 };
      return cachedEndpoint;
    }
    errors.push(`${endpoint}：${result.detail}`);
  }
  cachedEndpoint = null;
  throw new Error(`所有 OCR 端点都不可用：${errors.join('；')}`);
}

export async function testMineruConnection(overrideApiKey?: string): Promise<{
  ok: boolean;
  message: string;
}> {
  if (!runtimeConfig.allowCloudModels) {
    return { ok: false, message: '隐私模式已禁止云端处理，不能连接远程 OCR' };
  }
  const candidateKey = (overrideApiKey || '').trim() || getOcrGatewayApiKey();
  if (!candidateKey) {
    return { ok: false, message: '未配置 OCR 密钥（可填写律所个人 Key，或使用本机 ~/.config/lianyue-ocr 密钥）' };
  }
  try {
    // R17：测试连接只使用本次填写的临时值，不写入配置；仅测试 OCR 服务本身。
    const picked = await pickOcrEndpoint(candidateKey);
    return { ok: true, message: `已连接 PRO 4000 当前 OCR（${picked.detail}）` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}


interface DirectMineruTaskFile {
  status?: string;
  result_url?: string;
  error?: string;
  error_code?: string;
  upload?: {
    url?: string;
    headers?: Record<string, string>;
  };
}

interface DirectMineruTask {
  task_id?: string;
  status?: string;
  files?: DirectMineruTaskFile[];
  error?: string;
  error_code?: string;
  detail?: string;
}

function mineruDirectBaseUrl(): string {
  const base = runtimeConfig.mineruBaseUrl.replace(/\/+$/, '');
  return base.endsWith('/ocr') ? base : `${base}/ocr`;
}

// The OCR service may return URLs pointing to its loopback interface or omitting the
// public /ocr prefix. Always re-anchor them to the endpoint that accepted the task.
export function anchorMineruDirectUrl(assetUrl: string, endpoint = mineruDirectBaseUrl()): string {
  const base = new URL(endpoint);
  const normalizedBase = endpoint.replace(/\/+$/, '');
  const target = new URL(assetUrl, `${normalizedBase}/`);
  const basePath = base.pathname.replace(/\/+$/, '');
  let targetPath = target.pathname;
  if (basePath && targetPath !== basePath && !targetPath.startsWith(`${basePath}/`)) {
    targetPath = `${basePath}${targetPath.startsWith('/') ? '' : '/'}${targetPath}`;
  }
  return `${base.origin}${targetPath}${target.search}`;
}

export function extractMineruMarkdownFromZip(zipBytes: Uint8Array): string {
  const entries = Object.entries(unzipSync(zipBytes));
  const markdownEntry = entries.find(([name]) => name === 'markdown.md')
    ?? entries.find(([name]) => name.endsWith('/markdown.md'));
  if (!markdownEntry) {
    throw new Error('MinerU 直连结果 ZIP 中缺少 markdown.md');
  }
  return strFromU8(markdownEntry[1]);
}

async function readDirectMineruJson(resp: Response, action: string): Promise<DirectMineruTask> {
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`${action} (${resp.status}): ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text) as DirectMineruTask;
  } catch {
    throw new Error(`${action} 返回了非 JSON 响应: ${text.slice(0, 200)}`);
  }
}

async function runSingleMineruDirectPdfJob(
  pdfBytes: Uint8Array,
  fileName: string,
  endpoint: string,
  apiKey: string,
  onProgress?: (msg: string) => void
): Promise<{ jobId: string; markdown: string }> {
  if (pdfBytes.byteLength > MAX_BYTES_PER_JOB) {
    throw new Error(`单次分片 PDF 超过 20MiB 限制 (${(pdfBytes.byteLength / 1024 / 1024).toFixed(1)}MiB)`);
  }
  const base = endpoint.replace(/\/+$/, '');
  const auth = { Authorization: `Bearer ${apiKey}` };
  const startedAt = Date.now();
  const remainingSignal = (capMs = 60_000) =>
    AbortSignal.timeout(Math.max(5_000, Math.min(capMs, JOB_TIMEOUT_MS - (Date.now() - startedAt))));

  let jobId = '';
  try {
    onProgress?.(`正在把 ${fileName} 交给 PRO 4000 当前 OCR...`);
    const createResp = await directFetch(`${base}/v1/tasks`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildOcrTaskRequest(fileName, pdfBytes.byteLength)),
      signal: remainingSignal(30_000)
    });
    const created = await readDirectMineruJson(createResp, 'OCR 建任务失败');
    jobId = String(created.task_id || '');
    const upload = created.files?.[0]?.upload;
    if (!jobId || !upload?.url) {
      throw new Error('OCR 建任务响应缺少 task_id 或上传地址');
    }

    const uploadResp = await directFetch(anchorMineruDirectUrl(upload.url, base), {
      method: 'PUT',
      headers: {
        ...auth,
        'Content-Type': 'application/octet-stream',
        ...(upload.headers || {})
      },
      body: Buffer.from(pdfBytes),
      signal: remainingSignal(120_000)
    });
    if (!uploadResp.ok) {
      const text = await uploadResp.text();
      throw new Error(`OCR 上传失败 (${uploadResp.status}): ${text.slice(0, 300)}`);
    }

    const terminalStates = new Set(['completed', 'partial', 'failed', 'canceled', 'cancelled']);
    let task = created;
    let state = String(task.status || 'pending');
    while (!terminalStates.has(state)) {
      if (Date.now() - startedAt > JOB_TIMEOUT_MS) {
        throw new Error(`OCR 任务 ${jobId} 超时（>10分钟）`);
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const statusResp = await directFetch(`${base}/v1/tasks/${encodeURIComponent(jobId)}`, {
        headers: auth,
        signal: remainingSignal(20_000)
      });
      task = await readDirectMineruJson(statusResp, 'OCR 状态查询失败');
      state = String(task.status || 'pending');
      onProgress?.(`OCR 任务 ${jobId.slice(0, 8)} 状态: ${state}`);
    }

    const fileResult = task.files?.[0];
    if (state === 'failed' || state === 'canceled' || state === 'cancelled') {
      const detail = fileResult?.error_code || fileResult?.error || task.error_code || task.error || task.detail || state;
      throw new Error(`OCR 解析失败 (${state}): ${detail}`);
    }
    if (fileResult?.status !== 'completed') {
      throw new Error(`OCR 识别未完成（${fileResult?.status || state}）`);
    }
    if (!fileResult.result_url) {
      throw new Error('OCR 结果缺少 result_url');
    }

    const resultResp = await directFetch(anchorMineruDirectUrl(fileResult.result_url, base), {
      headers: auth,
      signal: remainingSignal(120_000)
    });
    if (!resultResp.ok) {
      throw new Error(`下载 OCR 结果失败 (${resultResp.status})`);
    }
    const markdown = extractMineruMarkdownFromZip(new Uint8Array(await resultResp.arrayBuffer()));
    if (!markdown.trim()) throw new Error('OCR 返回了空 Markdown');
    return { jobId, markdown };
  } catch (err) {
    if (jobId) {
      await directFetch(`${base}/v1/tasks/${encodeURIComponent(jobId)}`, {
        method: 'DELETE',
        headers: auth,
        signal: AbortSignal.timeout(5_000)
      }).catch(() => {});
    }
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError' || /fetch failed|ECONN|ETIMEDOUT/i.test(err.message))) {
      cachedEndpoint = null;
    }
    throw err;
  }
}

async function splitPdfIntoChunks(pdfBuffer: Buffer): Promise<Array<{ startPage: number; endPage: number; bytes: Uint8Array }>> {
  const srcDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: false });
  const totalPages = srcDoc.getPageCount();
  if (totalPages === 1 && pdfBuffer.byteLength <= MAX_BYTES_PER_JOB) {
    return [{ startPage: 1, endPage: 1, bytes: new Uint8Array(pdfBuffer) }];
  }

  // OCR evidence must retain a deterministic physical-page mapping. One page per upstream
  // job is slower than a 20-page batch, but never requires guessing page boundaries from Markdown.
  const chunks: Array<{ startPage: number; endPage: number; bytes: Uint8Array }> = [];
  for (let start = 0; start < totalPages; start += 1) {
    const subDoc = await PDFDocument.create();
    const copied = await subDoc.copyPages(srcDoc, [start]);
    copied.forEach((p) => subDoc.addPage(p));
    const bytes = await subDoc.save();
    chunks.push({ startPage: start + 1, endPage: start + 1, bytes });
  }
  return chunks;
}

export async function wrapImageAsPdf(imageBuffer: Buffer, ext: string): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const lower = ext.toLowerCase();
  const img = lower === '.png' ? await pdfDoc.embedPng(imageBuffer) : await pdfDoc.embedJpg(imageBuffer);
  const page = pdfDoc.addPage([img.width, img.height]);
  page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

export async function parsePdfWithMineru(
  pdfBuffer: Buffer,
  fileName: string,
  onProgress?: (msg: string) => void
): Promise<MineruParseOutput> {
  if (!runtimeConfig.allowCloudModels) {
    throw new Error('隐私模式已禁止云端处理，不能调用远程 OCR');
  }
  const apiKey = getOcrGatewayApiKey();
  if (!apiKey) throw new Error('未配置 OCR 密钥');
  return mineruQueue.enqueue(async () => {
    const picked = await pickOcrEndpoint(apiKey);
    onProgress?.(`使用 PRO 4000 当前 OCR（${picked.detail}）`);
    const chunks = await splitPdfIntoChunks(pdfBuffer);
    const results: MineruChunkResult[] = [];
    const baseName = path.basename(fileName, path.extname(fileName));

    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const chunkName = `${baseName}_p${ch.startPage}.pdf`;
      onProgress?.(`真实页码 OCR (${i + 1}/${chunks.length}，第 ${ch.startPage} 页)...`);
      const { jobId, markdown } = await runSingleMineruDirectPdfJob(
        ch.bytes,
        chunkName,
        picked.endpoint,
        apiKey,
        onProgress
      );
      results.push({ startPage: ch.startPage, endPage: ch.endPage, jobId, markdown });
    }

    const totalPages = chunks[chunks.length - 1]?.endPage ?? 1;
    const mergedMarkdown = results
      .map((r) => `<!-- Physical Page ${r.startPage} -->\n${r.markdown}`)
      .join('\n\n');
    return {
      markdown: mergedMarkdown,
      pageCount: totalPages,
      chunks: results,
      pages: results.map((r) => ({
        pageNumber: r.startPage,
        text: r.markdown.trim(),
        locatorType: 'physical_page' as const
      }))
    };
  });
}
