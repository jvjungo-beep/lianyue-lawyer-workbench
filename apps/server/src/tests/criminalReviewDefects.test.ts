import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';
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
  await removeTempDir(storage);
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

async function runDraft(name: string, reply: (request: CriminalReviewModelRequest) => string, text = longText('同页另一摘录')) {
  const f = fixture(name);
  const svc = service({
    parseNativePdf: async () => ({
      pageCount: 1, parseMethod: 'native_pdf',
      pages: [{ pageNumber: 1, text, locatorType: 'physical_page' }]
    }),
    model: { complete: async request => ({ modelLabel: 'mock', text: reply(request) }) }
  });
  await svc.start(f.profile.caseId, { sourceRelativePaths: [f.relPath] });
  const run = await waitFor(() => svc.status(f.profile.caseId).run, r => r.status === 'completed' || r.status === 'failed');
  const summary = run.artifactFiles.summary ? fs.readFileSync(path.join(f.rootPath, run.artifactFiles.summary), 'utf8') : '';
  return { run, summary };
}

test('空阅读或仅引用提示标签不能形成已读检查点', async () => {
  for (const empty of [true, false]) {
    const { run } = await runDraft(`虚拟空阅读${empty}`, request =>
      empty ? '{}' : readResponse(request, {}, '[原PDF物理页P1]'));
    assert.equal(run.status, 'failed');
    assert.match(run.files[0].reason || '', empty ? /缺少摘要/ : /原文摘录/);
    assert.equal(run.checkpoints.length, 0);
    assert.equal(run.artifacts.length, 0);
  }
});

test('无据关键事实、重复或缺失成果类型均不能发布为完整成果', async () => {
  for (const mode of ['bare', 'duplicate', 'missing']) {
    const { run, summary } = await runDraft(`虚拟成果校验${mode}`, request => {
      if (request.purpose === 'read_chunk') return readResponse(request);
      const result = JSON.parse(finalResponse(request));
      if (mode === 'bare') {
        result.artifacts[0].sections = [{ heading: '关键事实', paragraphs: ['虚构无据断言'], sourceRefs: [] }];
      } else if (mode === 'duplicate') result.artifacts.push(result.artifacts[0]);
      else result.artifacts.pop();
      return JSON.stringify(result);
    });
    assert.equal(run.status, 'failed');
    assert.match(run.error || '', mode === 'bare' ? /检查点出处/ : /四种/);
    assert.match(summary, /阶段性 \/ 部分文件/);
    assert.doesNotMatch(summary, /虚构无据断言|本冻结批次完整/);
  }
});

test('无事实的阅读可以给出原因，无引文分析在成果中显示待核实', async () => {
  const { run, summary } = await runDraft('虚拟无事实阅读', request => {
    if (request.purpose === 'read_chunk') return JSON.stringify({ noFactsReason: '本页仅为封面', keyFacts: [] });
    return JSON.stringify({ artifacts: ['summary', 'notes', 'evidence', 'defense'].map(kind => ({
      kind, sections: [{ heading: '无事项说明', sectionType: 'analysis', paragraphs: ['本页仅为封面'], sourceRefs: [] }]
    })) });
  });
  assert.equal(run.status, 'completed');
  assert.match(run.checkpoints[0].summary, /封面/);
  assert.match(summary, /待核实/);
});

test('否定事实标题只允许复述无事项检查点的分析，不能掩盖无据事实', async () => {
  const reason = '本片段仅见封面，无其他事项';
  for (const mode of ['cover', 'facts', 'assertion', 'missingReason', 'hasFacts']) {
    const { run, summary } = await runDraft(`虚拟封面说明${mode}`, request => {
      if (request.purpose === 'read_chunk') {
        if (mode === 'hasFacts') return readResponse(request);
        return JSON.stringify({ summary: '合成卷宗封面', keyFacts: [], noFactsReason: mode === 'missingReason' ? undefined : reason });
      }
      const sectionType = mode === 'facts' ? 'facts' : 'analysis';
      const paragraphs = mode === 'assertion' ? [reason, '虚拟甲已签收回单'] : [reason + '。'];
      return JSON.stringify({ artifacts: ['summary', 'notes', 'evidence', 'defense'].map(kind => ({
        kind, sections: [{ heading: '未发现关键事实', sectionType, paragraphs, sourceRefs: [] }]
      })) });
    });
    if (mode === 'cover') {
      assert.equal(run.status, 'completed');
      assert.equal(run.checkpoints[0].summary, `合成卷宗封面\n无可提取事项，${reason}`);
      assert.ok(!('noFactsReason' in run.checkpoints[0]));
      assert.match(summary, /未发现关键事实[\s\S]+本片段仅见封面，无其他事项。[\s\S]+待核实/);
    } else {
      assert.equal(run.status, 'failed', mode);
      assert.match(run.error || '', /检查点出处/);
      assert.doesNotMatch(summary, /虚拟甲已签收回单/);
    }
  }
});

test('超过五百字的引文在原片段和汇总检查点都须核对完整尾句', async () => {
  const prefix = '合成材料。'.repeat(100);
  const actual = prefix + '甲收到了蓝色包裹。';
  const changed = prefix + '甲未收到蓝色包裹。';
  for (const stage of ['read_chunk', 'final_synthesis']) {
    const { run, summary } = await runDraft('虚拟长摘录' + stage, request => {
      if (request.purpose === 'read_chunk') return readResponse(request, {}, stage === 'read_chunk' ? changed : actual);
      return finalResponse(request, ref => { ref.quote = changed; });
    }, actual);
    assert.equal(run.status, 'failed');
    assert.ok(!summary.includes('甲未收到'));
    if (stage === 'read_chunk') {
      assert.match(run.files[0].reason || '', /具体 SourceUnit/);
      assert.equal(run.checkpoints.length, 0);
    } else {
      assert.match(run.error || '', /完整 locator\+quote/);
      assert.equal(run.checkpoints[0].keyFacts[0].sourceRefs[0].quote, actual);
      assert.ok(summary.includes(actual));
    }
  }
  const { run, summary } = await runDraft('虚拟同页长摘录', request => {
    if (request.purpose === 'read_chunk') {
      const result = JSON.parse(readResponse(request, {}, actual));
      const refs = result.keyFacts[0].sourceRefs;
      refs.push({ ...refs[0], quote: changed });
      return JSON.stringify(result);
    }
    const refs = JSON.parse(request.user).checkpoints[0].keyFacts[0].sourceRefs;
    const result = JSON.parse(finalResponse(request));
    for (const artifact of result.artifacts) artifact.sections[0].sourceRefs = [...refs, refs[0]];
    return JSON.stringify(result);
  }, actual + changed);
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.checkpoints[0].keyFacts[0].sourceRefs.map(ref => ref.quote), [actual, changed]);
  assert.equal(summary.split(actual).length, 2);
  assert.equal(summary.split(changed).length, 2);
});

test('重复长引文超过检查点原汇总总量时明确退回，不发起汇总', async () => {
  const quote = '虚拟长引文。'.repeat(2200);
  const { run } = await runDraft('虚拟长摘录总量', request => {
    assert.equal(request.purpose, 'read_chunk');
    const result = JSON.parse(readResponse(request, {}, quote));
    result.keyFacts[0].sourceRefs = Array(30).fill(result.keyFacts[0].sourceRefs[0]);
    return JSON.stringify(result);
  }, quote);
  assert.equal(run.status, 'failed');
  assert.match(run.files[0].reason || '', /完整引文总量超过汇总上限/);
  assert.equal(run.checkpoints.length, 0);
});

test('同页不同摘录都保留，重复引用仅写一次，独立分析不借用其他段落出处', async () => {
  const { run, summary } = await runDraft('虚拟同页摘录', request => {
    if (request.purpose === 'read_chunk') {
      const result = JSON.parse(readResponse(request));
      const refs = result.keyFacts[0].sourceRefs;
      refs.push({ ...refs[0], quote: '同页另一摘录' });
      return JSON.stringify(result);
    }
    const result = JSON.parse(finalResponse(request));
    const refs = JSON.parse(request.user).checkpoints[0].keyFacts[0].sourceRefs;
    const sections = result.artifacts[0].sections;
    sections[0].sourceRefs = [...refs, refs[0]];
    sections.push({ heading: '分析', sectionType: 'analysis', paragraphs: ['需补查'], sourceRefs: [] });
    return JSON.stringify(result);
  });
  assert.equal(run.status, 'completed');
  assert.equal(summary.match(/原文摘录：共同原文。/g)?.length, 1);
  assert.equal(summary.match(/原文摘录：同页另一摘录/g)?.length, 1);
  assert.match(summary, /需补查\s+> 待核实/);
});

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
