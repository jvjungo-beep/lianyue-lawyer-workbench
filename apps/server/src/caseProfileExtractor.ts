import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, CaseProfile, PartyInfo } from '@litigation/shared';
import { getCaseRow, getDocumentPages, listDocuments } from './db.js';
import { updateCaseProfile } from './caseManager.js';
import { parseDocumentFile } from './docParser.js';
import { createModelClient, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';

const MAX_SOURCE_CHARS = 24_000;
const MAX_CHARS_PER_SOURCE = 5_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json', '.docx', '.doc', '.wps', '.rtf', '.pdf', '.png', '.jpg', '.jpeg', '.webp']);
const INFORMATIVE_FILE_PATTERN = /起诉状|答辩状|上诉状|合同|协议|传票|受理通知|应诉通知|判决书|裁定书|委托书|尽职调查|法律意见|章程|结算|催款|担保|借款|运输|租赁|买卖/i;

export interface CaseProfileExtraction {
  caseNumber?: string;
  court?: string;
  causeOfAction?: string;
  ourParties?: Array<string | { name?: string }>;
  opponentParties?: Array<string | { name?: string }>;
  thirdParties?: Array<string | { name?: string }>;
  confidence?: number;
  evidence?: Array<{ field?: string; source?: string; quote?: string }>;
}

export type ProfileFieldKey = 'caseNumber' | 'court' | 'causeOfAction' | 'ourParties' | 'opponentParties' | 'thirdParties';

interface SourceExcerpt {
  name: string;
  text: string;
  fromDisk: boolean;
}

export type CaseProfileClassifier = (params: {
  profile: CaseProfile;
  materials: string;
}) => Promise<CaseProfileExtraction>;

function cleanText(value: unknown, maxLength = 180): string {
  return typeof value === 'string'
    ? value.replace(/[\x00-\x1F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
    : '';
}

function cleanParties(value: unknown): PartyInfo[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const parties: PartyInfo[] = [];
  for (const item of value) {
    const name = cleanText(typeof item === 'string' ? item : (item as { name?: unknown })?.name, 80);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    parties.push({ name, aliases: [] });
    if (parties.length >= 12) break;
  }
  return parties;
}

export function mergeExtractedProfile(
  profile: CaseProfile,
  extraction: CaseProfileExtraction
): { patch: Partial<CaseProfile>; updatedFields: ProfileFieldKey[] } {
  const patch: Partial<CaseProfile> = {};
  const updatedFields: ProfileFieldKey[] = [];
  if ((extraction.confidence ?? 0.8) < 0.55) return { patch, updatedFields };

  const textRules: Array<{ key: 'caseNumber' | 'court' | 'causeOfAction'; current: string }> = [
    { key: 'caseNumber', current: profile.caseNumber },
    { key: 'court', current: profile.court },
    { key: 'causeOfAction', current: profile.causeOfAction }
  ];
  for (const { key, current } of textRules) {
    const value = cleanText(extraction[key]);
    if (!current.trim() && value) {
      patch[key] = value;
      updatedFields.push(key);
    }
  }

  const partyRules: Array<{ key: 'ourParties' | 'opponentParties' | 'thirdParties'; current: PartyInfo[] }> = [
    { key: 'ourParties', current: profile.ourParties },
    { key: 'opponentParties', current: profile.opponentParties },
    { key: 'thirdParties', current: profile.thirdParties }
  ];
  for (const { key, current } of partyRules) {
    const value = cleanParties(extraction[key]);
    if (current.length === 0 && value.length > 0) {
      patch[key] = value;
      updatedFields.push(key);
    }
  }
  return { patch, updatedFields };
}

function prioritizeDocuments(documents: CaseDocument[]): CaseDocument[] {
  return [...documents].sort((a, b) => {
    const aScore = INFORMATIVE_FILE_PATTERN.test(a.originalFileName) ? 1 : 0;
    const bScore = INFORMATIVE_FILE_PATTERN.test(b.originalFileName) ? 1 : 0;
    return bScore - aScore || a.originalFileName.localeCompare(b.originalFileName, 'zh-CN');
  });
}

function abbreviateSource(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_CHARS_PER_SOURCE) return normalized;
  const head = 3_500;
  return `${normalized.slice(0, head)}\n……（中间内容省略）……\n${normalized.slice(-(MAX_CHARS_PER_SOURCE - head))}`;
}

function collectDiskCandidates(rootPath: string): Array<{ name: string; absPath: string }> {
  const candidates: Array<{ name: string; absPath: string; informative: boolean }> = [];
  const walk = (directory: string, depth: number) => {
    if (depth > 5 || candidates.length >= 80) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      const absPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absPath, depth + 1);
      } else if (entry.isFile() && !['case_profile.json', '_案件摘要.md', '_案件元数据.json'].includes(entry.name) && SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        try {
          const stat = fs.statSync(absPath);
          if (stat.size > 0 && stat.size <= MAX_FILE_BYTES) {
            const name = path.relative(rootPath, absPath).split(path.sep).join('/');
            candidates.push({ name, absPath, informative: INFORMATIVE_FILE_PATTERN.test(name) });
          }
        } catch { /* Skip unreadable files. */ }
      }
      if (candidates.length >= 80) break;
    }
  };
  walk(rootPath, 0);
  return candidates
    .sort((a, b) => Number(b.informative) - Number(a.informative) || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 6)
    .map(({ name, absPath }) => ({ name, absPath }));
}

async function gatherSourceExcerpts(caseId: string, rootPath: string): Promise<SourceExcerpt[]> {
  const sources: SourceExcerpt[] = [];
  const seen = new Set<string>();
  let totalChars = 0;
  const pushSource = (source: SourceExcerpt): void => {
    if (!source.text || totalChars >= MAX_SOURCE_CHARS || sources.length >= 8) return;
    const clipped = source.text.slice(0, Math.min(MAX_CHARS_PER_SOURCE, MAX_SOURCE_CHARS - totalChars));
    if (!clipped.trim()) return;
    sources.push({ ...source, text: clipped });
    totalChars += clipped.length;
    seen.add(source.name.replace(/\\/g, '/'));
  };

  const readyDocuments = prioritizeDocuments(listDocuments(caseId).filter((doc) => doc.parseStatus === 'ready'));
  for (const doc of readyDocuments) {
    if (sources.length >= 6 || totalChars >= MAX_SOURCE_CHARS * 0.7) break;
    const text = abbreviateSource(getDocumentPages(doc.id).map((page) => page.text).join('\n'));
    pushSource({ name: doc.relPath.replace(/\\/g, '/'), text, fromDisk: false });
  }

  if (sources.length < 4 || totalChars < MAX_SOURCE_CHARS * 0.45) {
    for (const candidate of collectDiskCandidates(rootPath)) {
      if (sources.length >= 8 || totalChars >= MAX_SOURCE_CHARS) break;
      const normalizedName = candidate.name.replace(/\\/g, '/');
      if (seen.has(normalizedName)) continue;
      try {
        const parsed = await parseDocumentFile({
          absPath: candidate.absPath,
          fileName: path.basename(candidate.absPath),
          ext: path.extname(candidate.absPath).toLowerCase(),
          mimeType: '',
          cacheDir: path.join(rootPath, '.litigation_index', 'profile-extract')
        });
        if (parsed.parseStatus === 'failed') continue;
        const text = abbreviateSource(parsed.pages.map((page) => page.text).join('\n'));
        pushSource({ name: normalizedName, text, fromDisk: true });
      } catch { /* A single unreadable file does not block other materials. */ }
    }
  }
  return sources;
}

async function classifyCaseProfile(profile: CaseProfile, materials: string): Promise<CaseProfileExtraction> {
  const chatModel = resolveChatModel();
  const client = createModelClient(chatModel);
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(chatModel),
    messages: [
      {
        role: 'system',
        content: '你是律师工作台的案卷事实提取器。只能根据用户提供的案卷原文提取，不得检索、推测或用常识补全。没有明确依据的字段一律留空字符串或空数组。现有案件资料仅用于判断我方立场，不视为事实证明。非诉或常法项目没有案号、法院时必须留空。当事人身份无法确认时不得猜测。只输出合法 JSON，不要输出分析过程。'
      },
      {
        role: 'user',
        content: `【现有案件定位】\n案件名：${profile.caseName}\n业务类别：${profile.businessCategory || '未分类'}\n我方立场：${profile.ourPosition}\n审理阶段：${profile.stage}\n\n【案卷材料节选】\n${materials}\n\n请输出：{"caseNumber":"","court":"","causeOfAction":"","ourParties":[""],"opponentParties":[""],"thirdParties":[""],"confidence":0.0,"evidence":[{"field":"caseNumber","source":"对应材料相对路径","quote":"支持该字段的原文短句"}]}。案由只填写材料明确记载的合同类型、纠纷类型或专项服务类型，不要创造案号。`
      }
    ],
    response_format: { type: 'json_object' },
    temperature: 0.1
  });
  const raw = completion.choices[0]?.message?.content || '{}';
  try {
    return JSON.parse(raw) as CaseProfileExtraction;
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1)) as CaseProfileExtraction;
    throw new Error('模型未返回可解析的案件概况 JSON');
  }
}

const activeExtractions = new Map<string, Promise<unknown>>();

export async function extractCaseProfileFromMaterials(
  caseId: string,
  classifierOverride?: CaseProfileClassifier
): Promise<{
  profile: CaseProfile;
  updatedFields: ProfileFieldKey[];
  sourceDocumentCount: number;
  diskReadCount: number;
  sources: Array<{ field: string; source: string; quote: string }>;
  message: string;
}> {
  const existingTask = activeExtractions.get(caseId);
  if (existingTask) return existingTask as ReturnType<typeof extractCaseProfileFromMaterials>;
  const task = (async () => {
    const row = getCaseRow(caseId);
    if (!row) throw new Error('案件不存在');
    const sources = await gatherSourceExcerpts(caseId, row.rootPath);
    if (!sources.length) {
      return {
        profile: row.profile,
        updatedFields: [] as ProfileFieldKey[],
        sourceDocumentCount: 0,
        diskReadCount: 0,
        sources: [],
        message: '暂未找到可读取的案卷正文，请先上传材料或检查原文件'
      };
    }
    const materials = sources.map((source) => `【材料：${source.name}】\n${source.text}`).join('\n\n');
    const extraction = await (classifierOverride
      ? classifierOverride({ profile: row.profile, materials })
      : classifyCaseProfile(row.profile, materials));
    const { patch, updatedFields } = mergeExtractedProfile(row.profile, extraction);
    const updated = updatedFields.length ? updateCaseProfile(caseId, patch) : row.profile;
    if (!updated) throw new Error('案件概况保存失败');
    const supportingSources = (extraction.evidence || [])
      .filter((item) => item.field && updatedFields.includes(item.field as ProfileFieldKey))
      .map((item) => ({
        field: String(item.field),
        source: cleanText(item.source, 240),
        quote: cleanText(item.quote, 240)
      }))
      .filter((item) => item.source || item.quote)
      .slice(0, 12);
    return {
      profile: updated,
      updatedFields,
      sourceDocumentCount: sources.length,
      diskReadCount: sources.filter((source) => source.fromDisk).length,
      sources: supportingSources,
      message: updatedFields.length
        ? `已根据 ${sources.length} 份材料补充 ${updatedFields.length} 项概况`
        : '已读取案卷，但没有找到足以确认的新增概况字段'
    };
  })();
  activeExtractions.set(caseId, task);
  try {
    return await task;
  } finally {
    activeExtractions.delete(caseId);
  }
}
