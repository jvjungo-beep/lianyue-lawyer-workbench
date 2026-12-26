import crypto from 'node:crypto';
import fs from 'node:fs';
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

export function atomicWriteReviewFile(rootPath: string, relPath: string, content: string | Buffer): void {
  validateReviewRelativePath(relPath, true);
  inspectReviewCasePath(rootPath, relPath, 'file', 'createParents');
  const directory = path.posix.dirname(relPath);
  const tempRel = `${directory}/.criminal-review-${crypto.randomUUID()}.tmp`;
  const tempAbs = path.join(rootPath, tempRel);
  const targetAbs = path.join(rootPath, relPath);
  const fd = fs.openSync(tempAbs, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  let renamed = false;
  try {
    const tempStat = fs.fstatSync(fd);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    const tempChecked = inspectReviewCasePath(rootPath, tempRel, 'file')!.stat;
    if (tempChecked.dev !== tempStat.dev || tempChecked.ino !== tempStat.ino) throw new Error('临时成果路径已变化');
    inspectReviewCasePath(rootPath, relPath, 'file', 'allow');
    fs.renameSync(tempAbs, targetAbs);
    renamed = true;
  } finally {
    fs.closeSync(fd);
    if (!renamed) {
      try {
        const current = inspectReviewCasePath(rootPath, tempRel, 'file', 'allow');
        if (current) fs.unlinkSync(current.absPath);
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

export function saveCriminalReviewRun(rootPath: string, run: CriminalReviewRunRecord): void {
  assertOutputDir(run.outputDir);
  run.updatedAt = new Date().toISOString();
  atomicWriteReviewFile(rootPath, runStateRel(run), `${JSON.stringify(run, null, 2)}\n`);
  const pointer: ActivePointer = { caseId: run.caseId, runId: run.runId, outputDir: run.outputDir };
  atomicWriteReviewFile(rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER, `${JSON.stringify(pointer, null, 2)}\n`);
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

export function initializeCriminalReviewRun(rootPath: string, run: CriminalReviewRunRecord): void {
  assertOutputDir(run.outputDir);
  inspectReviewCasePath(rootPath, run.outputDir, 'directory', 'createParents');
  const scopeRel = `${run.outputDir}/scope.json`;
  const shaRel = `${run.outputDir}/source-sha.json`;
  if (inspectReviewCasePath(rootPath, scopeRel, 'file', 'allow') || inspectReviewCasePath(rootPath, shaRel, 'file', 'allow')) {
    throw new Error('阅卷批次快照已存在，不能覆盖');
  }
  atomicWriteReviewFile(rootPath, scopeRel, `${JSON.stringify(run.scopeSnapshot, null, 2)}\n`);
  atomicWriteReviewFile(rootPath, shaRel, `${JSON.stringify(run.files.map((file) => ({
    path: file.path,
    sha256: file.sha256,
    preflightStatus: file.preflightStatus,
    included: file.included,
    textSource: file.textSource,
    ocrPath: file.ocrPath,
    ocrSha256: file.ocrSha256
  })), null, 2)}\n`);
  writeCriminalReviewProcessFiles(rootPath, run);
  saveCriminalReviewRun(rootPath, run);
}

function sourceRefLabel(ref: CriminalReviewSourceRef): string {
  if (ref.locatorType === 'physical_page') return `${ref.path}｜原 PDF 物理页 P${ref.pageNumber}`;
  if (ref.locatorType === 'line_range') return `${ref.path}｜关联 OCR 文本 ${ref.ocrPath} 行 ${ref.startLine}-${ref.endLine}`;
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
      if (file.textSource !== 'ocr_markdown' || ref.ocrPath !== file.ocrPath ||
          !Number.isInteger(ref.startLine) || !Number.isInteger(ref.endLine) ||
          !ref.startLine || !ref.endLine || ref.startLine < 1 || ref.endLine < ref.startLine || ref.endLine > (file.textLineCount || 0)) {
        throw new Error(`OCR 行号出处无效或超出真实文本：${ref.path}`);
      }
      if (ref.pageNumber !== undefined) throw new Error('OCR 文本行号不得伪装成原卷物理页码');
    } else {
      throw new Error('PDF 阅卷出处必须使用真实物理页或可靠 OCR 文本行号');
    }
  }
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

function renderSourceRefs(refs: readonly CriminalReviewSourceRef[]): string[] {
  if (!refs.length) return [];
  const unique = [...new Map(refs.map((ref) => [`${ref.path}|${ref.locatorType}|${ref.pageNumber}|${ref.startLine}|${ref.endLine}`, ref])).values()];
  return ['', '**出处**', ...unique.map((ref) => `- ${sourceRefLabel(ref)}${ref.quote ? `｜原文摘录：${ref.quote}` : ''}`)];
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
      ...renderSourceRefs(section.sourceRefs || []),
      ''
    ])
  ].join('\n');
}

function timestampForName(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function writeProtectedMarkdown(
  rootPath: string,
  run: CriminalReviewRunRecord,
  logicalName: string,
  defaultBaseName: string,
  content: string
): { relPath: string; sha256: string } {
  let relPath = run.generatedFilePaths[logicalName] || `${run.outputDir}/${defaultBaseName}`;
  const existing = inspectReviewCasePath(rootPath, relPath, 'file', 'allow');
  if (existing) {
    const currentSha = sha256(readReviewCaseFile(rootPath, relPath).buffer);
    const systemSha = run.generatedSha256[relPath];
    if (!systemSha || currentSha !== systemSha) {
      const extension = path.posix.extname(defaultBaseName);
      const stem = defaultBaseName.slice(0, -extension.length);
      relPath = `${run.outputDir}/${stem}_系统更新_${timestampForName()}${extension}`;
      if (inspectReviewCasePath(rootPath, relPath, 'file', 'allow')) {
        relPath = `${run.outputDir}/${stem}_系统更新_${timestampForName()}_${crypto.randomUUID().slice(0, 6)}${extension}`;
      }
    }
  }
  atomicWriteReviewFile(rootPath, relPath, content);
  const digest = sha256(content);
  run.generatedFilePaths[logicalName] = relPath;
  run.generatedSha256[relPath] = digest;
  return { relPath, sha256: digest };
}

export function exportCriminalReviewArtifacts(
  rootPath: string,
  run: CriminalReviewRunRecord,
  drafts: readonly CriminalReviewArtifactDraft[]
): CriminalReviewArtifactRecord[] {
  if (!completedFiles(run).length) throw new Error('没有实际完成阅读的文件，不能生成空阅卷成果');
  const byKind = new Map(drafts.map((draft) => [draft.kind, draft]));
  const records: CriminalReviewArtifactRecord[] = [];
  for (const kind of Object.keys(CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES) as CriminalReviewArtifactKind[]) {
    const draft = byKind.get(kind);
    if (!draft || !draft.sections.length) throw new Error(`模型成果缺少 ${CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES[kind]}`);
    const markdown = renderArtifact(rootPath, run, draft);
    const written = writeProtectedMarkdown(rootPath, run, kind, CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES[kind], markdown);
    run.artifactFiles[kind] = written.relPath;
    records.push({ kind, relPath: written.relPath, sha256: written.sha256, generatedAt: new Date().toISOString() });
  }
  run.artifacts = records;
  writeCriminalReviewProcessFiles(rootPath, run);
  saveCriminalReviewRun(rootPath, run);
  return records;
}

export function writeCriminalReviewProcessFiles(rootPath: string, run: CriminalReviewRunRecord): void {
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
  writeProtectedMarkdown(rootPath, run, 'inventory', '卷宗清单.md', inventory);
  writeProtectedMarkdown(rootPath, run, 'progress', '_阅卷进度.md', progress);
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
    { kind: 'evidence', sections: [{ heading: '证据问题与待核事项', paragraphs: issues.length ? issues : ['尚未形成证据问题结论，需继续阅卷。'], sourceRefs: refs }] },
    { kind: 'defense', sections: [
      { heading: '候选辩护要点（待律师核验）', paragraphs: defenses.length ? defenses : ['尚未形成候选辩护要点。'], sourceRefs: refs },
      { heading: '量刑情节（待律师核验）', paragraphs: sentencing.length ? sentencing : ['尚未形成量刑情节结论。'], sourceRefs: refs }
    ] }
  ];
}
