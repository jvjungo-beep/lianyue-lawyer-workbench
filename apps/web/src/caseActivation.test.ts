import test from 'node:test';
import assert from 'node:assert/strict';
import { CaseActivationEpoch, selectCurrentCaseDocument, CHAT_CANCEL_REQUEST_FAILED } from './api';
import { api } from './api';
import type { CaseDocument } from '@litigation/shared';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function doc(caseId: string, id: string): CaseDocument {
  const now = new Date().toISOString();
  return {
    id, caseId, folderPath: '虚拟', fileName: `${id}.txt`, originalFileName: `${id}.txt`, relPath: `虚拟/${id}.txt`,
    ext: '.txt', mimeType: 'text/plain', sizeBytes: 1, sha256: id, pageCount: 1,
    parseStatus: 'ready', isArchived: false, needsReview: false, createdAt: now, updatedAt: now
  };
}

test('统一 activation epoch 让上传/登记/归档/刑事OCR/聊天/文件树旧响应全部失效', async () => {
  const epoch = new CaseActivationEpoch();
  const caseA = epoch.activate('case_A');
  const operations = ['upload', 'register', 'archive', 'criminal-ocr', 'chat-sse', 'file-tree'] as const;
  const pending = operations.map(() => deferred<string>());
  const guarded = pending.map((item, index) => epoch.guard(caseA, item.promise));
  const caseB = epoch.activate('case_B');
  pending.forEach((item) => item.resolve('case_A stale response'));
  for (const response of guarded) await assert.rejects(response, /过期|旧案件|切换/);
  assert.equal(epoch.isCurrent(caseA), false);
  assert.equal(epoch.isCurrent(caseB), true);
  assert.equal(epoch.currentCaseId, 'case_B');
});

test('selectedDoc 必须同时匹配 id 和 doc.caseId===currentCaseId', () => {
  const documents = [doc('case_A', 'shared-id'), doc('case_B', 'other-id')];
  assert.equal(selectCurrentCaseDocument(documents, 'shared-id', 'case_B'), null);
  assert.equal(selectCurrentCaseDocument([...documents, doc('case_B', 'shared-id')], 'shared-id', 'case_B')?.caseId, 'case_B');
  assert.equal(selectCurrentCaseDocument(documents, 'shared-id', null), null);
});

test('取消请求失败专用 abort reason 不展示已取消，也不再分发后续工具事件', async () => {
  const originalFetch = globalThis.fetch;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode('event: start\ndata: {"taskId":"mock"}\n\n'));
      controller.enqueue(encoder.encode('event: tool\ndata: {"name":"forbidden","status":"running"}\n\n'));
      controller.close();
    }
  });
  const controller = new AbortController();
  globalThis.fetch = async () => new Response(stream, { status: 200 });
  try {
    let cancelled = false;
    let tools = 0;
    await api.streamChat('case_A', { message: '虚拟取消失败' }, {
      onStart: () => controller.abort(CHAT_CANCEL_REQUEST_FAILED),
      onTool: () => { tools += 1; },
      onCancelled: () => { cancelled = true; }
    }, controller.signal);
    assert.equal(cancelled, false);
    assert.equal(tools, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
