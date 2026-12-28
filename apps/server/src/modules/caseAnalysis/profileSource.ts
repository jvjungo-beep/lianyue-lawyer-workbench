import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { readdirSync, readFileSync, type Stats } from 'node:fs';
import { getDb, getDocumentAtPath } from '../../db.js';
import type { CaseDocument, DocumentPage, PartyPosition, ProfileExtractionField } from '@litigation/shared';
import { inspectSafeCasePath, readSafeCaseFile } from '../../caseFiles.js';
import {
  ocrOutputBasis, isOcrOutputBasis, isEditedOcrOutput, readOcrOutputOrigin,
  type ProtectedCaseOcrFileEntry, type OcrSourceRun, OCR_MANIFEST_REL, OCR_OUTPUT_DIR
} from '../../caseOcrService.js';
import { isIgnoredSyncNoiseFile } from '../../nutstoreGuard.js';
import { templateGenerationRecordsDir } from '../../templateRegistry.js';
import { splitMarkdownIntoPages, splitPlainTextByLines } from '../../docParser.js';
import { decodeXmlEntities, scanXmlElementTags } from '../drafting/xmlText.js';

export const MAX_PROFILE_DISK_BYTES = 20 * 1024 * 1024;
export function ocrRecoveryHint(source: string): string {
  return source.startsWith(`${OCR_OUTPUT_DIR}/`) && /\.md$/i.test(source)
    ? '。请核对源 PDF 与本版正文，仅凭文件变化无法确认手改。请恢复原件或按新件重新识别后重提，已核人工稿可另存登记'
    : '';
}

interface OcrOrigin { path: string; sha: string; stamp: string }
export interface ProfileSourceVersion { sha: string; stamp: string; ocr?: OcrOrigin }
export interface ProfileSourceSnapshot extends ProfileSourceVersion { pages?: DocumentPage[] }
export interface CandidateBasis extends ProfileSourceVersion { context: string }

function collectGeneratedOutputFiles(files: unknown, outputs: Map<string, Set<string>>): boolean {
  if (!Array.isArray(files)) return false;
  let valid = true;
  for (const file of files) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) {
      valid = false;
      continue;
    }
    const { relPath, sha256 } = file as { relPath?: unknown; sha256?: unknown };
    if (typeof relPath !== 'string' || !relPath ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      valid = false;
      continue;
    }
    const key = relPath.replace(/\\/g, '/').normalize('NFC');
    const digests = outputs.get(key) ?? new Set<string>();
    digests.add(sha256.toLowerCase());
    outputs.set(key, digests);
  }
  return valid;
}

/** 取材、展示与采纳各自重读本案留痕。只排除原路径、原摘要均匹配的生成件。
 *  当前 main 尚未提供可收集告警且禁用回填的留痕列表选项，这里按只读方式合并本机与旧版留痕，避免提取过程回填。 */
export function profileGeneratedFiles(caseId: string, rootPath: string, warnings: string[] = []) {
  const outputs = new Map<string, Set<string>>();
  let localPartial = false;
  try {
    const rows = getDb().prepare('SELECT output_files_json FROM template_generation_records WHERE case_id = ?')
      .all(caseId) as Array<{ output_files_json?: string }>;
    for (const row of rows) {
      try {
        const files = JSON.parse(String(row.output_files_json || '[]'));
        if (!Array.isArray(files) || !collectGeneratedOutputFiles(files, outputs)) localPartial = true;
      } catch {
        localPartial = true;
      }
    }
  } catch {
    warnings.push('本机留痕读取失败，当前仅展示可用的旧版记录');
  }
  if (localPartial) warnings.push('部分本机留痕无法解析，已跳过并保留原记录');
  try {
    for (const name of readdirSync(templateGenerationRecordsDir(rootPath))) {
      if (!name.endsWith('.json') || isIgnoredSyncNoiseFile(name)) continue;
      try {
        const record = JSON.parse(readFileSync(templateGenerationRecordsDir(rootPath) + '/' + name, 'utf-8')) as {
          caseId?: unknown; outputFiles?: unknown;
        };
        if (record?.caseId === caseId && Array.isArray(record.outputFiles)) {
          collectGeneratedOutputFiles(record.outputFiles, outputs);
        }
      } catch { /* 损坏的旧版留痕不影响其余记录。 */ }
    }
  } catch { /* 没有旧版留痕目录时跳过。 */ }
  return outputs;
}

export function fileStamp(stat: Stats): string {
  return createHash('sha256').update([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')).digest('hex');
}

/** 旧清单没有正文摘要时，可用工作台文本编辑前留下的同版原稿。
 *  只读同案、同一登记的候选备份，名称仅用于缩小范围，仍须完整摘要和来源头命中。 */
function priorOcrBasis(caseId: string, root: string, source: string, current: string, original: string, pdf: string) {
  const doc = getDocumentAtPath(caseId, source, current);
  if (!doc || doc.sha256 !== current) return;
  const folder = '.litigation_index/text-backups';
  const dir = inspectSafeCasePath(root, folder, 'directory', 'allow');
  if (!dir) return;
  let remaining = MAX_PROFILE_DISK_BYTES;
  for (const file of readdirSync(dir.absPath).sort()) {
    if (!file.startsWith(doc.id + '-') || !/\.md$/i.test(file) || isIgnoredSyncNoiseFile(file)) continue;
    const rel = folder + '/' + file;
    try {
      const stat = inspectSafeCasePath(root, rel, 'file')!.stat;
      if (stat.size > remaining) continue;
      remaining -= stat.size;
      const backup = readSafeCaseFile(root, rel);
      if (backup.sourceSha === original && readOcrOutputOrigin(backup.buffer, source)?.path === pdf) {
        return ocrOutputBasis(backup.buffer.toString('utf8'));
      }
    } catch { /* 不把损坏、缺失或已换主的备份作为人工稿凭据。 */ }
  }
}

/** 残缺记录继续找同版依据。完整记录相互矛盾时只能另核同版原稿，不按顺序选边。 */
function recordedOcrBasis(
  initial: ProtectedCaseOcrFileEntry['outputBasis'], runs: OcrSourceRun[], pdf: string, source: string, original: string
) {
  let found = isOcrOutputBasis(initial) ? initial : undefined;
  for (const run of runs) {
    if (!Array.isArray(run?.outputs)) continue;
    for (const row of run.outputs) {
      if (row?.outputSha256 !== original || row.sourceRelPath !== pdf || row.outputRelPath !== source ||
          !isOcrOutputBasis(row.basis)) continue;
      const basis = row.basis;
      if (found && (found.headerSha !== basis.headerSha || found.textSha !== basis.textSha ||
          found.textLength !== basis.textLength)) return;
      found = basis;
    }
  }
  return found;
}

/** 清单可证明是人工改稿时按独立材料处理。其余系统稿以生成时的来源头核对原 PDF。 */
function profileOcrOrigin(
  caseId: string, rootPath: string, source: string, output: Buffer, sha: string, previous?: OcrOrigin
): OcrOrigin | undefined {
  let entries: ProtectedCaseOcrFileEntry[] = [];
  let runs: OcrSourceRun[] = [];
  try {
    const manifest = JSON.parse(readSafeCaseFile(rootPath, OCR_MANIFEST_REL).buffer.toString('utf8'));
    if (manifest?.caseId === caseId && Array.isArray(manifest.entries)) {
      entries = manifest.entries;
      if (Array.isArray(manifest.runs)) runs = manifest.runs;
    }
  } catch { /* 缺失或不可读的清单不能证明手改，继续核对原始来源头。 */ }
  const entry = entries.find(item => typeof item?.outputRelPath === 'string' &&
    item.outputRelPath.normalize('NFC') === source.normalize('NFC'));
  const prior = !entry ? entries.find(item => item?.priorOutputDigests?.[source]) : undefined;
  const original = entry?.outputSha256 ?? prior?.priorOutputDigests?.[source];
  const origin = readOcrOutputOrigin(output, source);
  const record = entry ?? prior;
  if (origin && record && record.sourceRelPath !== origin.path) throw new Error('OCR 来源路径不一致');
  if (record && typeof original === 'string' && /^[a-f0-9]{64}$/i.test(original) && original.toLowerCase() !== sha) {
    // 仅使用同案、同源、同输出路径和同一系统版的依据，不能借用另一次识别的正文。
    const digest = original.toLowerCase();
    const basis = recordedOcrBasis(entry?.outputBasis ?? prior?.priorOutputBases?.[source], runs,
      record.sourceRelPath, source, digest) ?? priorOcrBasis(caseId, rootPath, source, sha, digest, record.sourceRelPath);
    if (isEditedOcrOutput(output, digest, basis)) return;
  }
  if (!origin) {
    if (prior || entry?.lastOcrAt || entry?.outputSha256 || entry?.status === 'done') throw new Error('OCR 来源头缺失');
    return;
  }
  const { path, sha: expected } = origin;
  if (path.split('/').some(isIgnoredSyncNoiseFile) || (entry &&
      (entry.sourceRelPath !== path || entry.status !== 'done' || entry.removedFromSource || entry.sha256 !== expected))) {
    throw new Error('OCR 文本与源件记录不一致');
  }
  const stamp = fileStamp(inspectSafeCasePath(rootPath, path, 'file')!.stat);
  if (previous?.path !== path || previous.sha !== expected || previous.stamp !== stamp) {
    if (readSafeCaseFile(rootPath, path).sourceSha !== expected) throw new Error('OCR 源件已变更');
  }
  return { path, sha: expected, stamp };
}

/** 无版本旧候选在同步采纳时只读现件。简单 Word 正文沿用预览的段落、制表和结构分页。
 *  有修订、隐藏文字、可选分支等无法可靠还原正文的文件，提示重新提取。 */
function legacyProfilePages(source: string, buffer: Buffer): DocumentPage[] | undefined {
  if (/\.(txt|md|csv|json)$/i.test(source)) return splitPlainTextByLines(buffer.toString('utf8'));
  if (!/\.docx$/i.test(source)) return;
  const main = 'word/document.xml';
  let seen = false;
  const part = unzipSync(buffer, { filter: entry => {
    if (entry.name !== main) return false;
    if (seen || entry.originalSize > 2_000_000) throw new Error('无法核实 Word 正文');
    seen = true;
    return true;
  } })[main];
  if (!part) return;
  const xml = strFromU8(part);
  const tags = scanXmlElementTags(xml);
  if (tags[0]?.qualifiedName !== 'w:document' || tags.some(tag =>
    /^(del|moveFrom|vanish|webHidden|AlternateContent|txbxContent|altChunk|fldChar)$/.test(tag.localName))) return;
  const body = /<w:body(?:\s[^>]*)?>([\s\S]*?)<\/w:body\s*>/.exec(xml)?.[1];
  if (!body) return;
  const pieces: string[] = [];
  for (const match of body.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t\s*>|<w:tab[\s/][^>]*>|<\/w:p\s*>/g)) {
    pieces.push(match[1] !== undefined ? decodeXmlEntities(match[1]) : match[0].startsWith('</') ? '\n\n' : '\t');
  }
  const text = pieces.join('').trim();
  return splitMarkdownIntoPages(text, Math.max(1, Math.ceil(text.length / 1800)));
}

/** 文件状态未变时可沿用上次摘要。OCR 文本还须核对生成时的 PDF。 */
export function profileSourceVersion(
  caseId: string, rootPath: string, source: string, doc?: CaseDocument, previous?: ProfileSourceVersion, readText = false
): ProfileSourceSnapshot | undefined {
  try {
    if (doc && doc.relPath.replace(/\\/g, '/').normalize('NFC') !== source.normalize('NFC')) return;
    const stat = inspectSafeCasePath(rootPath, source, 'file')!.stat;
    if (doc ? stat.size !== doc.sizeBytes : stat.size > MAX_PROFILE_DISK_BYTES) return;
    const stamp = fileStamp(stat);
    const checkOcr = source.startsWith(`${OCR_OUTPUT_DIR}/`) && /\.md$/i.test(source);
    if (!checkOcr && !readText && previous?.stamp === stamp) {
      return doc && previous.sha !== doc.sha256 ? undefined : { sha: previous.sha, stamp };
    }
    const snapshot = readSafeCaseFile(rootPath, source);
    const sha = snapshot.sourceSha;
    if (doc && sha !== doc.sha256) return;
    const ocr = checkOcr ? profileOcrOrigin(caseId, rootPath, source, snapshot.buffer, sha, previous?.ocr) : undefined;
    if (previous?.ocr && !ocr) return;
    if (readText) return { sha, stamp, ocr, pages: legacyProfilePages(source, snapshot.buffer) };
    return { sha, stamp, ocr };
  } catch {
    return;
  }
}

/** 仅当事人受我方地位影响，原被告互换不影响独立第三人的归属。 */
export function partyGrouping(field: ProfileExtractionField, position: PartyPosition): string {
  if (field === 'ourParties' || field === 'opponentParties') return position || 'unknown';
  if (field === 'thirdParties') return position === 'third_party' ? 'ours' : 'third';
  return '';
}

export function candidateBasis(
  version: ProfileSourceVersion, pageText: string | undefined, field: ProfileExtractionField, position: PartyPosition
): CandidateBasis {
  const inputs = [pageText, partyGrouping(field, position)];
  if (version.ocr) inputs.push(version.ocr.path.normalize('NFC'), version.ocr.sha);
  const context = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  return { ...version, context };
}
