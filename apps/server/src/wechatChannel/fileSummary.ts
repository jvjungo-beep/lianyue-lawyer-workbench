/**
 * 微信下载文件的信息提取：本地解析正文 → 生成一段可直接 sendText 的纯文本摘要，
 * 用来绕开 iLink 没有媒体发送能力的限制（文件本身仍保留在本机并可在工作台打开）。
 *
 * 隐私：模型调用走 resolveChatModel()（自带 allowCloudModels 校验）；云端模型不可用
 * 或调用失败时降级为本地解析出的正文摘录，不把文件内容额外发往云端。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDocumentFile } from '../docParser.js';
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';

const MAX_SOURCE_CHARS = 6000;
const FALLBACK_LIMIT = 500;
const TIMEOUT_MS = 20_000;

export interface FileSummaryOptions {
  /** 测试注入：直接返回解析后的正文。 */
  extractText?: (absPath: string, fileName: string) => Promise<string>;
  /** 测试注入：替换模型摘要。 */
  summarizeWithModel?: (text: string) => Promise<string>;
}

function mimeForExt(ext: string): string {
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc') return 'application/msword';
  if (ext === '.txt' || ext === '.md') return 'text/plain';
  return 'application/octet-stream';
}

async function extractLocalText(absPath: string, fileName: string): Promise<string> {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.txt' || ext === '.md') return fs.readFileSync(absPath, 'utf8');
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-summary-'));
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
    return (parsed.pages || []).map((page) => page.text || '').join('\n').trim();
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

async function modelSummary(text: string): Promise<string> {
  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) throw new Error('未配置对话模型');
  const client = createModelClient(model);
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(model),
    messages: [
      {
        role: 'system',
        content: `你是律师工作台的文件信息提取器。请从下面的文件正文里提取关键信息，输出一段简洁的中文摘要（不超过 400 字），分行列出：文件类型或标题；编号类信息（发票号码、案号、合同编号等）；日期；当事人／购买方／销售方；金额与税额；其他关键事项。只写正文里真实存在的内容，不得编造；没有的项目直接省略。不要输出解释、前缀或 Markdown 标题，不要用代码块。`
      },
      { role: 'user', content: text.slice(0, MAX_SOURCE_CHARS) }
    ],
    temperature: 0
  });
  return (completion.choices[0]?.message?.content || '').trim();
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    work.then((value) => value),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))
  ]).catch(() => null);
}

/** 返回空字符串表示无法提取（调用方仍应正常回下载回执，不阻断流程。 */
export async function buildFileSummary(
  absPath: string,
  fileName: string,
  options: FileSummaryOptions = {}
): Promise<string> {
  let text = '';
  try {
    text =
      (await withTimeout(
        options.extractText ? options.extractText(absPath, fileName) : extractLocalText(absPath, fileName),
        TIMEOUT_MS
      )) || '';
  } catch {
    return '';
  }
  if (!text || !text.trim()) return '';
  text = text.replace(/[ \t]+/g, ' ').trim();

  let summary = '';
  try {
    summary =
      (await withTimeout(
        options.summarizeWithModel ? options.summarizeWithModel(text) : modelSummary(text),
        TIMEOUT_MS
      )) || '';
  } catch {
    // 隐私模式或模型不可用 → 降级为本地正文摘录
  }
  if (summary) return summary.slice(0, 600);

  const excerpt = text.slice(0, FALLBACK_LIMIT);
  return `文件内容摘录：\n${excerpt}${text.length > FALLBACK_LIMIT ? '…（内容过长已截断）' : ''}`;
}
