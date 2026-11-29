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
import { caseEvents, resolveSafeCasePath } from './caseManager.js';
import { getEffectiveMineruApiKey, runtimeConfig } from './config.js';
import { parsePdfWithMineru } from './mineruClient.js';

export const OCR_OUTPUT_DIR = 'OCR_Markdown';
export const OCR_MANIFEST_REL = `${OCR_OUTPUT_DIR}/.ocr-manifest.json`;
export const OCR_LOG_REL = `${OCR_OUTPUT_DIR}/_OCR识别日志.md`;

interface StoredManifest {
  schemaVersion: 1;
  caseId: string;
  outputDir: string;
  updatedAt: string;
  entries: CaseOcrFileEntry[];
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

export function toOutputMdRelPath(sourceRelPath: string): string {
  const clean = sourceRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const withoutExt = clean.replace(/\.pdf$/i, '');
  return `${OCR_OUTPUT_DIR}/${withoutExt}.md`;
}

interface ScannedPdfFile {
  sourceRelPath: string;
  outputRelPath: string;
  absPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

export function scanCasePdfFiles(rootPath: string): ScannedPdfFile[] {
  const found: ScannedPdfFile[] = [];
  const walk = (absDir: string, relDir: string, depth: number) => {
    if (depth > 12) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      if (depth === 0 && entry.isDirectory() && entry.name === OCR_OUTPUT_DIR) continue;
      const childAbs = path.join(absDir, entry.name);
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(childAbs, childRel, depth + 1);
      } else if (entry.isFile() && /\.pdf$/i.test(entry.name)) {
        try {
          const stat = fs.statSync(childAbs);
          found.push({
            sourceRelPath: childRel,
            outputRelPath: toOutputMdRelPath(childRel),
            absPath: childAbs,
            sizeBytes: stat.size,
            mtimeMs: Math.round(stat.mtimeMs)
          });
        } catch {
          // ignore transient unreadable files
        }
      }
    }
  };
  walk(rootPath, '', 0);
  return found;
}

function readManifest(rootPath: string, caseId: string): StoredManifest {
  const manifestAbs = path.join(rootPath, OCR_MANIFEST_REL);
  if (fs.existsSync(manifestAbs)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestAbs, 'utf-8')) as Partial<StoredManifest>;
      if (Array.isArray(parsed.entries)) {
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
      // fall through to clean manifest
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

function atomicWrite(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf-8');
  fs.renameSync(tmp, filePath);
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
  if (entry.status === 'pending_updated') return '待重识（PDF已变更）';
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
    `> 本目录（\`${OCR_OUTPUT_DIR}/\`）存放通过 Pro 4000 MinerU 远程 OCR 转换得到的 Markdown 文本。再次执行转换时，系统会对比文件指纹与输出记录，**仅对新增或变更的 PDF 执行增量识别，不生成重复 MD 文件**。`,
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
      const modeLabel = run.mode === 'initial' ? '初次全量 OCR' : '增量 OCR';
      lines.push(
        `### ${formatLocalTimestamp(run.finishedAt)}｜${modeLabel}（新发现 ${run.detectedNewCount} 份，本次成功 ${run.convertedCount} 份，跳过已有 ${run.skippedCount} 份，失败 ${run.failedCount} 份）`,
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

function persistManifestAndLog(rootPath: string, caseName: string, manifest: StoredManifest): void {
  manifest.updatedAt = new Date().toISOString();
  atomicWrite(path.join(rootPath, OCR_MANIFEST_REL), `${JSON.stringify(manifest, null, 2)}\n`);
  atomicWrite(path.join(rootPath, OCR_LOG_REL), renderOcrLogMarkdown(caseName, manifest));
}

function buildStatusSummary(
  caseId: string,
  caseName: string,
  manifest: StoredManifest
): CaseOcrStatusSummary {
  const activeEntries = manifest.entries.filter((e) => !e.removedFromSource);
  const doneCount = activeEntries.filter((e) => e.status === 'done').length;
  const failedCount = activeEntries.filter((e) => e.status === 'failed').length;
  const pendingCount = activeEntries.filter((e) => e.status !== 'done').length;

  return {
    caseId,
    caseName,
    outputDirRelPath: OCR_OUTPUT_DIR,
    logRelPath: OCR_LOG_REL,
    running: activeCaseOcrRuns.has(caseId),
    totalPdfs: activeEntries.length,
    doneCount,
    pendingCount,
    failedCount,
    hasMineruKey: Boolean(getEffectiveMineruApiKey()),
    allowCloudModels: runtimeConfig.allowCloudModels,
    entries: activeEntries.sort((a, b) => a.sourceRelPath.localeCompare(b.sourceRelPath, 'zh-CN')),
    runs: [...manifest.runs].reverse()
  };
}

function computeReconciledEntries(
  rootPath: string,
  manifest: StoredManifest,
  nowIso: string
): CaseOcrFileEntry[] {
  const scanned = scanCasePdfFiles(rootPath);
  const existingMap = new Map(manifest.entries.map((e) => [e.sourceRelPath, e]));
  const hasPriorRuns = manifest.runs.length > 0 || manifest.entries.some((e) => e.status === 'done');
  const nextEntries: CaseOcrFileEntry[] = [];
  const seenPaths = new Set<string>();

  for (const file of scanned) {
    seenPaths.add(file.sourceRelPath);
    const prev = existingMap.get(file.sourceRelPath);
    const sha256 =
      prev && prev.sizeBytes === file.sizeBytes && prev.mtimeMs === file.mtimeMs && prev.sha256
        ? prev.sha256
        : computeBufferSha256(fs.readFileSync(file.absPath));
    const outputAbs = resolveSafeCasePath(rootPath, file.outputRelPath);
    const outputExists = fs.existsSync(outputAbs) && fs.statSync(outputAbs).isFile();

    if (!prev) {
      nextEntries.push({
        sourceRelPath: file.sourceRelPath,
        outputRelPath: file.outputRelPath,
        sha256,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        firstSeenAt: nowIso,
        batchKind: hasPriorRuns ? 'incremental' : 'initial',
        status: 'pending_new'
      });
      continue;
    }

    if (prev.status === 'done' && prev.sha256 === sha256) {
      nextEntries.push({
        ...prev,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        removedFromSource: false,
        status: outputExists ? 'done' : 'pending_missing_output',
        error: outputExists ? undefined : '目标 MD 文件缺失，需重新生成'
      });
      continue;
    }

    if (prev.sha256 !== sha256) {
      nextEntries.push({
        ...prev,
        sha256,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        removedFromSource: false,
        batchKind: prev.status === 'done' ? 'updated' : prev.batchKind,
        status: prev.status === 'done' ? 'pending_updated' : 'pending_new',
        error: undefined
      });
      continue;
    }

    // Previously failed with unchanged sha256
    nextEntries.push({
      ...prev,
      sizeBytes: file.sizeBytes,
      mtimeMs: file.mtimeMs,
      removedFromSource: false,
      status: prev.status
    });
  }

  for (const prev of manifest.entries) {
    if (!seenPaths.has(prev.sourceRelPath) && prev.status === 'done') {
      nextEntries.push({
        ...prev,
        removedFromSource: true
      });
    }
  }

  return nextEntries;
}

export function getCaseOcrStatus(caseId: string, deps?: CaseOcrDeps): CaseOcrStatusSummary {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  if (!fs.existsSync(row.rootPath)) {
    throw new Error(`案件目录不存在或未挂载：${row.rootPath}`);
  }
  const nowIso = (deps?.now?.() ?? new Date()).toISOString();
  const manifest = readManifest(row.rootPath, caseId);
  manifest.entries = computeReconciledEntries(row.rootPath, manifest, nowIso);
  return buildStatusSummary(caseId, row.profile.caseName, manifest);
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

export async function runCaseIncrementalOcr(
  caseId: string,
  handlers: CaseOcrStreamHandlers = {},
  deps?: CaseOcrDeps
): Promise<{ summary: CaseOcrStatusSummary; run: CaseOcrRunRecord | null; message: string }> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  if (!fs.existsSync(row.rootPath)) {
    throw new Error(`案件目录不存在或未挂载：${row.rootPath}`);
  }
  if (activeCaseOcrRuns.has(caseId)) {
    throw new Error('当前案件正在执行 PDF OCR 转换，请等待本轮完成');
  }

  const parsePdf = deps?.parsePdf ?? parsePdfWithMineru;
  if (!deps?.parsePdf) {
    if (!runtimeConfig.allowCloudModels) {
      throw new Error('隐私模式已禁止云端处理，不能调用远程 MinerU OCR');
    }
    if (!getEffectiveMineruApiKey()) {
      throw new Error('尚未配置个人 Key 或 MinerU OCR Key，请先在右上角「设置」填写');
    }
  }

  activeCaseOcrRuns.add(caseId);
  try {
    const getNow = () => (deps?.now?.() ?? new Date()).toISOString();
    const startedAt = getNow();
    const manifest = readManifest(row.rootPath, caseId);
    const hadAnyCompleted = manifest.runs.some((r) => r.convertedCount > 0) || manifest.entries.some((e) => e.status === 'done');
    manifest.entries = computeReconciledEntries(row.rootPath, manifest, startedAt);

    const activeEntries = manifest.entries.filter((e) => !e.removedFromSource);
    const pendingEntries = activeEntries.filter((e) => e.status !== 'done');
    const skippedCount = activeEntries.length - pendingEntries.length;

    if (pendingEntries.length === 0) {
      if (fs.existsSync(path.join(row.rootPath, OCR_OUTPUT_DIR))) {
        persistManifestAndLog(row.rootPath, row.profile.caseName, manifest);
      }
      const message =
        activeEntries.length === 0
          ? '本案目录下暂未发现 PDF 文件'
          : `全部 ${activeEntries.length} 份 PDF 均已转换完成，本次无需重复 OCR`;
      const summary = buildStatusSummary(caseId, row.profile.caseName, manifest);
      handlers.onDone?.({ summary, run: null, message });
      return { summary, run: null, message };
    }

    fs.mkdirSync(path.join(row.rootPath, OCR_OUTPUT_DIR), { recursive: true });
    handlers.onStatus?.({
      message: `已识别到 ${pendingEntries.length} 份待转换 PDF（跳过已完成 ${skippedCount} 份），准备调用 MinerU 串行识别…`,
      totalPending: pendingEntries.length,
      skippedCount
    });

    const convertedFiles: string[] = [];
    const failedFiles: Array<{ sourceRelPath: string; error: string }> = [];
    const newEntriesCount = pendingEntries.filter((e) => e.status === 'pending_new').length;

    for (let i = 0; i < pendingEntries.length; i++) {
      const entry = pendingEntries[i];
      handlers.onFileStart?.({
        sourceRelPath: entry.sourceRelPath,
        outputRelPath: entry.outputRelPath,
        batchKind: entry.batchKind,
        index: i + 1,
        total: pendingEntries.length
      });
      handlers.onStatus?.({
        message: `正在转换 (${i + 1}/${pendingEntries.length})：${entry.sourceRelPath}`,
        totalPending: pendingEntries.length,
        skippedCount,
        currentIndex: i + 1
      });

      try {
        const pdfAbs = resolveSafeCasePath(row.rootPath, entry.sourceRelPath);
        const pdfBuffer = fs.readFileSync(pdfAbs);
        const result = await parsePdf(pdfBuffer, path.basename(entry.sourceRelPath), (msg) => {
          handlers.onFileProgress?.({ sourceRelPath: entry.sourceRelPath, message: msg });
        });
        const finishedAt = getNow();
        const outAbs = resolveSafeCasePath(row.rootPath, entry.outputRelPath);
        atomicWrite(outAbs, buildMarkdownDocument(entry, result.pageCount, result.markdown, finishedAt));

        entry.status = 'done';
        entry.lastOcrAt = finishedAt;
        entry.pageCount = result.pageCount;
        entry.error = undefined;
        convertedFiles.push(entry.sourceRelPath);

        persistManifestAndLog(row.rootPath, row.profile.caseName, manifest);
        caseEvents.emit('case_update', { caseId, type: 'doc_created', fileName: path.basename(entry.outputRelPath) });
        handlers.onFileDone?.({ entry: { ...entry }, index: i + 1, total: pendingEntries.length });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        entry.status = 'failed';
        entry.error = errMsg;
        failedFiles.push({ sourceRelPath: entry.sourceRelPath, error: errMsg });

        persistManifestAndLog(row.rootPath, row.profile.caseName, manifest);
        handlers.onFileError?.({
          sourceRelPath: entry.sourceRelPath,
          error: errMsg,
          index: i + 1,
          total: pendingEntries.length
        });
      }
    }

    const run: CaseOcrRunRecord = {
      runId: `ocr_${crypto.randomUUID().slice(0, 8)}`,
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
    persistManifestAndLog(row.rootPath, row.profile.caseName, manifest);
    caseEvents.emit('case_update', { caseId, type: 'doc_created' });

    const summary = buildStatusSummary(caseId, row.profile.caseName, manifest);
    const message =
      failedFiles.length > 0
        ? `本次转换完成：成功 ${convertedFiles.length} 份，失败 ${failedFiles.length} 份，跳过已有 ${skippedCount} 份`
        : `转换完成：新增/更新 ${convertedFiles.length} 份 PDF 为 Markdown，跳过已有 ${skippedCount} 份，日志已写入 ${OCR_LOG_REL}`;
    handlers.onDone?.({ summary, run, message });
    return { summary, run, message };
  } finally {
    activeCaseOcrRuns.delete(caseId);
  }
}
