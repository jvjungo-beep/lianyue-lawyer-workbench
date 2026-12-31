import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mammoth from 'mammoth';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { getLawFirmModelPreset, isLawFirmModelProvider, type DocumentPage, type EvidenceLocatorType, type ParseMethod, type ParseStatus } from '@litigation/shared';
import type { ResolvedModelConfig } from './modelProvider.js';
import { runtimeConfig } from './config.js';
import { createModelClient, describeActualModel, getModelRequestDefaults, MODEL_TASK_TIMEOUT_MS, resolveVisionModel } from './modelProvider.js';
import { getOcrGatewayApiKey, parsePdfWithMineru, wrapImageAsPdf } from './mineruClient.js';
import { execPythonAsync } from './pythonRuntime.js';
import { cleanupOrphanedLibreOfficeProcesses } from './libreOfficeRuntime.js';

export interface ParsedDocumentResult {
  pages: DocumentPage[];
  pageCount: number;
  parseMethod: ParseMethod;
  parseStatus?: ParseStatus;
  visualNotes?: string;
  previewConvertedPath?: string;
}

/** 文档解析外部调用类型（OCR/视觉模型），供守卫测试观察，不参与业务逻辑。 */
export type DocumentExternalCallKind = 'ocr' | 'vision';
let documentExternalCallObserver: ((kind: DocumentExternalCallKind) => void) | null = null;
export function setDocumentParseExternalCallObserver(observer: ((kind: DocumentExternalCallKind) => void) | null): void {
  documentExternalCallObserver = observer;
}
function notifyDocumentExternalCall(kind: DocumentExternalCallKind): void {
  documentExternalCallObserver?.(kind);
}

export function splitMarkdownIntoPages(
  markdown: string,
  expectedPageCount: number,
  locatorType: EvidenceLocatorType = 'document_structure'
): DocumentPage[] {
  const clean = markdown.trim();
  if (!clean) return [{ pageNumber: 1, text: '', locatorType }];
  if (expectedPageCount <= 1) return [{ pageNumber: 1, text: clean, locatorType }];

  const explicitSplit = clean.split(/\n---+\s*第\s*\d+\s*页\s*---+\n|\f/);
  if (explicitSplit.length >= 2) {
    return explicitSplit.map((chunk, i) => ({ pageNumber: i + 1, text: chunk.trim(), locatorType }));
  }

  const paragraphs = clean.split(/\n{2,}/);
  const targetCharsPerPage = Math.max(300, Math.ceil(clean.length / expectedPageCount));
  const pages: DocumentPage[] = [];
  let buf: string[] = [];
  let bufLen = 0;
  for (const para of paragraphs) {
    if (bufLen + para.length > targetCharsPerPage && buf.length > 0 && pages.length < expectedPageCount - 1) {
      pages.push({ pageNumber: pages.length + 1, text: buf.join('\n\n'), locatorType });
      buf = [para];
      bufLen = para.length;
    } else {
      buf.push(para);
      bufLen += para.length + 2;
    }
  }
  if (buf.length > 0) pages.push({ pageNumber: pages.length + 1, text: buf.join('\n\n'), locatorType });
  return pages.length ? pages : [{ pageNumber: 1, text: clean, locatorType }];
}

export function splitPlainTextByLines(textInput: string, maxChars = 2200): DocumentPage[] {
  const lines = textInput.replace(/\r\n/g, '\n').split('\n');
  const pages: DocumentPage[] = [];
  let current: string[] = [];
  let chars = 0;
  let startLine = 1;
  const flush = (endLine: number) => {
    if (!current.length) return;
    pages.push({
      pageNumber: pages.length + 1,
      text: current.join('\n').trim(),
      locatorType: 'line_range',
      startLine,
      endLine
    });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (current.length && chars + line.length + 1 > maxChars) {
      flush(i);
      current = [];
      chars = 0;
      startLine = i + 1;
    }
    current.push(line);
    chars += line.length + 1;
  }
  flush(lines.length);
  return pages.length ? pages : [{ pageNumber: 1, text: '', locatorType: 'line_range', startLine: 1, endLine: 1 }];
}

async function extractNativePdfPages(pdfBuffer: Buffer): Promise<{ pages: DocumentPage[]; avgCharsPerPage: number }> {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(pdfBuffer), useSystemFonts: true, disableFontFace: true });
  const pdf = await loadingTask.promise;
  try {
    const pages: DocumentPage[] = [];
    let totalNonSpace = 0;
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';
      for (const item of textContent.items) {
        if ('str' in item) {
          currentLine += item.str;
          if (item.hasEOL) {
            lines.push(currentLine);
            currentLine = '';
          }
        }
      }
      if (currentLine) lines.push(currentLine);
      const text = lines.join('\n').trim();
      totalNonSpace += text.replace(/\s+/g, '').length;
      pages.push({ pageNumber: p, text, locatorType: 'physical_page' });
    }
    const avgCharsPerPage = pdf.numPages > 0 ? totalNonSpace / pdf.numPages : 0;
    return { pages, avgCharsPerPage };
  } finally {
    await pdf.destroy().catch(() => {});
  }
}

export class LegacyWordConversionError extends Error {
  readonly code = 'LEGACY_WORD_CONVERSION_FAILED';
  readonly statusCode = 422;
  readonly retryable = true;
  constructor(message = '旧版 Word 文件转换失败，请确认文件未损坏并重试，或改用 WPS / Word 另存为 .docx') {
    super(message);
    this.name = 'LegacyWordConversionError';
  }
}

async function convertViaLibreOffice(inputAbsPath: string, outFormat: 'docx' | 'pdf', outDir: string): Promise<string> {
  if (!runtimeConfig.libreOfficeBin) {
    throw new LegacyWordConversionError('未检测到 LibreOffice，无法转换旧版 Word 文件，请安装后重试或改用 WPS / Word 另存为 .docx');
  }
  // 先清理上次超时/异常中断遗留的孤儿 soffice，避免单实例启动器被占住后误报「bootstrap.ini 已损坏」。
  await cleanupOrphanedLibreOfficeProcesses().catch(() => undefined);
  // 闭包内不能再依赖 runtimeConfig 的可变字段做类型收窄，先固定本地常量。
  const libreOfficeBin = runtimeConfig.libreOfficeBin;
  return new Promise((resolve, reject) => {
    fs.mkdirSync(outDir, { recursive: true });
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lo-profile-'));
    // Windows 下 %TEMP% 形如 C:\Users\xxx\AppData\Local\Temp：直接拼成 file://C:\... 是非法 URL，
    // soffice 收到后不报错也不退出，会一直挂到 execFile 超时。统一用 pathToFileURL 生成 file:///C:/...
    const profileUrl = pathToFileURL(profileDir).href;
    execFile(
      libreOfficeBin,
      [`-env:UserInstallation=${profileUrl}`, '--headless', '--convert-to', outFormat, '--outdir', outDir, inputAbsPath],
      { timeout: 60_000, windowsHide: true },
      (err: Error | null) => {
        fs.rmSync(profileDir, { recursive: true, force: true });
        if (err) {
          // 超时后 soffice 可能残留；延迟半秒再定向清理，不改写本次错误。
          setTimeout(() => {
            void cleanupOrphanedLibreOfficeProcesses().catch(() => undefined);
          }, 500);
          const failure = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
          if (failure.code === 'ENOENT') {
            reject(new LegacyWordConversionError('未检测到 LibreOffice，无法转换旧版 Word 文件，请安装后重试或改用 WPS / Word 另存为 .docx'));
          } else if (failure.killed || failure.code === 'ETIMEDOUT' || failure.signal === 'SIGTERM') {
            reject(new LegacyWordConversionError('旧版 Word 文件转换超时，请稍后重试或改用 WPS / Word 另存为 .docx'));
          } else {
            reject(new LegacyWordConversionError());
          }
          return;
        }
        const base = path.basename(inputAbsPath, path.extname(inputAbsPath));
        const expected = path.join(outDir, `${base}.${outFormat}`);
        if (!fs.existsSync(expected)) {
          reject(new LegacyWordConversionError('旧版 Word 文件转换未生成可读取文档，请重试或改用 WPS / Word 另存为 .docx'));
          return;
        }
        resolve(expected);
      }
    );
  });
}

export function getWordCacheTarget(
  cacheDir: string,
  bucket: 'fixed-layout' | 'converted',
  inputAbsPath: string,
  outFormat: 'pdf' | 'docx'
): { outDir: string; expectedPath: string } {
  const hash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(inputAbsPath))
    .digest('hex')
    .slice(0, 16);
  const outDir = path.join(cacheDir, bucket, hash);
  const base = path.basename(inputAbsPath, path.extname(inputAbsPath));
  return { outDir, expectedPath: path.join(outDir, `${base}.${outFormat}`) };
}

async function tryReadWordPhysicalPages(wordPath: string, cacheDir: string): Promise<DocumentPage[] | null> {
  if (!runtimeConfig.libreOfficeBin) return null;
  try {
    const { outDir, expectedPath: cached } = getWordCacheTarget(cacheDir, 'fixed-layout', wordPath, 'pdf');
    const pdfPath = fs.existsSync(cached) ? cached : await convertViaLibreOffice(wordPath, 'pdf', outDir);
    const result = await extractNativePdfPages(fs.readFileSync(pdfPath));
    return result.pages.length ? result.pages : null;
  } catch {
    return null;
  }
}

export function isInvalidVisionResponse(raw: string): boolean {
  const text = raw.trim();
  if (!text || text === '{}') return true;
  return /未收到图片|没有附带.{0,8}图片|未检测到.{0,8}图片|没有收到.{0,8}图片|无法判断.{0,12}图片|无法识别.{0,12}图片|请重新上传图片|请.{0,6}上传图片/.test(text);
}

export function extractResponsesOutputText(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const record = body as Record<string, unknown>;
  if (typeof record.output_text === 'string' && record.output_text.trim()) return record.output_text;
  const parts: string[] = [];
  if (!Array.isArray(record.output)) return '';
  for (const item of record.output) {
    if (!item || typeof item !== 'object') continue;
    const content = (item as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const value = block as Record<string, unknown>;
      if (value.type && value.type !== 'output_text') continue;
      if (typeof value.text === 'string') parts.push(value.text);
    }
  }
  return parts.join('\n');
}

async function requestLawFirmVisionResponses(
  visionModel: ResolvedModelConfig,
  dataUrl: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const preset = getLawFirmModelPreset(visionModel.provider);
  if (!preset) throw new Error('当前视觉模型不是律所模型预设');
  const effort = visionModel.reasoningEffort ?? preset.defaultReasoningEffort;
  const reasoningBody = effort === 'off'
    ? { chat_template_kwargs: { enable_thinking: false } }
    : { reasoning: { effort } };
  const response = await fetch(`${visionModel.baseUrl.replace(/\/$/, '')}/responses`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${visionModel.apiKey || 'local-no-key'}`
    },
    body: JSON.stringify({
      model: visionModel.model,
      max_output_tokens: preset.maxOutputTokens,
      ...reasoningBody,
      input: [
        { role: 'system', content: [{ type: 'input_text', text: systemPrompt }] },
        {
          role: 'user',
          content: [
            { type: 'input_image', image_url: dataUrl, detail: 'auto' },
            { type: 'input_text', text: userPrompt }
          ]
        }
      ],
      text: { format: { type: 'json_object' } }
    }),
    signal: AbortSignal.timeout(MODEL_TASK_TIMEOUT_MS)
  });
  const responseText = await response.text();
  let body: unknown = responseText;
  try { body = JSON.parse(responseText) as unknown; } catch { /* Preserve non-JSON error text. */ }
  if (!response.ok) {
    const detail = typeof body === 'string' ? body : JSON.stringify(body);
    throw new Error(`${visionModel.label} Responses 视觉请求失败（HTTP ${response.status}）：${detail.slice(0, 600)}`);
  }
  const raw = extractResponsesOutputText(body);
  if (!raw.trim()) throw new Error(`${visionModel.label} Responses 视觉请求没有返回可读取正文`);
  return raw;
}

async function parseImageWithDeepSeekVision(
  imageBuffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<{ text: string; visualNotes: string }> {
  const visionModel = resolveVisionModel();
  if (!visionModel.apiKey && !visionModel.isLocal) {
    throw new Error(`未配置${visionModel.label} API Key，请在设置的「模型与隐私」中配置`);
  }
  const actualModel = describeActualModel(visionModel);
  const base64 = imageBuffer.toString('base64');
  const dataUrl = `data:${mimeType};base64,${base64}`;
  const systemPrompt = '你是中国诉讼律师的证据材料视觉识别助手。请忠实完整地转写图片/微信聊天截图/扫描件中的全部中文文字、日期、金额、说话人备注，并单独标注印章、手写签字、捺印或模糊瑕疵情况。严禁编造看不清的文字，看不清请标注 [模糊]。如果没有实际收到图片，请明确回答“未收到图片”。只输出 JSON，不要输出分析过程或 Markdown。';
  const userPrompt = `请识别文件「${fileName}」，按 JSON 返回 {"text": "完整逐字转写内容", "visualNotes": "印章/签字/微信主体/清晰度视觉核验说明"}。`;
  let raw: string;
  if (isLawFirmModelProvider(visionModel.provider)) {
    raw = await requestLawFirmVisionResponses(visionModel, dataUrl, systemPrompt, userPrompt);
  } else {
    const client = createModelClient(visionModel);
    const completion = await client.chat.completions.create({
      ...getModelRequestDefaults(visionModel),
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: userPrompt },
            { type: 'image_url', image_url: { url: dataUrl } }
          ]
        }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1
    });
    raw = completion.choices[0]?.message?.content || '{}';
  }
  if (isInvalidVisionResponse(raw)) {
    throw new Error(`${actualModel} 未实际接收或识别图片，不能把该回应当作识别结果`);
  }
  let parsed: { text?: string; visualNotes?: string };
  try {
    parsed = JSON.parse(raw) as { text?: string; visualNotes?: string };
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(raw.slice(start, end + 1)) as { text?: string; visualNotes?: string };
      } catch {
        return { text: raw, visualNotes: `视觉识别完成｜实际通道：${actualModel}` };
      }
    } else {
      return { text: raw, visualNotes: `视觉识别完成｜实际通道：${actualModel}` };
    }
  }
  if (!parsed.text?.trim()) throw new Error('视觉模型没有返回图片转写正文');
  return {
    text: parsed.text,
    visualNotes: `${parsed.visualNotes || '视觉识别完成'}｜实际通道：${actualModel}`
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type PdfRendererKind = 'pdftoppm-env' | 'pdftoppm-bundled' | 'pdftoppm-path' | 'pymupdf' | 'sips' | 'none';

export interface PdfRendererStatus {
  ok: boolean;
  kind: PdfRendererKind;
  detail?: string;
}

let cachedPdfRenderer: { status: PdfRendererStatus; at: number } | null = null;

function isRegularFile(target: string | undefined | null): boolean {
  if (!target) return false;
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/** 在 PATH 中查找可执行文件（Windows 走 PATHEXT，Unix 直接看文件位）。 */
function executableOnPath(name: string): string | null {
  const dirs = String(process.env.PATH || '')
    .split(path.delimiter)
    .map((item) => item.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  const extensions = process.platform === 'win32'
    ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext);
      if (isRegularFile(candidate)) return candidate;
    }
  }
  return null;
}

/** 便携包/开发机可能自带的 poppler（runtime/poppler/bin 或 tools/poppler/bin）。 */
function bundledPdftoppmCandidates(): string[] {
  const exe = process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm';
  const roots = [
    path.resolve(__dirname, '../../..'), // apps/server/{src,dist} → 仓库根或便携包根
    path.resolve(__dirname, '../../../..')
  ];
  const candidates: string[] = [];
  for (const root of roots) {
    candidates.push(path.join(root, 'runtime', 'poppler', 'bin', exe));
    candidates.push(path.join(root, 'tools', 'poppler', 'bin', exe));
  }
  return candidates;
}

/**
 * 解析 pdftoppm：显式配置（PDFTOPPM_BIN）> 包内自带 > PATH。
 * 显式配置无效时直接报错，不静默改用其它渲染器——否则用户以为配置生效，实际走了别的路径。
 */
export function resolvePdftoppmBin(): { file: string; kind: 'pdftoppm-env' | 'pdftoppm-bundled' | 'pdftoppm-path' } | null {
  const configured = process.env.PDFTOPPM_BIN?.trim();
  if (configured) {
    if (!isRegularFile(configured)) {
      throw Object.assign(
        new Error(`PDFTOPPM_BIN 指向的 pdftoppm 不存在：${configured}。请修正该配置，或删除它以改用自动探测。`),
        { code: 'PDFTOPPM_INVALID' }
      );
    }
    return { file: configured, kind: 'pdftoppm-env' };
  }
  for (const candidate of bundledPdftoppmCandidates()) {
    if (isRegularFile(candidate)) return { file: candidate, kind: 'pdftoppm-bundled' };
  }
  const onPath = executableOnPath('pdftoppm');
  if (onPath) return { file: onPath, kind: 'pdftoppm-path' };
  return null;
}

/** 所选 Python 是否自带 PyMuPDF（1.27 起顶层模块名改为 pymupdf，旧版仍叫 fitz）。 */
async function pythonHasPymupdf(): Promise<boolean> {
  try {
    await execPythonAsync(['-c', 'import pymupdf'], { timeout: 8000 });
    return true;
  } catch {
    try {
      await execPythonAsync(['-c', 'import fitz'], { timeout: 8000 });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * 扫描 PDF 的能力自检：只报告「有没有可用渲染器」，不做真实渲染。
 * 结果缓存 10 分钟，避免 /api/health 反复拉起子进程。
 */
export async function getPdfRendererStatus(force = false): Promise<PdfRendererStatus> {
  if (!force && cachedPdfRenderer && Date.now() - cachedPdfRenderer.at < 10 * 60_000) {
    return cachedPdfRenderer.status;
  }
  let status: PdfRendererStatus;
  try {
    const bin = resolvePdftoppmBin();
    if (bin) {
      status = { ok: true, kind: bin.kind, detail: bin.file };
    } else if (await pythonHasPymupdf()) {
      status = { ok: true, kind: 'pymupdf', detail: '所选 Python 内置 PyMuPDF' };
    } else if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sips')) {
      status = { ok: true, kind: 'sips', detail: '/usr/bin/sips（仅能渲染首页）' };
    } else {
      status = {
        ok: false,
        kind: 'none',
        detail: '未找到 PDF 渲染器：请设置 PDFTOPPM_BIN 指向 pdftoppm.exe，或把 pdftoppm 加入 PATH，或为所选 Python 安装 pymupdf。'
      };
    }
  } catch (error) {
    status = { ok: false, kind: 'none', detail: error instanceof Error ? error.message : String(error) };
  }
  cachedPdfRenderer = { status, at: Date.now() };
  return status;
}

/** 测试用：清空渲染器探测缓存。 */
export function resetPdfRendererCache(): void {
  cachedPdfRenderer = null;
}

function runExecFile(bin: string, args: string[], timeout = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout }, (err) => (err ? reject(err) : resolve()));
  });
}

export async function renderPdfFirstPagesToPngs(
  pdfAbsPath: string,
  cacheDir: string,
  maxPages = 2
): Promise<Array<{ pageNumber: number; pngBuffer: Buffer }>> {
  const limit = Math.max(1, Math.floor(maxPages));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'litigation-pdf-png-'));
  try {
    const pdftoppm = resolvePdftoppmBin();
    if (pdftoppm) {
      try {
        const prefix = path.join(workDir, 'page');
        await runExecFile(pdftoppm.file, ['-png', '-r', '150', '-f', '1', '-l', String(limit), pdfAbsPath, prefix]);
        const pngs = fs
          .readdirSync(workDir)
          .filter((name) => /^page-\d+\.png$/i.test(name))
          .sort((a, b) => {
            const na = Number(a.match(/(\d+)/)?.[1] || 0);
            const nb = Number(b.match(/(\d+)/)?.[1] || 0);
            return na - nb;
          })
          .slice(0, limit);
        if (pngs.length > 0) {
          return pngs.map((name, idx) => ({
            pageNumber: Number(name.match(/(\d+)/)?.[1] || idx + 1),
            pngBuffer: fs.readFileSync(path.join(workDir, name))
          }));
        }
      } catch {
        // Fall through to Python PyMuPDF or macOS sips.
      }
    }

    try {
      // PyMuPDF 1.27 起顶层模块名改为 pymupdf，旧别名 fitz 已移除，两个都要试。
      const pyScript = [
        'import sys, os',
        'try:',
        '    import pymupdf as fitz',
        'except ImportError:',
        '    import fitz',
        'pdf_path, out_dir, limit = sys.argv[1], sys.argv[2], int(sys.argv[3])',
        'doc = fitz.open(pdf_path)',
        'for i in range(min(limit, len(doc))):',
        '    pix = doc[i].get_pixmap(dpi=150)',
        '    pix.save(os.path.join(out_dir, f"py-{i+1}.png"))'
      ].join('\n');
      await execPythonAsync(['-c', pyScript, pdfAbsPath, workDir, String(limit)], { timeout: 60_000 });
      const pyPngs = fs
        .readdirSync(workDir)
        .filter((name) => /^py-\d+\.png$/i.test(name))
        .sort((a, b) => Number(a.match(/(\d+)/)?.[1] || 0) - Number(b.match(/(\d+)/)?.[1] || 0))
        .slice(0, limit);
      if (pyPngs.length > 0) {
        return pyPngs.map((name, idx) => ({
          pageNumber: Number(name.match(/(\d+)/)?.[1] || idx + 1),
          pngBuffer: fs.readFileSync(path.join(workDir, name))
        }));
      }
    } catch {
      // Fall through to macOS sips.
    }

    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sips')) {
      // sips 对多页 PDF 只输出首页；按页拆成单页 PDF 后再调用系统 sips，
      // 使 macOS 未安装 poppler/PyMuPDF 时仍遵守 maxVisionPages（B1-2 macOS 门禁）。
      const rendered: Array<{ pageNumber: number; pngBuffer: Buffer }> = [];
      try {
        const sourcePdf = await PDFDocument.load(fs.readFileSync(pdfAbsPath), { ignoreEncryption: true });
        const total = Math.min(limit, sourcePdf.getPageCount());
        for (let index = 0; index < total; index += 1) {
          const single = await PDFDocument.create();
          const [copied] = await single.copyPages(sourcePdf, [index]);
          single.addPage(copied);
          const pagePdf = path.join(workDir, `sips-page-${index + 1}.pdf`);
          const sipsOut = path.join(workDir, `sips-${index + 1}.png`);
          fs.writeFileSync(pagePdf, await single.save());
          await runExecFile('/usr/bin/sips', ['-s', 'format', 'png', pagePdf, '--out', sipsOut]);
          if (fs.existsSync(sipsOut)) {
            rendered.push({ pageNumber: index + 1, pngBuffer: fs.readFileSync(sipsOut) });
          }
        }
      } catch {
        // 下方统一抛出可操作文案；不要伪报已渲染任何页。
      }
      if (rendered.length > 0) {
        return rendered;
      }
    }

    throw new Error(
      '无法将扫描 PDF 渲染为图片。请设置 PDFTOPPM_BIN 指向 pdftoppm.exe，'
      + '或把 pdftoppm 加入 PATH，或为所选 Python 安装 pymupdf。'
      + `（目录缓存：${cacheDir}）`
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export async function parseDocumentFile(params: {
  absPath: string;
  fileName: string;
  ext: string;
  mimeType: string;
  cacheDir: string;
  forceMineru?: boolean;
  /** C1 策略：本地预览/登记/重解析等场景使用；forceOcr 为旧调用兼容名。 */
  forceOcr?: boolean;
  /** @deprecated 旧字段名兼容；效果同 forceOcr。 */
  forcePaddleOcr?: boolean;
  /** 明确策略：是否允许调用外部 OCR；缺省沿用旧行为（skipVision 时禁止）。 */
  allowOcr?: boolean;
  /** 明确策略：是否允许调用第三方视觉模型；缺省沿用旧行为（skipVision 时禁止）。 */
  allowVision?: boolean;
  maxVisionPages?: number;
  preferRawText?: boolean;
  skipVision?: boolean;
  visionRecognizer?: (imageBuffer: Buffer, mimeType: string, fileName: string) => Promise<{ text: string; visualNotes: string }>;
  onProgress?: (msg: string) => void;
}): Promise<ParsedDocumentResult> {
  const { absPath, fileName, mimeType, cacheDir, maxVisionPages = 2, preferRawText = false, visionRecognizer, onProgress } = params;
  const forceMineru = params.forceMineru ?? params.forceOcr ?? params.forcePaddleOcr ?? false;
  const allowOcr = params.allowOcr ?? !(params.skipVision === true);
  const allowVision = params.allowVision ?? !(params.skipVision === true);
  if (forceMineru && !allowOcr) {
    throw new Error('当前文档用途不允许调用 OCR；如需识别扫描件，请使用显式 OCR 入口');
  }
  const ext = params.ext.toLowerCase();
  const buffer = fs.readFileSync(absPath);

  if (['.txt', '.md', '.csv', '.json'].includes(ext)) {
    const pages = splitPlainTextByLines(buffer.toString('utf-8'));
    return { pages, pageCount: pages.length, parseMethod: 'plain_text', visualNotes: '纯文本使用真实行号范围定位，不生成虚假页码' };
  }

  if (ext === '.docx' || ['.doc', '.wps', '.rtf'].includes(ext)) {
    let wordPath = absPath;
    let parseMethod: ParseMethod = 'native_docx';
    if (ext !== '.docx') {
      onProgress?.(`检测到 ${ext} 文件，正在通过本地 LibreOffice 转换为标准 .docx...`);
      const { outDir, expectedPath: cachedDocx } = getWordCacheTarget(cacheDir, 'converted', absPath, 'docx');
      wordPath = fs.existsSync(cachedDocx) ? cachedDocx : await convertViaLibreOffice(absPath, 'docx', outDir);
      parseMethod = 'libreoffice_docx';
    } else {
      onProgress?.('正在提取 Word 文本结构并建立固定版式页码...');
    }
    const res = await mammoth.extractRawText({ buffer: fs.readFileSync(wordPath) });
    const physicalPages = preferRawText ? null : await tryReadWordPhysicalPages(wordPath, cacheDir);
    if (physicalPages) {
      return {
        pages: physicalPages,
        pageCount: physicalPages.length,
        parseMethod,
        visualNotes: 'Word 已经本地 LibreOffice 固定版式转换，引用使用转换后 PDF 的真实物理页码',
        previewConvertedPath: ext === '.docx' ? undefined : wordPath
      };
    }
    const text = (res.value || '').trim();
    const pages = splitMarkdownIntoPages(text, Math.max(1, Math.ceil(text.length / 1800)), 'document_structure');
    return {
      pages,
      pageCount: pages.length,
      parseMethod,
      visualNotes: '未能建立固定版式页码；当前引用为文档结构位置，不是纸张页码',
      previewConvertedPath: ext === '.docx' ? undefined : wordPath
    };
  }

  if (ext === '.pdf') {
    onProgress?.('正在逐页检测 PDF 文字层...');
    let nativePages: DocumentPage[] = [];
    let avgChars = 0;
    try {
      const native = await extractNativePdfPages(buffer);
      nativePages = native.pages;
      avgChars = native.avgCharsPerPage;
    } catch {
      nativePages = [];
      avgChars = 0;
    }
    let totalPages = nativePages.length;
    if (totalPages === 0) {
      try {
        const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
        totalPages = pdfDoc.getPageCount();
      } catch {
        totalPages = 1;
      }
    }

    if ((!allowOcr && !allowVision && !forceMineru) || (params.skipVision && !forceMineru)) {
      const pages = nativePages.length
        ? nativePages
        : Array.from({ length: totalPages }, (_, index) => ({ pageNumber: index + 1, text: '', locatorType: 'physical_page' as const }));
      return {
        pages,
        pageCount: totalPages,
        parseMethod: 'native_pdf',
        parseStatus: 'ready',
        visualNotes: '仅本地预览，未调用视觉模型或 OCR'
      };
    }

    const isScanned = forceMineru || nativePages.length === 0 || avgChars < 45;
    if (!isScanned) {
      return {
        pages: nativePages,
        pageCount: nativePages.length,
        parseMethod: 'native_pdf',
        visualNotes: `电子版 PDF（共 ${nativePages.length} 页，使用真实物理页码）`
      };
    }

    let visionErrMessage = '';
    if (!forceMineru && allowVision) {
      let visionReady = Boolean(visionRecognizer);
      if (!visionReady && runtimeConfig.visionModel) {
        try {
          const vCfg = resolveVisionModel();
          visionReady = Boolean(vCfg.apiKey || vCfg.isLocal);
        } catch {
          visionReady = false;
        }
      }

      if (visionReady) {
        try {
          const pageLimit = Math.min(Math.max(1, totalPages), Math.max(1, maxVisionPages));
          onProgress?.(`检测到扫描版 PDF（共 ${totalPages} 页），正在用视觉模型快速识读前 ${pageLimit} 页以生成归档建议（无需强制整份 OCR）...`);
          const rendered = await renderPdfFirstPagesToPngs(absPath, cacheDir, pageLimit);
          const recognize = visionRecognizer || parseImageWithDeepSeekVision;
          const recognizedByPage = new Map<number, { text: string; visualNotes: string }>();
          for (const item of rendered) {
            onProgress?.(`视觉模型正在识读扫描 PDF 第 ${item.pageNumber}/${rendered.length} 页...`);
            notifyDocumentExternalCall('vision');
            const vRes = await recognize(item.pngBuffer, 'image/png', `${fileName}#P${item.pageNumber}`);
            recognizedByPage.set(item.pageNumber, vRes);
          }

          const pages: DocumentPage[] = [];
          for (let p = 1; p <= totalPages; p++) {
            const hit = recognizedByPage.get(p);
            if (hit) {
              pages.push({ pageNumber: p, text: hit.text, locatorType: 'physical_page' });
            } else {
              const nativeFallback = nativePages[p - 1]?.text?.trim();
              pages.push({
                pageNumber: p,
                text: nativeFallback || `[扫描件第 ${p} 页：默认仅由视觉模型识读前 ${rendered.length} 页以完成归档；如需全文 OCR，请用左栏「PDF转MD」]`,
                locatorType: 'physical_page'
              });
            }
          }

          const firstNote = recognizedByPage.get(1)?.visualNotes || '视觉模型已识读前两页';
          return {
            pages,
            pageCount: totalPages,
            parseMethod: 'deepseek_vision',
            parseStatus: 'ready',
            visualNotes:
              totalPages > rendered.length
                ? `视觉模型已自动识读前 ${rendered.length} 页（共 ${totalPages} 页，未强制整份 OCR）｜${firstNote}`
                : `视觉模型已自动识读全部 ${rendered.length} 页｜${firstNote}`
          };
        } catch (err) {
          visionErrMessage = err instanceof Error ? err.message : String(err);
        }
      }
    }

    if (allowOcr && getOcrGatewayApiKey() && runtimeConfig.allowCloudModels) {
      onProgress?.(`检测到扫描版 PDF（${totalPages || '?'} 页），提交至 PRO 4000 当前 OCR 逐页识别...`);
      notifyDocumentExternalCall('ocr');
      const mineruRes = await parsePdfWithMineru(buffer, fileName, onProgress);
      return {
        pages: mineruRes.pages,
        pageCount: mineruRes.pageCount,
        parseMethod: 'mineru_ocr',
        visualNotes: `PRO 4000 当前 OCR 逐页识别（共 ${mineruRes.pageCount} 页，${mineruRes.chunks.length} 个真实页面任务）`
      };
    }

    const fallbackPages = nativePages.length
      ? nativePages
      : [{ pageNumber: 1, text: '[扫描版 PDF：尚未配置可用的视觉模型或个人 Key]', locatorType: 'physical_page' as const }];
    return {
      pages: fallbackPages,
      pageCount: totalPages,
      parseMethod: 'native_pdf',
      parseStatus: 'failed',
      visualNotes: visionErrMessage
        ? `视觉识读前两页失败且未启用 OCR（${visionErrMessage}）。请检查模型配置或 Key 后重试`
        : '扫描件尚未完成识读；请先在设置顶部填写 API Key 后重新解析'
    };
  }

  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    if ((!allowOcr && !allowVision && !forceMineru) || (params.skipVision && !forceMineru)) {
      return {
        pages: [{ pageNumber: 1, text: '', locatorType: 'image' }],
        pageCount: 1,
        parseMethod: 'manual',
        parseStatus: 'ready',
        visualNotes: '仅本地预览，未调用视觉模型或 OCR'
      };
    }
    if (forceMineru && allowOcr && getOcrGatewayApiKey() && runtimeConfig.allowCloudModels && ['.png', '.jpg', '.jpeg'].includes(ext)) {
      onProgress?.('正在将图片封装为单页 PDF 并发送至 PRO 4000 当前 OCR...');
      notifyDocumentExternalCall('ocr');
      const pdfBuf = await wrapImageAsPdf(buffer, ext);
      const mineruRes = await parsePdfWithMineru(pdfBuf, `${path.basename(fileName, ext)}.pdf`, onProgress);
      return {
        pages: mineruRes.pages.map((p) => ({ ...p, locatorType: 'image' as const })),
        pageCount: 1,
        parseMethod: 'mineru_ocr',
        visualNotes: '图片已通过 PRO 4000 当前 OCR 完成识别'
      };
    }
    if (allowVision && runtimeConfig.visionModel) {
      const effectiveImageMime =
        mimeType && mimeType.startsWith('image/')
          ? mimeType
          : ext === '.png'
            ? 'image/png'
            : ext === '.webp'
              ? 'image/webp'
              : 'image/jpeg';
      try {
        onProgress?.('正在调用已配置的 DeepSeek／千问兼容视觉通道识别图片...');
        notifyDocumentExternalCall('vision');
        const vRes = await parseImageWithDeepSeekVision(buffer, effectiveImageMime, fileName);
        return {
          pages: [{ pageNumber: 1, text: vRes.text, locatorType: 'image' }],
          pageCount: 1,
          parseMethod: 'deepseek_vision',
          visualNotes: vRes.visualNotes
        };
      } catch (visionErr) {
        if (allowOcr && getOcrGatewayApiKey() && runtimeConfig.allowCloudModels && ['.png', '.jpg', '.jpeg'].includes(ext)) {
          onProgress?.('视觉接口回退，改用 PRO 4000 当前 OCR 解析图片...');
          notifyDocumentExternalCall('ocr');
          const pdfBuf = await wrapImageAsPdf(buffer, ext);
          const mineruRes = await parsePdfWithMineru(pdfBuf, `${path.basename(fileName, ext)}.pdf`, onProgress);
          return {
            pages: mineruRes.pages.map((p) => ({ ...p, locatorType: 'image' as const })),
            pageCount: 1,
            parseMethod: 'mineru_ocr',
            visualNotes: `视觉接口回退（${visionErr instanceof Error ? visionErr.message : 'err'}），已改用 PRO 4000 当前 OCR`
          };
        }
        throw visionErr;
      }
    }
  }

  return {
    pages: [{ pageNumber: 1, text: `[暂不支持直接提取正文的文件格式: ${ext || 'unknown'}，已安全保存原件]`, locatorType: 'document_structure' }],
    pageCount: 1,
    parseMethod: 'manual',
    parseStatus: 'failed',
    visualNotes: `未解析格式 (${ext})，已留存原件，不得视为已阅读`
  };
}

export async function ensureDocxPreviewFile(absPath: string, ext: string, cacheDir: string): Promise<string | null> {
  const lower = ext.toLowerCase();
  if (lower === '.docx') return absPath;
  if (!['.doc', '.wps', '.rtf'].includes(lower) || !runtimeConfig.libreOfficeBin) return null;
  const fd = fs.openSync(absPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let buffer: Buffer;
  try {
    if (!fs.fstatSync(fd).isFile()) return null;
    buffer = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const outDir = path.join(cacheDir, 'converted', hash);
  const base = path.basename(absPath, path.extname(absPath));
  const expectedPath = path.join(outDir, `${base}.docx`);
  if (fs.existsSync(expectedPath)) return expectedPath;
  fs.mkdirSync(outDir, { recursive: true });
  const sourceCopy = path.join(outDir, `${base}${lower}`);
  fs.writeFileSync(sourceCopy, buffer);
  try {
    return await convertViaLibreOffice(sourceCopy, 'docx', outDir);
  } catch {
    return null;
  }
}

export function getTempDir(): string {
  return os.tmpdir();
}
