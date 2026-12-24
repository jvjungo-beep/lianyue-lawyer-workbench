import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, req, reqBlob } from './api/client';
import { draftingApi } from './api/drafting';
import { templateCenter, type Item } from './api/templateCenter';

function mockFetch(t: TestContext, impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
  const original = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
}

async function apiError(promise: Promise<unknown>) {
  try {
    await promise;
    assert.fail('应当拒绝请求');
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error;
  }
}

const wordItem: Item = {
  id: 'a'.repeat(64),
  name: '申请书（申请诉讼财产保全用）',
  category: '常用',
  count: 2,
  docType: 'preserve',
};

test('reqBlob 保留 JSON message/error、status、code 和完整 details', async (t) => {
  mockFetch(t, async () =>
    new Response(
      JSON.stringify({ message: '模板第 2 行无效', error: '次要错误', code: 'TEMPLATE_INVALID', requestId: 'req-safe', missing: ['申请人'] }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    ),
  );
  const error = await apiError(reqBlob('/word'));
  assert.equal(error.message, '模板第 2 行无效');
  assert.equal(error.status, 422);
  assert.equal(error.code, 'TEMPLATE_INVALID');
  assert.equal(error.details.requestId, 'req-safe');
  assert.deepEqual(error.details.missing, ['申请人']);
  assert.deepEqual(error.missing, ['申请人']);

  mockFetch(t, async () => new Response(JSON.stringify({ error: '仅 error 的服务端原因' }), { status: 409 }));
  const fallback = await apiError(reqBlob('/word'));
  assert.equal(fallback.message, '仅 error 的服务端原因');
  assert.equal(fallback.status, 409);
});

test('reqBlob 处理纯文本、空响应和读取异常，不泄露上游原始异常', async (t) => {
  mockFetch(t, async () => new Response('模板字段数量不一致', { status: 400 }));
  assert.equal((await apiError(reqBlob('/word'))).message, '模板字段数量不一致');

  mockFetch(t, async () => new Response(null, { status: 503 }));
  const empty = await apiError(reqBlob('/word'));
  assert.equal(empty.message, 'HTTP 503');
  assert.equal(empty.status, 503);

  mockFetch(t, async () => {
    throw new Error('upstream https://secret.invalid/?api_key=do-not-leak');
  });
  const network = await apiError(reqBlob('/word'));
  assert.equal(network.status, 0);
  assert.doesNotMatch(network.message, /secret|do-not-leak|upstream/);
  assert.deepEqual(network.details, {});
});

test('req 与 reqBlob 保留 AbortError 取消语义，其他网络异常仍脱敏', async (t) => {
  const aborted = new DOMException('用户取消', 'AbortError');
  mockFetch(t, async () => {
    throw aborted;
  });
  await assert.rejects(req('/cancel'), (error) => error === aborted);
  await assert.rejects(reqBlob('/cancel'), (error) => error === aborted);

  mockFetch(t, async () => {
    throw new Error('socket https://secret.invalid/?token=do-not-leak');
  });
  const network = await apiError(req('/network'));
  assert.equal(network.code, 'NETWORK_ERROR');
  assert.doesNotMatch(network.message, /secret|do-not-leak|socket/);
});

test('reqBlob 在响应体读取阶段也原样抛出 AbortError', async (t) => {
  const aborted = new DOMException('下载已取消', 'AbortError');
  mockFetch(t, async () => {
    const response = new Response('partial');
    response.blob = async () => {
      throw aborted;
    };
    return response;
  });
  await assert.rejects(reqBlob('/cancel-body'), (error) => error === aborted);

  mockFetch(t, async () => {
    const response = new Response('partial');
    response.blob = async () => {
      throw new Error('upstream body failure');
    };
    return response;
  });
  const error = await apiError(reqBlob('/broken-body'));
  assert.equal(error.code, 'BLOB_READ_FAILED');
  assert.doesNotMatch(error.message, /upstream/);
});

test('非 2xx 响应错误体读取阶段的 AbortError 同样原样抛出', async (t) => {
  const aborted = new DOMException('取消读取错误', 'AbortError');
  mockFetch(t, async () => {
    const response = new Response(null, { status: 503 });
    response.text = async () => {
      throw aborted;
    };
    return response;
  });
  await assert.rejects(req('/cancel-error-body'), (error) => error === aborted);
  await assert.rejects(reqBlob('/cancel-error-body'), (error) => error === aborted);
});

test('reqBlob 成功返回原始 Blob，两个 Word 下载不再压扁服务端错误', async (t) => {
  mockFetch(t, async (_input, init) => {
    assert.equal((init?.headers as Record<string, string>)['X-Litigation-Workbench'], '1');
    assert.equal((init?.headers as Record<string, string>)['X-Litigation-Direct-User'], '1');
    return new Response(new Blob(['docx-binary'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
  });
  const direct = await reqBlob('/word', { method: 'POST' });
  assert.ok(direct instanceof Blob);
  assert.equal(await direct.text(), 'docx-binary');
  assert.equal(await (await draftingApi.word('正文')).text(), 'docx-binary');
  const generated = await templateCenter.word(wordItem, ['甲', '乙'], { 0: ['丙'] });
  assert.ok(generated instanceof File);
  assert.equal(generated.name, '申请书（申请诉讼财产保全用）-内部草稿.docx');
  assert.equal(await generated.text(), 'docx-binary');

  mockFetch(t, async () => new Response(JSON.stringify({ message: '服务端导出的具体原因', code: 'EXPORT_FAILED' }), { status: 422 }));
  assert.equal((await apiError(draftingApi.word('正文'))).message, '服务端导出的具体原因');
  assert.equal((await apiError(templateCenter.word(wordItem, [], {}))).message, '服务端导出的具体原因');
});

test('模板上传 FormData 和查询参数与后端一致，docType 可省略且 Item 必须声明它', async (t) => {
  const file = new File(['blank'], '申请书.docx');
  const calls: { url: string; init?: RequestInit }[] = [];
  mockFetch(t, async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ added: true, id: wordItem.id, docType: 'preserve' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const added = await templateCenter.add(file, '我的模板', 'preserve');
  assert.deepEqual(added, { added: true, id: wordItem.id, docType: 'preserve' });
  await templateCenter.add(file, '其他/民事');
  assert.match(calls[0].url, /^\/api\/drafting\/templates\?/);
  const first = new URL(calls[0].url, 'http://local.test');
  assert.equal(first.searchParams.get('category'), '我的模板');
  assert.equal(first.searchParams.get('docType'), 'preserve');
  const second = new URL(calls[1].url, 'http://local.test');
  assert.equal(second.searchParams.get('category'), '其他/民事');
  assert.equal(second.searchParams.has('docType'), false);
  for (const call of calls) {
    assert.ok(call.init?.body instanceof FormData);
    assert.equal(call.init.body.get('file'), file);
    assert.equal(call.init.method, 'POST');
  }
});
