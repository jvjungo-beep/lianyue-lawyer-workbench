import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api';

function sse(events: string[]): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      events.forEach((event) => controller.enqueue(encoder.encode(event)));
      controller.close();
    }
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function withFetch(mock: typeof fetch, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { await run(); } finally { globalThis.fetch = original; }
}

test('扫描 SSE 无 done/error 的 EOF 必须报告结果不完整', async () => {
  await withFetch(async () => sse(['event: batch_result\ndata: {"cases":[],"counts":{"total":0,"civil":0,"criminal":0,"retainer":0,"non_litigation":0,"bankruptcy":0},"inspectedDirs":1,"llmRounds":1}\n\n']), async () => {
    let error = '';
    let done = false;
    await api.streamLocalCaseScan({ rootPath: '/virtual/mock' }, {
      onDone: () => { done = true; },
      onError: (message, meta) => { error = message; assert.equal(meta?.incomplete, true); }
    });
    assert.equal(done, false);
    assert.match(error, /不完整|中断|未收到完成/);
  });
});

test('扫描 error 已是终态，EOF 不重复报不完整', async () => {
  await withFetch(async () => sse(['event: error\ndata: {"message":"mock scan failure"}\n\n']), async () => {
    const errors: string[] = [];
    await api.streamLocalCaseScan({}, { onError: (message) => errors.push(message) });
    assert.deepEqual(errors, ['mock scan failure']);
  });
});

test('chat/local-scan/OCR 所有手写流式 fetch 都携带 X-Litigation-Workbench: 1', async () => {
  const seen: Array<{ url: string; header?: string }> = [];
  const mock: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: String(input), header: headers.get('X-Litigation-Workbench') ?? undefined });
    const url = String(input);
    if (url.includes('/ocr/run')) return sse(['event: done\ndata: {"summary":{},"run":null,"message":"mock"}\n\n']);
    if (url.includes('/chat')) return sse(['event: cancelled\ndata: {"message":"mock"}\n\n']);
    return sse(['event: done\ndata: {"summary":{"rootPath":"/virtual","cases":[],"counts":{"total":0,"civil":0,"criminal":0,"retainer":0,"non_litigation":0,"bankruptcy":0},"inspectedDirCount":0,"llmRoundCount":0,"durationMs":0,"modelLabel":"mock","truncated":false}}\n\n']);
  };
  await withFetch(mock, async () => {
    await api.streamChat('case_mock', { message: 'mock' }, {});
    await api.streamLocalCaseScan({}, {});
    await api.streamCaseIncrementalOcr('case_mock', { folderRelPath: '虚拟', selectedPaths: ['虚拟/a.pdf'] }, {});
  });
  assert.equal(seen.length, 3);
  assert.equal(seen.every((item) => item.header === '1'), true, JSON.stringify(seen));
});

test('刑事失败件重试 API 显式透传 retryFailed=true', async () => {
  let body: { retryFailed?: boolean } = {};
  const mock: typeof fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      caseId: 'case_mock', groupCount: 1, convertedFiles: [], failedFiles: [],
      preflight: { caseId: 'case_mock', checkedAt: new Date().toISOString(), sourceRelativePaths: ['虚拟/a.pdf'], readable: [], needsOcr: [], unsupported: [], failed: [], excluded: [], duplicateCandidates: [] }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  await withFetch(mock, async () => {
    await api.runCriminalReviewOcr('case_mock', ['虚拟/a.pdf'], ['虚拟/a.pdf'], true);
  });
  assert.equal(body.retryFailed, true);
});

test('文件树 200 但 truncated/error 元数据也必须拒绝，不得当作空树', async () => {
  const mock: typeof fetch = async () => new Response(JSON.stringify({ files: [], truncated: true, error: 'mock truncated' }), {
    status: 200, headers: { 'Content-Type': 'application/json' }
  });
  await withFetch(mock, async () => {
    await assert.rejects(api.listCaseFiles('case_mock'), /不完整|截断|失败/);
  });
});
