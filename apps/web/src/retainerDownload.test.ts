import test from 'node:test';
import assert from 'node:assert/strict';
import { retainerApi } from './api/retainer';
import { ApiError } from './api/client';

test('M5-27 向导点击下载先取本次响应，保留旧链接与冲突指引，不把错误保存为 Word', async (t) => {
  const url = '/api/documents/doc_1234abcd/raw?download=1';
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const body = Uint8Array.from([80, 75, 3, 4, 0, 255]);
  let requests = 0;
  globalThis.fetch = async (target, init) => {
    assert.equal(target, url);
    assert.equal(init?.cache, 'no-store');
    if (++requests === 1) return Response.json({ code: 'CASE_DIRECTORY_CONFLICT', message: '请核对案件、重新定位' }, { status: 409 });
    return new Response(body);
  };
  await assert.rejects(retainerApi.getRetainerWord(url),
    (err) => err instanceof ApiError && err.status === 409 && err.message === '请核对案件、重新定位');
  assert.deepEqual(new Uint8Array(await (await retainerApi.getRetainerWord(url)).arrayBuffer()), body);
  assert.equal(requests, 2);
});
