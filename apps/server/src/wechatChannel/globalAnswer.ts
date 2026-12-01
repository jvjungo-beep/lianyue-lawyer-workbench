/**
 * 微信助理的「直接作答」通道：不锁定案件、不查材料数据库。
 * 用户问什么 → 从原话取检索词 → 直接遍历案卷文件夹找可能含有效信息的文件
 * → 把文件正文片段交给对话模型直接回答。
 */
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';
import { searchOnDiskDetailed, type DiskHit } from './diskSearch.js';

/** 仅供测试注入的内存证据，生产路径不使用。 */
export interface GlobalEvidenceHit {
  caseId: string;
  docId: string;
  fileName: string;
  folderPath: string;
  pageNumber: number;
  snippet: string;
  score: number;
}

export interface GlobalAnswerOptions {
  /** 注入模型回答（测试用）；不传则真实调用对话模型。 */
  answerWithModel?: (question: string, materials: string) => Promise<string>;
  /** 注入内存证据（测试用）；传入时不走文件系统。 */
  evidence?: GlobalEvidenceHit[];
  /** 注入磁盘命中（测试用）；不传则真实只读遍历案卷文件夹。 */
  diskHits?: DiskHit[];
}

/** 从用户原话中切出检索词（只用于定位目录与文件，不用于判定案件）。 */
export function queryTerms(text: string): string[] {
  const parts = text.split(
    /[^\u4e00-\u9fa5A-Za-z0-9]+|的|了|吗|呢|把|被|给|让|从|到|和|与|及|帮我|一下|请问|能不能|可以|是不是|有没有|是多少|多少|什么|哪些|怎么|如何|为什么|请|找一下|查一下|看一下|告诉我|现在|最近|今天|今日|案件|案号|情况|进展|事情|发生|里面|帮我找|帮我看/
  );
  const base = [
    ...new Set(
      parts
        .map((part) => part.trim())
        .filter((part) => part.length >= 2 && part.length <= 12)
    )
  ];
  // 长词补短前缀：用户说「身份证号」、材料里常只写「身份证」。
  const expanded = new Set<string>(base);
  for (const term of base) {
    if (term.length >= 3) expanded.add(term.slice(0, 2));
    if (term.length >= 4) expanded.add(term.slice(0, 3));
  }
  return [...expanded].sort((a, b) => b.length - a.length).slice(0, 10);
}

function formatEvidence(hits: GlobalEvidenceHit[]): string {
  if (!hits.length) return '（未检索到相关材料片段）';
  return hits
    .slice(0, 12)
    .map(
      (hit, index) =>
        `[${index + 1}] 案件：${hit.caseId}\n文件：${hit.fileName}（${hit.folderPath}）第 ${hit.pageNumber} 页\n内容：${hit.snippet}`
    )
    .join('\n\n');
}

interface MaterialCollection {
  materials: string;
  degraded?: string;
}

/** 生产路径只走文件系统：目录故障与真实零命中必须严格区分。 */
async function collectMaterials(terms: string[], injectedDisk?: DiskHit[]): Promise<MaterialCollection> {
  if (injectedDisk) return { materials: formatDisk(injectedDisk) };
  try {
    const result = await searchOnDiskDetailed(terms);
    return { materials: formatDisk(result.hits), ...(result.degraded ? { degraded: result.degraded } : {}) };
  } catch (error) {
    return { materials: '', degraded: error instanceof Error ? error.message : String(error) };
  }
}

function formatDisk(disk: DiskHit[]): string {
  const lines = disk.map(
    (hit, index) =>
      `[${index + 1}] 文件夹：${hit.caseName}\n文件：${hit.relPath}\n内容：${hit.snippet}`
  );
  return lines.length ? lines.join('\n\n') : '（未检索到相关材料片段）';
}

export interface GlobalAnswerResult {
  text: string;
  degraded: boolean;
  reason?: string;
}

export async function answerGloballyDetailed(
  text: string,
  options: GlobalAnswerOptions
): Promise<GlobalAnswerResult> {
  const terms = queryTerms(text);
  let materials: string;
  if (options.evidence) materials = formatEvidence(options.evidence);
  else {
    const collected = await collectMaterials(terms, options.diskHits);
    if (collected.degraded) {
      return {
        text: `案卷目录暂不可用（degraded），当前无法核实材料，不能据此断言没有相关材料。请恢复目录后重试。`,
        degraded: true,
        reason: collected.degraded
      };
    }
    materials = collected.materials;
  }

  if (options.answerWithModel) return { text: await options.answerWithModel(text, materials), degraded: false };

  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) throw new Error('未配置对话模型，无法作答');
  const client = createModelClient(model);
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(model),
    messages: [
      {
        role: 'system',
        content: `你是律师工作台的微信助理。下面是直接从案卷文件夹里的文件读出的片段（可能来自多个案件）。请直接回答用户的问题：
- 片段里有用户要的信息（例如身份证号）就原样给出，并在末尾用一行注明出处（文件夹 / 文件名）。
- 不要要求用户补充案号、不要说「多个案件冲突」、不要反问「请确认是哪个案件」；只根据片段回答。
- 片段里确实没有该信息时，简短说明「在这些文件里没找到」，不要编造身份证号、金额、日期等事实；不确定的地方直说不确定。
文件片段：
${materials}`
      },
      { role: 'user', content: text }
    ],
    temperature: 0
  });
  return { text: completion.choices[0]?.message?.content?.trim() || '（模型没有返回回答）', degraded: false };
}

export async function answerGlobally(
  text: string,
  options: GlobalAnswerOptions
): Promise<string> {
  return (await answerGloballyDetailed(text, options)).text;
}
