import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CaseOcrBatchKind,
  CaseOcrFileEntry,
  CaseOcrRunRecord,
  CaseOcrStatusSummary
} from '@litigation/shared';
import { getCaseRow } from './db.js';
import { caseEvents } from './caseManager.js';
import { runtimeConfig } from './config.js';
import { getOcrGatewayApiKey, parsePdfWithMineru } from './mineruClient.js';
import { isIgnoredSyncNoiseFile } from './nutstoreGuard.js';

export const OCR_OUTPUT_DIR = 'OCR_Markdown';
export const OCR_MANIFEST_REL = `${OCR_OUTPUT_DIR}/.ocr-manifest.json`;
export const OCR_LOG_REL = `${OCR_OUTPUT_DIR}/_OCR识别日志.md`;

interface OcrOutputBasis {
  headerSha: string;
  textSha: string;
  textLength: number;
}

export type ProtectedCaseOcrFileEntry = CaseOcrFileEntry & {
  /** An observation hint only. Selected PDFs are always rehashed. */
  ctimeMs?: number;
  /** SHA of the last system-written MD at outputRelPath. */
  outputSha256?: string;
  /** 保存生成时的来源头与去空白正文的摘要，避免换行、扫描刷新或还原旧稿被当成手改。 */
  outputBasis?: OcrOutputBasis;
  priorOutputBases?: Record<string, OcrOutputBasis>;
  /** A human-edited prior output retained in place instead of being overwritten. */
  preservedManualRelPath?: string;
  /** 仅有原系统摘要可比时，才可证明另存前的旧路径是人工稿。 */
  priorOutputDigests?: Record<string, string>;
};

interface StoredManifest {
  schemaVersion: 1;
  caseId: string;
  outputDir: string;
  updatedAt: string;
  entries: ProtectedCaseOcrFileEntry[];
  runs: CaseOcrRunRecord[];
}

export interface CaseOcrDeps {
  parsePdf?: (
    pdfBuffer: Buffer,
    fileName: string,
    onProgress?: (msg: string) => void
  ) => Promise<{ markdown: string; pageCount: number }>;
  now?: () => Date;
}

export interface CaseOcrStreamHandlers {
  onStatus?: (data: {
    message: string;
    totalPending?: number;
    skippedCount?: number;
    currentIndex?: number;
  }) => void;
  onFileStart?: (data: {
    sourceRelPath: string;
    outputRelPath: string;
    batchKind: CaseOcrBatchKind;
    index: number;
    total: number;
  }) => void;
  onFileProgress?: (data: { sourceRelPath: string; message: string }) => void;
  onFileDone?: (data: { entry: CaseOcrFileEntry; index: number; total: number }) => void;
  onFileError?: (data: { sourceRelPath: string; error: string; index: number; total: number }) => void;
  onDone?: (data: { summary: CaseOcrStatusSummary; run: CaseOcrRunRecord | null; message: string }) => void;
  onError?: (error: string) => void;
}

export interface CaseOcrRunOptions extends CaseOcrStreamHandlers {
  folderRelPath: string;
  selectedPaths: string[];
  retryFailed?: boolean;
  /** Internal criminal-review adapter only: permits an exact root-level PDF group. */
  allowRootFolder?: boolean;
  /** Internal exact-file adapter: do not hash or mark unselected PDFs as removed. */
  restrictToSelectedPaths?: boolean;
  /** Optional cancellation signal checked between selected files. */
  signal?: AbortSignal;
}

const activeCaseOcrRuns = new Set<string>();

function computeBufferSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function formatLocalTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function isInFolder(relPath: string, folderRelPath: string): boolean {
  // The separator makes A and A-备份 separate scopes. Empty is an internal,
  // opt-in whole-root adapter used only for exact root-level criminal-review PDFs.
  if (!folderRelPath) return true;
  return relPath.startsWith(`${folderRelPath}/`);
}

function validateSourcePath(relPath: unknown): string {
  if (typeof relPath !== 'string' || !relPath || /[\\\0]/.test(relPath) || /^[a-z]:/i.test(relPath)) {
    throw new Error('请选择案卷内的具体文件夹或 PDF 文件');
  }
  const segments = relPath.split('/');
  if (segments.some(isIgnoredSyncNoiseFile) ||
      segments[0].toLowerCase() === OCR_OUTPUT_DIR.toLowerCase()) {
    throw new Error('不能选择根目录、隐藏目录、临时文件、冲突副本或 OCR 输出目录中的路径');
  }
  return relPath;
}

function resolveCaseRoot(rootPath: string): string {
  const stat = fs.lstatSync(rootPath, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`案件目录不存在、未挂载或不是普通文件夹：${rootPath}`);
  }
  return fs.realpathSync.native(rootPath);
}

function inspectCasePath(
  rootPath: string,
  relPath: string,
  kind: 'directory' | 'file',
  missing: 'reject' | 'allow' | 'createParents' = 'reject'
): { absPath: string; stat: fs.Stats } | null {
  if (resolveCaseRoot(rootPath) !== rootPath) throw new Error('案件目录已变化，请重新打开案件');
  const segments = relPath.split('/');
  let absPath = rootPath;
  for (const [index, segment] of segments.entries()) {
    const isLeaf = index === segments.length - 1;
    absPath = path.join(absPath, segment);
    let stat = fs.lstatSync(absPath, { throwIfNoEntry: false });
    if (!stat && missing !== 'reject') {
      const parent = path.dirname(absPath);
      if (fs.realpathSync.native(parent) !== parent) throw new Error(`路径名称必须与实际目录一致：${relPath}`);
      if (missing !== 'createParents' || isLeaf) return null;
      fs.mkdirSync(absPath);
      stat = fs.lstatSync(absPath);
    }
    const expectDirectory = !isLeaf || kind === 'directory';
    if (!stat || stat.isSymbolicLink() || (expectDirectory ? !stat.isDirectory() : !stat.isFile())) {
      throw new Error(`路径不存在、类型不符或包含符号链接：${relPath}`);
    }
    if (isLeaf) {
      if (fs.realpathSync.native(absPath) !== absPath) throw new Error(`路径名称必须与实际目录一致：${relPath}`);
      return { absPath, stat };
    }
  }
  return null;
}

function readCaseFile(rootPath: string, relPath: string): { buffer: Buffer; stat: fs.Stats } {
  const current = inspectCasePath(rootPath, relPath, 'file')!;
  const fd = fs.openSync(current.absPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    const checked = inspectCasePath(rootPath, relPath, 'file')!.stat;
    if (!stat.isFile() || stat.dev !== checked.dev || stat.ino !== checked.ino) {
      throw new Error(`文件已变化，请刷新后重试：${relPath}`);
    }
    return { buffer: fs.readFileSync(fd), stat };
  } finally {
    fs.closeSync(fd);
  }
}

function toOutputMdRelPath(sourceRelPath: string): string {
  return `${OCR_OUTPUT_DIR}/${sourceRelPath.replace(/\.pdf$/i, '')}.md`;
}

interface ScannedPdfFile {
  sourceRelPath: string;
  outputRelPath: string;
  sizeBytes: number;
  mtimeMs: number;
  ctimeMs: number;
}

function scanCasePdfFiles(rootPath: string, folderRelPath: string): ScannedPdfFile[] {
  const found: ScannedPdfFile[] = [];
  const walk = (relDir: string) => {
    const directory = inspectCasePath(rootPath, relDir, 'directory')!;
    const entries = fs.readdirSync(directory.absPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    for (const entry of entries) {
      if (isIgnoredSyncNoiseFile(entry.name) || entry.name.includes('\\') || entry.isSymbolicLink()) continue;
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(childRel);
      } else if (entry.isFile() && /\.pdf$/i.test(entry.name)) {
        const pdf = inspectCasePath(rootPath, childRel, 'file', 'allow');
        if (!pdf) continue;
        found.push({
          sourceRelPath: childRel,
          outputRelPath: toOutputMdRelPath(childRel),
          sizeBytes: pdf.stat.size,
          mtimeMs: Math.round(pdf.stat.mtimeMs),
          ctimeMs: pdf.stat.ctimeMs
        });
      }
    }
  };
  walk(folderRelPath);
  return found;
}

function readManifest(rootPath: string, caseId: string): StoredManifest {
  if (inspectCasePath(rootPath, OCR_MANIFEST_REL, 'file', 'allow')) {
    const { buffer } = readCaseFile(rootPath, OCR_MANIFEST_REL);
    try {
      const parsed = JSON.parse(buffer.toString('utf-8')) as Partial<StoredManifest> | null;
      if (Array.isArray(parsed?.entries)) {
        return {
          schemaVersion: 1,
          caseId,
          outputDir: OCR_OUTPUT_DIR,
          updatedAt: parsed.updatedAt || new Date().toISOString(),
          entries: parsed.entries,
          runs: Array.isArray(parsed.runs) ? parsed.runs : []
        };
      }
    } catch {
      // Preserve a corrupt manifest as backup rather than silently erasing history.
      try {
        atomicWrite(rootPath, `${OCR_MANIFEST_REL}.corrupt-${Date.now()}`, buffer.toString('utf-8'));
      } catch { /* ignore backup errors */ }
    }
  }
  return {
    schemaVersion: 1,
    caseId,
    outputDir: OCR_OUTPUT_DIR,
    updatedAt: new Date().toISOString(),
    entries: [],
    runs: []
  };
}

function atomicWrite(rootPath: string, relPath: string, content: string): void {
  inspectCasePath(rootPath, relPath, 'file', 'createParents');
  const filePath = path.join(rootPath, relPath);
  const tmpRelPath = `${path.posix.dirname(relPath)}/.ocr-${crypto.randomUUID()}.tmp`;
  const tmpPath = path.join(rootPath, tmpRelPath);
  const fd = fs.openSync(tmpPath, 'wx');
  let written = false;
  try {
    const temporaryFile = fs.fstatSync(fd);
    const checkTemporaryFile = () => {
      const current = inspectCasePath(rootPath, tmpRelPath, 'file')!.stat;
      if (current.dev !== temporaryFile.dev || current.ino !== temporaryFile.ino) {
        throw new Error(`临时输出路径已变化：${relPath}`);
      }
    };
    try {
      checkTemporaryFile();
      fs.writeFileSync(fd, content, 'utf-8');
      fs.fsyncSync(fd);
      inspectCasePath(rootPath, relPath, 'file', 'allow');
      checkTemporaryFile();
      fs.renameSync(tmpPath, filePath);
      written = true;
    } finally {
      if (!written) {
        try {
          checkTemporaryFile();
          fs.unlinkSync(tmpPath);
        } catch {
          // The path may have changed, so leave it untouched if it cannot be verified.
        }
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

function batchKindLabel(kind: CaseOcrBatchKind): string {
  if (kind === 'initial') return '初次识别';
  if (kind === 'updated') return '内容更新重识';
  return '后续新增增量';
}

function statusLabel(entry: CaseOcrFileEntry): string {
  if (entry.removedFromSource) return '源文件已移走/删除（保留已有 MD）';
  if (entry.status === 'done') return '已完成';
  if (entry.status === 'pending_new') return '待增量识别（新文件）';
  if (entry.status === 'pending_updated') return entry.error || '待重识（PDF已变更或输出 MD 已人工修改）';
  if (entry.status === 'pending_missing_output') return '待补生成（MD缺失）';
  return `上次失败：${entry.error || '未知错误'}`;
}

export function renderOcrLogMarkdown(caseName: string, manifest: StoredManifest): string {
  const activeEntries = manifest.entries.filter((e) => !e.removedFromSource);
  const doneCount = activeEntries.filter((e) => e.status === 'done').length;
  const pendingCount = activeEntries.filter((e) => e.status !== 'done').length;

  const lines: string[] = [
    `# ${caseName} · PDF OCR 识别日志`,
    '',
    `> 本目录（\`${OCR_OUTPUT_DIR}/\`）存放通过 PRO 4000 当前 OCR 转换得到的 Markdown 文本。识别时不指定模型，使用显卡上正在运行的 OCR。每次转换前会核对指纹与输出记录，识别所选文件夹中已勾选且仍待处理的 PDF。`,
    '',
    `- 案件名称：${caseName}`,
    `- 最近更新时间：${formatLocalTimestamp(manifest.updatedAt)}`,
    `- 当前在卷 PDF：${activeEntries.length} 份（已完成 ${doneCount} 份，待增量/重试 ${pendingCount} 份）`,
    '',
    '## 识别批次记录',
    ''
  ];

  if (manifest.runs.length === 0) {
    lines.push('暂无执行记录。', '');
  } else {
    const orderedRuns = [...manifest.runs].reverse();
    for (const run of orderedRuns) {
      const modeLabel = run.mode === 'initial' ? '初次 OCR' : '增量 OCR';
      const folderLabel = run.folderRelPath ? `｜${run.folderRelPath}` : '';
      lines.push(
        `### ${formatLocalTimestamp(run.finishedAt)}｜${modeLabel}${folderLabel}（新发现 ${run.detectedNewCount} 份，本次成功 ${run.convertedCount} 份，跳过 ${run.skippedCount} 份，失败 ${run.failedCount} 份）`,
        ''
      );
      if (run.convertedFiles.length > 0) {
        for (const f of run.convertedFiles) {
          lines.push(`- 已转换：\`${f}\``);
        }
      }
      if (run.failedFiles.length > 0) {
        for (const f of run.failedFiles) {
          lines.push(`- 失败：\`${f.sourceRelPath}\`（${f.error}）`);
        }
      }
      if (run.convertedFiles.length === 0 && run.failedFiles.length === 0) {
        lines.push('- 本次检查未发现新增或变更 PDF，全部跳过。');
      }
      lines.push('');
    }
  }

  lines.push(
    '## 文件识别台账',
    '',
    '| 源 PDF 文件 | 识别批次 | 首次发现时间 | 最近 OCR 完成时间 | 页数 | 输出 Markdown | 状态 |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  );

  const sortedEntries = [...manifest.entries].sort((a, b) => a.sourceRelPath.localeCompare(b.sourceRelPath, 'zh-CN'));
  if (sortedEntries.length === 0) {
    lines.push('| （暂无 PDF） | - | - | - | - | - | - |');
  } else {
    for (const entry of sortedEntries) {
      const esc = (v: string) => v.replace(/\|/g, '\\|');
      lines.push(
        `| \`${esc(entry.sourceRelPath)}\` | ${batchKindLabel(entry.batchKind)} | ${formatLocalTimestamp(entry.firstSeenAt)} | ${entry.lastOcrAt ? formatLocalTimestamp(entry.lastOcrAt) : '-'} | ${entry.pageCount ?? '-'} | \`${esc(entry.outputRelPath)}\` | ${esc(statusLabel(entry))} |`
      );
    }
  }
  lines.push('');
  return lines.join('\n');
}

function inspectOutputRecords(rootPath: string): void {
  inspectCasePath(rootPath, OCR_MANIFEST_REL, 'file', 'allow');
  inspectCasePath(rootPath, OCR_LOG_REL, 'file', 'allow');
}

function persistManifestAndLog(rootPath: string, caseName: string, manifest: StoredManifest): void {
  inspectOutputRecords(rootPath);
  manifest.updatedAt = new Date().toISOString();
  atomicWrite(rootPath, OCR_MANIFEST_REL, `${JSON.stringify(manifest, null, 2)}\n`);
  atomicWrite(rootPath, OCR_LOG_REL, renderOcrLogMarkdown(caseName, manifest));
}

function buildStatusSummary(
  caseId: string,
  caseName: string,
  folderRelPath: string,
  manifest: StoredManifest,
  running: boolean
): CaseOcrStatusSummary {
  const activeEntries = manifest.entries.filter((e) => !e.removedFromSource && isInFolder(e.sourceRelPath, folderRelPath));
  const doneCount = activeEntries.filter((e) => e.status === 'done').length;
  const failedCount = activeEntries.filter((e) => e.status === 'failed').length;
  const pendingCount = activeEntries.filter((e) => e.status !== 'done').length;

  return {
    caseId,
    caseName,
    folderRelPath,
    outputDirRelPath: OCR_OUTPUT_DIR,
    logRelPath: OCR_LOG_REL,
    running,
    totalPdfs: activeEntries.length,
    doneCount,
    pendingCount,
    failedCount,
    hasMineruKey: Boolean(getOcrGatewayApiKey()),
    allowCloudModels: runtimeConfig.allowCloudModels,
    entries: activeEntries.sort((a, b) => a.sourceRelPath.localeCompare(b.sourceRelPath, 'zh-CN')),
    runs: manifest.runs.filter((run) => run.folderRelPath &&
      (run.folderRelPath === folderRelPath || isInFolder(run.folderRelPath, folderRelPath))).reverse()
  };
}

function ocrHeader(buffer: Buffer): string {
  return buffer.toString('utf8').trimStart().split(/[\r\n]/, 1)[0].trimEnd();
}

const textDigest = (text: string) => computeBufferSha256(Buffer.from(text, 'utf8'));

function outputBasis(output: string): OcrOutputBasis {
  const header = output.split(/\r?\n/, 1)[0].trimEnd();
  const text = output.slice(header.length).replace(/\s/g, '');
  return { headerSha: textDigest(header), textSha: textDigest(text), textLength: text.length };
}

// 旧清单只有整稿摘要。只在内存中还原系统的行尾和段落，原稿保持原样。
// 无法在受限工作量内核清的旧排版仍随原 PDF 校验，不能据字节差异单独放行。
function legacyLayout(header: string, raw: string, originalSha: string): 'same' | 'changed' | 'uncertain' {
  const original = (body: string) => textDigest(header + '\n\n' + body + '\n') === originalSha;
  if (original(raw)) return 'same';
  const lines = raw.split('\n').map(line => line.trim()).filter(Boolean);
  const paragraphs = lines.join('\n');
  const compact = paragraphs.replace(/[^\S\n]|\u200b/g, '');
  if (original(paragraphs) || original(compact) || original(compact.replace(/\n/g, ''))) return 'same';
  // 每处换行都可能是原有段界或后加的软折行，同一篇可以有多段折行。
  // 只比较实际存在的段界，限制总次数和总文本量。超出时不能凭差异认定手改。
  const variants = compact === paragraphs ? [lines] : [lines, compact.split('\n')];
  const layouts = 2 ** (lines.length - 1);
  if (layouts > 2048 || layouts * variants.length * (header.length + raw.length) > 2_000_000) return 'uncertain';
  for (const parts of variants) {
    for (let breaks = 0; breaks < layouts; breaks++) {
      let body = parts[0];
      for (let i = 1; i < parts.length; i++) {
        body += (breaks & (1 << (i - 1)) ? '\n' : '') + parts[i];
      }
      if (original(body)) return 'same';
    }
  }
  return paragraphs === raw && compact === raw ? 'changed' : 'uncertain';
}

const pendingNote = /(?:待|未|需)(?:再|复|重新|人工)?(?:核|确认|校)/;
function confirmedEdit(note: string) {
  return !pendingNote.test(note) && /人工(?:核对|校对|修订|修正|修改|改)?[稿版]|已(?:核对|校对|复核|确认)/.test(note);
}

/** 先由调用方核对来源头和正文路径。字节有差异不等于改了正文。 */
export function isEditedOcrOutput(
  buffer: Buffer, originalSha: string, basis: OcrOutputBasis | undefined, recordedSource?: string, headerSource?: string
): boolean {
  const output = buffer.toString('utf8').replace(/\r\n?/g, '\n').trim();
  if (textDigest(output + '\n') === originalSha) return false;
  // 有机器头时，头前的题注不作为正文改动。缺头的独立重写稿仍可比对原正文。
  const header = headerSource ? output.match(/<!--\s*OCR_SOURCE[^\n]*/i)?.[0].trimEnd() : undefined;
  const raw = header ? output.slice(output.indexOf(header) + header.length).trim() : output;
  if (!raw) return false;
  const note = raw.match(/(?:^|\n)([^\n]+)$/)?.[1] || '';
  const withoutNote = raw.slice(0, raw.length - note.length).trimEnd();
  const remarks = header ? output.slice(0, output.indexOf(header)) + raw : raw;
  if (pendingNote.test(remarks.replace(/\s/g, ''))) return false;
  if (!basis) {
    if (!header) return true;
    const layout = legacyLayout(header, raw, originalSha);
    if (layout === 'same') return false;
    // 旧稿另存后，清单已指向新 PDF；仍可根据旧路径的原摘要认定明确的人工核对。
    if (note && withoutNote && legacyLayout(header, withoutNote, originalSha) === 'same') return confirmedEdit(note);
    return layout === 'changed' && headerSource === recordedSource;
  }
  if (header && basis.headerSha !== textDigest(header)) return false;
  const body = raw.replace(/\s/g, '');
  if (textDigest(body.slice(0, basis.textLength)) === basis.textSha) {
    return confirmedEdit(body.slice(basis.textLength));
  }
  if (textDigest(body.slice(-basis.textLength)) === basis.textSha) {
    return confirmedEdit(body.slice(0, -basis.textLength));
  }
  return true;
}

/** The MD header records the source actually converted, even after later scans. */
export function convertedSourceSha(buffer: Buffer, sourceRelPath: string): string | undefined {
  const header = ocrHeader(buffer);
  const prefix = `<!-- OCR_SOURCE: ${sourceRelPath} | SHA256: `;
  if (!header.startsWith(prefix) || !header.endsWith('-->')) return undefined;
  return /^([a-f0-9]{64}) \| PAGES: /.exec(header.slice(prefix.length))?.[1];
}

/** 旧清单可能已丢失。来源头必须与系统实际生成的正文路径相符。 */
export function readOcrOutputOrigin(buffer: Buffer, outputRelPath: string) {
  // 恢复旧稿时可能另加题注或前导空行，仍以完整机器头核对来源。
  const header = buffer.toString('utf8').match(/<!--\s*OCR_SOURCE[^\r\n]*/i)?.[0].trimEnd();
  if (!header) return;
  const source = /^<!-- OCR_SOURCE: (.+\.pdf) \| SHA256: /i.exec(header)?.[1];
  const sha = source && convertedSourceSha(Buffer.from(header), source);
  const canonical = source && toOutputMdRelPath(source).normalize('NFC').slice(0, -3);
  const output = outputRelPath.normalize('NFC');
  if (!source || !sha || !canonical || !output.startsWith(canonical) ||
      !/^(?:_系统更新_\d{8}T\d{6}Z(?:_\d+)?)*\.md$/.test(output.slice(canonical.length))) {
    throw new Error('OCR 来源头或正文路径待核对');
  }
  return { path: source, sha };
}

function computeReconciledEntries(
  rootPath: string,
  folderRelPath: string,
  manifest: StoredManifest,
  scanned: ScannedPdfFile[],
  nowIso: string,
  preserveUnselected = false,
  selectedPaths?: ReadonlySet<string>
): ProtectedCaseOcrFileEntry[] {
  const existingMap = new Map(manifest.entries.map((e) => [e.sourceRelPath, e]));
  const hasPriorRuns = manifest.runs.length > 0 || manifest.entries.some((e) => e.status === 'done');
  const nextEntries: ProtectedCaseOcrFileEntry[] = [];
  const seenPaths = new Set<string>();

  for (const file of scanned) {
    seenPaths.add(file.sourceRelPath);
    const prev = existingMap.get(file.sourceRelPath);
    const sha256 =
      !selectedPaths?.has(file.sourceRelPath) && prev && prev.sizeBytes === file.sizeBytes &&
      prev.mtimeMs === file.mtimeMs && prev.ctimeMs === file.ctimeMs && prev.sha256
        ? prev.sha256
        : computeBufferSha256(readCaseFile(rootPath, file.sourceRelPath).buffer);

    if (!prev) {
      nextEntries.push({
        ...file,
        sha256,
        firstSeenAt: nowIso,
        batchKind: hasPriorRuns ? 'incremental' : 'initial',
        status: 'pending_new'
      });
      continue;
    }

    // outputRelPath is the current system version, not necessarily the legacy
    // canonical path. A prior human-edited canonical file remains untouched.
    const outputRelPath = prev.outputRelPath || file.outputRelPath;
    const entry = { ...prev, ...file, sha256, outputRelPath, removedFromSource: false };
    const output = inspectCasePath(rootPath, outputRelPath, 'file', 'allow');
    if (prev.status === 'failed' && prev.sha256 === sha256) {
      nextEntries.push(entry); // unchanged failures require explicit retry
      continue;
    }
    if (!prev.lastOcrAt && !prev.outputSha256 && (prev.status === 'pending_new' || prev.status === 'failed')) {
      nextEntries.push({ ...entry, status: 'pending_new', error: undefined });
      continue;
    }
    if (!output) {
      nextEntries.push({ ...entry, status: 'pending_missing_output', error: '目标 MD 文件缺失，需重新生成' });
      continue;
    }
    const bytes = readCaseFile(rootPath, outputRelPath).buffer;
    const modified = prev.outputSha256 && prev.outputSha256 !== computeBufferSha256(bytes);
    const outdated = convertedSourceSha(bytes, file.sourceRelPath) !== sha256;
    nextEntries.push({
      ...entry,
      batchKind: modified || outdated ? 'updated' : entry.batchKind,
      status: modified || outdated ? 'pending_updated' : 'done',
      error: modified ? '输出 MD 已人工修改；再次转换将保留人工版并生成系统更新版本'
        : outdated ? 'PDF 与上次识别的来源不一致，需重新识别' : undefined
    });
  }

  for (const prev of manifest.entries) {
    if (preserveUnselected && !seenPaths.has(prev.sourceRelPath)) {
      nextEntries.push(prev);
    } else if (!isInFolder(prev.sourceRelPath, folderRelPath)) {
      nextEntries.push(prev);
    } else if (!seenPaths.has(prev.sourceRelPath) && (prev.status === 'done' || prev.lastOcrAt)) {
      nextEntries.push({ ...prev, removedFromSource: true });
    }
  }

  return nextEntries;
}

export function getCaseOcrStatus(caseId: string, folderRelPath: string, deps?: CaseOcrDeps): CaseOcrStatusSummary {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  validateSourcePath(folderRelPath);
  const rootPath = resolveCaseRoot(row.rootPath);
  const scanned = scanCasePdfFiles(rootPath, folderRelPath);
  inspectOutputRecords(rootPath);
  const nowIso = (deps?.now?.() ?? new Date()).toISOString();
  const manifest = readManifest(rootPath, caseId);
  manifest.entries = computeReconciledEntries(rootPath, folderRelPath, manifest, scanned, nowIso);
  return buildStatusSummary(caseId, row.profile.caseName, folderRelPath, manifest, activeCaseOcrRuns.has(rootPath));
}

function buildMarkdownDocument(entry: CaseOcrFileEntry, pageCount: number, markdownBody: string, finishedAt: string): string {
  const trimmedBody = markdownBody.trim();
  return [
    `<!-- OCR_SOURCE: ${entry.sourceRelPath} | SHA256: ${entry.sha256} | PAGES: ${pageCount} | OCR_AT: ${formatLocalTimestamp(finishedAt)} -->`,
    '',
    trimmedBody,
    ''
  ].join('\n');
}

function nextSystemUpdatePath(rootPath: string, outputRelPath: string, nowIso: string): string {
  const extension = path.posix.extname(outputRelPath) || '.md';
  const stem = outputRelPath.slice(0, -extension.length);
  const timestamp = nowIso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const base = `${stem}_系统更新_${timestamp}`;
  for (let index = 0; ; index += 1) {
    const candidate = `${base}${index ? `_${index + 1}` : ''}${extension}`;
    if (!inspectCasePath(rootPath, candidate, 'file', 'allow')) return candidate;
  }
}

function protectHumanModifiedOutput(rootPath: string, entry: ProtectedCaseOcrFileEntry, nowIso: string): void {
  // 仅在分配正文名时预留根目录日志的大小写别名，避免已有日志被按别名检查。
  if (entry.outputRelPath.toLowerCase() === OCR_LOG_REL.toLowerCase()) {
    entry.outputRelPath = nextSystemUpdatePath(rootPath, entry.outputRelPath, nowIso);
    entry.outputSha256 = undefined;
    entry.outputBasis = undefined;
    return;
  }
  const current = inspectCasePath(rootPath, entry.outputRelPath, 'file', 'allow');
  if (!current) return;
  const bytes = readCaseFile(rootPath, entry.outputRelPath).buffer;
  // Legacy output without a recorded checksum can be read, but not claimed for overwrite.
  if (entry.outputSha256 && entry.outputSha256 === computeBufferSha256(bytes) &&
      convertedSourceSha(bytes, entry.sourceRelPath)) return;
  const preserved = entry.outputRelPath;
  if (entry.outputSha256 && /^[a-f0-9]{64}$/i.test(entry.outputSha256) &&
      entry.outputSha256 !== computeBufferSha256(bytes)) {
    if (entry.outputBasis) entry.priorOutputBases = { ...entry.priorOutputBases, [preserved]: entry.outputBasis };
    entry.priorOutputDigests = { ...entry.priorOutputDigests, [preserved]: entry.outputSha256 };
  }
  entry.preservedManualRelPath = preserved;
  entry.outputRelPath = nextSystemUpdatePath(rootPath, preserved, nowIso);
  entry.outputSha256 = undefined;
  entry.outputBasis = undefined;
  entry.error = `已保留人工修改版本 ${preserved}，本次写入新的系统更新版本`;
}

export async function runCaseIncrementalOcr(
  caseId: string,
  options: CaseOcrRunOptions,
  deps?: CaseOcrDeps
): Promise<{ summary: CaseOcrStatusSummary; run: CaseOcrRunRecord | null; message: string }> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const allowRootFolder = options?.allowRootFolder === true && options?.folderRelPath === '.';
  const folderRelPath = allowRootFolder ? '' : validateSourcePath(options?.folderRelPath);
  if (!Array.isArray(options.selectedPaths) || options.selectedPaths.length === 0) {
    throw new Error('请至少勾选一份待转换 PDF');
  }
  const selectedPaths = new Set(options.selectedPaths.map((value) => {
    const relPath = validateSourcePath(value);
    if (!isInFolder(relPath, folderRelPath) || !/\.pdf$/i.test(relPath)) {
      throw new Error(`勾选项不是所选文件夹内的 PDF：${relPath}`);
    }
    return relPath;
  }));
  const rootPath = resolveCaseRoot(row.rootPath);
  if (activeCaseOcrRuns.has(rootPath)) {
    throw new Error('当前案件正在执行 PDF OCR 转换，请等待本轮完成');
  }

  activeCaseOcrRuns.add(rootPath);
  try {
    const getNow = () => (deps?.now?.() ?? new Date()).toISOString();
    const startedAt = getNow();
    const scannedAll = scanCasePdfFiles(rootPath, folderRelPath);
    const scanned = options.restrictToSelectedPaths ? scannedAll.filter((file) => selectedPaths.has(file.sourceRelPath)) : scannedAll;
    const scannedPaths = new Set(scanned.map((file) => file.sourceRelPath));
    for (const relPath of selectedPaths) {
      if (!scannedPaths.has(relPath)) throw new Error(`所选 PDF 已变化或不可用，请刷新后重试：${relPath}`);
    }
    inspectOutputRecords(rootPath);
    const manifest = readManifest(rootPath, caseId);
    const hadAnyCompleted = manifest.runs.some((r) => r.convertedCount > 0) || manifest.entries.some((e) => e.status === 'done');
    manifest.entries = computeReconciledEntries(rootPath, folderRelPath, manifest, scanned, startedAt, options.restrictToSelectedPaths === true, selectedPaths);

    const pendingEntries = manifest.entries.filter((entry) => selectedPaths.has(entry.sourceRelPath) &&
      entry.status !== 'done' && (entry.status !== 'failed' || options.retryFailed === true));
    const skippedCount = selectedPaths.size - pendingEntries.length;

    if (pendingEntries.length === 0) {
      if (inspectCasePath(rootPath, OCR_OUTPUT_DIR, 'directory', 'allow')) {
        persistManifestAndLog(rootPath, row.profile.caseName, manifest);
      }
      const message = '勾选的 PDF 均已完成或未开启失败项重试';
      const summary = buildStatusSummary(caseId, row.profile.caseName, folderRelPath, manifest, false);
      options.onDone?.({ summary, run: null, message });
      return { summary, run: null, message };
    }

    const parsePdf = deps?.parsePdf ?? parsePdfWithMineru;
    if (!deps?.parsePdf) {
      if (!runtimeConfig.allowCloudModels) {
        throw new Error('隐私模式已禁止云端处理，不能调用远程 OCR');
      }
      if (!getOcrGatewayApiKey()) {
        throw new Error('尚未配置 OCR 密钥，请先在右上角「设置」填写，或配置本机 ~/.config/lianyue-ocr');
      }
    }
    for (const entry of pendingEntries) {
      protectHumanModifiedOutput(rootPath, entry, startedAt);
      inspectCasePath(rootPath, entry.outputRelPath, 'file', 'allow');
    }
    options.onStatus?.({
      message: `本次将转换已勾选的 ${pendingEntries.length} 份 PDF，跳过 ${skippedCount} 份`,
      totalPending: pendingEntries.length,
      skippedCount
    });

    const convertedFiles: string[] = [];
    const failedFiles: Array<{ sourceRelPath: string; error: string }> = [];
    const newEntriesCount = pendingEntries.filter((e) => e.status === 'pending_new').length;

    for (let i = 0; i < pendingEntries.length; i++) {
      if (options.signal?.aborted) {
        throw new DOMException('OCR 已取消', 'AbortError');
      }
      const entry = pendingEntries[i];
      options.onFileStart?.({
        sourceRelPath: entry.sourceRelPath,
        outputRelPath: entry.outputRelPath,
        batchKind: entry.batchKind,
        index: i + 1,
        total: pendingEntries.length
      });
      options.onStatus?.({
        message: `正在转换 (${i + 1}/${pendingEntries.length})：${entry.sourceRelPath}`,
        totalPending: pendingEntries.length,
        skippedCount,
        currentIndex: i + 1
      });

      try {
        inspectOutputRecords(rootPath);
        inspectCasePath(rootPath, entry.outputRelPath, 'file', 'allow');
        const { buffer: pdfBuffer, stat: original } = readCaseFile(rootPath, entry.sourceRelPath);
        if (computeBufferSha256(pdfBuffer) !== entry.sha256) {
          throw new Error('PDF 内容已变化，请刷新后重试');
        }
        const result = await parsePdf(pdfBuffer, path.basename(entry.sourceRelPath), (msg) => {
          options.onFileProgress?.({ sourceRelPath: entry.sourceRelPath, message: msg });
        });
        const current = inspectCasePath(rootPath, entry.sourceRelPath, 'file')!.stat;
        if (current.dev !== original.dev || current.ino !== original.ino ||
            current.size !== original.size || current.mtimeMs !== original.mtimeMs || current.ctimeMs !== original.ctimeMs) {
          throw new Error('PDF 在转换期间已变化，请刷新后重试');
        }
        const finishedAt = getNow();
        inspectOutputRecords(rootPath);
        protectHumanModifiedOutput(rootPath, entry, finishedAt);
        inspectCasePath(rootPath, entry.outputRelPath, 'file', 'allow');
        const outputDocument = buildMarkdownDocument(entry, result.pageCount, result.markdown, finishedAt);
        atomicWrite(rootPath, entry.outputRelPath, outputDocument);
        entry.outputSha256 = textDigest(outputDocument);
        entry.outputBasis = outputBasis(outputDocument);

        entry.status = 'done';
        entry.lastOcrAt = finishedAt;
        entry.pageCount = result.pageCount;
        entry.error = undefined;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        entry.status = 'failed';
        entry.error = errMsg;
        failedFiles.push({ sourceRelPath: entry.sourceRelPath, error: errMsg });
        try {
          persistManifestAndLog(rootPath, row.profile.caseName, manifest);
        } catch { /* keep loop resilient */ }
        options.onFileError?.({
          sourceRelPath: entry.sourceRelPath,
          error: errMsg,
          index: i + 1,
          total: pendingEntries.length
        });
        continue;
      }
      convertedFiles.push(entry.sourceRelPath);
      persistManifestAndLog(rootPath, row.profile.caseName, manifest);
      caseEvents.emit('case_update', { caseId, type: 'doc_created', fileName: path.basename(entry.outputRelPath) });
      options.onFileDone?.({ entry: { ...entry }, index: i + 1, total: pendingEntries.length });
    }

    const run: CaseOcrRunRecord = {
      runId: `ocr_${crypto.randomUUID().slice(0, 8)}`,
      folderRelPath,
      startedAt,
      finishedAt: getNow(),
      mode: hadAnyCompleted ? 'incremental' : 'initial',
      detectedNewCount: newEntriesCount,
      convertedCount: convertedFiles.length,
      skippedCount,
      failedCount: failedFiles.length,
      convertedFiles,
      failedFiles
    };
    manifest.runs.push(run);
    persistManifestAndLog(rootPath, row.profile.caseName, manifest);
    caseEvents.emit('case_update', { caseId, type: 'doc_created' });

    const summary = buildStatusSummary(caseId, row.profile.caseName, folderRelPath, manifest, false);
    const message = `转换完成，成功 ${convertedFiles.length} 份，失败 ${failedFiles.length} 份，跳过 ${skippedCount} 份`;
    options.onDone?.({ summary, run, message });
    return { summary, run, message };
  } finally {
    activeCaseOcrRuns.delete(rootPath);
  }
}
