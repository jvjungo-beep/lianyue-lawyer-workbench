import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const MAX_ENTRIES = 900;
const MAX_FILES = 6;
const MAX_OCR_FILES = 3;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DEADLINE = Date.now() + 15_000;
const extensions = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.tif', '.tiff', '.heic', '.txt', '.md', '.docx']);
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.tif', '.tiff', '.heic']);
const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const evidenceLabel = /身份证|身份资料|当事人信息|主体资格|起诉状|授权委托书|证据目录/;

function matchesCase(profile, term) {
  const parties = [profile.ourParties, profile.opponentParties, profile.thirdParties].flatMap(items => items || []);
  return [profile.caseId, profile.caseNumber, ...parties.flatMap(party => [party.name, ...(party.aliases || [])])]
    .some(value => normalize(value) === term) || normalize(profile.caseName).includes(term);
}

function isExcluded(root) {
  for (let directory = path.resolve(root); ; directory = path.dirname(directory)) {
    if (fs.existsSync(path.join(directory, '_工作台-排除同步文件夹.json'))) return true;
    if (path.dirname(directory) === directory) return false;
  }
}

function rankFile(relPath, subject, terms) {
  const name = normalize(path.basename(relPath));
  const dir = normalize(path.dirname(relPath));
  const score = terms.reduce((sum, term) => sum + (name.includes(term) ? 12 : dir.includes(term) ? 3 : 0), 0);
  return score + (name.includes(subject) ? 9 : 0) + (evidenceLabel.test(name) ? 6 : 0)
    + (imageExtensions.has(path.extname(name)) ? 2 : 0);
}

function scanCase(root, subject, terms) {
  const candidates = [];
  const pending = [{ directory: root, depth: 0 }];
  let seen = 0;
  let limited = false;
  while (pending.length && !limited) {
    const { directory, depth } = pending.shift();
    const entries = fs.opendirSync(directory);
    try {
      for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
        if (++seen > MAX_ENTRIES || Date.now() >= DEADLINE) { limited = true; break; }
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory() && depth < 4) pending.push({ directory: absolute, depth: depth + 1 });
        const ext = path.extname(entry.name).toLowerCase();
        if (!entry.isFile() || !extensions.has(ext)) continue;
        const relPath = path.relative(root, absolute);
        candidates.push({ absolute, relPath, ext, score: rankFile(relPath, subject, terms) });
      }
    } finally {
      entries.closeSync();
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath, 'zh-CN'));
  return { candidates, limited };
}

function runLocal(command, args, maximumMs) {
  const remaining = Math.min(maximumMs, DEADLINE - Date.now());
  if (remaining <= 0) return { error: 'budget' };
  const result = spawnSync(command, args, {
    encoding: 'utf8', maxBuffer: 512 * 1024, timeout: remaining, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) return { error: result.error?.code || 'unreadable' };
  return { text: result.stdout };
}

function extractText(file) {
  if (file.ext === '.pdf') return runLocal('pdftotext', ['-f', '1', '-l', '4', '-layout', file.absolute, '-'], 900).text;
  if (file.ext === '.txt' || file.ext === '.md') return runLocal('head', ['-c', '100000', file.absolute], 750).text;
  if (file.ext === '.docx' && process.platform === 'darwin') {
    return runLocal('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file.absolute], 900).text;
  }
}

function snippetFor(raw, subject, terms) {
  const text = raw.replace(/\s+/g, ' ').trim();
  const offsets = [];
  let compact = '';
  for (let index = 0; index < text.length; index += 1) {
    const normalized = normalize(text[index]);
    compact += normalized;
    for (let offset = 0; offset < normalized.length; offset += 1) offsets.push(index);
  }
  const matchIndex = term => offsets[compact.indexOf(term)] ?? -1;
  const anchors = terms.map(matchIndex).filter(index => index >= 0);
  const nameIndex = matchIndex(subject);
  if (!anchors.length && nameIndex < 0) return;
  const anchor = anchors.length ? anchors.reduce((best, index) =>
    nameIndex >= 0 && Math.abs(index - nameIndex) < Math.abs(best - nameIndex) ? index : best
  ) : nameIndex;
  const start = Math.max(0, anchor - 120);
  const snippet = text.slice(start, anchor + 190);
  const nearbyName = nameIndex >= start && nameIndex < anchor + 190;
  return { snippet, relevance: (nearbyName ? 5 : 0) + (anchors.length ? 3 : 0) };
}

function lookup(db, values) {
  const subject = normalize(values.subject);
  const terms = [...new Set((values.term || []).map(normalize).filter(Boolean))].slice(0, 3);
  if (subject.length < 2 || subject.length > 120 || !terms.length || terms.some(term => term.length > 60)) {
    throw new Error('请提供有效的姓名、案号或案件名，以及要查的字段');
  }
  const profiles = db.prepare('SELECT id, root_path, profile_json FROM cases WHERE json_valid(profile_json)').all()
    .map(row => ({ id: row.id, root: row.root_path, profile: JSON.parse(row.profile_json) }))
    .filter(row => matchesCase(row.profile, subject) && !row.profile.excluded)
    .filter(row => !values.case || matchesCase(row.profile, normalize(values.case)))
    .filter(row => !isExcluded(row.root));
  const matched = profiles.map(({ id, profile }) => ({ id, name: profile.caseName, number: profile.caseNumber }));
  if (matched.length !== 1) return { status: matched.length ? 'ambiguous' : 'not_found', cases: matched.slice(0, 5) };

  const row = profiles[0];
  if (!fs.statSync(row.root, { throwIfNoEntry: false })?.isDirectory()) {
    return { status: 'offline', case: matched[0] };
  }
  const root = fs.realpathSync(row.root);
  const { candidates, limited } = scanCase(root, subject, terms);
  const byPath = new Map(candidates.map(file => [file.relPath, file]));
  const hints = [];
  const addHit = (relPath, page, source, text) => {
    const hit = snippetFor(text, subject, terms);
    if (hit) hints.push({ file: relPath, page, source, ...hit });
  };
  const indexed = db.prepare(`SELECT d.rel_path, p.page_number, substr(p.text, 1, 20000) AS text
    FROM document_pages p JOIN documents d ON d.id=p.doc_id WHERE d.case_id=? AND length(p.text)>0 LIMIT 240`).all(row.id);
  for (const page of indexed) {
    if (byPath.has(page.rel_path)) addHit(page.rel_path, page.page_number, '台账文字索引', page.text);
  }
  const shortlist = candidates.slice(0, MAX_FILES);
  const scan = [];
  for (const file of shortlist) {
    const stat = fs.lstatSync(file.absolute, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > MAX_FILE_BYTES) continue;
    const text = extractText(file);
    if (text?.trim()) text.split('\f').forEach((page, index) => addHit(file.relPath, index + 1, '原件文字层', page));
    else if (file.ext === '.pdf' || imageExtensions.has(file.ext)) scan.push(file);
  }
  let ocr = 'not_needed';
  const ocrFiles = scan.slice(0, MAX_OCR_FILES);
  if (ocrFiles.length && !hints.some(hit => hit.relevance === 8 && hit.source === '原件文字层')) {
    if (process.platform !== 'darwin') ocr = 'unavailable';
    else {
      const helper = fileURLToPath(new URL('./wechat-case-ocr.swift', import.meta.url));
      const result = runLocal('/usr/bin/swift', [helper, ...ocrFiles.map(file => file.absolute)], 11_000);
      ocr = result.error || 'done';
      if (result.text) {
        const pages = JSON.parse(result.text);
        for (const page of pages) addHit(ocrFiles[page.file].relPath, page.page, '本机 OCR，需核对字形', page.text);
      }
    }
  }
  const sourceRank = hit => hit.source === '原件文字层' ? 2 : hit.source.startsWith('本机 OCR') ? 1 : 0;
  hints.sort((a, b) => b.relevance - a.relevance || sourceRank(b) - sourceRank(a));
  const uniquePages = new Set();
  const evidence = hints.filter(hit => {
    const key = JSON.stringify([hit.file, hit.page, normalize(hit.snippet)]);
    if (uniquePages.has(key)) return false;
    uniquePages.add(key);
    return true;
  });
  return {
    status: 'unique', case: matched[0], root, documentsConsidered: shortlist.map(file => file.relPath),
    ocr, limited: limited || candidates.length > MAX_FILES || scan.length > MAX_OCR_FILES || Date.now() >= DEADLINE,
    evidence: evidence.slice(0, 8).map(({ relevance: _rank, ...hit }) => hit)
  };
}

try {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' }, subject: { type: 'string' },
      case: { type: 'string' }, term: { type: 'string', multiple: true }
    }
  });
  if (!values.root || !path.isAbsolute(values.root)) throw new Error('请使用工作台提供的本地台账根目录');
  const db = new DatabaseSync(path.join(values.root, '.litigation-harness.db'), { readOnly: true });
  try { console.log(JSON.stringify(lookup(db, values))); }
  finally { db.close(); }
} catch (error) {
  console.log(JSON.stringify({ status: 'error', reason: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
}
