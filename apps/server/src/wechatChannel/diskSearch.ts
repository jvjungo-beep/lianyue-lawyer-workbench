/**
 * 直接在案卷文件夹里遍历找可能包含有效信息的文件。
 * 不查 documents / document_pages，也不依赖台账案件清单——只从文件系统定位目录。
 * 严格只读：不创建、不移动、不改写任何案卷文件（坚果云红线）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import mammoth from 'mammoth';
import { runtimeConfig } from '../config.js';

const execFileAsync = promisify(execFile);

export interface DiskHit {
  caseId: string;
  caseName: string;
  relPath: string;
  snippet: string;
  score: number;
}

const MAX_DEPTH = 6;
const MAX_WALK_FILES = 400;
const MAX_READ_FILES = 20;
const MAX_HITS = 24;
const READ_EXT = new Set(['.docx', '.doc', '.wps', '.rtf', '.txt', '.md']);
const LEGACY_EXT = new Set(['.doc', '.wps', '.rtf']);
const USEFUL_NAME =
  /起诉状|身份证|身份|人口|户籍|主体|委托|授权|申请书|证据|合同|协议|清单|登记表|信息|材料|函|判决书|裁定书/;
const HIGH_VALUE_NAME = /起诉状|身份证|身份信息|人口信息|户籍|主体材料/;
const ID_REGEX = /\d{17}[\dXx]|\d{15}/g;

interface CaseRoot {
  caseId: string;
  caseName: string;
  rootPath: string;
}

export interface DiskSearchResult {
  hits: DiskHit[];
  degraded?: string;
}

function isPathDescendant(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function realStorageRoot(): string {
  const configured = path.resolve(runtimeConfig.caseStorageRoot);
  try {
    const real = fs.realpathSync(configured);
    if (!fs.statSync(real).isDirectory()) throw new Error('案卷存储根不是目录');
    return real;
  } catch (error) {
    const failure = new Error(`案卷存储目录不可用：${error instanceof Error ? error.message : String(error)}`) as Error & { code?: string };
    failure.code = 'case_storage_unavailable';
    throw failure;
  }
}

/** 只匹配 caseStorageRoot 的真实直接子目录，绝不读取父级或祖父级。 */
function candidateRoots(terms: string[], storageRoot: string): { roots: CaseRoot[]; issues: string[] } {
  // 两字姓名也必须参与目录召回；身份证等长词不能把它挤掉。
  const searchTerms = terms.filter((term) => term.length >= 2);
  const seen = new Set<string>();
  const issues: string[] = [];
  const scored: Array<CaseRoot & { score: number }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(storageRoot, { withFileTypes: true });
  } catch (error) {
    const failure = new Error(`案卷存储目录不可读：${error instanceof Error ? error.message : String(error)}`) as Error & { code?: string };
    failure.code = 'case_storage_unavailable';
    throw failure;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    let score = 0;
    for (const term of searchTerms) if (entry.name.includes(term)) score += term.length;
    if (score <= 0) continue;
    try {
      const rootPath = fs.realpathSync(path.join(storageRoot, entry.name));
      // realpath 后仍必须恰好是存储根的直接子目录。
      if (path.dirname(rootPath) !== storageRoot || !isPathDescendant(storageRoot, rootPath)) {
        issues.push(`忽略越出案卷存储根的目录：${entry.name}`);
        continue;
      }
      if (seen.has(rootPath)) continue;
      seen.add(rootPath);
      scored.push({ caseId: `disk:${entry.name}`, caseName: entry.name, rootPath, score });
    } catch (error) {
      issues.push(`案卷候选目录不可用：${entry.name}（${error instanceof Error ? error.message : String(error)}）`);
    }
  }
  return {
    roots: scored
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map(({ caseId, caseName, rootPath }) => ({ caseId, caseName, rootPath })),
    issues
  };
}

function walk(root: string, depth: number, out: string[], budget: { count: number }, issues: string[]): void {
  if (depth > MAX_DEPTH || budget.count >= MAX_WALK_FILES) return;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    issues.push(`案卷目录不可读：${root}（${error instanceof Error ? error.message : String(error)}）`);
    return;
  }
  for (const entry of entries) {
    if (budget.count >= MAX_WALK_FILES) break;
    const full = path.join(root, entry.name);
    let real: string;
    try {
      real = fs.realpathSync(full);
      if (!isPathDescendant(root, real)) {
        issues.push(`忽略 realpath 越界项：${full}`);
        continue;
      }
    } catch (error) {
      issues.push(`案卷子项不可用：${full}（${error instanceof Error ? error.message : String(error)}）`);
      continue;
    }
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      walk(real, depth + 1, out, budget, issues);
    } else if (entry.isFile()) {
      budget.count += 1;
      out.push(real);
    }
  }
}

function scoreFile(filePath: string, terms: string[]): number {
  const name = path.basename(filePath);
  let score = 0;
  for (const term of terms) {
    if (name.includes(term)) score += term.length + 6;
    else if (filePath.includes(term)) score += term.length;
  }
  if (HIGH_VALUE_NAME.test(name)) score += 16;
  else if (USEFUL_NAME.test(name)) score += 6;
  return score;
}

/** 所有文本类文件都纳入候选（按相关度排序），不预设「必须文件名命中」。 */
function pickFiles(files: string[], terms: string[]): string[] {
  return files
    .filter((filePath) => READ_EXT.has(path.extname(filePath).toLowerCase()))
    .map((filePath) => ({ filePath, score: scoreFile(filePath, terms) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_READ_FILES)
    .map((entry) => entry.filePath);
}

/** 旧版 .doc/.wps/.rtf：优先 macOS 原生 textutil，兜底 LibreOffice 转临时目录。 */
export async function readLegacyWord(filePath: string): Promise<string> {
  if (fs.existsSync('/usr/bin/textutil')) {
    try {
      const { stdout } = await execFileAsync(
        '/usr/bin/textutil',
        ['-convert', 'txt', '-stdout', filePath],
        { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }
      );
      if (stdout && stdout.trim()) return stdout;
    } catch {
      // 降级到 LibreOffice
    }
  }
  if (!runtimeConfig.libreOfficeBin) return '';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-doc-'));
  try {
    await execFileAsync(
      runtimeConfig.libreOfficeBin,
      ['--headless', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', tmp, filePath],
      { timeout: 60_000 }
    );
    const base = path.basename(filePath, path.extname(filePath));
    const out = path.join(tmp, `${base}.txt`);
    return fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  } catch {
    return '';
  } finally {
    // 临时文件只落在 /tmp，绝不写案卷目录
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function readText(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.docx') {
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value || '';
  }
  if (LEGACY_EXT.has(ext)) return readLegacyWord(filePath);
  return fs.readFileSync(filePath, 'utf8');
}

function snippets(text: string, terms: string[]): string[] {
  const out: string[] = [];
  for (const id of [...new Set(text.match(ID_REGEX) || [])].slice(0, 3)) {
    const idx = text.indexOf(id);
    out.push(text.slice(Math.max(0, idx - 90), idx + 90).replace(/\s+/g, ' '));
  }
  for (const term of terms) {
    const idx = text.indexOf(term);
    if (idx >= 0) out.push(text.slice(Math.max(0, idx - 60), idx + 200).replace(/\s+/g, ' '));
    if (out.length >= 4) break;
  }
  return out.slice(0, 4);
}

export async function searchOnDiskDetailed(terms: string[]): Promise<DiskSearchResult> {
  const hits: DiskHit[] = [];
  const storageRoot = realStorageRoot();
  const candidates = candidateRoots(terms, storageRoot);
  const issues = [...candidates.issues];
  for (const root of candidates.roots) {
    let currentRoot: string;
    try {
      currentRoot = fs.realpathSync(root.rootPath);
      if (path.dirname(currentRoot) !== storageRoot || !isPathDescendant(storageRoot, currentRoot)) {
        issues.push(`案卷目录在读取前越出存储根：${root.caseName}`);
        continue;
      }
    } catch (error) {
      issues.push(`案卷目录不可用：${root.caseName}（${error instanceof Error ? error.message : String(error)}）`);
      continue;
    }
    const files: string[] = [];
    walk(currentRoot, 0, files, { count: 0 }, issues);
    let perRoot = 0;
    for (const filePath of pickFiles(files, terms)) {
      if (perRoot >= 18 || hits.length >= MAX_HITS) break;
      let text = '';
      try {
        text = await readText(filePath);
      } catch (error) {
        issues.push(`案卷文件不可读：${filePath}（${error instanceof Error ? error.message : String(error)}）`);
        continue;
      }
      if (!text) continue;
      for (const snippet of snippets(text, terms)) {
        hits.push({
          caseId: root.caseId,
          caseName: root.caseName,
          relPath: path.relative(currentRoot, filePath),
          snippet: snippet.slice(0, 400),
          score: scoreFile(filePath, terms)
        });
        perRoot += 1;
        if (perRoot >= 18 || hits.length >= MAX_HITS) break;
      }
    }
    if (hits.length >= MAX_HITS) break;
  }
  return { hits: hits.slice(0, MAX_HITS), ...(issues.length ? { degraded: [...new Set(issues)].join('\n') } : {}) };
}

export async function searchOnDisk(terms: string[]): Promise<DiskHit[]> {
  const result = await searchOnDiskDetailed(terms);
  if (result.degraded) {
    const failure = new Error(result.degraded) as Error & { code?: string };
    failure.code = 'case_storage_degraded';
    throw failure;
  }
  return result.hits;
}
