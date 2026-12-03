import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {
  CaseBusinessCategory,
  LocalScanCounts,
  LocalScanProgressEvent,
  LocalScanSummary,
  ScannedCaseItem
} from '@litigation/shared';
import { getCaseDismissalPaths, listCases } from './db.js';
import { casePathAliases } from './caseManager.js';
import { isUnarchivedFolderPath } from './config.js';
import { isPortableExcluded } from './casePortableMetadata.js';
import { isClosedCaseName } from './caseSummary.js';
import { isScanRootExcluded } from './excludedSyncRoots.js';

export { isClosedCaseName } from './caseSummary.js';
import {
  createModelClient,
  describeActualModel,
  getModelRequestDefaults,
  resolveChatModel,
  type ResolvedModelConfig
} from './modelProvider.js';

export const IGNORED_DIR_NAMES = new Set([
  '.git',
  '.svn',
  '.hg',
  '.DS_Store',
  'node_modules',
  '__MACOSX',
  '.litigation_index',
  '.dsh-runtime',
  '.intake_staging',
  'dist',
  'build',
  '$RECYCLE.BIN',
  'System Volume Information'
]);

// 仅全盘扫描（fullDisk）模式下额外硬跳过的系统/缓存目录；指定目录扫描不受影响，
// 避免把系统目录名与海量子目录送交 AI 或无谓遍历
export const FULL_DISK_EXTRA_IGNORED = new Set([
  'Library',
  'Applications',
  'System',
  'System32',
  'bin',
  'sbin',
  'usr',
  'lib',
  'lib64',
  'etc',
  'var',
  'tmp',
  'private',
  'opt',
  'dev',
  'cores',
  'net',
  'boot',
  'System Volume Information'
]);

const FULL_DISK_VOLUME_SKIP = new Set(['Recovery', 'vm']);

export const FULL_DISK_LABEL = '本机全盘（所有用户目录与外挂磁盘）';

const VALID_CATEGORIES = new Set<CaseBusinessCategory>([
  'civil',
  'criminal',
  'retainer',
  'non_litigation'
]);

const BATCH_SIZE = 18;
const DEFAULT_MAX_DEPTH = 5;
const DEFAULT_MAX_DIRS = 1200;
const MAX_SAMPLE_FILE_BYTES = 15 * 1024 * 1024;
const MAX_EXCERPT_CHARS = 1200;

export interface DirChildPreview {
  name: string;
  sampleItems: string[];
}

export interface DirSnapshot {
  absPath: string;
  relPath: string;
  name: string;
  parentRelPath: string;
  depth: number;
  directFiles: string[];
  directSubdirs: string[];
  nestedPreview: DirChildPreview[];
  approxFileCount: number;
  contentExcerpts?: string;
  inspectedContent?: boolean;
  /** 全盘模式下：隐藏目录（如 .symlinks）仅穿透展开，目录本身不上送 AI */
  passThrough?: boolean;
}

export type AiDirDecisionKind = 'case' | 'expand' | 'inspect' | 'ignore';

export interface AiDirDecision {
  relPath: string;
  decision: AiDirDecisionKind;
  category?: CaseBusinessCategory;
  caseName?: string;
  caseNumber?: string;
  court?: string;
  isIndependentSubproject?: boolean;
  parentProject?: string;
  confidence?: number;
  reason?: string;
  needsReview?: boolean;
  alsoExpandSubdirs?: boolean;
  expandSubdirNames?: string[];
}

export type AiDirClassifierFn = (params: {
  rootPath: string;
  snapshots: DirSnapshot[];
  allowInspect: boolean;
  signal?: AbortSignal;
}) => Promise<AiDirDecision[]>;

export interface ScanLocalCasesOptions {
  rootPath: string;
  maxDepth?: number;
  maxDirs?: number;
  signal?: AbortSignal;
  onProgress?: (event: LocalScanProgressEvent) => void;
  classifierOverride?: AiDirClassifierFn;
  modelLabelOverride?: string;
  /** 全盘模式：依次排查 /Users 下所有用户与 /Volumes 下所有外挂磁盘 */
  fullDisk?: boolean;
  /** 内部/测试注入：覆盖全盘起始根列表 */
  fullDiskRoots?: string[];
  /** 额外追加的扫描文件夹（如与不同律师协作的多个坚果云同步目录），先于全盘根扫描 */
  /** 额外追加的扫描文件夹（如与不同律师协作的多个坚果云同步目录），先于全盘根扫描 */
  extraRoots?: string[];
  /** 增量检查：只把这些目录本身作为首批候选，不重复盘点未变化的兄弟目录 */
  seedPaths?: string[];
}

function isTechnicalIgnoredDir(name: string): boolean {
  if (!name) return true;
  if (name.startsWith('.')) return true;
  if (IGNORED_DIR_NAMES.has(name)) return true;
  if (name.toLowerCase().endsWith('.app')) return true;
  return false;
}

function countFilesBounded(dirAbsPath: string, budget = 500, depth = 0): number {
  if (budget <= 0 || depth > 4) return 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirAbsPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    if (entry.isFile()) {
      count += 1;
      if (count >= budget) return budget;
    } else if (entry.isDirectory() && !isTechnicalIgnoredDir(entry.name)) {
      count += countFilesBounded(path.join(dirAbsPath, entry.name), budget - count, depth + 1);
      if (count >= budget) return budget;
    }
  }
  return count;
}

export function buildDirSnapshot(
  targetAbsPath: string,
  rootAbsPath: string,
  depth: number
): DirSnapshot | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(targetAbsPath, { withFileTypes: true });
  } catch {
    return null;
  }

  const directFiles: string[] = [];
  const directSubdirs: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    if (entry.isFile()) {
      if (directFiles.length < 15) directFiles.push(entry.name);
    } else if (entry.isDirectory()) {
      if (!isTechnicalIgnoredDir(entry.name) && directSubdirs.length < 25) {
        directSubdirs.push(entry.name);
      }
    }
  }

  const nestedPreview: DirChildPreview[] = [];
  for (const sub of directSubdirs.slice(0, 12)) {
    const subAbs = path.join(targetAbsPath, sub);
    try {
      const subEntries = fs.readdirSync(subAbs, { withFileTypes: true });
      const items = subEntries
        .filter((e) => !e.isSymbolicLink() && !e.name.startsWith('.') && !isTechnicalIgnoredDir(e.name))
        .slice(0, 5)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      nestedPreview.push({ name: sub, sampleItems: items });
    } catch {
      nestedPreview.push({ name: sub, sampleItems: [] });
    }
  }

  const relRaw = path.relative(rootAbsPath, targetAbsPath).split(path.sep).join('/');
  const relPath = relRaw || '.';
  const parentRaw = relPath === '.' ? '' : path.posix.dirname(relPath);
  const parentRelPath = parentRaw === '.' ? '' : parentRaw;

  return {
    absPath: targetAbsPath,
    relPath,
    name: path.basename(targetAbsPath),
    parentRelPath,
    depth,
    directFiles,
    directSubdirs,
    nestedPreview,
    approxFileCount: countFilesBounded(targetAbsPath, 500)
  };
}

export interface ChildCollectMode {
  fullDisk?: boolean;
  /** 跨根共享的 realpath 去重集合，防软链/穿透循环 */
  realVisited?: Set<string>;
}

export function collectChildSnapshots(
  parentAbsPath: string,
  rootAbsPath: string,
  childDepth: number,
  onlyNames?: string[],
  mode?: ChildCollectMode
): DirSnapshot[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(parentAbsPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const allowSet = onlyNames && onlyNames.length > 0 ? new Set(onlyNames) : null;
  const fullDisk = Boolean(mode?.fullDisk);
  const realVisited = mode?.realVisited;
  const snapshots: DirSnapshot[] = [];
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  for (const entry of sorted) {
    if (!entry.isDirectory() && !(fullDisk && entry.isSymbolicLink())) continue;

    if (entry.name.startsWith('.') || entry.isSymbolicLink()) {
      // 全盘模式：隐藏目录与软链解析后继续穿透（如坚果云 .symlinks），但目录本身不上送 AI
      if (!fullDisk) continue;
      if (FULL_DISK_EXTRA_IGNORED.has(entry.name)) continue;
      if (allowSet && !allowSet.has(entry.name)) continue;
      let real: string;
      try {
        real = fs.realpathSync(path.join(parentAbsPath, entry.name));
      } catch {
        continue;
      }
      let st: fs.Stats;
      try {
        st = fs.statSync(real);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      const realBase = path.basename(real);
      if (IGNORED_DIR_NAMES.has(realBase) || realBase.toLowerCase().endsWith('.app')) continue;
      if (realVisited) {
        if (realVisited.has(real)) continue;
        realVisited.add(real);
      }
      const snap = buildDirSnapshot(real, rootAbsPath, childDepth);
      if (snap) {
        snap.name = entry.name;
        snap.relPath = path.relative(rootAbsPath, path.join(parentAbsPath, entry.name)).split(path.sep).join('/') || snap.relPath;
        if (entry.name.startsWith('.')) snap.passThrough = true;
        snapshots.push(snap);
      }
      continue;
    }

    if (isTechnicalIgnoredDir(entry.name)) continue;
    if (fullDisk && FULL_DISK_EXTRA_IGNORED.has(entry.name)) continue;
    if (allowSet && !allowSet.has(entry.name)) continue;
    const snap = buildDirSnapshot(path.join(parentAbsPath, entry.name), rootAbsPath, childDepth);
    if (snap) snapshots.push(snap);
  }
  return snapshots;
}

async function extractReadableSample(fileAbsPath: string): Promise<string> {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(fileAbsPath);
  } catch {
    return '';
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0 || stat.size > MAX_SAMPLE_FILE_BYTES) {
    return '';
  }

  const ext = path.extname(fileAbsPath).toLowerCase();
  try {
    if (ext === '.txt' || ext === '.md' || ext === '.csv' || ext === '.json') {
      return fs.readFileSync(fileAbsPath, 'utf-8').replace(/\s+/g, ' ').trim().slice(0, 700);
    }
    if (ext === '.docx') {
      const result = await mammoth.extractRawText({ path: fileAbsPath });
      return result.value.replace(/\s+/g, ' ').trim().slice(0, 700);
    }
    if (ext === '.pdf') {
      const buf = fs.readFileSync(fileAbsPath);
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(buf),
        useSystemFonts: true,
        disableFontFace: true
      });
      const pdf = await loadingTask.promise;
      const chunks: string[] = [];
      const limit = Math.min(2, pdf.numPages);
      for (let p = 1; p <= limit; p++) {
        const page = await pdf.getPage(p);
        const content = await page.getTextContent();
        const text = content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (text) chunks.push(text);
      }
      await pdf.destroy().catch(() => {});
      return chunks.join(' ').trim().slice(0, 700);
    }
  } catch {
    return '';
  }
  return '';
}

export async function sampleDirectoryExcerpts(dirAbsPath: string): Promise<string> {
  const candidates: Array<{ rel: string; abs: string }> = [];
  const sampleExts = new Set(['.txt', '.md', '.docx', '.pdf', '.csv', '.json']);

  const collectFrom = (dir: string, prefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      if (entry.isFile() && sampleExts.has(path.extname(entry.name).toLowerCase())) {
        candidates.push({
          rel: prefix ? `${prefix}/${entry.name}` : entry.name,
          abs: path.join(dir, entry.name)
        });
      }
    }
  };

  collectFrom(dirAbsPath, '');
  if (candidates.length < 2) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dirAbsPath, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (candidates.length >= 6) break;
      if (entry.isSymbolicLink() || !entry.isDirectory() || isTechnicalIgnoredDir(entry.name)) continue;
      collectFrom(path.join(dirAbsPath, entry.name), entry.name);
    }
  }

  const excerpts: string[] = [];
  let totalChars = 0;
  for (const item of candidates) {
    if (excerpts.length >= 2 || totalChars >= MAX_EXCERPT_CHARS) break;
    const text = await extractReadableSample(item.abs);
    if (!text) continue;
    const remain = MAX_EXCERPT_CHARS - totalChars;
    const snippet = text.slice(0, remain);
    excerpts.push(`[文件 ${item.rel}] ${snippet}`);
    totalChars += snippet.length;
  }

  return excerpts.join('\n');
}

function cleanJson(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return (fenced ? fenced[1] : withoutThink).trim();
}

function buildClassifierSystemPrompt(allowInspect: boolean): string {
  const inspectDesc = allowInspect
    ? '- "inspect": 仅凭目录名与文件名无法判断是否为独立案件或无法区分四大业务类型时，可请求系统抽样读取该目录下最多 2 份文本/PDF/Word 的前几百字后再次判断。'
    : '- 本轮为最终判定，禁止输出 "inspect"，必须明确给出 "case"、"expand" 或 "ignore"。';

  return `你是一位精通中国律所案件归档、组织结构与四大业务条线管理的高级合伙人兼档案盘点专家。
你的任务：根据输入的本地目录快照（相对路径、层级、直属文件、子目录及子目录内容预览、以及可能包含的文档摘录），纯靠专业理解逐个判断每个目录的性质。

【核心业务背景：用户本地盘结构多样】
1. 有的顶层文件夹按客户、年份、主办律师、业务类型或系列项目分组（如"2025年项目""某集团客户"），必须下钻展开（"expand"）才能看到里面的独立案件；
2. 同一个客户文件夹或总项目文件夹下，可能同时挂着多个【独立子项目】（例如：常年法律顾问 + 单起民事诉讼 + 刑事控告 + 投融资专项非诉）。这些独立的子项目必须各自识别为独立案件并标注 parentProject 与 isIndependentSubproject=true；
3. 与之相对，单个案件目录内部的材料归档子目录（例如：01_基础信息、起诉状、证据材料、一审/二审、庭审笔录、扫描件、来往函件等）属于同一案件的组成部分，【绝不能拆分成多个案件】，应把外层案件目录整体判为 "case"；
4. 若某目录本身是一个主项目/常顾主目录，但下面除了自身材料外还夹杂着若干独立子项目目录，可判为 "case" 并设置 alsoExpandSubdirs=true，且在 expandSubdirNames 中只列出可能是独立子项目的子目录名。

【四大业务分类枚举（category 字段严格限定为以下 4 选 1）】
- "civil"（民事案件）：民商事诉讼、仲裁、强制执行、劳动仲裁、家事继承、建工/买卖/借款合同、知识产权民事、公司股权纠纷、破产债权申报等诉讼或仲裁案件。
- "criminal"（刑事案件）：刑事辩护、刑事控告、取保候审、批捕/审查起诉、刑事申诉、涉及具体罪名（诈骗、职务侵占、非吸、走私、帮信等）的刑事案件。
- "retainer"（常年顾问案件）：常年法律顾问、年度/月度法顾服务、常年客户日常咨询与合同审核归档总包；合同审查/审核/审阅/修订/修改本身不是独立案件，应归入其上级常年顾问或项目容器；只有目录整体就是常年顾问总包时才判 "case" 并归入本类。
- "non_litigation"（专项非诉讼法律服务案件）：尽职调查、投融资、并购重组、股权激励、常顾之外的单项合规专项、IPO/发债、破产管理人/清算专项、单项法律意见书等非诉讼专项；**不含任何合同审查/审核/审阅/修订事项**。

【合同审查不单独成案硬性规则（优先于其他分类描述）】
1. 合同审查、合同审核、合同审阅、合同修订/修改、协议审查/审核/审阅事项一律不是独立案件，不得判为 "case"；单份合同、批量合同、框架协议、合同修改意见、名称带"专项"的合同审查项目同样适用。
2. 它们通常是常年法律顾问的日常服务，或某个项目/诉讼案件下的子项：应由上级常年顾问/项目容器整体作为 "case"，合同审查子目录返回 "ignore" 或由外层 "expand" 覆盖。
3. 只有目录整体就是常年法律顾问总包/项目容器（例如"XX公司常年法律顾问项目"）时，才按容器整体判 "case" 并归入 "retainer"；不要因为容器内包含合同审查就拆出独立案件。
4. 只有材料明确显示合同争议已进入诉讼、仲裁或执行程序时，才按争议程序归入 "civil"；合同纠纷案件本身不受本规则影响。
5. "non_litigation" 仅用于真正的专项非诉项目：尽职调查、投融资、并购重组、股权激励、IPO/发债、破产管理人/清算、单项法律意见书、合规专项等。

【decision 枚举】
- "case": 该目录本身就是一个独立案件 / 独立法律服务项目。
- "expand": 该目录是分组/客户/年份/业务线容器，或里面包含多个独立案件/子项目，需要进入其下一层子目录继续排查。
${inspectDesc}
- "ignore": 非法律业务目录（软件安装包、系统备份、空白目录、纯模板库、行政杂项、临时目录或误入的内部附件子目录）。

【扫描根目录（relPath 为 "." 的快照）】
- relPath 为 "." 表示用户本次【明确选定】的扫描根目录本身，必须单独判断，不能跳过：
  - 它本身是独立案件（直接放着诉状/合同/仲裁材料，或内部就是 01_基础信息、证据材料等案件归档子目录）→ 判 "case"；
  - 它是客户/年份/业务线/多案件容器 → 判 "expand"；
  - 空白目录或纯工具目录 → 判 "ignore"。

【输出严格 JSON】
只输出合法 JSON 对象，格式如下：
{
  "decisions": [
    {
      "relPath": "原样复制输入中的 relPath",
      "decision": "case" | "expand" | ${allowInspect ? '"inspect" | ' : ''}"ignore",
      "category": "civil" | "criminal" | "retainer" | "non_litigation",
      "caseName": "仅 decision=case 时填写规范案件名称",
      "caseNumber": "如从目录名或摘要可见案号可填写，否则留空字符串",
      "court": "如可见审理/办案机关可填写，否则留空字符串",
      "isIndependentSubproject": true或false,
      "parentProject": "若嵌套在客户/总项目/年份分组下则填上级路径名称，否则留空字符串",
      "confidence": 0.0到1.0之间的小数,
      "reason": "15-45字中文简明说明判断依据",
      "needsReview": false,
      "alsoExpandSubdirs": false,
      "expandSubdirNames": []
    }
  ]
}`;
}

async function runDefaultAiBatch(params: {
  modelConfig: ResolvedModelConfig;
  rootPath: string;
  snapshots: DirSnapshot[];
  allowInspect: boolean;
  signal?: AbortSignal;
}): Promise<AiDirDecision[]> {
  if (!params.modelConfig.apiKey && !params.modelConfig.isLocal) {
    throw new Error(`未配置 ${params.modelConfig.label} API Key，请先点击右上角「设置」填写模型密钥后再执行 AI 扫描`);
  }

  const client = createModelClient(params.modelConfig);
  const payload = {
    scanRootPath: params.rootPath,
    allowInspect: params.allowInspect,
    directories: params.snapshots.map((s) => ({
      relPath: s.relPath,
      name: s.name,
      parentRelPath: s.parentRelPath,
      depth: s.depth,
      approxFileCount: s.approxFileCount,
      directFiles: s.directFiles,
      directSubdirs: s.directSubdirs,
      nestedPreview: s.nestedPreview,
      ...(s.contentExcerpts ? { contentExcerpts: s.contentExcerpts } : {})
    }))
  };

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (params.signal?.aborted) {
      throw new DOMException('扫描已取消', 'AbortError');
    }
    try {
      const response = await client.chat.completions.create(
        {
          ...getModelRequestDefaults(params.modelConfig),
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: buildClassifierSystemPrompt(params.allowInspect) },
            { role: 'user', content: JSON.stringify(payload) }
          ]
        },
        { signal: params.signal }
      );
      const raw = response.choices[0]?.message?.content || '';
      const parsed = JSON.parse(cleanJson(raw)) as { decisions?: AiDirDecision[] };
      if (!Array.isArray(parsed.decisions)) {
        throw new Error('模型返回 JSON 缺少 decisions 数组');
      }
      return parsed.decisions;
    } catch (err) {
      if (params.signal?.aborted) {
        throw new DOMException('扫描已取消', 'AbortError');
      }
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
  }
  throw new Error(`AI 目录分析失败：${lastError?.message || '未知错误'}`);
}

function validateBatchDecisionCoverage(
  batch: DirSnapshot[],
  decisions: AiDirDecision[],
  allowInspect: boolean
): Map<string, AiDirDecision> {
  const expected = new Set(batch.map(item => item.relPath));
  const seen = new Set<string>();
  const duplicate: string[] = [];
  const unknown: string[] = [];
  const byRel = new Map<string, AiDirDecision>();
  for (const decision of decisions) {
    const relPath = typeof decision?.relPath === 'string' ? decision.relPath : '';
    if (!expected.has(relPath)) unknown.push(relPath || '（空 relPath）');
    if (seen.has(relPath)) duplicate.push(relPath || '（空 relPath）');
    seen.add(relPath);
    if (!decision || !['case', 'expand', 'inspect', 'ignore'].includes(decision.decision) ||
        (!allowInspect && decision.decision === 'inspect')) {
      throw new Error(`模型返回了无效的目录判定（${relPath || '未知目录'}），本批结果已拒绝`);
    }
    byRel.set(relPath, decision);
  }
  const missing = [...expected].filter(relPath => !seen.has(relPath));
  if (decisions.length !== batch.length || missing.length || duplicate.length || unknown.length) {
    throw new Error(`模型扫描响应必须完整唯一覆盖本批 relPath：缺失[${missing.join('、')}]，重复[${duplicate.join('、')}]，额外[${unknown.join('、')}]`);
  }
  return byRel;
}

function normalizeCategory(cat: unknown): CaseBusinessCategory {
  if (typeof cat === 'string' && VALID_CATEGORIES.has(cat as CaseBusinessCategory)) {
    return cat as CaseBusinessCategory;
  }
  return 'civil';
}

/**
 * 律师业务分类硬规则：合同审查/合同审核/合同审阅/协议审查属于日常法律顾问服务，
 * 即使模型误判为专项非诉，也必须归入常年顾问，不得计入非诉专项。
 */
const CONTRACT_REVIEW_TEXT_PATTERN =
  /(?:合同|协议)[^，,。；;、\s]{0,8}(?:审查|审核|审阅|修订|修改)|(?:审查|审核|审阅|修订)[^，,。；;、\s]{0,8}(?:合同|协议)|修改(?:合同|协议)|审合同/;

export function isContractReviewMatter(texts: readonly string[]): boolean {
  return CONTRACT_REVIEW_TEXT_PATTERN.test(texts.filter(Boolean).join('\n'));
}

export function applyBusinessCategoryRules(
  category: CaseBusinessCategory,
  texts: readonly string[]
): CaseBusinessCategory {
  if (category === 'non_litigation' && isContractReviewMatter(texts)) return 'retainer';
  return category;
}

/**
 * 合同审查/修改事项不得作为独立案件：
 * - 已进入诉讼/仲裁/执行的合同纠纷仍按案件处理；
 * - 目录整体是常年法律顾问/顾问项目容器时保留（它才是应跟进的案件）；
 * - 其余"XX合同审查/审核/审阅/修订/修改"目录一律不作为独立案件登记。
 */
const CONTRACT_DISPUTE_PATTERN =
  /(诉讼|仲裁|纠纷|执行|起诉|应诉|判决|裁定|调解|案号|民初|民终|执保|执恢|刑初|行初)/;
const BROAD_RETAINER_CONTAINER_PATTERN =
  /(常年法律顾问|常年顾问|法律顾问服务|常法服务|常顾事务|年度常顾|常顾服务|常顾项目|顾问项目)/;

export function isStandaloneContractReviewMatter(texts: readonly string[]): boolean {
  const text = texts.filter(Boolean).join('\n');
  if (!isContractReviewMatter([text])) return false;
  if (CONTRACT_DISPUTE_PATTERN.test(text)) return false;
  if (BROAD_RETAINER_CONTAINER_PATTERN.test(text)) return false;
  return true;
}

function buildCounts(cases: ScannedCaseItem[]): LocalScanCounts {
  const counts: LocalScanCounts = {
    total: cases.length,
    civil: 0,
    criminal: 0,
    retainer: 0,
    non_litigation: 0
  };
  for (const c of cases) {
    counts[c.category] += 1;
  }
  return counts;
}

function toScannedCaseItem(
  snap: DirSnapshot,
  decision: AiDirDecision,
  registeredByPath: Map<string, string>
): ScannedCaseItem {
  const normalizedAbs = path.resolve(snap.absPath);
  const sampleFiles = [...snap.directFiles];
  if (sampleFiles.length < 4) {
    for (const np of snap.nestedPreview) {
      for (const item of np.sampleItems) {
        if (sampleFiles.length >= 6) break;
        sampleFiles.push(`${np.name}/${item}`);
      }
    }
  }
  const caseName = (decision.caseName || '').trim() || snap.name;
  const rawCategory = normalizeCategory(decision.category);
  const category = applyBusinessCategoryRules(rawCategory, [caseName, snap.name]);
  const baseReason = (decision.reason || '').trim() || 'AI 基于目录结构与文档特征识别';
  const reason = category === rawCategory
    ? baseReason
    : `${baseReason}（归类规则：合同审查不计入非诉专项，已归入常年顾问）`;
  const parentProject =
    (decision.parentProject || '').trim() || (snap.depth >= 2 && snap.parentRelPath ? snap.parentRelPath : '');
  const isIndependentSubproject =
    typeof decision.isIndependentSubproject === 'boolean'
      ? decision.isIndependentSubproject
      : snap.depth >= 2 && Boolean(parentProject);

  return {
    id: `scan_${crypto.createHash('sha1').update(normalizedAbs).digest('hex').slice(0, 12)}`,
    absPath: normalizedAbs,
    // 根目录候选的相对路径是 "."，展示时换成文件夹名，避免列表里出现孤立的小圆点
    relPath: snap.relPath === '.' ? snap.name : snap.relPath,
    caseName,
    category,
    parentProject: parentProject || undefined,
    isIndependentSubproject,
    caseNumber: (decision.caseNumber || '').trim() || undefined,
    court: (decision.court || '').trim() || undefined,
    confidence: typeof decision.confidence === 'number' ? Math.max(0, Math.min(1, decision.confidence)) : 0.85,
    reason,
    fileCount: snap.approxFileCount,
    subdirCount: snap.directSubdirs.length,
    sampleFiles: sampleFiles.slice(0, 6),
    inspectedContent: Boolean(snap.inspectedContent),
    needsReview: Boolean(decision.needsReview || (decision.confidence !== undefined && decision.confidence < 0.72)),
    alreadyRegisteredCaseId: casePathAliases(normalizedAbs).map(alias => registeredByPath.get(alias)).find(Boolean) || null,
    closed: isClosedCaseName(snap.relPath) || isClosedCaseName(snap.absPath)
  };
}

function collectFullDiskRoots(): string[] {
  const roots = new Set<string>();
  const pushChildren = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (FULL_DISK_EXTRA_IGNORED.has(entry.name)) continue;
      if (dir === '/Volumes' && (FULL_DISK_VOLUME_SKIP.has(entry.name) || entry.name.startsWith('Macintosh HD'))) {
        continue;
      }
      roots.add(path.join(dir, entry.name));
    }
  };
  pushChildren('/Users');
  pushChildren('/Volumes');
  if (roots.size === 0) roots.add(os.homedir());
  return [...roots];
}

export async function scanLocalCasesWithAi(options: ScanLocalCasesOptions): Promise<LocalScanSummary> {
  const startedAt = Date.now();
  const fullDisk = Boolean(options.fullDisk);
  const normalizedRoot = path.resolve(options.rootPath || os.homedir());
  if (!fullDisk && (!fs.existsSync(normalizedRoot) || !fs.statSync(normalizedRoot).isDirectory())) {
    throw new Error(`扫描路径不存在或不是文件夹：${options.rootPath}`);
  }

  const maxDepth = fullDisk ? 8 : Math.max(1, Math.min(8, options.maxDepth ?? DEFAULT_MAX_DEPTH));
  const maxDirs = fullDisk
    ? Math.max(100, Math.min(3000, options.maxDirs ?? 3000))
    : Math.max(20, Math.min(3000, options.maxDirs ?? DEFAULT_MAX_DIRS));

  let modelConfig: ResolvedModelConfig | null = null;
  let modelLabel = options.modelLabelOverride || '自定义分类器';
  if (!options.classifierOverride) {
    modelConfig = resolveChatModel();
    modelLabel = describeActualModel(modelConfig);
    if (!modelConfig.apiKey && !modelConfig.isLocal) {
      throw new Error(`未配置 ${modelConfig.label} API Key，请先点击右上角「设置」填写模型密钥后再执行 AI 扫描`);
    }
  }

  const runClassifier: AiDirClassifierFn = options.classifierOverride
    ? options.classifierOverride
    : (params) =>
        runDefaultAiBatch({
          modelConfig: modelConfig!,
          rootPath: params.rootPath,
          snapshots: params.snapshots,
          allowInspect: params.allowInspect,
          signal: params.signal
        });

  const emit = (ev: LocalScanProgressEvent) => {
    options.onProgress?.(ev);
  };

  // 人工确认「这不是案件」的排除清单：扫描时既不送 AI、也不出现在结果中。
  // 同时登记 realpath 形式，兼容 macOS /var ↔ /private/var 等软链路径。
  const dismissedPaths = new Set<string>();
  for (const storedPath of getCaseDismissalPaths()) {
    dismissedPaths.add(storedPath);
    try { dismissedPaths.add(fs.realpathSync(storedPath)); } catch { /* 目录可能已不存在 */ }
  }
  const isDismissedPath = (absPath: string): boolean => {
    const resolved = path.resolve(absPath);
    if (dismissedPaths.has(resolved) || isScanRootExcluded(resolved)) return true;
    try {
      const real = fs.realpathSync(resolved);
      return dismissedPaths.has(real) || (real !== resolved && isScanRootExcluded(real));
    } catch { return false; }
  };

  const registeredByPath = new Map<string, string>();
  try {
    for (const c of listCases()) {
      for (const alias of casePathAliases(c.rootPath)) registeredByPath.set(alias, c.id);
    }
  } catch {
    // Allow isolated scanner invocations before DB initialization if needed.
  }

  const roots: string[] = [];
  const seenRoots = new Set<string>();
  const pushRoot = (candidate: string) => {
    let real = candidate;
    try {
      real = fs.realpathSync(candidate);
    } catch {
      return; // 不存在或不可访问的追加目录直接忽略
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(real);
    } catch {
      return;
    }
    if (!st.isDirectory() || seenRoots.has(real) || isScanRootExcluded(candidate) || isScanRootExcluded(real)) return;
    seenRoots.add(real);
    roots.push(real);
  };
  let extraPushed = 0;
  for (const extra of options.extraRoots || []) {
    if (typeof extra === 'string' && extra.trim()) {
      const before = roots.length;
      pushRoot(extra.trim());
      if (roots.length > before) extraPushed += 1;
    }
  }
  if (fullDisk) {
    const diskRoots =
      options.fullDiskRoots && options.fullDiskRoots.length > 0
        ? options.fullDiskRoots
        : collectFullDiskRoots();
    for (const r of diskRoots) pushRoot(r);
  } else {
    pushRoot(normalizedRoot);
  }

  emit({
    type: 'status',
    message: fullDisk
      ? `全盘模式：将依次排查 ${roots.length} 个起始位置（所有用户目录与外挂磁盘${extraPushed > 0 ? `，含 ${extraPushed} 个追加文件夹` : ''}），系统目录自动跳过、隐藏同步目录仅穿透不上送（模型：${modelLabel}）...`
      : `正在准备目录结构快照（模型：${modelLabel}）...`,
    modelLabel,
    depth: 0,
    inspectedDirs: 0
  });

  const casesMap = new Map<string, ScannedCaseItem>();
  const expandedContainers: DirSnapshot[] = [];
  const visitedDirs = new Set<string>();
  const realVisited = new Set<string>();
  let inspectedDirCount = 0;
  let llmRoundCount = 0;
  let contentSampledCount = 0;
  let skippedContractReviewCount = 0;
  let truncated = false;

  const checkAborted = () => {
    if (options.signal?.aborted) {
      throw new DOMException('扫描已用户取消', 'AbortError');
    }
  };

  const scanRootForCases = async (rootAbsPath: string, includeRootCandidate: boolean) => {
    let rootClassifiedAsCase = false;
    let rootReal = rootAbsPath;
    try {
      rootReal = fs.realpathSync(rootAbsPath);
    } catch {
      rootReal = rootAbsPath;
    }
    // 用户直接选中一个已被人工排除的目录时不做任何识别，明确提示原因
    if (includeRootCandidate && isDismissedPath(rootReal)) {
      emit({
        type: 'status',
        message: `该文件夹已在「已排除目录」中（案件或同步文件夹已排除），已跳过：${rootReal}`,
        modelLabel,
        depth: 0,
        inspectedDirs: inspectedDirCount
      });
      return;
    }
    const collectChildren = (
      parentAbsPath: string,
      childDepth: number,
      onlyNames?: string[],
      mode?: ChildCollectMode
    ): DirSnapshot[] =>
      collectChildSnapshots(parentAbsPath, rootReal, childDepth, onlyNames, mode).filter(
        (snap) => !isDismissedPath(snap.absPath)
      );
    let queue: DirSnapshot[];
    if (options.seedPaths?.length) {
      queue = options.seedPaths.flatMap(seed => {
        try {
          if (isDismissedPath(seed)) return [];
          if (!fs.statSync(seed).isDirectory()) return [];
          const relative = path.relative(rootReal, seed);
          if (relative.startsWith('..') || path.isAbsolute(relative)) return [];
          const depth = Math.max(1, relative.split(path.sep).filter(Boolean).length);
          if (depth > maxDepth) return [];
          const snapshot = buildDirSnapshot(seed, rootReal, depth);
          return snapshot ? [snapshot] : [];
        } catch { return []; }
      });
    } else {
      // 用户显式选定的扫描根目录本身也必须作为候选参与判断：
      // 否则直接选中一个案件文件夹（如「样例仲裁案」）时只会扫描其内部归档子目录，
      // 根目录自己的诉状/合同/仲裁材料永远不会被识别，表现为"选择了文件夹却扫不出来"。
      const rootCandidate = includeRootCandidate ? buildDirSnapshot(rootReal, rootReal, 0) : null;
      queue = collectChildren(rootReal, 1, undefined, { fullDisk, realVisited });
      if (rootCandidate) queue = [rootCandidate, ...queue];
    }
    if (queue.length === 0 && !options.seedPaths?.length && !isDismissedPath(rootReal)) {
      const rootSnap = buildDirSnapshot(rootReal, rootReal, 0);
      if (rootSnap && rootSnap.approxFileCount > 0) {
        queue = [rootSnap];
      }
    }

    while (queue.length > 0) {
      checkAborted();
      if (inspectedDirCount >= maxDirs) {
        truncated = true;
        break;
      }

      const remainingBudget = maxDirs - inspectedDirCount;
      const levelSnapshots = queue.slice(0, remainingBudget);
      if (queue.length > remainingBudget) truncated = true;
      queue = [];

      const nextQueue: DirSnapshot[] = [];

      // 穿透目录（全盘模式下的隐藏目录如 .symlinks）：仅展开子级，目录本身不上送 AI、不计入排查数
      const normalNow: DirSnapshot[] = [];
      for (const snap of levelSnapshots) {
        if (!snap.passThrough) {
          normalNow.push(snap);
          continue;
        }
        const key = path.resolve(snap.absPath);
        if (visitedDirs.has(key)) continue;
        visitedDirs.add(key);
        if (snap.depth < maxDepth) {
          nextQueue.push(
            ...collectChildren(snap.absPath, snap.depth, undefined, { fullDisk, realVisited })
          );
        } else {
          truncated = true;
        }
      }

      for (let i = 0; i < normalNow.length; i += BATCH_SIZE) {
        checkAborted();
        const batch = normalNow.slice(i, i + BATCH_SIZE).filter((s) => {
          const key = path.resolve(s.absPath);
          if (visitedDirs.has(key)) return false;
          visitedDirs.add(key);
          return true;
        });
        if (batch.length === 0) continue;

        inspectedDirCount += batch.length;
        const depthNow = batch[0].depth;
        emit({
          type: 'status',
          message: `AI 正在分析第 ${depthNow} 层目录（本批 ${batch.length} 个文件夹，累计已排查 ${inspectedDirCount} 个）...`,
          modelLabel,
          depth: depthNow,
          inspectedDirs: inspectedDirCount
        });

        llmRoundCount += 1;
        const decisions = await runClassifier({
          rootPath: normalizedRoot,
          snapshots: batch,
          allowInspect: true,
          signal: options.signal
        });
        const decisionByRel = validateBatchDecisionCoverage(batch, decisions, true);

        const needInspect: DirSnapshot[] = [];
        const newlyFound: ScannedCaseItem[] = [];

        const applyDecision = (snap: DirSnapshot, dec: AiDirDecision | undefined) => {
          if (!dec || dec.decision === 'ignore') return;
          // 用户选定的「暂未归档」目录及其子目录永不参与案件识别。
          if (isUnarchivedFolderPath(snap.absPath)) return;
          if (dec.decision === 'case') {
            // 另一台电脑标记“并非案件项目/移出平台”后，本机扫描不再收回。
            if (isPortableExcluded(snap.absPath)) return;
            const candidateName = (dec.caseName || '').trim() || snap.name;
            if (isStandaloneContractReviewMatter([candidateName, snap.name])) {
              // 合同审查/修改不是独立案件；由上级常年顾问/项目容器负责跟进。
              skippedContractReviewCount += 1;
              return;
            }
            // 容器误判保护：扫描根目录本身若被判为案件，但它没有直属文件且下挂很多子目录，
            // 更可能是客户/年份分组容器——按 expand 继续下钻，避免把多个案件错误合并成一个。
            if (snap.depth === 0 && snap.directFiles.length === 0 && snap.directSubdirs.length > 8) {
              expandedContainers.push(snap);
              if (snap.directSubdirs.length > 0) {
                if (snap.depth < maxDepth) {
                  nextQueue.push(
                    ...collectChildren(snap.absPath, snap.depth + 1, undefined, {
                      fullDisk,
                      realVisited
                    })
                  );
                } else {
                  truncated = true;
                }
              }
              return;
            }
            const item = toScannedCaseItem(snap, dec, registeredByPath);
            if (snap.depth === 0) rootClassifiedAsCase = true;
            if (!casesMap.has(item.absPath)) {
              casesMap.set(item.absPath, item);
              newlyFound.push(item);
            }
            if (dec.alsoExpandSubdirs && snap.directSubdirs.length > 0) {
              if (snap.depth < maxDepth) {
                const children = collectChildren(
                  snap.absPath,
                  snap.depth + 1,
                  dec.expandSubdirNames,
                  { fullDisk, realVisited }
                );
                nextQueue.push(...children);
              } else {
                truncated = true;
              }
            }
            return;
          }
          if (dec.decision === 'expand') {
            expandedContainers.push(snap);
            if (snap.directSubdirs.length > 0) {
              if (snap.depth < maxDepth) {
                nextQueue.push(
                  ...collectChildren(snap.absPath, snap.depth + 1, undefined, {
                    fullDisk,
                    realVisited
                  })
                );
              } else {
                truncated = true;
              }
            }
          }
        };

        for (const snap of batch) {
          const dec = decisionByRel.get(snap.relPath);
          if (dec?.decision === 'inspect') {
            needInspect.push(snap);
          } else {
            applyDecision(snap, dec);
          }
        }

        if (needInspect.length > 0) {
          checkAborted();
          emit({
            type: 'status',
            message: `发现 ${needInspect.length} 个命名较模糊的文件夹，正在只读抽样关键文档交由 AI 复判...`,
            modelLabel,
            depth: depthNow,
            inspectedDirs: inspectedDirCount
          });

          for (const snap of needInspect) {
            const excerpts = await sampleDirectoryExcerpts(snap.absPath);
            snap.contentExcerpts = excerpts || '（目录下未提取到可读纯文本摘要，请结合文件名和目录层级综合判断）';
            snap.inspectedContent = Boolean(excerpts);
            contentSampledCount += 1;
          }

          llmRoundCount += 1;
          const refined = await runClassifier({
            rootPath: normalizedRoot,
            snapshots: needInspect,
            allowInspect: false,
            signal: options.signal
          });
          const refinedByRel = validateBatchDecisionCoverage(needInspect, refined, false);
          for (const snap of needInspect) {
            const d = refinedByRel.get(snap.relPath);
            applyDecision(snap, d);
          }
        }

        if (newlyFound.length > 0) {
          const currentAll = Array.from(casesMap.values());
          emit({
            type: 'batch_result',
            cases: newlyFound,
            counts: buildCounts(currentAll),
            inspectedDirs: inspectedDirCount,
            llmRounds: llmRoundCount
          });
        }
      }

      queue = nextQueue;
    }

    // 根目录本身已判定为独立案件时，其内部子目录属于案件归档组成，绝不能重复计为多个案件。
    if (rootClassifiedAsCase) {
      const rootKey = path.resolve(rootReal);
      for (const abs of Array.from(casesMap.keys())) {
        if (abs !== rootKey && abs.startsWith(`${rootKey}${path.sep}`)) {
          casesMap.delete(abs);
        }
      }
    }
  };

  for (let r = 0; r < roots.length; r++) {
    checkAborted();
    if (inspectedDirCount >= maxDirs) {
      truncated = true;
      break;
    }
    if (fullDisk && roots.length > 1) {
      emit({
        type: 'status',
        message: `全盘排查起始位置 ${r + 1}/${roots.length}：${roots[r]}`,
        modelLabel,
        inspectedDirs: inspectedDirCount
      });
    }
    // 全盘模式下仅用户显式追加的目录（extraRoots 排在最前）参与根目录自身判定；
    // 系统自动发现的 /Users、/Volumes 起始根只下钻，不把磁盘根本身当案件。
    await scanRootForCases(roots[r], !fullDisk || r < extraPushed);
  }

  // Zero-child recheck: if AI marked a folder as "expand" (container) yet 0 descendant cases were found
  // inside it and it directly holds files, sample its contents once and let AI confirm whether itself is a case.
  const allFoundPaths = Array.from(casesMap.keys());
  const emptyExpanded = expandedContainers.filter((container) => {
    if (isDismissedPath(container.absPath)) return false;
    if (container.approxFileCount === 0) return false;
    const prefix = container.absPath + path.sep;
    const hasDescendantCase = allFoundPaths.some((p) => p === container.absPath || p.startsWith(prefix));
    return !hasDescendantCase;
  });

  if (emptyExpanded.length > 0 && !options.signal?.aborted) {
    emit({
      type: 'status',
      message: `正在复核 ${emptyExpanded.length} 个未发现子案件但包含材料的目录...`,
      modelLabel,
      inspectedDirs: inspectedDirCount
    });
    for (let i = 0; i < emptyExpanded.length; i += BATCH_SIZE) {
      checkAborted();
      const batch = emptyExpanded.slice(i, i + BATCH_SIZE);
      for (const snap of batch) {
        if (!snap.contentExcerpts) {
          const excerpts = await sampleDirectoryExcerpts(snap.absPath);
          snap.contentExcerpts =
            excerpts || '（此目录曾被视为容器文件夹但其子目录未检出独立案件，请确认本目录自身是否为单一案件或应忽略）';
          snap.inspectedContent = Boolean(excerpts);
          contentSampledCount += 1;
        }
      }
      llmRoundCount += 1;
      const decisions = await runClassifier({
        rootPath: normalizedRoot,
        snapshots: batch,
        allowInspect: false,
        signal: options.signal
      });
      const byRel = validateBatchDecisionCoverage(batch, decisions, false);
      const newlyFound: ScannedCaseItem[] = [];
      for (const snap of batch) {
        const d = byRel.get(snap.relPath);
        if (d?.decision === 'case') {
          if (isUnarchivedFolderPath(snap.absPath)) continue;
          if (isPortableExcluded(snap.absPath)) continue;
          const candidateName = (d.caseName || '').trim() || snap.name;
          if (isStandaloneContractReviewMatter([candidateName, snap.name])) {
            skippedContractReviewCount += 1;
            continue;
          }
          const item = toScannedCaseItem(snap, d, registeredByPath);
          if (!casesMap.has(item.absPath)) {
            casesMap.set(item.absPath, item);
            newlyFound.push(item);
          }
        }
      }
      if (newlyFound.length > 0) {
        emit({
          type: 'batch_result',
          cases: newlyFound,
          counts: buildCounts(Array.from(casesMap.values())),
          inspectedDirs: inspectedDirCount,
          llmRounds: llmRoundCount
        });
      }
    }
  }

  const finalCases = Array.from(casesMap.values()).sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-Hans-CN'));
  const summary: LocalScanSummary = {
    rootPath: fullDisk ? FULL_DISK_LABEL : normalizedRoot,
    modelLabel,
    scannedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    inspectedDirCount,
    llmRoundCount,
    contentSampledCount,
    skippedContractReviewCount,
    truncated,
    counts: buildCounts(finalCases),
    cases: finalCases
  };

  emit({ type: 'done', summary });
  return summary;
}
