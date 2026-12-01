import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CriminalReviewModelGateway, CriminalReviewModelRequest } from '../criminalReviewService.js';
import type { CriminalReviewRunRecord, CriminalReviewSourceRef } from '@litigation/shared';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-criminal-defects-')));
process.env.CASE_STORAGE_ROOT = storage;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { CriminalReviewService } = await import('../criminalReviewService.js');
const { CRIMINAL_REVIEW_ACTIVE_POINTER } = await import('../criminalReviewExporter.js');

const services = new Set<InstanceType<typeof CriminalReviewService>>();
after(async () => {
  await Promise.all([...services].map((service) => {
    const closable = service as unknown as { close?: () => Promise<void> };
    return closable.close ? closable.close().catch(() => undefined) : Promise.resolve();
  }));
  await closeAllCaseWatchers();
  fs.rmSync(storage, { recursive: true, force: true });
});

function fixture(name: string) {
  const created = createNewCase({ caseName: name, businessCategory: 'criminal', stage: '审查起诉' });
  const relPath = '卷宗/虚拟.pdf';
  const absPath = path.join(created.rootPath, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, '%PDF virtual only');
  return { ...created, relPath, absPath };
}

function service(deps: ConstructorParameters<typeof CriminalReviewService>[0]) {
  const value = new CriminalReviewService(deps);
  services.add(value);
  return value;
}

const longText = (label: string) => `${label}。这是仅用于自动化回归的虚构刑事材料，长度足够通过单页原生文本阈值，不代表任何真实案件事实或法律结论。共同原文。`;

function readResponse(request: CriminalReviewModelRequest, sourceRef?: Partial<CriminalReviewSourceRef>, quote = '共同原文。') {
  const input = JSON.parse(request.user) as { file: { path: string }; allowedLocators: Array<{ pageNumber?: number }> };
  const locator = input.allowedLocators[0];
  return JSON.stringify({
    summary: '虚拟阅读摘要',
    keyFacts: [{ text: '虚拟关键事实', sourceRefs: [{
      path: input.file.path,
      locatorType: 'physical_page',
      pageNumber: locator.pageNumber,
      quote,
      ...sourceRef
    }] }],
    evidenceIssues: [], defenseIdeas: [], sentencingFactors: []
  });
}

function finalResponse(request: CriminalReviewModelRequest, mutate?: (ref: CriminalReviewSourceRef) => void) {
  const input = JSON.parse(request.user) as { checkpoints: Array<{ keyFacts: Array<{ sourceRefs: CriminalReviewSourceRef[] }> }> };
  const ref = { ...input.checkpoints[0].keyFacts[0].sourceRefs[0] };
  mutate?.(ref);
  return JSON.stringify({
    artifacts: ['summary', 'notes', 'evidence', 'defense'].map((kind) => ({
      kind, sections: [{ heading: '虚拟章节', paragraphs: ['虚拟阶段性内容'], sourceRefs: [ref] }]
    }))
  });
}

async function waitFor(run: () => CriminalReviewRunRecord | null, predicate: (run: CriminalReviewRunRecord) => boolean, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const current = run();
    if (current && predicate(current)) return current;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待状态超时：${JSON.stringify(run())}`);
}

test('混合文字/扫描 PDF 任一低文本页都触发 OCR 披露，不用全卷平均值掩盖', async () => {
  const f = fixture('虚拟混合PDF预检');
  const svc = service({
    parseNativePdf: async () => ({
      pageCount: 3,
      parseMethod: 'native_pdf',
      pages: [
        { pageNumber: 1, text: longText('第一页文字完整'), locatorType: 'physical_page' },
        { pageNumber: 2, text: '', locatorType: 'physical_page' },
        { pageNumber: 3, text: longText('第三页文字完整'), locatorType: 'physical_page' }
      ]
    }),
    model: { complete: async () => { throw new Error('预检不得调用模型'); } }
  });
  const result = await svc.preflight(f.profile.caseId, [f.relPath]);
  assert.equal(result.readable.length, 0);
  assert.equal(result.needsOcr.length, 1);
  assert.match(result.needsOcr[0].reason, /P?2|第.?2.?页/);
  assert.match(result.needsOcr[0].reason, /低文本|扫描|OCR/);
});

test('quote 必须落在其绑定的具体 SourceUnit 物理页，不能只在整个 chunk 中出现', async () => {
  const f = fixture('虚拟quote逐页绑定');
  const model: CriminalReviewModelGateway = {
    complete: async (request) => {
      if (request.purpose === 'read_chunk') {
        return { modelLabel: 'mock', text: readResponse(request, { pageNumber: 2 }, '仅第一页出现的原文。') };
      }
      return { modelLabel: 'mock', text: finalResponse(request) };
    }
  };
  const svc = service({
    parseNativePdf: async () => ({
      pageCount: 2, parseMethod: 'native_pdf', pages: [
        { pageNumber: 1, text: `${longText('第一页')}仅第一页出现的原文。`, locatorType: 'physical_page' },
        { pageNumber: 2, text: longText('第二页'), locatorType: 'physical_page' }
      ]
    }),
    model
  });
  await svc.start(f.profile.caseId, { sourceRelativePaths: [f.relPath] });
  const run = await waitFor(() => svc.status(f.profile.caseId).run, (candidate) => candidate.status === 'failed');
  assert.match([run.error, run.files[0].reason].filter(Boolean).join('；'), /出处|摘录|原文|片段/);
  assert.equal(run.checkpoints.length, 0);
});

test('最终汇总必须匹配完整 locator+quote 检查点，不能同 quote 换页通过', async () => {
  const f = fixture('虚拟最终locator复核');
  const model: CriminalReviewModelGateway = {
    complete: async (request) => ({
      modelLabel: 'mock',
      text: request.purpose === 'read_chunk'
        ? readResponse(request, { pageNumber: 1 })
        : finalResponse(request, (ref) => { ref.pageNumber = 2; })
    })
  };
  const svc = service({
    parseNativePdf: async () => ({
      pageCount: 2, parseMethod: 'native_pdf', pages: [
        { pageNumber: 1, text: longText('第一页'), locatorType: 'physical_page' },
        { pageNumber: 2, text: longText('第二页'), locatorType: 'physical_page' }
      ]
    }),
    model
  });
  await svc.start(f.profile.caseId, { sourceRelativePaths: [f.relPath] });
  const run = await waitFor(() => svc.status(f.profile.caseId).run, (candidate) => candidate.status === 'failed');
  assert.match(run.error || '', /摘录|出处|定位|检查点/);
});

test('start 待预检可取消，OCR 待预检占用同一每案操作锁并禁止并发 start', async () => {
  const startFixture = fixture('虚拟pending取消');
  let releaseStart!: () => void;
  const startGate = new Promise<void>((resolve) => { releaseStart = resolve; });
  let startModelCalls = 0;
  const startSvc = service({
    parseNativePdf: async () => { await startGate; return { pageCount: 1, parseMethod: 'native_pdf', pages: [{ pageNumber: 1, text: longText('延迟预检'), locatorType: 'physical_page' }] }; },
    model: { complete: async () => { startModelCalls += 1; throw new Error('取消后不得调用模型'); } }
  });
  const starting = startSvc.start(startFixture.profile.caseId, { sourceRelativePaths: [startFixture.relPath] });
  const cancelled = await startSvc.cancel(startFixture.profile.caseId);
  assert.equal(cancelled.run, null);
  releaseStart();
  assert.equal((await starting).run, null);
  assert.equal(startModelCalls, 0);

  const ocrFixture = fixture('虚拟OCR操作锁');
  let releaseOcr!: () => void;
  const ocrGate = new Promise<void>((resolve) => { releaseOcr = resolve; });
  let parseCalls = 0;
  const ocrSvc = service({
    parseNativePdf: async () => {
      parseCalls += 1;
      if (parseCalls === 1) {
        await ocrGate;
        return { pageCount: 1, parseMethod: 'native_pdf', pages: [{ pageNumber: 1, text: '', locatorType: 'physical_page' }] };
      }
      return { pageCount: 1, parseMethod: 'native_pdf', pages: [{ pageNumber: 1, text: longText('并发起步'), locatorType: 'physical_page' }] };
    },
    runOcr: async () => ({ run: null }),
    model: {
      complete: async (request) => ({
        modelLabel: 'mock', text: request.purpose === 'read_chunk' ? readResponse(request) : finalResponse(request)
      })
    }
  });
  const ocr = ocrSvc.runOcr(ocrFixture.profile.caseId, { sourceRelativePaths: [ocrFixture.relPath], ocrPaths: [ocrFixture.relPath] });
  const handledOcr = ocr.catch(() => undefined);
  assert.throws(() => ocrSvc.start(ocrFixture.profile.caseId, { sourceRelativePaths: [ocrFixture.relPath] }), /操作|运行|OCR|阅卷/);
  await ocrSvc.cancel(ocrFixture.profile.caseId);
  releaseOcr();
  await handledOcr;
});

test('cancel 后立即 resume 等待旧执行退出再启动，close 等待全部执行退出', async () => {
  const f = fixture('虚拟取消续阅状态机');
  const events: string[] = [];
  let first = true;
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
  const svc = service({
    parseNativePdf: async () => ({ pageCount: 1, parseMethod: 'native_pdf', pages: [{ pageNumber: 1, text: longText('状态机'), locatorType: 'physical_page' }] }),
    model: {
      complete: async (request) => {
        if (request.purpose === 'read_chunk' && first) {
          first = false;
          events.push('first-start');
          entered();
          return new Promise((_resolve, reject) => {
            request.signal.addEventListener('abort', () => {
              setTimeout(() => {
                events.push('first-exit');
                reject(new DOMException('mock abort', 'AbortError'));
              }, 40);
            }, { once: true });
          });
        }
        if (request.purpose === 'read_chunk') events.push('second-start');
        return { modelLabel: 'mock', text: request.purpose === 'read_chunk' ? readResponse(request) : finalResponse(request) };
      }
    }
  });
  const started = await svc.start(f.profile.caseId, { sourceRelativePaths: [f.relPath] });
  await enteredPromise;
  const cancelling = svc.cancel(f.profile.caseId);
  const resuming = svc.resume(f.profile.caseId, started.run!.runId);
  await cancelling;
  const resumed = await resuming;
  assert.equal(resumed.run?.status, 'running');
  const completed = await waitFor(() => svc.status(f.profile.caseId).run, (candidate) => candidate.status === 'completed');
  assert.equal(completed.runId, started.run!.runId);
  assert.ok(events.indexOf('first-exit') < events.indexOf('second-start'), events.join(','));
  await svc.close();
  assert.equal(svc.hasActiveOperation(f.profile.caseId), false);
});

test('刑事失败项显式重试把 retryFailed=true 传到底层 OCR', async () => {
  const f = fixture('虚拟失败重试透传');
  let seenRetry: boolean | undefined;
  const svc = service({
    parseNativePdf: async () => ({ pageCount: 1, parseMethod: 'native_pdf', pages: [{ pageNumber: 1, text: '', locatorType: 'physical_page' }] }),
    runOcr: async (_caseId, options) => { seenRetry = options.retryFailed; return { run: null }; }
  });
  await svc.runOcr(f.profile.caseId, { sourceRelativePaths: [f.relPath], ocrPaths: [f.relPath], retryFailed: true });
  assert.equal(seenRetry, true);
});

test('放弃续阅真实作废活动指针，状态不可再 resume，成果文件保留', async () => {
  const f = fixture('虚拟放弃续阅');
  const svc = service({
    parseNativePdf: async () => ({ pageCount: 1, parseMethod: 'native_pdf', pages: [{ pageNumber: 1, text: longText('放弃'), locatorType: 'physical_page' }] }),
    model: { complete: async () => { throw new Error('mock read failure'); } }
  });
  const started = await svc.start(f.profile.caseId, { sourceRelativePaths: [f.relPath] });
  const failed = await waitFor(() => svc.status(f.profile.caseId).run, (candidate) => candidate.status === 'failed');
  const result = await svc.abandon(f.profile.caseId, started.run!.runId);
  assert.equal(result.run, null);
  assert.equal(svc.status(f.profile.caseId).run, null);
  assert.equal(fs.existsSync(path.join(f.rootPath, CRIMINAL_REVIEW_ACTIVE_POINTER)), false);
  const stored = JSON.parse(fs.readFileSync(path.join(f.rootPath, failed.outputDir, '_run.json'), 'utf-8')) as { abandoned?: boolean };
  assert.equal(stored.abandoned, true);
  await assert.rejects(svc.resume(f.profile.caseId, started.run!.runId), /找不到|作废|续阅/);
});
