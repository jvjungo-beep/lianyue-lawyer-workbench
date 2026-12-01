/**
 * 微信助理的「直接作答」通道：不锁定案件、不要求补充案号、不判冲突。
 * 用户问什么 → 从原话取检索词 → 跨案件检索已解析材料 → 交给对话模型直接回答。
 */
import {
  listCases,
  searchDocumentsGlobal,
  searchEvidenceGlobal,
  type GlobalEvidenceHit
} from '../db.js';
import { searchOnDisk, type DiskHit } from './diskSearch.js';
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';

export interface GlobalAnswerOptions {
  /** 注入模型回答（测试用）；不传则真实调用对话模型。 */
  answerWithModel?: (question: string, materials: string) => Promise<string>;
  /** 注入检索片段（测试用）；不传则检索本地台账。 */
  evidence?: GlobalEvidenceHit[];
  /** 注入磁盘命中（测试用）；不传则真实只读遍历案卷目录。 */
  diskHits?: DiskHit[];
}

/** 从用户原话中切出检索词（只用于查材料，不用于判定案件）。 */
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

function caseNameMap(): Map<string, string> {
  try {
    return new Map(listCases().map((c) => [c.id, c.name]));
  } catch {
    // 台账暂不可用时退回 caseId，不影响作答
    return new Map<string, string>();
  }
}

function formatEvidence(hits: GlobalEvidenceHit[]): string {
  if (!hits.length) return '（未检索到相关材料片段）';
  const caseNames = caseNameMap();
  return hits
    .slice(0, 12)
    .map((hit, index) => {
      const caseName = caseNames.get(hit.caseId) || hit.caseId;
      return `[${index + 1}] 案件：${caseName}\n文件：${hit.fileName}（${hit.folderPath}）第 ${hit.pageNumber} 页\n内容：${hit.snippet}`;
    })
    .join('\n\n');
}

/** 真实路径：台账正文片段 + 文件名线索 + 案卷目录磁盘原件（只读）。 */
async function collectMaterials(terms: string[], injectedDisk?: DiskHit[]): Promise<string> {
  const caseNames = caseNameMap();
  let pages: GlobalEvidenceHit[] = [];
  let docs: ReturnType<typeof searchDocumentsGlobal> = [];
  try {
    pages = searchEvidenceGlobal(terms, 200).slice(0, 10);
    docs = searchDocumentsGlobal(terms, 40).slice(0, 8);
  } catch {
    // 台账暂不可用时仍可用磁盘检索
  }
  const lines: string[] = [];
  for (const hit of pages) {
    const caseName = caseNames.get(hit.caseId) || hit.caseId;
    lines.push(
      `[${lines.length + 1}] 案件：${caseName}\n文件：${hit.fileName}（${hit.folderPath}）第 ${hit.pageNumber} 页\n内容：${hit.snippet}`
    );
  }
  const seen = new Set(pages.map((p) => p.docId));
  for (const doc of docs) {
    if (seen.has(doc.docId)) continue;
    seen.add(doc.docId);
    const caseName = caseNames.get(doc.caseId) || doc.caseId;
    lines.push(
      `[${lines.length + 1}] 案件：${caseName}\n文件：${doc.fileName}（${doc.folderPath}）\n状态：${
        doc.hasParsedPages ? '已有解析正文' : '尚未解析正文（扫描件或未 OCR）'
      }`
    );
  }
  let disk: DiskHit[] = [];
  if (injectedDisk) disk = injectedDisk;
  else {
    try {
      disk = await searchOnDisk(terms);
    } catch {
      // 案卷目录暂不可读时不阻断作答
    }
  }
  for (const hit of disk) {
    lines.push(
      `[${lines.length + 1}] 案件：${hit.caseName}\n文件：${hit.relPath}（案卷目录原件）\n内容：${hit.snippet}`
    );
  }
  return lines.length ? lines.join('\n\n') : '（未检索到相关材料片段）';
}

export async function answerGlobally(
  text: string,
  options: GlobalAnswerOptions
): Promise<string> {
  const terms = queryTerms(text);
  const materials = options.evidence
    ? formatEvidence(options.evidence)
    : await collectMaterials(terms, options.diskHits);

  if (options.answerWithModel) return options.answerWithModel(text, materials);

  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) throw new Error('未配置对话模型，无法作答');
  const client = createModelClient(model);
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(model),
    messages: [
      {
        role: 'system',
        content: `你是律师工作台的微信助理。下面是从案卷材料中检索到的片段（可能来自多个案件）。请直接回答用户的问题：
- 材料里有用户要的信息（例如身份证号）就原样给出，并在末尾用一行注明出处（案件名 / 文件名 / 页码）。
- 不要要求用户补充案号、不要说「多个案件冲突」、不要反问「请确认是哪个案件」；只根据片段回答。
- 片段里确实没有该信息时，简短说明「在已解析材料里没找到」，并提示可能是扫描件尚未 OCR，不要编造。
- 严禁编造身份证号、金额、日期等事实；不确定的地方直说不确定。
检索片段：
${materials}`
      },
      { role: 'user', content: text }
    ],
    temperature: 0
  });
  return completion.choices[0]?.message?.content?.trim() || '（模型没有返回回答）';
}
