/**
 * 直接翻案卷目录找文件：台账 documents 表没登记的文件也能被检索到。
 * 严格只读——不创建、不移动、不改写任何案卷文件（坚果云红线）。
 */
import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import { listCases } from '../db.js';

export interface DiskHit {
  caseId: string;
  caseName: string;
  relPath: string;
  snippet: string;
  score: number;
}

const MAX_DEPTH = 6;
const MAX_WALK_FILES = 300;
const MAX_READ_FILES = 12;
const MAX_HITS = 20;
const TEXT_EXT = new Set(['.docx', '.txt', '.md']);
const ID_REGEX = /\d{17}[\dXx]|\d{15}/g;

interface CaseRoot {
  caseId: string;
  caseName: string;
  rootPath: string;
}

/** 用检索词按案件名/案号/目录名挑出可能相关的案件目录，最多 3 个，不做全盘扫描。 */
function candidateRoots(terms: string[]): CaseRoot[] {
  const scored = listCases()
    .filter((c) => !c.excluded && c.rootPath)
    .map((c) => {
      const haystack = `${c.name} ${c.caseNumber || ''} ${c.rootPath}`;
      let score = 0;
      for (const term of terms) if (haystack.includes(term)) score += term.length;
      return { caseId: c.id, caseName: c.name, rootPath: c.rootPath, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  return scored.map(({ caseId, caseName, rootPath }) => ({ caseId, caseName, rootPath }));
}

function walk(root: string, depth: number, out: string[], budget: { count: number }): void {
  if (depth > MAX_DEPTH || budget.count >= MAX_WALK_FILES) return;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (budget.count >= MAX_WALK_FILES) break;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      walk(full, depth + 1, out, budget);
    } else if (entry.isFile()) {
      budget.count += 1;
      out.push(full);
    }
  }
}

function rankFiles(files: string[], terms: string[]): Array<{ path: string; score: number }> {
  return files
    .map((filePath) => {
      const name = path.basename(filePath);
      let score = 0;
      for (const term of terms) {
        if (name.includes(term)) score += term.length + 2;
        else if (filePath.includes(term)) score += term.length;
      }
      if (/起诉状|身份证|主体材料|人口信息|身份信息/.test(filePath)) score += 8;
      if (!TEXT_EXT.has(path.extname(filePath).toLowerCase())) score = 0;
      return { path: filePath, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_READ_FILES);
}

async function readText(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.docx') {
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value || '';
  }
  if (ext === '.txt' || ext === '.md') return fs.readFileSync(filePath, 'utf8');
  return '';
}

function snippets(text: string, terms: string[]): string[] {
  const out: string[] = [];
  const ids = [...new Set(text.match(ID_REGEX) || [])];
  for (const id of ids.slice(0, 3)) {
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

export async function searchOnDisk(terms: string[]): Promise<DiskHit[]> {
  const roots = candidateRoots(terms);
  const hits: DiskHit[] = [];
  for (const root of roots) {
    if (!fs.existsSync(root.rootPath)) continue;
    const files: string[] = [];
    walk(root.rootPath, 0, files, { count: 0 });
    for (const ranked of rankFiles(files, terms)) {
      let text = '';
      try {
        text = await readText(ranked.path);
      } catch {
        continue;
      }
      if (!text) continue;
      for (const snippet of snippets(text, terms)) {
        hits.push({
          caseId: root.caseId,
          caseName: root.caseName,
          relPath: path.relative(root.rootPath, ranked.path),
          snippet: snippet.slice(0, 400),
          score: ranked.score
        });
        if (hits.length >= MAX_HITS) break;
      }
      if (hits.length >= MAX_HITS) break;
    }
    if (hits.length >= MAX_HITS) break;
  }
  return hits.slice(0, MAX_HITS);
}
