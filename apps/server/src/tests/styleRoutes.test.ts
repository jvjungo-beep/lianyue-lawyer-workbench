import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CASE_STORAGE_ROOT = mkdtempSync(join(tmpdir(), 'ly-style-routes-'));
const { registerStyles } = await import('../modules/drafting/styleLibrary.js');
const app = Fastify();
await app.register(multipart);
registerStyles(app);
after(async () => app.close());

test('旧版 DOC textutil 预期转换失败映射为 4xx', { skip: process.platform !== 'darwin' }, async () => {
  const boundary = '----module7-style-test';
  const invalidDoc = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from('not-a-real-doc')]);
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="old.doc"\r\nContent-Type: application/msword\r\n\r\n`,
    ),
    invalidDoc,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const response = await app.inject({
    method: 'POST',
    url: '/api/drafting/styles/legacy',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
  assert.ok(response.statusCode >= 400 && response.statusCode < 500, String(response.statusCode));
  assert.match(response.body, /另存为 DOCX/);
});
