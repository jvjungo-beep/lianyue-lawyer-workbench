import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import type { CaseProfile } from '@litigation/shared';
import { parseDocumentForUse } from './documentAccess.js';

// Case-number recovery for disk-only matters: many scanned-in cases have an
// empty profile.caseNumber / party list and zero registered documents, so the
// deterministic pre-match can never hit them. We recall candidate matters by
// party tokens (including names parsed from the case title), then verify the
// incoming document's case number against the text of the case's own files.
// Verification is read-only, local text layer only (preview policy: no OCR, no models)
// and fails closed: zero or multiple verified matters means no match.

export function normalizeCaseNumber(raw: string): string {
  return raw
    .replace(/[（(\[【]/g, '(')
    .replace(/[）)\]】]/g, ')')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** Extract normalized case numbers like "(2025)粤0307民初50070号" from text. */
export function extractNormalizedCaseNumbers(text: string): string[] {
  const norm = normalizeCaseNumber(text);
  return Array.from(new Set(norm.match(/\(\d{4}\)[一-龥a-z0-9]{1,24}?号/g) || []));
}

/** Split "甲诉乙民间借贷纠纷" / "甲vs乙 民间借贷纠纷" style titles into party tokens. */
export function caseNamePartyTokens(caseName: string, rootPath?: string): string[] {
  const tokens = new Set<string>();
  const cleanParty = (raw: string, isSecond: boolean): void => {
    let s = raw.replace(/[\s\-—_（(].*$/, '').trim();
    if (!s) return;
    const company = s.match(/^(.+?(?:公司|事务所|合伙企业|集团|银行|医院|学校|合作社))/);
    if (company) s = company[1];
    if (s.length >= 2 && s.length <= 30) tokens.add(s);
    // Recall-only aid: the second party often sticks to the cause of action
    // ("王路民间借贷", "李四合同"). Short prefixes recover the person name;
    // precision is enforced later by case-number verification, never by tokens.
    if (isSecond && !company && s.length > 2 && !/纠纷/.test(s)) {
      for (const len of [2, 3, 4]) {
        if (len < s.length) tokens.add(s.slice(0, len));
      }
    }
  };
  for (const source of [caseName, rootPath ? path.basename(rootPath) : '']) {
    if (!source) continue;
    const m = source.match(/^(.+?)(?:诉|与|vs\.?|v\.?)(.+?)(?:纠纷|一案|$)/i);
    if (!m) continue;
    // Not an adversarial title: 行政诉讼/诉讼 (b starts with 讼), 上诉/起诉/申诉/告诉.
    if (m[2].startsWith('讼') || /[上起申告]$/.test(m[1])) continue;
    cleanParty(m[1], false);
    cleanParty(m[2], true);
  }
  return [...tokens];
}

const MAX_FILES_PER_CASE = 200;
const MAX_READS_PER_CASE = 4;
const MAX_CANDIDATES = 5;
const CACHE_TTL_MS = 10 * 60 * 1000;
const PRIORITY_FILE_RE = /(传票|起诉状|受理|应诉|判决|裁定|通知书)/;
const READABLE_EXT_RE = /\.(pdf|docx|txt|md)$/i;

interface CaseFolderNumbers {
  /** normalized case number -> evidence file name */
  numbers: Map<string, string>;
  ts: number;
}
const folderCache = new Map<string, CaseFolderNumbers>();

function listReadableFiles(rootPath: string): string[] {
  const files: string[] = [];
  const stack = [rootPath];
  while (stack.length > 0 && files.length < MAX_FILES_PER_CASE) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(abs);
      else if (entry.isFile() && READABLE_EXT_RE.test(entry.name)) files.push(abs);
    }
  }
  files.sort(
    (a, b) => Number(PRIORITY_FILE_RE.test(path.basename(b))) - Number(PRIORITY_FILE_RE.test(path.basename(a)))
  );
  return files;
}

async function readFileCaseNumbers(absPath: string): Promise<string[]> {
  const ext = path.extname(absPath).toLowerCase();
  if (ext === '.docx') {
    const res = await mammoth.extractRawText({ buffer: fs.readFileSync(absPath) });
    return extractNormalizedCaseNumbers(res.value || '');
  }
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'case-number-verify-'));
  try {
    const parsed = await parseDocumentForUse('preview', {
      absPath,
      fileName: path.basename(absPath),
      ext,
      mimeType: '',
      cacheDir
    });
    return extractNormalizedCaseNumbers(parsed.pages.map((p) => p.text).join('\n'));
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export async function readCaseFolderNumbers(rootPath: string): Promise<Map<string, string>> {
  const numbers = new Map<string, string>();
  for (const file of listReadableFiles(rootPath).slice(0, MAX_READS_PER_CASE)) {
    try {
      for (const n of await readFileCaseNumbers(file)) {
        if (!numbers.has(n)) numbers.set(n, path.basename(file));
      }
    } catch {
      // An unreadable file never blocks verification of the remaining files.
    }
  }
  return numbers;
}

export interface DiskCaseNumberHit {
  caseId: string;
  caseName: string;
  caseNumber: string;
  evidenceFile: string;
}

export async function verifyCaseNumbersOnDisk(params: {
  fullText: string;
  candidates: Array<{ profile: CaseProfile; rootPath: string }>;
}): Promise<DiskCaseNumberHit | null> {
  const docNumbers = extractNormalizedCaseNumbers(params.fullText);
  if (docNumbers.length === 0) return null;
  const hits: DiskCaseNumberHit[] = [];
  for (const candidate of params.candidates.slice(0, MAX_CANDIDATES)) {
    const { profile, rootPath } = candidate;
    if (!rootPath || !fs.existsSync(rootPath)) continue;
    let cached = folderCache.get(profile.caseId);
    if (!cached || Date.now() - cached.ts > CACHE_TTL_MS) {
      cached = { numbers: await readCaseFolderNumbers(rootPath), ts: Date.now() };
      folderCache.set(profile.caseId, cached);
    }
    const hit = docNumbers.find((n) => cached.numbers.has(n));
    if (hit) {
      hits.push({
        caseId: profile.caseId,
        caseName: profile.caseName,
        caseNumber: hit,
        evidenceFile: cached.numbers.get(hit) || ''
      });
    }
  }
  // Ambiguity across matters fails closed, same rule as the profile pre-match.
  return hits.length === 1 ? hits[0] : null;
}
