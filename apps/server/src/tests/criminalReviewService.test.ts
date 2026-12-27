import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type {
  CriminalReviewModelGateway,
  CriminalReviewModelRequest
} from '../criminalReviewService.js';
import {
  CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES,
  type CriminalReviewRunRecord,
  type CriminalReviewSourceRef
} from '@litigation/shared';
import { makeFileLink, removeTempDir } from './helpers/winCompat.js';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-criminal-review-')));
process.env.CASE_STORAGE_ROOT = storage;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getDb, getDocumentPages, listDocuments } = await import('../db.js');
const { runCaseIncrementalOcr, OCR_MANIFEST_REL } = await import('../caseOcrService.js');
const { CriminalReviewService } = await import('../criminalReviewService.js');
const {
  CRIMINAL_REVIEW_ROOT,
  assertCriminalReviewSourceRefs,
  exportCriminalReviewArtifacts,
  fallbackCriminalReviewArtifactDrafts,
  initializeCriminalReviewRun,
  sha256
} = await import('../criminalReviewExporter.js');

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(storage);
});

function virtualCase(name: string, category: 'criminal' | 'civil' = 'criminal') {
  return createNewCase({ caseName: name, businessCategory: category, stage: '审查起诉' });
}

function writePdf(rootPath: string, relPath: string, content = relPath): string {
  const absPath = path.join(rootPath, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, `%PDF-1.4\n% virtual ${content}\n%%EOF`);
  return absPath;
}

function nativeParser(scans: Set<string> = new Set()) {
  return async ({ fileName }: { absPath: string; fileName: string }) => {
    const scanned = [...scans].some((name) => fileName === name || fileName.endsWith(name));
    const text = scanned ? '' : `被告人于某日到案。本段为虚拟刑事案件原生文本，用于测试证据出处与阅卷检查点，不代表任何真实案件事实。${fileName}`;
    return {
      pages: [{ pageNumber: 1, text, locatorType: 'physical_page' as const }],
      pageCount: 1,
      parseMethod: 'native_pdf' as const
    };
  };
}

function immediateModel(log: CriminalReviewModelRequest[] = []): CriminalReviewModelGateway {
  return {
    async complete(request) {
      log.push(request);
      if (request.purpose === 'read_chunk') {
        const input = JSON.parse(request.user) as { file: { path: string }; allowedLocators: Array<Record<string, unknown>> };
        const locator = input.allowedLocators[0];
        const ref = locator.locatorType === 'line_range'
          ? { path: input.file.path, locatorType: 'line_range', startLine: locator.startLine, endLine: locator.endLine, quote: '被告人于某日到案。' }
          : { path: input.file.path, locatorType: 'physical_page', pageNumber: locator.pageNumber, quote: '被告人于某日到案。' };
        return {
          modelLabel: '虚拟 direct 模型',
          text: JSON.stringify({
            summary: `已阅 ${input.file.path} 的当前片段`,
            keyFacts: [{ text: '虚拟卷载事实：被告人于某日到案。', sourceRefs: [ref] }],
            evidenceIssues: ['需核对原始同步录音录像。'],
            defenseIdeas: ['候选：核实到案经过。'],
            sentencingFactors: ['候选：到案后配合情况，待律师核验。']
          })
        };
      }
      const input = JSON.parse(request.user) as { checkpoints: Array<{ keyFacts: Array<{ sourceRefs: CriminalReviewSourceRef[] }> }> };
      const ref = input.checkpoints[0]?.keyFacts[0]?.sourceRefs[0];
      return {
        modelLabel: '虚拟 direct 模型',
        text: JSON.stringify({
          artifacts: ['summary', 'notes', 'evidence', 'defense'].map((kind) => ({
            kind,
            sections: [{ heading: `虚拟${kind}章节`, paragraphs: ['仅依据已保存检查点形成的阶段性内容。'], sourceRefs: ref ? [ref] : [] }]
          }))
        })
      };
    }
  };
}

async function waitForRun(
  service: InstanceType<typeof CriminalReviewService>,
  caseId: string,
  predicate: (run: CriminalReviewRunRecord) => boolean,
  timeoutMs = 5000
): Promise<CriminalReviewRunRecord> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const run = service.status(caseId).run;
    if (run && predicate(run)) return run;
    await delay(10);
  }
  throw new Error(`等待阅卷状态超时：${JSON.stringify(service.status(caseId).run)}`);
}

function allFiles(rootPath: string): string[] {
  if (!fs.existsSync(rootPath)) return [];
  return fs.readdirSync(rootPath, { withFileTypes: true }).flatMap((entry) => {
    const abs = path.join(rootPath, entry.name);
    return entry.isDirectory() ? allFiles(abs) : [abs];
  });
}

test('预检零模型零 OCR，三选二精确范围、路径/类别/符号链接严格校验', async () => {
  const { rootPath, profile } = virtualCase('预检范围测试');
  const readable = '卷宗/侦查卷/一.pdf';
  const scan = '卷宗/法院卷/扫描.pdf';
  const outside = '卷宗/侦查卷/二.pdf';
  writePdf(rootPath, readable);
  writePdf(rootPath, scan);
  writePdf(rootPath, outside);
  writePdf(rootPath, `${CRIMINAL_REVIEW_ROOT}/旧批次/旧成果.pdf`);
  makeFileLink(path.join(rootPath, readable), path.join(rootPath, '卷宗/外链.pdf'));

  let modelCalls = 0;
  let ocrCalls = 0;
  const service = new CriminalReviewService({
    parseNativePdf: nativeParser(new Set(['扫描.pdf'])),
    model: { complete: async () => { modelCalls += 1; throw new Error('不应调用模型'); } },
    runOcr: async () => { ocrCalls += 1; throw new Error('不应调用 OCR'); }
  });
  const preflight = await service.preflight(profile.caseId, [scan, readable, readable]);
  for (const noise of ['卷宗/~$临时.pdf', '卷宗/冲突副本/甲.pdf']) {
    await assert.rejects(service.preflight(profile.caseId, [noise]), /临时文件或冲突副本/);
  }
  assert.deepEqual(preflight.sourceRelativePaths, [readable, scan].sort((a, b) => a.localeCompare(b, 'zh-CN')));
  assert.deepEqual(preflight.readable.map((file) => file.path), [readable]);
  assert.deepEqual(preflight.needsOcr.map((file) => file.path), [scan]);
  assert.equal(JSON.stringify(preflight).includes(outside), false);
  assert.equal(modelCalls, 0);
  assert.equal(ocrCalls, 0);
  assert.equal(preflight.readable[0].sha256.length, 64);

  const excluded = await service.preflight(profile.caseId, [`${CRIMINAL_REVIEW_ROOT}/旧批次/旧成果.pdf`]);
  assert.equal(excluded.excluded.length, 1);
  assert.equal(excluded.readable.length, 0);
  for (const bad of [[], ['/etc/passwd.pdf'], ['../越界.pdf'], ['卷宗/../卷宗/侦查卷/一.pdf'], ['卷宗/侦查卷'], ['卷宗/说明.txt'], ['卷宗/外链.pdf']]) {
    await assert.rejects(service.preflight(profile.caseId, bad));
  }
  await assert.rejects(service.start(profile.caseId, { sourceRelativePaths: [scan] }), /不能启动空阅卷/);
  assert.throws(() => service.start(profile.caseId, { sourceRelativePaths: [] }));
  assert.equal(modelCalls, 0);
  assert.equal(ocrCalls, 0);

  const civil = virtualCase('民事禁止阅卷', 'civil');
  await assert.rejects(service.preflight(civil.profile.caseId, [readable]), /只有刑事案件/);
});

test('真实 pdfjs 原生文本预检返回物理页且无需 OCR/视觉通道', async () => {
  const { rootPath, profile } = virtualCase('真实PDF原生预检');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  page.drawText('Virtual criminal review native PDF text layer with enough readable characters for preflight.', {
    x: 30, y: 720, size: 10, font: await pdf.embedFont(StandardFonts.Helvetica), maxWidth: 550
  });
  const relPath = '卷宗/native.pdf';
  const absPath = path.join(rootPath, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, await pdf.save());
  const service = new CriminalReviewService({
    model: { complete: async () => { throw new Error('不应调用模型'); } },
    runOcr: async () => { throw new Error('不应调用 OCR'); }
  });
  const result = await service.preflight(profile.caseId, [relPath]);
  assert.equal(result.readable.length, 1);
  assert.equal(result.readable[0].textSource, 'native_pdf');
  assert.equal(result.readable[0].pageCount, 1);
  assert.match(result.readable[0].coverage, /物理页 1-1/);
});

test('只有路径和 SHA 均匹配的台账 OCR MD 可读，不靠同名猜测', async () => {
  const { rootPath, profile } = virtualCase('OCR关联预检测试');
  const relPath = '卷宗/扫描.pdf';
  writePdf(rootPath, relPath);
  const digest = sha256(fs.readFileSync(path.join(rootPath, relPath)));
  const outputRelPath = 'OCR_Markdown/卷宗/扫描.md';
  const outputAbs = path.join(rootPath, outputRelPath);
  fs.mkdirSync(path.dirname(outputAbs), { recursive: true });
  fs.writeFileSync(outputAbs, `<!-- OCR_SOURCE: ${relPath} | SHA256: ${digest} | PAGES: 1 | OCR_AT: 虚拟 -->\r\n \r\n\r\n第一行虚拟证言。被告人于某日到案。\r\n第二行虚拟内容`);
  const service = new CriminalReviewService({ parseNativePdf: nativeParser(new Set(['扫描.pdf'])), model: immediateModel() });

  const before = await service.preflight(profile.caseId, [relPath]);
  assert.equal(before.needsOcr.length, 1, '没有台账时，同名 MD 不足以证明关联');
  fs.mkdirSync(path.dirname(path.join(rootPath, OCR_MANIFEST_REL)), { recursive: true });
  fs.writeFileSync(path.join(rootPath, OCR_MANIFEST_REL), JSON.stringify({ entries: [{
    sourceRelPath: relPath, outputRelPath, sha256: digest, status: 'done', pageCount: 1
  }] }));
  const after = await service.preflight(profile.caseId, [relPath]);
  assert.equal(after.readable.length, 1);
  assert.equal(after.readable[0].textSource, 'ocr_markdown');
  assert.equal(after.readable[0].ocrPath, outputRelPath);
  assert.equal(after.readable[0].textLineCount, 2);
  assert.match(after.readable[0].coverage, /行 4-5/);
  await service.start(profile.caseId, { sourceRelativePaths: [relPath] });
  const completed = await waitForRun(service, profile.caseId, run => run.status === 'completed');
  const ref = completed.checkpoints[0].keyFacts[0].sourceRefs[0];
  assert.deepEqual([ref.startLine, ref.endLine], [4, 5]);
  assert.match(fs.readFileSync(path.join(rootPath, completed.artifactFiles.summary!), 'utf8'), /扫描.md 行 4-5｜原文摘录/);
  const relative = { ...ref, startLine: 1, endLine: 2 };
  assert.throws(() => assertCriminalReviewSourceRefs([relative], completed), /超出真实文本/);
  const legacy = structuredClone(completed);
  Reflect.deleteProperty(legacy.files[0], 'ocrFirstLine');
  assert.doesNotThrow(() => assertCriminalReviewSourceRefs([relative], legacy));

  const stored = JSON.parse(fs.readFileSync(path.join(rootPath, OCR_MANIFEST_REL), 'utf-8'));
  stored.entries[0].outputSha256 = sha256(fs.readFileSync(outputAbs));
  fs.writeFileSync(path.join(rootPath, OCR_MANIFEST_REL), JSON.stringify(stored));
  assert.equal((await service.preflight(profile.caseId, [relPath])).readable.length, 1);
  fs.appendFileSync(outputAbs, '\n人工补注');
  const edited = await service.preflight(profile.caseId, [relPath]);
  assert.equal(edited.readable.length, 0);
  assert.match(edited.failed[0].reason, /内容已修改.*核实/);
  assert.match(fs.readFileSync(outputAbs, 'utf8'), /人工补注/);
  stored.entries[0].sha256 = '0'.repeat(64);
  fs.writeFileSync(path.join(rootPath, OCR_MANIFEST_REL), JSON.stringify(stored));
  const wrongSha = await service.preflight(profile.caseId, [relPath]);
  assert.equal(wrongSha.needsOcr.length, 1);
});

test('仅阅读可读子集时成果明确披露未读扫描件，不自动 OCR', async () => {
  const { rootPath, profile } = virtualCase('部分阅卷披露测试');
  const readable = '卷宗/起诉书.pdf';
  const scan = '卷宗/扫描证言.pdf';
  writePdf(rootPath, readable);
  writePdf(rootPath, scan);
  let ocrCalls = 0;
  const service = new CriminalReviewService({
    parseNativePdf: nativeParser(new Set(['扫描证言.pdf'])),
    model: immediateModel(),
    runOcr: async () => { ocrCalls += 1; throw new Error('不应自动 OCR'); }
  });
  await service.start(profile.caseId, { sourceRelativePaths: [readable, scan], selectedReadablePaths: [readable] });
  const run = await waitForRun(service, profile.caseId, (candidate) => candidate.status === 'completed');
  assert.equal(run.progress.completed, 1);
  assert.equal(run.progress.total, 1);
  const skipped = run.files.find((file) => file.path === scan)!;
  assert.equal(skipped.preflightStatus, 'needsOcr');
  assert.equal(skipped.state, 'skipped');
  const summary = fs.readFileSync(path.join(rootPath, run.artifactFiles.summary!), 'utf-8');
  assert.match(summary, /阶段性 \/ 部分文件阅卷成果/);
  assert.match(summary, /扫描证言\.pdf/);
  assert.match(summary, /实际完成：1 份/);
  assert.equal(ocrCalls, 0);
});

test('OCR 仅处理确认子集，多目录和根目录分组串行，完成后重新预检', async () => {
  const { rootPath, profile } = virtualCase('阅卷OCR分组测试');
  const files = ['A/一.pdf', 'A/二.pdf', 'B/三.pdf', '根目录.pdf', 'A/未确认.pdf'];
  const outside = 'A/范围外.pdf';
  files.forEach((relPath) => writePdf(rootPath, relPath));
  writePdf(rootPath, outside);
  const confirmed = ['A/一.pdf', 'A/二.pdf', 'B/三.pdf', '根目录.pdf'];
  const originalSha = new Map(files.map((relPath) => [relPath, sha256(fs.readFileSync(path.join(rootPath, relPath)))]));
  const groups: Array<{ folder: string; paths: string[] }> = [];
  let active = 0;
  let maxActive = 0;
  let modelCalls = 0;
  const service = new CriminalReviewService({
    parseNativePdf: nativeParser(new Set(files.map((file) => path.basename(file)))),
    model: { complete: async () => { modelCalls += 1; throw new Error('OCR 阶段不应调用模型'); } },
    runOcr: async (caseId, options) => {
      groups.push({ folder: options.folderRelPath, paths: [...options.selectedPaths] });
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(10);
      try {
        return await runCaseIncrementalOcr(caseId, options, {
          parsePdf: async (_buffer, fileName) => ({ markdown: `# ${fileName}\n\n虚拟 OCR 正文，包含足够可读内容。`, pageCount: 1 })
        });
      } finally {
        active -= 1;
      }
    }
  });
  const result = await service.runOcr(profile.caseId, { sourceRelativePaths: files, ocrPaths: confirmed });
  assert.equal(result.groupCount, 3);
  assert.equal(maxActive, 1, '目录组必须串行');
  assert.equal(groups.find((group) => group.folder === 'A')?.paths.length, 2);
  assert.ok(groups.some((group) => group.folder === '.'));
  assert.equal(result.convertedFiles.length, 4);
  assert.equal(result.failedFiles.length, 0);
  assert.equal(result.preflight.readable.length, 4);
  assert.equal(result.preflight.readable.every((file) => file.textSource === 'ocr_markdown'), true);
  assert.deepEqual(result.preflight.needsOcr.map((file) => file.path), ['A/未确认.pdf']);
  const manifest = JSON.parse(fs.readFileSync(path.join(rootPath, OCR_MANIFEST_REL), 'utf-8')) as { entries: Array<{ sourceRelPath: string }> };
  assert.equal(manifest.entries.some((entry) => entry.sourceRelPath === outside), false, '范围外 PDF 不进入 OCR 指纹台账');
  assert.equal(fs.existsSync(path.join(rootPath, 'OCR_Markdown/A/范围外.md')), false);
  assert.equal(modelCalls, 0);
  for (const relPath of files) assert.equal(sha256(fs.readFileSync(path.join(rootPath, relPath))), originalSha.get(relPath));
  await assert.rejects(service.runOcr(profile.caseId, { sourceRelativePaths: files, ocrPaths: [] }));
});

test('待预检与运行中均只复用实际纳入集合相同的批次', async () => {
  const { rootPath, profile: { caseId } } = virtualCase('虚构阅卷子集');
  const sources = [' 甲.pdf', '甲.pdf'];
  sources.forEach((p) => writePdf(rootPath, p));
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const model = immediateModel();
  const service = new CriminalReviewService({
    parseNativePdf: nativeParser(),
    model: { complete: async request => { await barrier; return model.complete(request); } }
  });
  const start = (selectedReadablePaths?: string[]) =>
    service.start(caseId, { sourceRelativePaths: sources, selectedReadablePaths });
  try {
    const first = start([sources[0]]);
    const pendingConflict = assert.rejects(start([sources[1]]), /不同可读文件子集/);
    const run = (await first).run!;
    await pendingConflict;
    assert.deepEqual(run.files.filter(f => f.included).map(f => f.path), [' 甲.pdf']);
    assert.equal((await start([sources[0]])).run?.runId, run.runId);
    await assert.rejects(start(), /不同可读文件子集/);
    await assert.rejects(start([sources[1]]), /不同可读文件子集/);
  } finally {
    release();
    await service.close();
  }
});

test('未完成件续阅遇明确换件清理该件检查点，临时读失败则仍可从第二片恢复', async () => {
  for (const replace of [false, true]) {
    const { rootPath, profile } = virtualCase(`虚拟分片续阅${replace}`);
    const source = '卷宗/笔录.pdf';
    const abs = writePdf(rootPath, source);
    const pages = [1, 2].map(pageNumber => ({
      pageNumber, text: '被告人于某日到案。'.repeat(140), locatorType: 'physical_page' as const
    }));
    const parseNativePdf = async () => ({ pages, pageCount: 2, parseMethod: 'native_pdf' as const });
    const log: CriminalReviewModelRequest[] = [];
    const base = immediateModel(log);
    const first = new CriminalReviewService({
      parseNativePdf, maxChunkChars: 2000,
      model: { async complete(request) {
        if (JSON.parse(request.user).chunk === 2) throw new Error('合成故障');
        return base.complete(request);
      } }
    });
    const { caseId } = profile;
    await first.start(caseId, { sourceRelativePaths: [source] });
    const partial = await waitForRun(first, caseId, r => r.status === 'failed');
    assert.equal(partial.checkpoints.length, 1);
    log.length = 0;
    if (replace) writePdf(rootPath, source, '替换件');
    else fs.renameSync(abs, abs + '.offline');
    const second = new CriminalReviewService({ parseNativePdf, maxChunkChars: 2000, model: base });
    await second.resume(caseId, partial.runId);
    const failed = await waitForRun(second, caseId, r => r.status === 'failed');
    assert.equal(failed.files[0].sha256, partial.files[0].sha256);
    assert.deepEqual(failed.checkpoints, replace ? [] : partial.checkpoints);
    assert.equal(log.length, 0);
    const progress = failed.generatedFilePaths.progress;
    assert.equal(listDocuments(caseId).some(doc => doc.relPath === progress), false);
    if (replace) {
      assert.match(failed.files[0].reason || '', /旧检查点已失效/);
      await assert.rejects(second.resume(caseId, partial.runId), /重新预检并新建批次/);
      assert.doesNotMatch(fs.readFileSync(path.join(rootPath, progress), 'utf8'), /摘要：已阅/);
    } else {
      fs.renameSync(abs + '.offline', abs);
      await second.resume(caseId, partial.runId);
      await waitForRun(second, caseId, r => r.status === 'completed');
      assert.deepEqual(log.map(r => JSON.parse(r.user).chunk || r.purpose), [2, 'final_synthesis']);
    }
  }
});

for (const changed of ['PDF', 'OCR MD', 'PDF异常', 'OCR MD异常']) {
  test(`续阅第二片调用中${changed}变化只清本件旧摘要并同步过程登记`, async () => {
    const { rootPath, profile: { caseId } } = virtualCase('合成分片换件' + changed);
    const source = '卷宗/笔录.pdf';
    const other = '卷宗/另件.pdf';
    const pdf = writePdf(rootPath, source);
    writePdf(rootPath, other);
    const ocr = await runCaseIncrementalOcr(caseId, { folderRelPath: '卷宗', selectedPaths: [source] }, {
      parsePdf: async () => ({ markdown: '被告人于某日到案。'.repeat(280), pageCount: 1 })
    });
    const md = path.join(rootPath, ocr.summary.entries.find(e => e.sourceRelPath === source)!.outputRelPath);
    const log: CriminalReviewModelRequest[] = [];
    const base = immediateModel(log);
    const service = (resuming: boolean) => new CriminalReviewService({
      parseNativePdf: nativeParser(new Set(['笔录.pdf'])), maxChunkChars: 2000,
      model: { async complete(request) {
        if (!resuming && request.purpose === 'final_synthesis') throw new Error('合成汇总中断');
        if (JSON.parse(request.user).chunk === 2) {
          if (!resuming) throw new Error('合成第二片中断');
          fs.appendFileSync(changed.startsWith('PDF') ? pdf : md, '已换件');
          if (changed.endsWith('异常')) {
            log.push(request);
            throw new Error('换件同时中断');
          }
        }
        return base.complete(request);
      } }
    });
    const first = service(false);
    await first.start(caseId, { sourceRelativePaths: [source, other] });
    const partial = await waitForRun(first, caseId, r => r.status === 'failed');
    assert.equal(partial.checkpoints.filter(c => c.path === source).length, 1);
    const otherCheckpoints = partial.checkpoints.filter(c => c.path === other);
    assert.equal(otherCheckpoints.length, 1);
    log.length = 0;
    const second = service(true);
    await second.resume(caseId, partial.runId);
    const current = await waitForRun(second, caseId, () => !second.hasActiveOperation(caseId));
    // 原断言 completed 与换件不得报整批完成冲突。保留原有好件汇总、检查点及登记断言。
    assert.equal(current.status, 'failed');
    assert.equal(current.completedAt, undefined);
    assert.equal(current.artifacts.length, 4);
    assert.match(current.error || '', /重新预检/);
    for (const artifact of current.artifacts) {
      const body = fs.readFileSync(path.join(rootPath, artifact.relPath), 'utf8');
      assert.match(body, /阶段性.*部分文件/);
      assert.match(body, /批次状态：failed/);
      assert.match(body, /旧检查点已失效/);
      assert.equal(listDocuments(caseId).find(doc => doc.relPath === artifact.relPath)?.sha256, sha256(body));
    }
    assert.deepEqual(log.map(r => JSON.parse(r.user).chunk || r.purpose), [2, 'final_synthesis']);
    assert.deepEqual(current.checkpoints, otherCheckpoints);
    const failed = current.files.find(file => file.path === source)!;
    assert.equal(failed.state, 'failed');
    assert.ok(failed.reason?.includes(changed.replace('异常', '')));
    assert.match(failed.reason!, /旧检查点已失效/);
    for (const key of ['progress', 'inventory']) {
      const rel = current.generatedFilePaths[key];
      const doc = listDocuments(caseId).find(item => item.relPath === rel)!;
      const disk = fs.readFileSync(path.join(rootPath, rel), 'utf8');
      assert.equal(doc.sha256, sha256(disk));
      assert.equal(getDocumentPages(doc.id)[0].text, disk.trim());
      assert.ok(!disk.includes('摘要：已阅 ' + source));
    }
  });
}

test('阶段稿后换件保留历史文件，只同步当前过程页和仍可核实的文件', async () => {
  for (const mixed of [false, true]) {
    const { rootPath, profile: { caseId } } = virtualCase(`虚拟阶段稿续阅${mixed}`);
    const source = '卷宗/笔录.pdf';
    const files = mixed ? [source, '卷宗/另件.pdf'] : [source];
    files.forEach(name => writePdf(rootPath, name));
    const log: CriminalReviewModelRequest[] = [];
    const base = immediateModel(log);
    const first = new CriminalReviewService({
      parseNativePdf: nativeParser(),
      model: { async complete(request) {
        if (request.purpose === 'final_synthesis') throw new Error('合成汇总失败');
        return base.complete(request);
      } }
    });
    await first.start(caseId, { sourceRelativePaths: files });
    const previous = await waitForRun(first, caseId, r => r.status === 'failed');
    assert.equal(previous.artifacts.length, 4);
    const read = (rel: string) => fs.readFileSync(path.join(rootPath, rel), 'utf8');
    const oldProgress = previous.generatedFilePaths.progress;
    if (mixed) fs.appendFileSync(path.join(rootPath, oldProgress), '\n人工备注必须保留\n');
    const oldFiles = previous.artifacts.map(artifact => read(artifact.relPath));
    const snapshot = read(previous.outputDir + '/source-sha.json');
    writePdf(rootPath, source, '替换件');
    log.length = 0;
    const second = new CriminalReviewService({ parseNativePdf: nativeParser(), model: base });
    await second.resume(caseId, previous.runId);
    const current = await waitForRun(second, caseId, () => !second.hasActiveOperation(caseId));
    assert.equal(current.status, 'failed');
    assert.equal(current.completedAt, undefined);
    assert.equal(read(previous.outputDir + '/source-sha.json'), snapshot);
    assert.deepEqual(current.checkpoints.map(cp => cp.path), files.slice(1));
    assert.deepEqual(log.map(request => request.purpose), mixed ? ['final_synthesis'] : []);
    assert.deepEqual(previous.artifacts.map(artifact => read(artifact.relPath)), oldFiles);
    assert.equal(current.artifacts.length, mixed ? 4 : 0);
    assert.equal(Object.keys(current.artifactFiles).length, mixed ? 4 : 0);
    for (const artifact of previous.artifacts) {
      assert.notEqual(current.generatedFilePaths[artifact.kind], artifact.relPath);
    }
    if (mixed) {
      assert.match(read(oldProgress), /人工备注必须保留/);
      assert.notEqual(current.generatedFilePaths.progress, oldProgress);
    }
    for (const key of ['inventory', 'progress']) {
      const rel = current.generatedFilePaths[key];
      const doc = listDocuments(caseId).find(entry => entry.relPath === rel);
      assert.ok(doc);
      assert.equal(doc.sha256, sha256(read(rel)));
      assert.equal(getDocumentPages(doc.id)[0].text, read(rel).trim());
      assert.ok(!read(rel).includes('摘要：已阅 ' + source));
    }
    assert.ok(read(current.generatedFilePaths.progress).includes(mixed ? '已完成：1/2' : '已完成：0/1'));
  }
});

test('重复启动不建第二批，取消与续阅保留 runId，四份 MD、快照和人工修改保护有效', async () => {
  const { rootPath, profile } = virtualCase('阅卷运行恢复测试');
  const sources = ['卷宗/起诉书.pdf', '卷宗/证言.pdf'];
  sources.forEach((relPath) => writePdf(rootPath, relPath));
  const originalSha = new Map(sources.map((relPath) => [relPath, sha256(fs.readFileSync(path.join(rootPath, relPath)))]));
  const base = immediateModel();
  let firstRead = true;
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
  const model: CriminalReviewModelGateway = {
    async complete(request) {
      if (request.purpose === 'read_chunk' && firstRead) {
        firstRead = false;
        entered();
        await new Promise<void>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new DOMException('虚拟取消', 'AbortError')), { once: true });
        });
      }
      return base.complete(request);
    }
  };
  const progressEvents: string[] = [];
  const service = new CriminalReviewService({ parseNativePdf: nativeParser(), model });
  const started = await service.start(profile.caseId, { sourceRelativePaths: sources }, (progress) => progressEvents.push(`${progress.completed}/${progress.total}:${progress.action}`));
  const duplicate = await service.start(profile.caseId, { sourceRelativePaths: sources });
  assert.equal(started.run?.runId, duplicate.run?.runId);
  const all = await service.start(profile.caseId, { sourceRelativePaths: sources, selectedReadablePaths: [...sources].reverse() });
  assert.equal(started.run?.runId, all.run?.runId);
  assert.equal(started.run?.scopeSnapshot.sourceRelativePaths.length, 2);
  assert.throws(() => service.start(profile.caseId, { sourceRelativePaths: [sources[0]] }), /不同文件快照/);
  await enteredPromise;
  await service.cancel(profile.caseId);
  const cancelled = await waitForRun(service, profile.caseId, (run) => run.status === 'cancelled' && run.progress.action.includes('已取消'));
  assert.equal(cancelled.runId, started.run?.runId);

  const resumed = await service.resume(profile.caseId, cancelled.runId, (progress) => progressEvents.push(`${progress.completed}/${progress.total}:${progress.action}`));
  assert.equal(resumed.run?.runId, cancelled.runId);
  const completed = await waitForRun(service, profile.caseId, (run) => run.status === 'completed' && run.progress.action.includes('成果生成完成'));
  assert.equal(completed.progress.completed, 2);
  assert.equal(completed.progress.total, 2);
  assert.equal(completed.artifacts.length, 4);
  assert.equal(completed.checkpoints.length, 2);
  assert.ok(progressEvents.some((event) => event.includes('1/2')));
  const outputDir = path.join(rootPath, completed.outputDir);
  for (const fileName of Object.values(CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES)) {
    assert.equal(fs.existsSync(path.join(outputDir, fileName)), true, fileName);
    assert.match(fs.readFileSync(path.join(outputDir, fileName), 'utf-8'), /实际范围与覆盖披露/);
  }
  for (const fileName of ['卷宗清单.md', '_阅卷进度.md', 'scope.json', 'source-sha.json', '_run.json']) {
    assert.equal(fs.existsSync(path.join(outputDir, fileName)), true, fileName);
  }
  const progress = listDocuments(profile.caseId).find(doc => doc.relPath === completed.generatedFilePaths.progress);
  assert.ok(progress);
  const markdown = fs.readFileSync(path.join(rootPath, progress.relPath), 'utf-8');
  assert.equal(progress.sha256, sha256(markdown));
  assert.equal(getDocumentPages(progress.id)[0].text, markdown.trim());
  assert.ok(markdown.includes(`当前动作：${completed.progress.action}`));
  assert.equal(allFiles(outputDir).some((file) => /\.docx$/i.test(file)), false);
  const scopeBefore = fs.readFileSync(path.join(outputDir, 'scope.json'), 'utf-8');
  for (const relPath of sources) assert.equal(sha256(fs.readFileSync(path.join(rootPath, relPath))), originalSha.get(relPath), '原卷只读');

  const summaryPath = completed.artifactFiles.summary!;
  const summaryAbs = path.join(rootPath, summaryPath);
  fs.appendFileSync(summaryAbs, '\n人工批注：不得覆盖。\n');
  const rewritten = exportCriminalReviewArtifacts(rootPath, completed, fallbackCriminalReviewArtifactDrafts(completed));
  const newSummary = rewritten.find((artifact) => artifact.kind === 'summary')!;
  assert.notEqual(newSummary.relPath, summaryPath);
  assert.match(fs.readFileSync(summaryAbs, 'utf-8'), /人工批注：不得覆盖/);
  assert.equal(fs.readFileSync(path.join(rootPath, newSummary.relPath), 'utf-8').includes('人工批注：不得覆盖'), false);
  const defense = fs.readFileSync(path.join(rootPath, completed.artifactFiles.defense!), 'utf8');
  assert.match(defense, /待核实/);
  assert.doesNotMatch(defense, /原文摘录/);
  assert.equal(fs.readFileSync(path.join(outputDir, 'scope.json'), 'utf-8'), scopeBefore, 'scope 快照不可变');
  for (const relPath of sources) assert.equal(sha256(fs.readFileSync(path.join(rootPath, relPath))), originalSha.get(relPath));

  const goodRef = completed.checkpoints[0].keyFacts[0].sourceRefs[0];
  assert.throws(() => assertCriminalReviewSourceRefs([{ ...goodRef, path: '卷宗/范围外.pdf' }], completed, { completedOnly: true }), /范围|快照/);
  assert.throws(() => assertCriminalReviewSourceRefs([{ ...goodRef, pageNumber: 999 }], completed, { completedOnly: true }), /超出真实页数/);
  assert.throws(() => assertCriminalReviewSourceRefs([{ ...goodRef, sha256: '0'.repeat(64) }], completed, { completedOnly: true }), /SHA/);
});

test('M6-48 新批清理保护不可用时不建批次、不留快照，恢复后仅一批可读', async (t) => {
  const { syncFileCleanup } = await import('../syncFileCleanup.js');
  const { rootPath, profile: { caseId } } = virtualCase('合成启动失败');
  const rel = '卷宗/合成材料.pdf';
  writePdf(rootPath, rel);
  const calls: CriminalReviewModelRequest[] = [];
  const service = new CriminalReviewService({ parseNativePdf: nativeParser(), model: immediateModel(calls) });
  const start = () => service.start(caseId, { sourceRelativePaths: [rel] });
  const tree = () => fs.readdirSync(rootPath, { recursive: true }).sort();
  const before = tree();
  const prepare = syncFileCleanup.prepare;
  for (const phase of ['dependency', 'directory']) {
    let hit = false;
    const blocked = t.mock.method(syncFileCleanup, 'prepare', (dir: string) => {
      if (phase === 'dependency' || tree().some(p => String(p).includes('合成材料等1份'))) {
        hit = true;
        throw new Error('无法启用原生文件清理保护');
      }
      prepare(dir);
    });
    try { await assert.rejects(start(), /原生文件清理保护/); }
    finally { blocked.mock.restore(); }
    assert.equal(hit, true);
    assert.equal(service.hasActiveOperation(caseId), false);
    assert.equal(service.status(caseId).run, null);
    assert.equal(calls.length, 0);
    assert.deepEqual(listDocuments(caseId), []);
    assert.deepEqual(tree(), before);
  }
  await start();
  const run = await waitForRun(service, caseId, r => r.status === 'completed');
  assert.equal(run.artifacts.length, 4);
  assert.deepEqual(calls.map(c => c.purpose), ['read_chunk', 'final_synthesis']);
  const scope = path.join(rootPath, run.outputDir, 'scope.json');
  assert.deepEqual(allFiles(rootPath).filter(p => p.endsWith('scope.json')), [scope]);
  assert.equal(new CriminalReviewService().status(caseId).run?.runId, run.runId);
});

test('服务重启遗留 running 标 interrupted，续阅沿用原冻结批次', async (t) => {
  const { rootPath, profile } = virtualCase('阅卷重启恢复测试');
  const relPath = '卷宗/起诉书.pdf';
  writePdf(rootPath, relPath);
  const digest = sha256(fs.readFileSync(path.join(rootPath, relPath)));
  const now = new Date().toISOString();
  const run: CriminalReviewRunRecord = {
    schemaVersion: 1,
    runId: 'cr_restartvirtual',
    caseId: profile.caseId,
    status: 'running',
    scopeSnapshot: { caseId: profile.caseId, sourceRelativePaths: [relPath], selectedAt: now, scopeHash: 'virtual-scope' },
    files: [{ path: relPath, sha256: digest, sizeBytes: fs.statSync(path.join(rootPath, relPath)).size, pageCount: 1, preflightStatus: 'readable', included: true, state: 'pending', textSource: 'native_pdf' }],
    outputDir: `${CRIMINAL_REVIEW_ROOT}/审查起诉/虚拟重启批次`,
    stage: '审查起诉', createdAt: now, updatedAt: now,
    progress: { completed: 0, total: 1, action: '遗留运行', updatedAt: now },
    checkpoints: [], artifacts: [], artifactFiles: {}, generatedFilePaths: {}, generatedSha256: {}
  };
  initializeCriminalReviewRun(rootPath, run);
  const service = new CriminalReviewService({ parseNativePdf: nativeParser(), model: immediateModel() });
  // 缺少写档能力时，新批不得提前改写遗留状态、指针或旧检查点。
  const inventory = () => allFiles(rootPath).sort().map(p => [p, sha256(fs.readFileSync(p))]);
  const history = inventory();
  const { syncFileCleanup } = await import('../syncFileCleanup.js');
  const blocked = t.mock.method(syncFileCleanup, 'prepare', () => { throw new Error('保护不可用'); });
  try { await assert.rejects(service.start(profile.caseId, { sourceRelativePaths: [relPath] }), /保护不可用/); }
  finally { blocked.mock.restore(); }
  assert.deepEqual(inventory(), history);
  const interrupted = service.status(profile.caseId).run!;
  assert.equal(interrupted.status, 'interrupted');
  assert.match(interrupted.progress.action, /本批次仍是当前批次时才能续阅/);
  const resumed = await service.resume(profile.caseId, run.runId);
  assert.equal(resumed.run?.runId, run.runId);
  assert.equal(resumed.run?.scopeSnapshot.scopeHash, 'virtual-scope');
  const completed = await waitForRun(service, profile.caseId, (candidate) => candidate.status === 'completed');
  assert.equal(completed.runId, run.runId);
  assert.equal(completed.artifacts.length, 4);
});

test('M6-48 直接另启和先查状态均同步旧中断批次的两过程页，保留手改与检查点', async () => {
  const { saveCriminalReviewRun, writeCriminalReviewProcessFiles } = await import('../criminalReviewExporter.js');
  for (const how of ['direct', 'status', 'edited']) {
    const { rootPath, profile: { caseId } } = virtualCase('中断恢复' + how);
    const source = '卷宗/材料.pdf';
    writePdf(rootPath, source);
    const service = () => new CriminalReviewService({ parseNativePdf: nativeParser(), model: immediateModel() });
    const seed = service();
    const request = { sourceRelativePaths: [source] };
    await seed.start(caseId, request);
    const prior = await waitForRun(seed, caseId, r => r.status === 'completed');
    const read = (rel: string) => fs.readFileSync(path.join(rootPath, rel), 'utf8');
    const frozen = [prior.outputDir + '/source-sha.json', prior.outputDir + '/scope.json', ...prior.artifacts.map(a => a.relPath)];
    const immutable = frozen.map(read);
    // 模拟已登记批次在下次汇总前进程退出，磁盘仍是 running。
    prior.status = 'running';
    prior.progress.action = '正在汇总';
    writeCriminalReviewProcessFiles(rootPath, prior);
    saveCriminalReviewRun(rootPath, prior);
    const original = prior.generatedFilePaths.progress;
    if (how === 'edited') fs.appendFileSync(path.join(rootPath, original), '人工补记');
    const saved = read(original);
    const next = service();
    if (how === 'direct') {
      // 让第二份过程页登记失败，先登记的第一页、指针和旧状态也必须回到启动前。
      const snapshot = () => ({
        disk: allFiles(rootPath).sort().map(p => [p, sha256(fs.readFileSync(p))]),
        docs: listDocuments(caseId).map(doc => [doc, getDocumentPages(doc.id)])
      });
      const before = snapshot();
      getDb().exec(`CREATE TEMP TRIGGER fail_review_progress BEFORE INSERT ON documents
        WHEN NEW.file_name = '_阅卷进度.md' BEGIN SELECT RAISE(ABORT, '模拟旧页登记失败'); END`);
      try { await assert.rejects(next.start(caseId, request), /模拟旧页登记失败/); }
      finally { getDb().exec('DROP TRIGGER fail_review_progress'); }
      assert.deepEqual(snapshot(), before);
      assert.equal(next.hasActiveOperation(caseId), false);
    }
    let checkedPage: string | undefined;
    if (how === 'status') {
      const current = next.status(caseId).run!;
      assert.equal(current.status, 'interrupted');
      checkedPage = read(current.generatedFilePaths.progress);
      assert.match(checkedPage, /当前动作：.*本批次仍是当前批次时才能续阅/);
      assert.match(checkedPage, /检查点已保留。另启新批次后不能再续阅本批次/);
    }
    await next.start(caseId, request);
    const active = await waitForRun(next, caseId, r => r.status === 'completed');
    assert.notEqual(active.runId, prior.runId);
    assert.equal(service().status(caseId).run?.runId, active.runId);
    const old = JSON.parse(read(prior.outputDir + '/_run.json')) as CriminalReviewRunRecord;
    assert.equal(old.status, 'interrupted');
    if (how === 'status') assert.equal(read(old.generatedFilePaths.progress), checkedPage);
    else assert.match(old.progress.action, /已另启新批次/);
    await assert.rejects(service().resume(caseId, old.runId), /找不到可续阅的冻结批次/);
    assert.equal(service().status(caseId).run?.runId, active.runId);
    assert.deepEqual(old.checkpoints, prior.checkpoints);
    assert.deepEqual(frozen.map(read), immutable);
    for (const key of ['progress', 'inventory']) {
      const rel = old.generatedFilePaths[key];
      const page = read(rel);
      assert.match(page, /状态：interrupted/);
      assert.doesNotMatch(page, /状态：running|正在汇总/);
      assert.equal(sha256(page), old.generatedSha256[rel]);
      if (how === 'edited' && key === 'progress') {
        assert.notEqual(rel, original);
        assert.equal(read(original), saved);
        assert.match(rel, /系统更新/);
      } else {
        const doc = listDocuments(caseId).find(d => d.relPath === rel)!;
        assert.equal(doc.sha256, sha256(page));
        assert.match(getDocumentPages(doc.id).map(p => p.text).join(''), /状态：interrupted/);
      }
    }
  }
});

test('M6-48 汇总等待、异常和取消均核对冻结件，旧稿不发布，其他检查点可续用', async () => {
  for (const mode of ['success', 'throw', 'cancel', 'missing', 'ocr']) {
    const { rootPath, profile: { caseId } } = virtualCase('合成汇总' + mode);
    const source = '卷/笔录.pdf';
    const other = '卷/另件.pdf';
    let changed = writePdf(rootPath, source);
    writePdf(rootPath, other);
    if (mode === 'ocr') {
      const ocr = await runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [source] }, {
        parsePdf: async () => ({ markdown: '被告人于某日到案。'.repeat(10), pageCount: 1 })
      });
      changed = path.join(rootPath, ocr.summary.entries.find(e => e.sourceRelPath === source)!.outputRelPath);
    }
    const parseNativePdf = nativeParser(new Set(mode === 'ocr' ? ['笔录.pdf'] : []));
    const base = immediateModel();
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const service = new CriminalReviewService({
      parseNativePdf, model: { async complete(request) {
        if (request.purpose === 'final_synthesis') {
          if (mode === 'missing') fs.renameSync(changed, changed + '.offline');
          else fs.appendFileSync(changed, '换件');
          if (mode === 'throw') throw new Error('汇总故障');
          if (mode === 'cancel') {
            entered();
            await new Promise<void>((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('已取消'))));
          }
        }
        return base.complete(request);
      } }
    });
    const started = (await service.start(caseId, { sourceRelativePaths: [source, other] })).run!;
    const read = (name: string) => fs.readFileSync(path.join(rootPath, started.outputDir, name), 'utf8');
    const frozen = read('source-sha.json');
    if (mode === 'cancel') {
      await waiting;
      await service.cancel(caseId);
    }
    await waitForRun(service, caseId, () => !service.hasActiveOperation(caseId));
    const next = new CriminalReviewService({ parseNativePdf, model: base });
    const current = next.status(caseId).run!;
    assert.equal(current.status, mode === 'cancel' ? 'cancelled' : 'failed', mode);
    assert.equal(current.progress.completed, 1);
    assert.equal(current.completedAt, undefined);
    assert.equal(current.checkpoints.length, mode === 'missing' ? 2 : 1);
    assert.ok(current.checkpoints.some(item => item.path === other));
    assert.deepEqual(current.artifacts, []);
    assert.deepEqual(current.artifactFiles, {});
    assert.equal(allFiles(path.join(rootPath, started.outputDir)).filter(file => file.endsWith('.md')).length, 2);
    assert.equal(listDocuments(caseId).filter(item => item.relPath.startsWith(started.outputDir)).length, 0);
    assert.equal(read('source-sha.json'), frozen);
    if (mode === 'missing') fs.renameSync(changed + '.offline', changed);
    await next.resume(caseId, current.runId);
    const finished = await waitForRun(next, caseId, () => !next.hasActiveOperation(caseId));
    assert.equal(finished.status, mode === 'missing' ? 'completed' : 'failed');
    assert.equal(!!finished.completedAt, mode === 'missing');
    assert.equal(finished.checkpoints.length, current.checkpoints.length);
    assert.equal(finished.artifacts.length, 4);
    for (const artifact of finished.artifacts) {
      const bytes = fs.readFileSync(path.join(rootPath, artifact.relPath));
      assert.equal(sha256(bytes), artifact.sha256);
      assert.equal(listDocuments(caseId).find(doc => doc.relPath === artifact.relPath)?.sha256, artifact.sha256);
      if (mode !== 'missing') assert.doesNotMatch(bytes.toString(), /原文摘录：.*换件|笔录\.pdf`｜SHA256/);
    }
  }
});

test('M6-48 登记末次读后及提交边界换件只能撤回当批，登记中断快照可恢复', async () => {
  const sql = getDb(), exec = sql.exec, open = fs.openSync;
  for (const mode of ['last', 'release', 'commit', 'committed', 'edited-after-commit', 'stable']) {
    const { rootPath, profile: { caseId } } = virtualCase('合成登记边界' + mode);
    const sources = ['卷/甲.pdf', '卷/乙.pdf'];
    const [first, last] = sources.map(p => writePdf(rootPath, p));
    const service = new CriminalReviewService({ parseNativePdf: nativeParser(), model: immediateModel() });
    let depth = 0, hits = 0;
    let pending: CriminalReviewRunRecord | undefined;
    const edit = '人工稿，保留独立记录。';
    let edited: string | undefined;
    const change = () => { if (!hits++) fs.appendFileSync(first, '新件'); };
    fs.openSync = (file, ...args) => {
      if (file === last && sql.isTransaction && !pending) {
        const dir = service.status(caseId).run!.outputDir;
        pending = JSON.parse(fs.readFileSync(path.join(rootPath, dir, '_run.json'), 'utf8'));
        if (mode === 'last') change();
      }
      return open(file, ...args);
    };
    sql.exec = function (query) {
      if (/^SAVEPOINT document_/.test(query)) depth++;
      if (/^RELEASE document_/.test(query) && --depth === 0 && mode === 'release') change();
      if (query === 'COMMIT' && mode === 'commit') change();
      const result = exec.call(this, query);
      if (query === 'COMMIT' && mode === 'committed') change();
      if (query === 'COMMIT' && mode === 'edited-after-commit') {
        const doc = listDocuments(caseId).find(doc => doc.fileName === '阅卷摘要.md')!;
        edited = doc.relPath;
        fs.writeFileSync(path.join(rootPath, edited), edit);
        sql.prepare('UPDATE documents SET sha256 = ?, size_bytes = ? WHERE id = ?').run(sha256(edit), Buffer.byteLength(edit), doc.id);
        sql.prepare('UPDATE document_pages SET text = ? WHERE doc_id = ?').run(edit, doc.id);
        change();
      }
      return result;
    };
    try {
      await service.start(caseId, { sourceRelativePaths: sources });
      await waitForRun(service, caseId, () => !service.hasActiveOperation(caseId));
    } finally { fs.openSync = open; sql.exec = exec; }
    assert.equal(pending?.status, 'running', mode);
    assert.deepEqual(pending.artifacts, []);
    assert.deepEqual(pending.artifactFiles, {});
    const run = service.status(caseId).run!;
    assert.equal(run.runId, pending.runId);
    const stable = mode === 'stable';
    assert.equal(hits, stable ? 0 : 1);
    assert.equal(run.status, stable ? 'completed' : 'failed');
    assert.equal(run.artifacts.length, stable ? 4 : 0);
    assert.deepEqual(run.checkpoints.map(c => c.path), stable ? sources : sources.slice(1));
    assert.equal(listDocuments(caseId).length, stable ? 6 : edited ? 1 : 0, mode);
    assert.equal(allFiles(path.join(rootPath, run.outputDir)).filter(file => file.endsWith('.md')).length, stable ? 6 : edited ? 3 : 2);
    if (edited) {
      const [doc] = listDocuments(caseId);
      assert.equal(doc.relPath, edited);
      assert.equal(fs.readFileSync(path.join(rootPath, edited), 'utf8'), edit);
      assert.equal(doc.sha256, sha256(edit));
      assert.equal(getDocumentPages(doc.id)[0].text, edit);
    }
    if (!stable) assert.match(run.error || '', /重新预检/);
  }
});

test('M6-48 排他发布和撤回均保留独立编辑，换出物与系统原件按实体区分', async () => {
  const rename = fs.renameSync, link = fs.linkSync;
  for (const mode of ['early', 'claim', 'publish', 'failure', 'undo', 'same', 'normal']) {
    const { rootPath, profile: { caseId } } = virtualCase('合成独立编辑' + mode);
    const source = '卷/笔录.pdf';
    const pdf = writePdf(rootPath, source);
    const other = '卷/另一件.pdf';
    writePdf(rootPath, other);
    let first = true;
    const base = immediateModel();
    const service = new CriminalReviewService({
      parseNativePdf: nativeParser(), model: { async complete(request) {
        if (request.purpose === 'final_synthesis' && first) throw new Error('先出阶段稿');
        return base.complete(request);
      } }
    });
    await service.start(caseId, { sourceRelativePaths: [source, other] });
    const initial = await waitForRun(service, caseId, () => !service.hasActiveOperation(caseId));
    const target = initial.artifactFiles.defense!;
    const file = path.join(rootPath, target);
    const name = path.basename(target);
    const original = fs.readFileSync(file, 'utf8');
    const edit = '人工核对，另有独立证言。';
    let saved = 0, published = false, changed = false;
    let editedInode: number | undefined;
    const save = () => {
      const tmp = file + '.user.tmp';
      fs.writeFileSync(tmp, mode === 'same' ? fs.readFileSync(file) : edit, { flush: true });
      rename(tmp, file);
      editedInode = fs.statSync(file).ino;
      saved++;
    };
    first = false;
    if (mode === 'early') save();
    fs.renameSync = (src, dst) => {
      if (!saved && path.basename(String(src)) === name &&
          (mode === 'claim' || (published && (mode === 'undo' || mode === 'same')))) save();
      rename(src, dst);
    };
    fs.linkSync = (src, dst) => {
      const leaf = path.basename(String(dst));
      if (leaf === name && !saved && (mode === 'publish' || mode === 'failure')) save();
      link(src, dst);
      if (!published && leaf.startsWith(name.slice(0, -3)) && leaf.endsWith('.md')) {
        published = true;
        if (['failure', 'undo', 'same'].includes(mode)) {
          fs.appendFileSync(pdf, '换件');
          changed = true;
        }
      }
    };
    let result: CriminalReviewRunRecord;
    try {
      await service.resume(caseId, initial.runId);
      result = await waitForRun(service, caseId, () => !service.hasActiveOperation(caseId));
    } finally { fs.renameSync = rename; fs.linkSync = link; }
    assert.equal(published, true, mode);
    assert.equal(saved, mode === 'normal' ? 0 : 1, mode);
    if (changed) {
      assert.equal(result.status, 'failed', mode);
      assert.deepEqual(result.artifacts, []);
      assert.deepEqual(result.checkpoints.map(item => item.path), [other]);
      await service.resume(caseId, initial.runId);
      result = await waitForRun(service, caseId, () => !service.hasActiveOperation(caseId));
    }
    assert.equal(result.status, changed ? 'failed' : 'completed', mode);
    assert.equal(result.artifacts.length, 4, mode);
    if (mode !== 'normal') {
      assert.equal(fs.statSync(file).ino, editedInode, mode);
      if (mode !== 'same') assert.equal(fs.readFileSync(file, 'utf8'), edit, mode);
      assert.match(result.artifactFiles.defense!, /系统更新/);
    } else {
      assert.equal(result.artifactFiles.defense, target);
      assert.notEqual(fs.readFileSync(file, 'utf8'), original);
      assert.equal(fs.statSync(file).nlink, 1);
      assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => /^\.(?:cleanup|criminal-review)-/.test(name)), []);
    }
    for (const item of result.artifacts) {
      const body = fs.readFileSync(path.join(rootPath, item.relPath), 'utf8');
      const doc = listDocuments(caseId).find(entry => entry.relPath === item.relPath)!;
      assert.equal(doc.sha256, sha256(body));
      assert.equal(getDocumentPages(doc.id)[0].text, body.trim());
    }
  }
});

test('M6-48 正式和阶段稿发布中断只撤回本次写入，恢复历史稿与登记', async () => {
  const rename = fs.renameSync, link = fs.linkSync;
  for (const mode of ['first', 'after', 'last', 'fallback-first', 'fallback-last', 'missing', 'cancel', 'history', 'state', 'edited', 'throw', 'fallback-cancel']) {
    const { rootPath, profile: { caseId } } = virtualCase('合成发布' + mode);
    const source = '卷/笔录.pdf';
    const changed = writePdf(rootPath, source);
    const base = immediateModel();
    let history = mode === 'history';
    const service = new CriminalReviewService({
      parseNativePdf: nativeParser(), model: { async complete(request) {
        if (request.purpose === 'final_synthesis' && (history || mode.startsWith('fallback'))) throw new Error('合成阶段稿');
        return base.complete(request);
      } }
    });
    const before: CriminalReviewRunRecord['artifacts'] = [];
    const read = (rel: string) => fs.readFileSync(path.join(rootPath, rel), 'utf8');
    if (history) {
      await service.start(caseId, { sourceRelativePaths: [source] });
      const run = await waitForRun(service, caseId, () => !service.hasActiveOperation(caseId));
      before.push(...run.artifacts);
      assert.equal(before.length, 4);
      history = false;
    }
    let count = 0, injected = false;
    const cancelled = mode.endsWith('cancel');
    let cancel: Promise<unknown> | undefined;
    const intercept = (src: fs.PathLike, dst: fs.PathLike, publish: typeof fs.renameSync) => {
      const name = path.basename(String(dst));
      if (Object.values<string>(CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES).includes(name)) count++;
      const at = mode === 'state' ? name === '_run.json' && count === 4
        : count === (mode.endsWith('first') || mode === 'after' ? 1 : 4);
      if (injected || !at) return publish(src, dst);
      injected = true;
      assert.notEqual(service.status(caseId).run?.status, 'completed');
      if (mode === 'after') publish(src, dst);
      if (mode === 'missing') rename(changed, changed + '.offline');
      else if (cancelled) cancel = service.cancel(caseId);
      else fs.appendFileSync(changed, '换件');
      if (mode !== 'after') publish(src, dst);
      if (mode === 'edited') fs.writeFileSync(dst, '人工新稿');
      if (mode === 'throw') throw new Error('模拟改名后报错');
    };
    fs.linkSync = (src, dst) => intercept(src, dst, link);
    fs.renameSync = (src, dst) => intercept(src, dst, rename);
    try {
      if (before.length) await service.resume(caseId);
      else await service.start(caseId, { sourceRelativePaths: [source] });
      await waitForRun(service, caseId, () => !service.hasActiveOperation(caseId));
      await cancel;
    } finally { fs.renameSync = rename; fs.linkSync = link; }
    assert.ok(injected, mode);
    const result = new CriminalReviewService({ parseNativePdf: nativeParser() }).status(caseId).run!;
    assert.equal(result.status, cancelled ? 'cancelled' : 'failed', mode);
    assert.equal(result.completedAt, undefined);
    assert.equal(result.checkpoints.length, cancelled || mode === 'missing' ? 1 : 0, mode);
    assert.deepEqual(result.artifacts, []);
    assert.deepEqual(result.artifactFiles, {});
    assert.equal(result.progress.completed, cancelled ? 1 : 0);
    const docs = listDocuments(caseId);
    assert.equal(docs.length, before.length ? 6 : 0);
    const files = allFiles(path.join(rootPath, result.outputDir)).filter(f => /\.(md|tmp)$/.test(f));
    assert.equal(files.length, 2 + before.length + Number(mode === 'edited'));
    if (mode === 'edited') {
      assert.match(result.error || '', /人工核查/);
      assert.ok(files.some(file => fs.readFileSync(file, 'utf8') === '人工新稿'));
    }
    for (const prior of before) {
      assert.equal(sha256(read(prior.relPath)), prior.sha256);
      assert.equal(docs.find(d => d.relPath === prior.relPath)?.sha256, prior.sha256);
    }
    if (before.length) for (const key of ['progress', 'inventory']) {
      const rel = result.generatedFilePaths[key];
      assert.equal(docs.find(d => d.relPath === rel)?.sha256, sha256(read(rel)));
      assert.doesNotMatch(read(rel), /摘要：已阅/);
    }
  }
});

test('M6-48 备用稿独立发布入口在落盘前复核文件，保留历史四稿', async () => {
  const { rootPath, profile: { caseId } } = virtualCase('备用稿重核');
  const source = '卷/笔录.pdf';
  const pdf = writePdf(rootPath, source);
  const service = new CriminalReviewService({ parseNativePdf: nativeParser(), model: immediateModel() });
  await service.start(caseId, { sourceRelativePaths: [source] });
  const run = await waitForRun(service, caseId, item => item.status === 'completed');
  const before = run.artifacts.slice();
  const drafts = fallbackCriminalReviewArtifactDrafts(run);
  fs.appendFileSync(pdf, '已替换');
  assert.throws(() => exportCriminalReviewArtifacts(rootPath, run, drafts), /核对失败/);
  assert.deepEqual(run.artifacts, []);
  assert.deepEqual(run.checkpoints, []);
  assert.deepEqual(run.artifactFiles, {});
  assert.equal(before.length, 4);
  for (const old of before) {
    assert.equal(run.generatedFilePaths[old.kind], undefined);
    assert.equal(sha256(fs.readFileSync(path.join(rootPath, old.relPath))), old.sha256);
    assert.equal(listDocuments(caseId).find(doc => doc.relPath === old.relPath)?.sha256, old.sha256);
  }
});
