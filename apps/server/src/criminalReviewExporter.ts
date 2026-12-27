import crypto from 'node:crypto';
import { atomicPublishImmutableFile, discardVerifiedSyncFile, syncFileIdentity, withVerifiedSyncDirectory } from './nutstoreGuard.js';
import fs from 'node:fs';
import { syncFileCleanup } from './syncFileCleanup.js';
import path from 'node:path';
import {
  CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES,
  type CriminalReviewArtifactKind,
  type CriminalReviewArtifactRecord,
  type CriminalReviewRunFile,
  type CriminalReviewRunRecord,
  type CriminalReviewSourceRef
} from '@litigation/shared';

export interface CriminalReviewArtifactDraftSection {
  heading: string;
  paragraphs: string[];
  sourceRefs?: CriminalReviewSourceRef[];
}

export const CRIMINAL_REVIEW_ROOT = '05_办案工作底稿/刑事阅卷';
export const CRIMINAL_REVIEW_ACTIVE_POINTER = `${CRIMINAL_REVIEW_ROOT}/.active.json`;

export interface CriminalReviewArtifactDraft {
  kind: CriminalReviewArtifactKind;
  sections: CriminalReviewArtifactDraftSection[];
}

export function sha256(buffer: Buffer | string): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function validateReviewRelativePath(relPath: unknown, allowInternalMetadata = false): string {
  if (typeof relPath !== 'string' || !relPath || /[\\\0]/.test(relPath) || relPath.startsWith('/') || /^[a-z]:/i.test(relPath)) {
    throw new Error('路径必须是案件根目录内的相对路径');
  }
  const segments = relPath.split('/');
  const allowedHiddenSegment = (segment: string, index: number) => allowInternalMetadata && index === segments.length - 1 &&
    (segment === '.active.json' || segment === '.ocr-manifest.json' || /^\.criminal-review-[a-f0-9-]+\.tmp$/i.test(segment));
  if (segments.some((segment, index) => !segment || segment === '.' || segment === '..' || (segment.startsWith('.') && !allowedHiddenSegment(segment, index)))) {
    throw new Error(`路径包含空段、隐藏段或越界段：${relPath}`);
  }
  return relPath;
}

function resolveCaseRoot(rootPath: string): string {
  const stat = fs.lstatSync(rootPath, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('案件目录不存在、未挂载或不是普通文件夹');
  const real = fs.realpathSync.native(rootPath);
  if (real !== rootPath) throw new Error('案件根目录已变化，请重新打开案件');
  return real;
}

export function inspectReviewCasePath(
  rootPath: string,
  relPath: string,
  kind: 'file' | 'directory',
  missing: 'reject' | 'allow' | 'createParents' = 'reject'
): { absPath: string; stat: fs.Stats } | null {
  resolveCaseRoot(rootPath);
  validateReviewRelativePath(relPath, true);
  const segments = relPath.split('/');
  let absPath = rootPath;
  for (const [index, segment] of segments.entries()) {
    const leaf = index === segments.length - 1;
    absPath = path.join(absPath, segment);
    let stat = fs.lstatSync(absPath, { throwIfNoEntry: false });
    if (!stat) {
      if (missing === 'reject') throw new Error(`路径不存在：${relPath}`);
      if (leaf || missing !== 'createParents') return null;
      fs.mkdirSync(absPath);
      stat = fs.lstatSync(absPath);
    }
    const expectDirectory = !leaf || kind === 'directory';
    if (stat.isSymbolicLink() || (expectDirectory ? !stat.isDirectory() : !stat.isFile())) {
      throw new Error(`路径类型不符或包含符号链接：${relPath}`);
    }
    if (leaf) {
      if (fs.realpathSync.native(absPath) !== absPath) throw new Error(`路径名称必须与实际名称一致：${relPath}`);
      return { absPath, stat };
    }
  }
  return null;
}

export function readReviewCaseFile(rootPath: string, relPath: string): { buffer: Buffer; stat: fs.Stats } {
  const inspected = inspectReviewCasePath(rootPath, relPath, 'file')!;
  const fd = fs.openSync(inspected.absPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    const checked = inspectReviewCasePath(rootPath, relPath, 'file')!.stat;
    if (!stat.isFile() || stat.dev !== checked.dev || stat.ino !== checked.ino) throw new Error(`文件在读取前已变化：${relPath}`);
    return { buffer: fs.readFileSync(fd), stat };
  } finally {
    fs.closeSync(fd);
  }
}

interface PublishedWrite {
  relPath: string;
  stat: fs.Stats;
  digest: string;
  previous?: Buffer;
  markdown?: { version: string; parent: fs.Stats };
}

function sameFile(a: fs.Stats, b: fs.Stats) {
  return a.dev === b.dev && a.ino === b.ino;
}

export function atomicWriteReviewFile(
  rootPath: string, relPath: string, content: string | Buffer,
  journal?: PublishedWrite[], expected?: string | null
): void {
  validateReviewRelativePath(relPath, true);
  inspectReviewCasePath(rootPath, relPath, 'file', 'createParents');
  if (/\.md$/i.test(relPath)) return publishMarkdown(rootPath, relPath, content, expected ?? null, journal);
  const directory = path.posix.dirname(relPath);
  const tempRel = `${directory}/.criminal-review-${crypto.randomUUID()}.tmp`;
  const tempAbs = path.join(rootPath, tempRel);
  const targetAbs = path.join(rootPath, relPath);
  const fd = fs.openSync(tempAbs, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  let renamed = false;
  let tempStat: fs.Stats | undefined;
  try {
    tempStat = fs.fstatSync(fd);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    const tempChecked = inspectReviewCasePath(rootPath, tempRel, 'file')!.stat;
    if (tempChecked.dev !== tempStat.dev || tempChecked.ino !== tempStat.ino) throw new Error('临时成果路径已变化');
    const current = inspectReviewCasePath(rootPath, relPath, 'file', 'allow');
    if (journal) {
      const previous = current ? readReviewCaseFile(rootPath, relPath).buffer : undefined;
      if (expected !== undefined && expected !== (previous ? sha256(previous) : null)) {
        throw new Error(`发布目标已变化，已保留现有文件：${relPath}`);
      }
      // 先记录临时件身份，即使改名已生效后才抛错也能找回本次写入。
      journal.push({ relPath, stat: tempStat, digest: sha256(content), previous });
    }
    fs.renameSync(tempAbs, targetAbs);
    renamed = true;
  } finally {
    fs.closeSync(fd);
    if (!renamed) {
      try {
        const current = inspectReviewCasePath(rootPath, tempRel, 'file', 'allow');
        if (current && tempStat && sameFile(current.stat, tempStat)) fs.unlinkSync(current.absPath);
      } catch {
        // Never follow or remove a path that changed while cleaning up.
      }
    }
  }
}

interface ActivePointer {
  caseId: string;
  runId: string;
  outputDir: string;
}

function runStateRel(run: Pick<CriminalReviewRunRecord, 'outputDir'>): string {
  return `${run.outputDir}/_run.json`;
}

function assertOutputDir(outputDir: string): void {
  validateReviewRelativePath(outputDir);
  if (outputDir !== CRIMINAL_REVIEW_ROOT && !outputDir.startsWith(`${CRIMINAL_REVIEW_ROOT}/`)) {
    throw new Error('阅卷批次目录不在专用成果区内');
  }
}

export function saveCriminalReviewRun(rootPath: string, run: CriminalReviewRunRecord, journal?: PublishedWrite[]): void {
  assertOutputDir(run.outputDir);
  run.updatedAt = new Date().toISOString();
  atomicWriteReviewFile(rootPath, runStateRel(run), `${JSON.stringify(run, null, 2)}\n`, journal);
  const pointer: ActivePointer = { caseId: run.caseId, runId: run.runId, outputDir: run.outputDir };
  atomicWriteReviewFile(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER, `${JSON.stringify(pointer, null, 2)}\n`, journal);
}

export function loadActiveCriminalReviewRun(rootPath: string, caseId: string): CriminalReviewRunRecord | null {
  if (!inspectReviewCasePath(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER, 'file', 'allow')) return null;
  const pointer = JSON.parse(readReviewCaseFile(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER).buffer.toString('utf-8')) as ActivePointer;
  if (pointer.caseId !== caseId) throw new Error('阅卷活动批次与当前案件不匹配');
  assertOutputDir(pointer.outputDir);
  const stateRel = `${pointer.outputDir}/_run.json`;
  const run = JSON.parse(readReviewCaseFile(rootPath, stateRel).buffer.toString('utf-8')) as CriminalReviewRunRecord;
  if (run.schemaVersion !== 1 || run.caseId !== caseId || run.runId !== pointer.runId || run.outputDir !== pointer.outputDir) {
    throw new Error('阅卷批次记录与活动指针不一致');
  }
  return run;
}

export function clearActiveCriminalReviewRun(rootPath: string, caseId: string, runId: string): void {
  const inspected = inspectReviewCasePath(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER, 'file', 'allow');
  if (!inspected) return;
  const pointer = JSON.parse(readReviewCaseFile(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER).buffer.toString('utf-8')) as ActivePointer;
  if (pointer.caseId !== caseId || pointer.runId !== runId) throw new Error('活动阅卷批次已变化，拒绝作废其他批次');
  // Revalidate immediately before unlink; inspectReviewCasePath rejects a
  // symlink substituted for the pointer or any of its parent directories.
  inspectReviewCasePath(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER, 'file');
  fs.unlinkSync(inspected.absPath);
}

export function forceClearActiveCriminalReviewRun(rootPath: string): void {
  const inspected = inspectReviewCasePath(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER, 'file', 'allow');
  if (!inspected) return;
  inspectReviewCasePath(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER, 'file');
  fs.unlinkSync(inspected.absPath);
}

// 从最近的已有祖先开始，在固定的目录实体上实测清理能力，再建下一层。
function prepareReviewDirectory(root: string, rel: string, created: Map<string, fs.Stats>) {
  const current = (name: string) => name === '.' ? fs.lstatSync(resolveCaseRoot(root))
    : inspectReviewCasePath(root, name, 'directory', 'allow')?.stat;
  const ensure = (name: string): fs.Stats => {
    const existing = current(name);
    if (existing) return existing;
    const parent = path.posix.dirname(name);
    const stat = ensure(parent);
    const check = () => {
      const now = current(parent);
      if (!now || !sameFile(stat, now)) throw new Error('阅卷目录发生变化，请重新核对');
    };
    return withVerifiedSyncDirectory(path.join(root, parent), check, stable => {
      syncFileCleanup.prepare(stable);
      check();
      const dir = path.join(stable, path.basename(name));
      fs.mkdirSync(dir);
      const made = fs.lstatSync(dir);
      created.set(name, made);
      return made;
    });
  };
  const dir = ensure(rel);
  const { check } = reviewParent(root, rel + '/scope.json', dir);
  withVerifiedSyncDirectory(path.join(root, rel), check, stable => {
    syncFileCleanup.prepare(stable);
    check();
  });
}

type RefreshProcessPages = (run: CriminalReviewRunRecord) => void;

/** 状态查询与直接另启共用中断记录。新批接管指针失败或旧登记失败，都撤回本次过程页更新。 */
export function recoverInterruptedReview(
  root: string, previous: CriminalReviewRunRecord, refresh?: RefreshProcessPages, next?: CriminalReviewRunRecord
): void {
  const journal: PublishedWrite[] = [];
  previous.status = 'interrupted';
  previous.error = next ? '启动新批次前发现遗留运行，已按中断处理；请核对原批次检查点与成果'
    : '服务重启后，本批次已标记为中断，检查点已保留。另启新批次后不能再续阅本批次。';
  previous.updatedAt = new Date().toISOString();
  previous.progress = {
    completed: previous.files.filter(f => f.included && f.state === 'completed').length,
    total: previous.files.filter(f => f.included).length,
    action: next ? '遗留运行已中断，已另启新批次' : '阅卷已中断，只有本批次仍是当前批次时才能续阅',
    updatedAt: previous.updatedAt
  };
  try {
    writeCriminalReviewProcessFiles(root, previous, journal);
    atomicWriteReviewFile(root, runStateRel(previous), JSON.stringify(previous, null, 2) + '\n', journal);
    if (next) saveCriminalReviewRun(root, next, journal);
    refresh?.(previous);
  } catch (error) {
    const retained = undoPublishedWrites(root, journal);
    if (retained.length) throw new Error(`${error instanceof Error ? error.message : error}；旧批次有变动，请核对：${retained.join('、')}`, { cause: error });
    throw error;
  }
}

export function initializeCriminalReviewRun(rootPath: string, run: CriminalReviewRunRecord, refresh?: RefreshProcessPages): void {
  assertOutputDir(run.outputDir);
  const scopeRel = `${run.outputDir}/scope.json`;
  const shaRel = `${run.outputDir}/source-sha.json`;
  if ([scopeRel, shaRel, runStateRel(run)].some(rel => inspectReviewCasePath(rootPath, rel, 'file', 'allow'))) {
    throw new Error('阅卷批次快照已存在，不能覆盖');
  }
  const previous = loadActiveCriminalReviewRun(rootPath, run.caseId);
  const created = new Map<string, fs.Stats>();
  const journal: PublishedWrite[] = [];
  try {
    prepareReviewDirectory(rootPath, run.outputDir, created);
    // 过程页需要原生保护。先完成这两次受保护写入，才落不可变快照及切换批次。
    writeCriminalReviewProcessFiles(rootPath, run, journal);
    atomicWriteReviewFile(rootPath, scopeRel, `${JSON.stringify(run.scopeSnapshot, null, 2)}\n`, journal, null);
    atomicWriteReviewFile(rootPath, shaRel, `${JSON.stringify(run.files.map((file) => ({
      path: file.path,
      sha256: file.sha256,
      preflightStatus: file.preflightStatus,
      included: file.included,
      textSource: file.textSource,
      ocrPath: file.ocrPath,
      ocrSha256: file.ocrSha256
    })), null, 2)}\n`, journal, null);
    if (previous?.status === 'running') recoverInterruptedReview(rootPath, previous, refresh, run);
    else saveCriminalReviewRun(rootPath, run, journal);
  } catch (error) {
    const retained = undoPublishedWrites(rootPath, journal);
    // 仅撤销这次建的、仍是同一实体的空目录，绝不遍历删除内容。
    for (const [rel, stat] of [...created].reverse()) {
      try {
        const dir = inspectReviewCasePath(rootPath, rel, 'directory', 'allow');
        if (dir && sameFile(stat, dir.stat)) fs.rmdirSync(dir.absPath);
      } catch { retained.push(rel); }
    }
    if (retained.length) throw new Error(`${error instanceof Error ? error.message : error}；已保留变动现场，请核对：${retained.join('、')}`, { cause: error });
    throw error;
  }
}

// 新快照额外保留正文第一行在 MD 中的位置。旧检查点的正文相对行号保持原义。
export function ocrFirstLine(file?: CriminalReviewRunFile): number | undefined {
  if (!file || !('ocrFirstLine' in file)) return undefined;
  const value = file.ocrFirstLine;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function sourceRefLabel(ref: CriminalReviewSourceRef, run: CriminalReviewRunRecord): string {
  if (ref.locatorType === 'physical_page') return `${ref.path}｜原 PDF 物理页 P${ref.pageNumber}`;
  if (ref.locatorType === 'line_range') {
    const lineLabel = ocrFirstLine(run.files.find(file => file.path === ref.path)) ? '行' : '正文相对行';
    return `${ref.path}｜关联 OCR 文本 ${ref.ocrPath} ${lineLabel} ${ref.startLine}-${ref.endLine}`;
  }
  return `${ref.path}｜文档结构位置`;
}

export function assertCriminalReviewSourceRefs(
  refs: readonly CriminalReviewSourceRef[],
  run: CriminalReviewRunRecord,
  options: { allowedPaths?: ReadonlySet<string>; completedOnly?: boolean } = {}
): void {
  const allowed = options.allowedPaths || new Set(run.files.filter((file) => !options.completedOnly || file.state === 'completed').map((file) => file.path));
  for (const ref of refs) {
    if (typeof ref.quote !== 'string' || !ref.quote.trim()) throw new Error(`出处缺少原文 quote：${ref.path}`);
    if (!allowed.has(ref.path)) throw new Error(`出处不在本批次已覆盖范围内：${ref.path}`);
    const file = run.files.find((item) => item.path === ref.path && item.included);
    if (!file || !file.sha256 || ref.sha256 !== file.sha256) throw new Error(`出处 SHA 与冻结快照不符：${ref.path}`);
    if ((ref.docId || undefined) !== (file.docId || undefined)) throw new Error(`出处 docId 与本案文件不符：${ref.path}`);
    if (ref.locatorType === 'physical_page') {
      if (file.textSource !== 'native_pdf' || !Number.isInteger(ref.pageNumber) || !ref.pageNumber || ref.pageNumber < 1 || ref.pageNumber > (file.pageCount || 0)) {
        throw new Error(`物理页出处无效或超出真实页数：${ref.path} P${ref.pageNumber}`);
      }
      if (ref.startLine !== undefined || ref.endLine !== undefined || ref.ocrPath !== undefined) throw new Error('物理页出处不得混入 OCR 行号');
    } else if (ref.locatorType === 'line_range') {
      const first = ocrFirstLine(file) ?? 1;
      if (file.textSource !== 'ocr_markdown' || ref.ocrPath !== file.ocrPath ||
          !Number.isInteger(ref.startLine) || !Number.isInteger(ref.endLine) ||
          !ref.startLine || !ref.endLine || ref.startLine < first || ref.endLine < ref.startLine || ref.endLine >= first + (file.textLineCount || 0)) {
        throw new Error(`OCR 行号出处无效或超出真实文本：${ref.path}`);
      }
      if (ref.pageNumber !== undefined) throw new Error('OCR 文本行号不得伪装成原卷物理页码');
    } else {
      throw new Error('PDF 阅卷出处必须使用真实物理页或可靠 OCR 文本行号');
    }
  }
}

export class FrozenSourceChanged extends Error {}
export class ReviewSourcesUnavailable extends Error {}

export function readFrozenSource(rootPath: string, file: CriminalReviewRunFile): Buffer | undefined {
  if (!file.sha256) throw new Error('冻结文件缺少 SHA');
  const pdf = readReviewCaseFile(rootPath, file.path);
  if (sha256(pdf.buffer) !== file.sha256) throw new FrozenSourceChanged('PDF SHA 与冻结快照不一致');
  if (file.textSource === 'ocr_markdown') {
    if (!file.ocrPath || !file.ocrSha256) throw new Error('OCR 文本快照不完整');
    const output = readReviewCaseFile(rootPath, file.ocrPath);
    if (sha256(output.buffer) !== file.ocrSha256) throw new FrozenSourceChanged('OCR MD 已变化');
    return output.buffer;
  }
  return undefined;
}

export function recordFrozenSourceFailure(run: CriminalReviewRunRecord, file: CriminalReviewRunFile, error: unknown) {
  file.state = 'failed';
  file.reason = error instanceof Error ? error.message : String(error);
  if (error instanceof FrozenSourceChanged) {
    file.sourceInvalidated = true;
    file.reason += '，旧检查点已失效，请重新预检并新建批次';
    run.checkpoints = run.checkpoints.filter(checkpoint => checkpoint.path !== file.path);
  }
  // 仅断开本次成果。保留历史路径的摘要和磁盘文件，之后的稿件须另存。
  run.artifacts = [];
  run.artifactFiles = {};
  for (const kind of Object.keys(CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES)) delete run.generatedFilePaths[kind];
}

/** 汇总或备用稿只能使用核对过的文件。一次处理全部变更，暂不可读时保留检查点。 */
export function verifyReviewSources(rootPath: string, run: CriminalReviewRunRecord): void {
  const failures: string[] = [];
  const used = new Set(run.checkpoints.map(item => item.path));
  for (const file of run.files) {
    if (!file.included || file.sourceInvalidated ||
        (file.state !== 'completed' && file.state !== 'reading' && !used.has(file.path))) continue;
    try {
      readFrozenSource(rootPath, file);
    } catch (error) {
      recordFrozenSourceFailure(run, file, error);
      failures.push(`${file.path}（${file.reason}）`);
    }
  }
  if (failures.length) throw new ReviewSourcesUnavailable('冻结依据核对失败：' + failures.join('；'));
}

/** 登记开始前取整组文件版本。逐件读 SHA 之后仍要检查已读过的前件，
 *  尤其是后件正在读取、登记保存点释放或最终落盘期间的变化。 */
function publicationCheck(
  rootPath: string, run: CriminalReviewRunRecord, writes: PublishedWrite[], verify: () => void
) {
  const used = new Set(run.checkpoints.map(item => item.path));
  const sources = run.files.filter(file => file.included && !file.sourceInvalidated &&
    (file.state === 'completed' || used.has(file.path))).flatMap(file =>
    file.textSource === 'ocr_markdown' && file.ocrPath ? [file.path, file.ocrPath] : [file.path]);
  const version = (rel: string) => {
    const current = inspectReviewCasePath(rootPath, rel, 'file')!;
    const s = fs.lstatSync(current.absPath, { bigint: true });
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
  };
  const before = sources.map(version);
  const outputs = writes.filter(item => item.relPath.endsWith('.md'));
  return () => {
    for (const item of outputs) {
      const actual = readReviewCaseFile(rootPath, item.relPath);
      if (!sameFile(item.stat, actual.stat) || sha256(actual.buffer) !== item.digest) {
        throw new ReviewSourcesUnavailable('成果在登记时已变化，请核对人工修改后续阅：' + item.relPath);
      }
    }
    if (sources.some((rel, i) => version(rel) !== before[i])) {
      // 使用原冻结 SHA 判定是否换件。仅时间戳变化不能作废同版检查点。
      const latest = sources.map(version);
      verify();
      if (sources.some((rel, i) => version(rel) !== latest[i])) {
        throw new ReviewSourcesUnavailable('登记时来源持续变动，请待文件稳定后核对并续阅');
      }
    }
  };
}

function completedFiles(run: CriminalReviewRunRecord) {
  return run.files.filter((file) => file.included && file.state === 'completed');
}

export interface CriminalReviewCoverageSummary {
  selectedKnownPages: number;
  completedPages: number;
  unreadPages: number;
  failedPages: number;
  outOfScopePages: number;
  unknownPageFiles: number;
  legacyUnanchoredItems: number;
}

export function buildCriminalReviewCoverage(run: CriminalReviewRunRecord): CriminalReviewCoverageSummary {
  const included = run.files.filter((file) => file.included);
  const pageOf = (file: CriminalReviewRunFile) => Number.isFinite(file.pageCount) && Number(file.pageCount) > 0 ? Number(file.pageCount) : 0;
  const selectedKnownPages = included.reduce((sum, file) => sum + pageOf(file), 0);
  const completedPages = included.filter((file) => file.state === 'completed').reduce((sum, file) => sum + pageOf(file), 0);
  const failedPages = included.filter((file) => file.state === 'failed').reduce((sum, file) => sum + pageOf(file), 0);
  const unreadPages = included.filter((file) => file.state === 'pending' || file.state === 'reading').reduce((sum, file) => sum + pageOf(file), 0);
  const outOfScopePages = run.files.filter((file) => !file.included).reduce((sum, file) => sum + pageOf(file), 0);
  const unknownPageFiles = included.filter((file) => pageOf(file) === 0).length;
  const legacyUnanchoredItems = run.checkpoints.reduce((sum, checkpoint) => sum + checkpoint.keyFacts.filter((fact) =>
    !Array.isArray(fact.sourceRefs) || fact.sourceRefs.some((ref) => typeof ref.quote !== 'string' || !ref.quote.trim())
  ).length, 0);
  return { selectedKnownPages, completedPages, unreadPages, failedPages, outOfScopePages, unknownPageFiles, legacyUnanchoredItems };
}

function coverageMarkdown(run: CriminalReviewRunRecord): string[] {
  const completed = completedFiles(run);
  const unread = run.files.filter((file) => file.state !== 'completed');
  const partial = unread.length > 0 || run.status !== 'completed';
  const coverage = buildCriminalReviewCoverage(run);
  return [
    `> **${partial ? '阶段性 / 部分文件阅卷成果' : '本冻结批次完整阅卷成果'}**：仅覆盖本文件列明且实际完成的 PDF；不代表全案、所在文件夹或范围外材料已阅。阅卷笔录为律师内部工作底稿。`,
    '',
    '## 实际范围与覆盖披露',
    '',
    `- 批次：${run.runId}`,
    `- 范围 SHA256：${run.scopeSnapshot.scopeHash}`,
    `- 冻结选择：${run.scopeSnapshot.sourceRelativePaths.length} 份具体 PDF`,
    `- 实际完成：${completed.length} 份；未完成 / 未纳入：${unread.length} 份`,
    `- 页面覆盖：选中已知总页 ${coverage.selectedKnownPages} 页；已读 ${coverage.completedPages} 页；未读 ${coverage.unreadPages} 页；失败 ${coverage.failedPages} 页；范围外 ${coverage.outOfScopePages} 页；未知页数 ${coverage.unknownPageFiles} 份（不报比例）`,
    `- 旧版无原文锚点待核实：${coverage.legacyUnanchoredItems} 条（未核实不得作为正式依据）`,
    `- 批次状态：${run.status}`,
    '',
    '### 已实际阅读',
    '',
    ...(completed.length ? completed.map((file) => `- \`${file.path}\`｜SHA256 \`${file.sha256}\`｜${file.textSource === 'native_pdf' ? `原生文本 ${file.pageCount} 页` : `可靠关联 OCR：${file.ocrPath}`}`) : ['- 尚无文件完成阅读。']),
    '',
    '### 未读、未纳入或失败',
    '',
    ...(unread.length ? unread.map((file) => `- \`${file.path}\`｜${file.preflightStatus}｜${file.reason || file.state}`) : ['- 无。']),
    ''
  ];
}

function renderSourceRefs(refs: readonly CriminalReviewSourceRef[], run: CriminalReviewRunRecord): string[] {
  if (!refs.length) return ['', '> 待核实，本节没有已核对的原文出处。'];
  const unique = new Map(refs.map((ref) => [JSON.stringify([
    ref.path, ref.docId, ref.sha256, ref.locatorType, ref.pageNumber, ref.ocrPath, ref.startLine, ref.endLine, ref.quote
  ]), ref]));
  return ['', '**出处**', ...[...unique.values()].map((ref) => `- ${sourceRefLabel(ref, run)}｜原文摘录：${ref.quote}`)];
}

function renderArtifact(rootPath: string, run: CriminalReviewRunRecord, draft: CriminalReviewArtifactDraft): string {
  void rootPath;
  const allRefs = draft.sections.flatMap((section) => section.sourceRefs || []);
  assertCriminalReviewSourceRefs(allRefs, run, { completedOnly: true });
  return [
    `# ${CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES[draft.kind].replace(/\.md$/i, '')}`,
    '',
    ...coverageMarkdown(run),
    ...draft.sections.flatMap((section) => [
      `## ${section.heading.trim()}`,
      '',
      ...section.paragraphs.map((paragraph) => paragraph.trim()).filter(Boolean),
      ...renderSourceRefs(section.sourceRefs || [], run),
      ''
    ])
  ].join('\n');
}

function timestampForName(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

class ReviewTargetChanged extends Error {}

function reviewParent(root: string, rel: string, expected?: fs.Stats) {
  const dir = path.posix.dirname(rel);
  const checked = inspectReviewCasePath(root, dir, 'directory')!;
  const parent = expected ?? checked.stat;
  const check = () => {
    if (!sameFile(parent, inspectReviewCasePath(root, dir, 'directory')!.stat)) {
      throw new Error('阅卷成果目录已变化，请重新核对');
    }
  };
  return { parent, dir: checked.absPath, check };
}

/** 系统写入同目录临时件。旧名只有在 N5 取得实际移出物并核对实体及字节后才腾出，
 * 最后以排他链接发布。先前已有或此刻有人写入的人工稿一律不能被 rename 覆盖。 */
function publishMarkdown(root: string, rel: string, content: string | Buffer, expected: string | null, journal?: PublishedWrite[]) {
  const { parent, dir, check } = reviewParent(root, rel);
  const name = path.basename(rel);
  const temp = '.criminal-review-' + crypto.randomUUID() + '.tmp';
  const fresh = atomicPublishImmutableFile(path.join(dir, temp), content, check);
  const version = syncFileIdentity(fresh);
  const digest = sha256(content);
  withVerifiedSyncDirectory(dir, check, stable => {
    const target = path.join(stable, name);
    const tmp = path.join(stable, temp);
    const backup = path.join(stable, '.criminal-review-' + crypto.randomUUID() + '.tmp');
    const current = (file: string) => {
      const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      return stat?.isFile() ? syncFileIdentity(stat) : undefined;
    };
    let previous: Buffer | undefined;
    let prior: string | undefined;
    let backed = false;
    const held = fs.openSync(tmp, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      if (syncFileIdentity(fs.fstatSync(held, { bigint: true })) !== version) throw new Error('临时稿实体变化');
      const existing = inspectReviewCasePath(root, rel, 'file', 'allow');
      if (existing) {
        prior = current(target);
        previous = readReviewCaseFile(root, rel).buffer;
        if (!prior || sha256(previous) !== expected || current(target) !== prior) throw new ReviewTargetChanged();
        // 保留原实体直至新名生效，失败只能在无人占用原名时补回。
        fs.linkSync(target, backup);
        if (current(backup) !== prior) throw new Error('旧稿备份已变化，请核对同目录隐藏件');
        backed = true;
        try { discardVerifiedSyncFile(target, prior, previous, backup); }
        catch (error) {
          if (current(target) && current(target) !== prior) throw new ReviewTargetChanged();
          throw error;
        }
      } else if (expected !== null) throw new ReviewTargetChanged();
      check();
      if (current(tmp) !== version || !fs.readFileSync(tmp).equals(Buffer.from(content))) {
        throw new Error('系统临时稿发生变化，已停止发布');
      }
      const stat = fs.lstatSync(tmp);
      // 链接可能已经生效后才返回错误，先留本次实体凭据。
      const write = { relPath: rel, stat, digest, previous, markdown: { version, parent } };
      journal?.push(write);
      try { fs.linkSync(tmp, target); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST' && current(target) !== version) {
          journal?.pop();
          throw new ReviewTargetChanged();
        }
        throw error;
      }
      check();
      if (current(target) !== version) throw new Error('新稿发布期间目标被编辑，请核对人工修改');
    } finally {
      try {
        if (backed) {
          if (!current(target)) atomicPublishImmutableFile(path.join(dir, name), previous!, check);
          if (current(target) === prior) discardVerifiedSyncFile(backup, prior!, previous!, target);
          else discardVerifiedSyncFile(backup, prior!, previous!);
        }
      } finally {
        // 公开名建链后也可能立即被原地编辑。只在同一持有实体仍有公开名时移除临时别名。
        let saved: { alias: string; edited: Buffer } | undefined;
        try {
          const stat = fs.fstatSync(held, { bigint: true });
          const alias = syncFileIdentity(stat);
          if (stat.dev === fresh.dev && stat.ino === fresh.ino && stat.nlink > 1n &&
              alias !== version && current(target) === alias) {
            const edited = fs.readFileSync(held);
            if (current(target) !== alias) throw new Error('人工稿位置已变化，请核对临时别名');
            saved = { alias, edited };
          }
        } finally { fs.closeSync(held); }
        // N5 按实体、链接数和内容复核，清理时不能仍持有本次发布自己的普通读句柄。
        if (saved) discardVerifiedSyncFile(tmp, saved.alias, saved.edited, target);
        else if (current(target) === version) discardVerifiedSyncFile(tmp, version, digest, target);
        else discardVerifiedSyncFile(tmp, version, digest);
      }
    }
  });
}

function writeProtectedMarkdown(
  rootPath: string,
  run: CriminalReviewRunRecord,
  logicalName: string,
  defaultBaseName: string,
  content: string,
  journal?: PublishedWrite[]
): { relPath: string; sha256: string } {
  let relPath = run.generatedFilePaths[logicalName] || `${run.outputDir}/${defaultBaseName}`;
  const expected = run.generatedFilePaths[logicalName] ? run.generatedSha256[relPath] ?? null : null;
  try { atomicWriteReviewFile(rootPath, relPath, content, journal, expected); }
  catch (error) {
    if (!(error instanceof ReviewTargetChanged)) throw error;
    const extension = path.posix.extname(defaultBaseName);
    const stem = defaultBaseName.slice(0, -extension.length);
    relPath = run.outputDir + '/' + stem + '_系统更新_' + timestampForName() + '_' + crypto.randomUUID().slice(0, 8) + extension;
    atomicWriteReviewFile(rootPath, relPath, content, journal, null);
  }
  const digest = sha256(content);
  run.generatedFilePaths[logicalName] = relPath;
  run.generatedSha256[relPath] = digest;
  return { relPath, sha256: digest };
}

/** 只撤回本次写出的同一文件。路径已被换过或人已改写，保留现场并报告。 */
function undoPublishedWrites(rootPath: string, journal: PublishedWrite[]): string[] {
  const retained: string[] = [];
  for (const { relPath, stat, digest, previous, markdown } of journal.reverse()) {
    try {
      const current = inspectReviewCasePath(rootPath, relPath, 'file', 'allow');
      if (!current) continue;
      const file = readReviewCaseFile(rootPath, relPath);
      if (!sameFile(stat, file.stat) || sha256(file.buffer) !== digest) {
        if (!previous || sha256(previous) !== sha256(file.buffer)) retained.push(relPath);
        continue;
      }
      if (markdown) {
        const { dir, check } = reviewParent(rootPath, relPath, markdown.parent);
        withVerifiedSyncDirectory(dir, check, stable => {
          discardVerifiedSyncFile(path.join(stable, path.basename(relPath)), markdown.version, digest);
          if (previous) atomicPublishImmutableFile(current.absPath, previous, check);
        });
      } else if (previous) atomicWriteReviewFile(rootPath, relPath, previous);
      else fs.unlinkSync(current.absPath);
    } catch {
      retained.push(relPath);
    }
  }
  return retained;
}

export function exportCriminalReviewArtifacts(
  rootPath: string,
  run: CriminalReviewRunRecord,
  drafts: readonly CriminalReviewArtifactDraft[],
  options?: {
    signal: AbortSignal;
    completedAt?: string;
    register: (staged: CriminalReviewRunRecord, verify: () => void, check: () => void, finish: () => void) => void;
  }
): CriminalReviewArtifactRecord[] {
  if (!completedFiles(run).length) throw new Error('没有实际完成阅读的文件，不能生成空阅卷成果');
  const byKind = new Map(drafts.map((draft) => [draft.kind, draft]));
  const kinds = Object.keys(CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES) as CriminalReviewArtifactKind[];
  if (drafts.length !== kinds.length || byKind.size !== drafts.length || kinds.some(kind => !byKind.get(kind)?.sections.length)) {
    throw new Error('最终成果必须恰好包含四种非空 MD 类型，每种只能出现一次');
  }
  // 暂存输出索引，冻结依据仍在原任务上核对，以便只作废换件对应的检查点。
  const staged: CriminalReviewRunRecord = {
    ...run, artifacts: [], artifactFiles: {},
    generatedFilePaths: { ...run.generatedFilePaths }, generatedSha256: { ...run.generatedSha256 }
  };
  // 成功汇总仍有效的文件不等于冻结批次完成。再次续阅也不能把已换件变成已阅。
  if (options?.completedAt && run.files.some(file => file.sourceInvalidated)) {
    staged.status = 'failed';
    staged.completedAt = undefined;
    staged.progress = { ...run.progress, action: '冻结文件已换件，本批未完成，仅保留已核对部分的阶段性成果' };
  } else if (options?.completedAt) {
    staged.status = 'completed';
    staged.completedAt = options.completedAt;
    staged.progress = { ...run.progress, action: '本冻结批次阅卷与 MD 成果生成完成' };
  }
  const rendered = kinds.map(kind => ({ kind, markdown: renderArtifact(rootPath, staged, byKind.get(kind)!) }));
  const journal: PublishedWrite[] = [];
  const verify = () => {
    verifyReviewSources(rootPath, run);
    options?.signal.throwIfAborted();
  };
  verify();
  try {
    for (const { kind, markdown } of rendered) {
      const written = writeProtectedMarkdown(rootPath, staged, kind, CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES[kind], markdown, journal);
      verify();
      staged.artifactFiles[kind] = written.relPath;
      staged.artifacts.push({ kind, ...written, generatedAt: new Date().toISOString() });
    }
    writeCriminalReviewProcessFiles(rootPath, staged, journal);
    const finish = () => saveCriminalReviewRun(rootPath, staged, journal);
    if (options) {
      // 登记尚未确认时，仅保留可恢复的写入路径和摘要。重开按中断处理，
      // 同批重试可识别自己已写出的文件，但不暴露未登记的成果引用。
      saveCriminalReviewRun(rootPath, {
        ...staged, status: 'running', completedAt: undefined, artifacts: [], artifactFiles: {},
        progress: { ...run.progress, action: '正在登记本批阅卷成果' }
      }, journal);
      verify();
      const check = publicationCheck(rootPath, run, journal, verify);
      options.register(staged, verify, () => { check(); options.signal.throwIfAborted(); }, finish);
    } else {
      verify();
      finish();
    }
    Object.assign(run, staged);
    return run.artifacts;
  } catch (error) {
    const retained = undoPublishedWrites(rootPath, journal);
    // 改名本身也可能报错，或同时收到取消请求。
    try { verifyReviewSources(rootPath, run); }
    catch (issue) { error = issue; }
    if (retained.length) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ReviewSourcesUnavailable(message + '；部分写入已变动或不可恢复，需人工核查：' + retained.join('、'));
    }
    throw error;
  }
}

export function writeCriminalReviewProcessFiles(rootPath: string, run: CriminalReviewRunRecord, journal?: PublishedWrite[]): void {
  const inventory = [
    '# 卷宗清单',
    '',
    ...coverageMarkdown(run),
    '| PDF 相对路径 | SHA256 | 预检状态 | 阅读状态 | 文本来源 / 未读原因 |',
    '| --- | --- | --- | --- | --- |',
    ...run.files.map((file) => `| \`${file.path}\` | \`${file.sha256 || '-'}\` | ${file.preflightStatus} | ${file.state} | ${(file.textSource || file.reason || '-').replace(/\|/g, '\\|')} |`),
    ''
  ].join('\n');
  const progress = [
    '# 阅卷进度',
    '',
    `- 批次：${run.runId}`,
    `- 状态：${run.status}`,
    `- 当前动作：${run.progress.action}`,
    `- 当前文件：${run.progress.currentFile || '-'}`,
    `- 已完成：${run.progress.completed}/${run.progress.total}`,
    `- 更新时间：${run.progress.updatedAt}`,
    run.error ? `- 错误 / 缺漏：${run.error}` : '',
    '',
    '## 检查点',
    '',
    ...(run.checkpoints.length ? run.checkpoints.flatMap((checkpoint) => [
      `### ${checkpoint.path}｜片段 ${checkpoint.chunkIndex}/${checkpoint.chunkCount}`,
      '',
      `- SHA256：${checkpoint.sha256}`,
      `- 覆盖：${checkpoint.coverage}`,
      `- 完成时间：${checkpoint.completedAt}`,
      `- 摘要：${checkpoint.summary}`,
      ''
    ]) : ['尚无模型阅读检查点。', ''])
  ].join('\n');
  writeProtectedMarkdown(rootPath, run, 'inventory', '卷宗清单.md', inventory, journal);
  writeProtectedMarkdown(rootPath, run, 'progress', '_阅卷进度.md', progress, journal);
}

export function fallbackCriminalReviewArtifactDrafts(run: CriminalReviewRunRecord): CriminalReviewArtifactDraft[] {
  const completedPaths = new Set(completedFiles(run).map((file) => file.path));
  const usableCheckpoints = run.checkpoints.filter((checkpoint) => completedPaths.has(checkpoint.path));
  const refs = usableCheckpoints.flatMap((checkpoint) => checkpoint.keyFacts.flatMap((fact) => fact.sourceRefs));
  const summaries = usableCheckpoints.map((checkpoint) => `${checkpoint.path}（片段 ${checkpoint.chunkIndex}/${checkpoint.chunkCount}）：${checkpoint.summary}`);
  const facts = usableCheckpoints.flatMap((checkpoint) => checkpoint.keyFacts.map((fact) => fact.text));
  const issues = usableCheckpoints.flatMap((checkpoint) => checkpoint.evidenceIssues);
  const defenses = usableCheckpoints.flatMap((checkpoint) => checkpoint.defenseIdeas);
  const sentencing = usableCheckpoints.flatMap((checkpoint) => checkpoint.sentencingFactors);
  return [
    { kind: 'summary', sections: [{ heading: '阶段性阅卷摘要', paragraphs: summaries.length ? summaries : ['尚无可用摘要。'], sourceRefs: refs }] },
    { kind: 'notes', sections: [{ heading: '已保存检查点', paragraphs: facts.length ? facts : summaries, sourceRefs: refs }] },
    // 检查点只为事实记录了逐项出处，分析意见不能沿用全部事实的引文。
    { kind: 'evidence', sections: [{ heading: '证据问题与待核事项', paragraphs: issues.length ? issues : ['尚未形成证据问题结论，需继续阅卷。'] }] },
    { kind: 'defense', sections: [
      { heading: '候选辩护要点（待律师核验）', paragraphs: defenses.length ? defenses : ['尚未形成候选辩护要点。'] },
      { heading: '量刑情节（待律师核验）', paragraphs: sentencing.length ? sentencing : ['尚未形成量刑情节结论。'] }
    ] }
  ];
}
