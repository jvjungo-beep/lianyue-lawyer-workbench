import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { strFromU8, unzipSync } from 'fflate';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getEffectiveMineruApiKey, runtimeConfig } from './config.js';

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

function parseToolJson(result: unknown): Record<string, unknown> {
  const res = result as {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  if (res?.structuredContent && typeof res.structuredContent === 'object') {
    if (res.isError) {
      throw new Error(JSON.stringify(res.structuredContent));
    }
    return res.structuredContent;
  }
  const textParts = (res?.content || [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('\n')
    .trim();

  if (res?.isError) {
    throw new Error(textParts || 'MinerU MCP tool returned an error');
  }
  if (!textParts) return {};
  try {
    return JSON.parse(textParts) as Record<string, unknown>;
  } catch {
    return { raw: textParts };
  }
}

async function withMineruMcpClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const apiKey = getEffectiveMineruApiKey();
  if (!apiKey) {
    throw new Error('未配置个人 Key，请在设置弹窗或 .env 中填写律所个人 Key');
  }

  const transport = new StreamableHTTPClientTransport(new URL(runtimeConfig.mineruMcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${apiKey}`
      }
    }
  });
  const client = new Client(
    { name: 'litigation-harness-mineru-client', version: '0.1.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function testMineruConnection(): Promise<{
  ok: boolean;
  tools?: string[];
  message: string;
}> {
  if (!runtimeConfig.allowCloudModels) {
    return { ok: false, message: '隐私模式已禁止云端处理，不能连接远程 MinerU OCR' };
  }
  if (!getEffectiveMineruApiKey()) {
    return { ok: false, message: '未配置个人 Key（可在“模型与隐私”填写律所个人 Key，或单独填写 MinerU Key）' };
  }
  try {
    const tools = await withMineruMcpClient(async (client) => {
      const list = await client.listTools();
      return list.tools.map((t) => t.name);
    });
    return {
      ok: true,
      tools,
      message: `已连接 Pro 4000 MinerU MCP（可用工具：${tools.join(', ')}）`
    };
  } catch (err) {
    return {
      ok: false,
      message: `MinerU MCP 连接失败：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

async function uploadRawPdf(pdfBytes: Uint8Array, fileName: string): Promise<{
  upload_id: string;
  page_count?: number;
}> {
  const apiKey = getEffectiveMineruApiKey();
  const encodedName = encodeURIComponent(fileName);
  const uploadUrl = `${runtimeConfig.mineruBaseUrl}/mineru/api/uploads`;

  const resp = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdfBytes.byteLength),
      'X-Filename': encodedName
    },
    body: Buffer.from(pdfBytes)
  });

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`MinerU 上传失败 (${resp.status}): ${text.slice(0, 300)}`);
  }
  const data = JSON.parse(text) as { upload_id: string; page_count?: number };
  if (!data.upload_id) {
    throw new Error(`MinerU 上传响应缺少 upload_id: ${text.slice(0, 200)}`);
  }
  return data;
}

async function downloadMineruAsset(assetPath: string): Promise<string> {
  const apiKey = getEffectiveMineruApiKey();
  const fullUrl = assetPath.startsWith('http')
    ? assetPath
    : `${runtimeConfig.mineruBaseUrl}${assetPath.startsWith('/') ? '' : '/'}${assetPath}`;

  const resp = await fetch(fullUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`
    }
  });
  if (!resp.ok) {
    throw new Error(`下载 MinerU Markdown 失败 (${resp.status})`);
  }
  return resp.text();
}

async function runSingleMineruPdfJob(
  pdfBytes: Uint8Array,
  fileName: string,
  onProgress?: (msg: string) => void
): Promise<{ jobId: string; markdown: string }> {
  if (pdfBytes.byteLength > MAX_BYTES_PER_JOB) {
    throw new Error(`单次分片 PDF 超过 20MiB 限制 (${(pdfBytes.byteLength / 1024 / 1024).toFixed(1)}MiB)`);
  }

  onProgress?.(`正在上传 ${fileName} 至 Pro 4000 MinerU...`);
  const uploaded = await uploadRawPdf(pdfBytes, fileName);

  return withMineruMcpClient(async (client) => {
    onProgress?.(`已上传 (upload_id=${uploaded.upload_id})，提交 MinerU 解析任务...`);
    const submitRaw = await client.callTool({
      name: 'mineru_submit_parse',
      arguments: {
        upload_id: uploaded.upload_id,
        tier: runtimeConfig.mineruTier,
        ocr_mode: runtimeConfig.mineruOcrMode
      }
    });
    const submitData = parseToolJson(submitRaw);
    const jobId = String(submitData.job_id || '');
    if (!jobId) {
      throw new Error(`mineru_submit_parse 未返回 job_id: ${JSON.stringify(submitData)}`);
    }

    const startedAt = Date.now();
    let state = String(submitData.state || 'queued');

    while (state === 'queued' || state === 'running') {
      if (Date.now() - startedAt > JOB_TIMEOUT_MS) {
        await client.callTool({ name: 'mineru_cancel_job', arguments: { job_id: jobId } }).catch(() => {});
        throw new Error(`MinerU 任务 ${jobId} 超时（>10分钟）`);
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const statusRaw = await client.callTool({
        name: 'mineru_get_status',
        arguments: { job_id: jobId }
      });
      const statusData = parseToolJson(statusRaw);
      state = String(statusData.state || 'failed');
      onProgress?.(`MinerU 任务 ${jobId.slice(0, 8)} 状态: ${state}`);
      if (state === 'failed' || state === 'cancelled' || state === 'interrupted') {
        const errCode = String(statusData.error_code || statusData.error || state);
        throw new Error(`MinerU 解析失败 (${state}): ${errCode}`);
      }
    }

    if (state !== 'succeeded') {
      throw new Error(`MinerU 任务进入异常状态: ${state}`);
    }

    const resultRaw = await client.callTool({
      name: 'mineru_get_result',
      arguments: { job_id: jobId }
    });
    const resultData = parseToolJson(resultRaw);

    let markdown = typeof resultData.markdown === 'string' ? resultData.markdown : '';
    if (resultData.markdown_truncated && typeof resultData.markdown_path === 'string') {
      onProgress?.(`结果较长，正在通过 HTTP 下载完整 Markdown...`);
      markdown = await downloadMineruAsset(resultData.markdown_path);
    } else if (!markdown && typeof resultData.markdown_path === 'string') {
      markdown = await downloadMineruAsset(resultData.markdown_path);
    }

    return { jobId, markdown };
  });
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
  onProgress?: (msg: string) => void
): Promise<{ jobId: string; markdown: string }> {
  if (pdfBytes.byteLength > MAX_BYTES_PER_JOB) {
    throw new Error(`单次分片 PDF 超过 20MiB 限制 (${(pdfBytes.byteLength / 1024 / 1024).toFixed(1)}MiB)`);
  }
  const apiKey = getEffectiveMineruApiKey();
  if (!apiKey) throw new Error('未配置 MINERU_API_KEY');
  const base = mineruDirectBaseUrl();
  const auth = { Authorization: `Bearer ${apiKey}` };

  onProgress?.(`正在通过 MinerU 直连通道提交 ${fileName}...`);
  const createResp = await fetch(`${base}/v1/tasks`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      output_formats: ['default'],
      tier: runtimeConfig.mineruTier,
      ocr_mode: runtimeConfig.mineruOcrMode,
      files: [{ file_name: fileName, bytes: pdfBytes.byteLength }]
    })
  });
  const created = await readDirectMineruJson(createResp, 'MinerU 直连建任务失败');
  const jobId = String(created.task_id || '');
  const upload = created.files?.[0]?.upload;
  if (!jobId || !upload?.url) {
    throw new Error('MinerU 直连建任务响应缺少 task_id 或上传地址');
  }

  const uploadResp = await fetch(anchorMineruDirectUrl(upload.url, base), {
    method: 'PUT',
    headers: {
      ...auth,
      'Content-Type': 'application/octet-stream',
      ...(upload.headers || {})
    },
    body: Buffer.from(pdfBytes)
  });
  if (!uploadResp.ok) {
    const text = await uploadResp.text();
    throw new Error(`MinerU 直连上传失败 (${uploadResp.status}): ${text.slice(0, 300)}`);
  }

  const terminalStates = new Set(['completed', 'partial', 'failed', 'canceled', 'cancelled']);
  const startedAt = Date.now();
  let task = created;
  let state = String(task.status || 'pending');
  while (!terminalStates.has(state)) {
    if (Date.now() - startedAt > JOB_TIMEOUT_MS) {
      await fetch(`${base}/v1/tasks/${encodeURIComponent(jobId)}`, { method: 'DELETE', headers: auth }).catch(() => {});
      throw new Error(`MinerU 直连任务 ${jobId} 超时（>10分钟）`);
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    const statusResp = await fetch(`${base}/v1/tasks/${encodeURIComponent(jobId)}`, { headers: auth });
    task = await readDirectMineruJson(statusResp, 'MinerU 直连状态查询失败');
    state = String(task.status || 'pending');
    onProgress?.(`MinerU 直连任务 ${jobId.slice(0, 8)} 状态: ${state}`);
  }

  const fileResult = task.files?.[0];
  if (state === 'failed' || state === 'canceled' || state === 'cancelled') {
    const detail = fileResult?.error_code || fileResult?.error || task.error_code || task.error || task.detail || state;
    throw new Error(`MinerU 直连解析失败 (${state}): ${detail}`);
  }
  if (fileResult?.status !== 'completed') {
    throw new Error(`MinerU 直连识别未完成（${fileResult?.status || state}）`);
  }
  if (!fileResult.result_url) {
    throw new Error('MinerU 直连结果缺少 result_url');
  }

  const resultResp = await fetch(anchorMineruDirectUrl(fileResult.result_url, base), { headers: auth });
  if (!resultResp.ok) {
    throw new Error(`下载 MinerU 直连结果失败 (${resultResp.status})`);
  }
  const markdown = extractMineruMarkdownFromZip(new Uint8Array(await resultResp.arrayBuffer()));
  if (!markdown.trim()) throw new Error('MinerU 直连返回了空 Markdown');
  return { jobId, markdown };
}

async function runSingleMineruPdfJobWithFallback(
  pdfBytes: Uint8Array,
  fileName: string,
  onProgress: ((msg: string) => void) | undefined,
  directMode: boolean
): Promise<{ jobId: string; markdown: string; direct: boolean }> {
  if (directMode) {
    return { ...await runSingleMineruDirectPdfJob(pdfBytes, fileName, onProgress), direct: true };
  }
  try {
    return { ...await runSingleMineruPdfJob(pdfBytes, fileName, onProgress), direct: false };
  } catch (error) {
    const mcpMessage = error instanceof Error ? error.message : String(error);
    if (!/upstream_invalid_api_key|invalid_token/i.test(mcpMessage)) throw error;
    onProgress?.('MCP Worker 上游鉴权失败，切换 MinerU 直连 OCR 备用通道...');
    try {
      return { ...await runSingleMineruDirectPdfJob(pdfBytes, fileName, onProgress), direct: true };
    } catch (directError) {
      const directMessage = directError instanceof Error ? directError.message : String(directError);
      throw new Error(`${mcpMessage}；MinerU 直连备用通道也失败：${directMessage}`);
    }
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
    throw new Error('隐私模式已禁止云端处理，不能调用远程 MinerU OCR');
  }
  return mineruQueue.enqueue(async () => {
    const chunks = await splitPdfIntoChunks(pdfBuffer);
    const results: MineruChunkResult[] = [];
    const baseName = path.basename(fileName, path.extname(fileName));
    let directMode = false;

    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const chunkName = `${baseName}_p${ch.startPage}.pdf`;
      onProgress?.(`MinerU 真实页码 OCR (${i + 1}/${chunks.length}，第 ${ch.startPage} 页)...`);
      const { jobId, markdown, direct } = await runSingleMineruPdfJobWithFallback(
        ch.bytes,
        chunkName,
        onProgress,
        directMode
      );
      directMode = direct;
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
