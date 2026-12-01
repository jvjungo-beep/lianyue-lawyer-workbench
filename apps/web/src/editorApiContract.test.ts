import test from 'node:test';
import assert from 'node:assert/strict';
import { api, ApiError } from './api';

async function withFetch(mock: typeof fetch, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { await run(); } finally { globalThis.fetch = original; }
}

const savedPayload = {
  document: { id: 'doc_mock' }, pages: [], backupPath: '/virtual/mock/backup', formatNotice: 'mock'
};

test('MD/TXT/DOCX 读取类型包含 sourceSha，正文保存发送 expectedSha', async () => {
  const bodies: Array<{ expectedSha?: string; text?: string }> = [];
  const mock: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.method === 'PUT') bodies.push(JSON.parse(String(init.body)));
    const body = init?.method === 'PUT' ? savedPayload : { text: 'mock', formatNotice: 'mock', sourceSha: 'a'.repeat(64) };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  await withFetch(mock, async () => {
    const text = await api.getTextContent('doc_mock');
    const word = await api.getWordContent('doc_mock');
    assert.equal(text.sourceSha, 'a'.repeat(64));
    assert.equal(word.sourceSha, 'a'.repeat(64));
    await api.saveTextContent('doc_mock', 'new text', text.sourceSha);
    await api.saveWordContent('doc_mock', 'new word', word.sourceSha);
  });
  assert.deepEqual(bodies.map((body) => body.expectedSha), ['a'.repeat(64), 'a'.repeat(64)]);
});

test('SuperDoc 保存用 X-Source-Sha 发送读取版本，409 原样抛给编辑器', async () => {
  let seenSha: string | null = null;
  const mock: typeof fetch = async (_input, init) => {
    seenSha = new Headers(init?.headers).get('X-Source-Sha');
    return new Response(JSON.stringify({ error: 'mock conflict', code: 'DOCUMENT_CHANGED' }), {
      status: 409, headers: { 'Content-Type': 'application/json' }
    });
  };
  await withFetch(mock, async () => {
    await assert.rejects(api.saveSuperDocFile('doc_mock', new Blob(['PKmock']), 'b'.repeat(64)), (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'DOCUMENT_CHANGED');
      return true;
    });
  });
  assert.equal(seenSha, 'b'.repeat(64));
});
